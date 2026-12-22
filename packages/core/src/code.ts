import { parse, stringify } from "yaml";
import { z } from "zod";
import { makeElement, makeRelationship, type Element, type Id, type ModelPatch, type PropertyValue, type Relationship, type View, type ViewEdge, type ViewNode, type Workspace } from "./model";
import { reconcilePatch, viewsContaining } from "./queries";
import type { Command } from "./store";

/**
 * Diagram as code. The native text form of a view is YAML listing the elements and relationships
 * it shows; edits are diffed against the model and returned as commands, so the canvas and the
 * text stay in sync both ways and every text edit is undoable.
 */

const Doc = z.object({
  view: z.string(),
  viewpoint: z.string().optional(),
  description: z.string().optional(),
  elements: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string(),
        type: z.string(),
        description: z.string().optional(),
        owner: z.string().optional(),
        tags: z.array(z.string()).optional(),
        properties: z.record(z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())])).optional(),
        in: z.string().optional(),
        at: z.tuple([z.number(), z.number()]).optional(),
        size: z.tuple([z.number(), z.number()]).optional(),
      }),
    )
    .nullish(),
  relationships: z
    .array(
      z.object({
        id: z.string().optional(),
        from: z.string(),
        to: z.string(),
        type: z.string(),
        label: z.string().optional(),
        technology: z.string().optional(),
      }),
    )
    .nullish(),
});

const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && !v.length) && !(typeof v === "object" && v !== null && !Array.isArray(v) && !Object.keys(v).length))) as T;

export function viewToCode(ws: Workspace, viewId: Id): string {
  const view = ws.views[viewId];
  if (!view) return "";
  const names = new Map<string, number>();
  for (const n of view.nodes) {
    const nm = ws.elements[n.element]?.name ?? "";
    names.set(nm, (names.get(nm) ?? 0) + 1);
  }
  const ref = (id: Id) => {
    const e = ws.elements[id];
    return e && names.get(e.name) === 1 ? e.name : id;
  };
  const nodes = [...view.nodes].filter((n) => ws.elements[n.element]).sort((a, b) => (a.parent ?? "").localeCompare(b.parent ?? "") || a.y - b.y || a.x - b.x || a.element.localeCompare(b.element));
  const doc = clean({
    view: view.name,
    viewpoint: view.viewpoint,
    description: view.description,
    elements: nodes.map((n) => {
      const e = ws.elements[n.element];
      return clean({
        name: e.name,
        type: e.type,
        description: e.description,
        owner: e.owner,
        tags: e.tags,
        properties: Object.fromEntries(Object.entries(e.properties).sort(([a], [b]) => a.localeCompare(b))),
        in: n.parent ? ref(n.parent) : undefined,
        at: [Math.round(n.x), Math.round(n.y)],
        size: [Math.round(n.w), Math.round(n.h)],
        id: e.id,
      });
    }),
    relationships: view.edges
      .map((e) => ws.relationships[e.relationship])
      .filter((r): r is Relationship => !!r && !!ws.elements[r.source] && !!ws.elements[r.target])
      .sort((a, b) => ref(a.source).localeCompare(ref(b.source)) || ref(a.target).localeCompare(ref(b.target)) || a.id.localeCompare(b.id))
      .map((r) => clean({ from: ref(r.source), to: ref(r.target), type: r.type, label: r.label, technology: r.technology, id: r.id })),
  });
  return stringify(doc, { lineWidth: 0, flowCollectionPadding: false }).replace(/^( +(?:at|size):)\n +- (-?\d+)\n +- (-?\d+)$/gm, "$1 [$2, $3]");
}

export class CodeError extends Error {}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Remove an element/relationship from the view; drop it from the model too when nothing else shows it. */
function dropElement(ws: Workspace, viewId: Id, id: Id): Command {
  return viewsContaining(ws, id).some((v) => v.id !== viewId) ? { type: "removeNode", view: viewId, element: id } : { type: "removeElement", id };
}
function dropRelationship(ws: Workspace, viewId: Id, id: Id): Command {
  const elsewhere = Object.values(ws.views).some((v) => v.id !== viewId && v.edges.some((e) => e.relationship === id));
  return elsewhere ? { type: "removeEdge", view: viewId, relationship: id } : { type: "removeRelationship", id };
}

/** First free grid slot for a node that was added in text without a position. */
function freeSlot(taken: { x: number; y: number; w: number; h: number; parent?: Id }[], w: number, h: number, parent?: Id) {
  const peers = taken.filter((n) => n.parent === parent);
  for (let row = 0; row < 200; row++)
    for (let col = 0; col < 6; col++) {
      const x = 40 + col * (w + 50);
      const y = (parent ? 50 : 40) + row * (h + 50);
      if (!peers.some((n) => x < n.x + n.w + 10 && n.x < x + w + 10 && y < n.y + n.h + 10 && n.y < y + h + 10)) return { x, y };
    }
  return { x: 40, y: 40 };
}

/** Turn edited YAML into the commands that bring the model and the view in line with it. */
export function codeToCommands(ws: Workspace, viewId: Id, text: string, sizeOf: (type: string) => [number, number] = () => [150, 80]): Command[] {
  const view = ws.views[viewId];
  if (!view) return [];
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new CodeError(e instanceof Error ? e.message : String(e));
  }
  const parsed = Doc.safeParse(raw);
  if (!parsed.success) throw new CodeError(parsed.error.issues.map((i) => `${i.path.join(".") || "document"}: ${i.message}`).join("; "));
  const doc = parsed.data;
  const cmds: Command[] = [];
  const els = doc.elements ?? [];

  // Resolve every listed element to a model element (existing by id, existing by type+name, or new).
  const inView = new Set(view.nodes.map((n) => n.element));
  const claimed = new Set<Id>();
  // Ids first, so an entry without one never takes an element that another entry names. Without an id
  // (it is optional) an entry is the element of that type and name in this view, else one elsewhere.
  const byId = els.map((d) => (d.id && ws.elements[d.id] && !claimed.has(d.id) ? (claimed.add(d.id), d.id) : undefined));
  const resolved: { id: Id; isNew: boolean }[] = els.map((d, i) => {
    if (byId[i]) return { id: byId[i], isNew: false };
    const alike = Object.values(ws.elements).filter((e) => e.name === d.name && e.type === d.type && !claimed.has(e.id));
    const existing = alike.find((e) => inView.has(e.id)) ?? alike[0];
    if (existing) return (claimed.add(existing.id), { id: existing.id, isNew: false });
    const el = makeElement(d.type, d.name);
    claimed.add(el.id);
    return { id: el.id, isNew: true };
  });
  const byRef = new Map<string, Id>();
  els.forEach((d, i) => {
    if (!byRef.has(d.name)) byRef.set(d.name, resolved[i].id);
  });
  for (const r of resolved) byRef.set(r.id, r.id);
  // A rename in the elements list must not break relationships that still use the old name.
  for (const r of resolved) {
    const previous = ws.elements[r.id]?.name;
    if (previous && !byRef.has(previous)) byRef.set(previous, r.id);
  }
  const lookup = (ref: string, what: string): Id => {
    const id = byRef.get(ref);
    if (!id) throw new CodeError(`${what}: "${ref}" is not an element in this view`);
    return id;
  };

  const placed: ViewNode[] = view.nodes.map((n) => ({ ...n }));
  els.forEach((d, i) => {
    const { id, isNew } = resolved[i];
    const parent = d.in ? lookup(d.in, `${d.name}.in`) : undefined;
    if (parent === id) throw new CodeError(`${d.name} cannot be inside itself`);
    const fields = { name: d.name, type: d.type, description: d.description, owner: d.owner, tags: d.tags ?? [], properties: (d.properties ?? {}) as Record<string, PropertyValue> };
    if (isNew) cmds.push({ type: "addElement", element: { ...makeElement(d.type, d.name), id, ...clean(fields), tags: fields.tags, properties: fields.properties, ...(parent ? { parent } : {}) } });
    else {
      const cur = ws.elements[id];
      const patch: Partial<Element> = {};
      for (const k of ["name", "type", "description", "owner", "tags", "properties"] as const) if (!same(cur[k], fields[k])) (patch as Record<string, unknown>)[k] = fields[k];
      if (parent && !cur.parent) patch.parent = parent;
      if (Object.keys(patch).length) cmds.push({ type: "updateElement", id, patch });
    }
    const node = view.nodes.find((n) => n.element === id);
    const [dw, dh] = sizeOf(d.type);
    const w = d.size?.[0] ?? node?.w ?? dw;
    const h = d.size?.[1] ?? node?.h ?? dh;
    const at = d.at ? { x: d.at[0], y: d.at[1] } : node ? { x: node.x, y: node.y } : freeSlot(placed, w, h, parent);
    const next: ViewNode = { ...(node ?? {}), element: id, x: at.x, y: at.y, w, h, ...(parent ? { parent } : {}) };
    if (!parent) delete next.parent;
    if (!node) {
      placed.push(next);
      cmds.push({ type: "putNode", view: viewId, node: next });
    } else if (!same(node, next)) cmds.push({ type: "putNode", view: viewId, node: next });
  });

  const kept = new Set<Id>();
  for (const d of doc.relationships ?? []) {
    const source = lookup(d.from, "relationship.from");
    const target = lookup(d.to, "relationship.to");
    const cur =
      (d.id && ws.relationships[d.id] && !kept.has(d.id) ? ws.relationships[d.id] : undefined) ??
      Object.values(ws.relationships).find((r) => !kept.has(r.id) && r.source === source && r.target === target && r.type === d.type && (r.label ?? "") === (d.label ?? ""));
    if (cur) {
      kept.add(cur.id);
      const patch: Partial<Relationship> = {};
      if (cur.source !== source) patch.source = source;
      if (cur.target !== target) patch.target = target;
      if (cur.type !== d.type) patch.type = d.type;
      if ((cur.label ?? "") !== (d.label ?? "")) patch.label = d.label;
      if ((cur.technology ?? "") !== (d.technology ?? "")) patch.technology = d.technology;
      if (Object.keys(patch).length) cmds.push({ type: "updateRelationship", id: cur.id, patch });
      if (!view.edges.some((e) => e.relationship === cur.id)) cmds.push({ type: "putEdge", view: viewId, edge: { relationship: cur.id } });
    } else {
      const rel = makeRelationship(d.type, source, target, clean({ label: d.label, technology: d.technology }));
      kept.add(rel.id);
      cmds.push({ type: "addRelationship", relationship: rel }, { type: "putEdge", view: viewId, edge: { relationship: rel.id } });
    }
  }
  for (const e of view.edges) if (!kept.has(e.relationship)) cmds.push(dropRelationship(ws, viewId, e.relationship));
  // Elements go last: removing one removes its relationships, which may have just been moved off it.
  for (const n of view.nodes) if (!claimed.has(n.element)) cmds.push(dropElement(ws, viewId, n.element));

  const vp: Partial<View> = {};
  if (doc.view !== view.name) vp.name = doc.view;
  if ((doc.viewpoint ?? "") !== (view.viewpoint ?? "")) vp.viewpoint = doc.viewpoint;
  if ((doc.description ?? "") !== (view.description ?? "")) vp.description = doc.description;
  if (Object.keys(vp).length) cmds.push({ type: "updateView", id: viewId, patch: vp });
  return cmds;
}

/**
 * Sync a view from text in another language (Structurizr DSL, CML…). The importer produces a patch;
 * it is re-keyed onto the existing model by name so identities and positions survive each edit.
 */
export function syncViewFromPatch(
  ws: Workspace,
  viewId: Id,
  patch: ModelPatch,
  sizeOf: (type: string) => [number, number] = () => [150, 80],
  opts: { hints?: ReadonlyMap<Id, Id>; representable?: { elements: Set<Id>; relationships: Set<Id> } } = {},
): Command[] {
  const view = ws.views[viewId];
  if (!view) return [];
  const p = reconcilePatch(ws, patch, opts.hints);
  // Only what the language can express may be removed by leaving it out of the text.
  const canDropNode = (id: Id) => !opts.representable || opts.representable.elements.has(id);
  const canDropEdge = (id: Id) => !opts.representable || opts.representable.relationships.has(id);
  const cmds: Command[] = [];
  const elements = (p.elements ?? []).filter((e) => !same(ws.elements[e.id], e));
  const relationships = (p.relationships ?? []).filter((r) => !same(ws.relationships[r.id], r));
  if (elements.length || relationships.length) cmds.push({ type: "applyPatch", patch: { elements, relationships } });

  // The view's membership is the text's own, re-keyed onto the model. reconcilePatch merges an
  // imported view into an existing one of the same name, which would bring back what the text removed.
  const elMap = new Map((patch.elements ?? []).map((e, i) => [e.id, p.elements![i].id]));
  const relMap = new Map((patch.relationships ?? []).map((r, i) => [r.id, p.relationships![i].id]));
  const raw = patch.views?.[0];
  const source = raw && {
    ...raw,
    nodes: raw.nodes.map((n) => ({ ...n, element: elMap.get(n.element) ?? n.element, ...(n.parent ? { parent: elMap.get(n.parent) ?? n.parent } : {}) })),
    edges: raw.edges.map((e) => ({ ...e, relationship: relMap.get(e.relationship) ?? e.relationship })),
  };
  const members = new Map<Id, Id | undefined>();
  if (source) for (const n of source.nodes) members.set(n.element, n.parent);
  else for (const e of p.elements ?? []) members.set(e.id, undefined);
  const placed: ViewNode[] = view.nodes.map((n) => ({ ...n }));
  const types = new Map((p.elements ?? []).map((e) => [e.id, e.type]));
  const parentOf = new Map((p.elements ?? []).map((e) => [e.id, e.parent]));
  for (const [id, parent] of members) {
    const cur = view.nodes.find((n) => n.element === id);
    if (cur) {
      // Moved into another container in the text: the drawing follows. Only when the text changed it,
      // since a view may draw an element outside its container on purpose.
      const was = ws.elements[id]?.parent;
      const now = types.has(id) ? parentOf.get(id) : was;
      const inside = now && members.has(now) ? now : undefined;
      if (now === was || cur.parent === inside) continue;
      const node: ViewNode = { ...cur, ...freeSlot(placed.filter((n) => n.element !== id), cur.w, cur.h, inside), parent: inside };
      if (!inside) delete node.parent;
      placed.splice(placed.findIndex((n) => n.element === id), 1, node);
      cmds.push({ type: "putNode", view: viewId, node });
      continue;
    }
    const [w, h] = sizeOf(types.get(id) ?? ws.elements[id]?.type ?? "");
    const node: ViewNode = { element: id, ...freeSlot(placed, w, h, parent), w, h, ...(parent && members.has(parent) ? { parent } : {}) };
    placed.push(node);
    cmds.push({ type: "putNode", view: viewId, node });
  }
  for (const n of view.nodes) if (!members.has(n.element) && canDropNode(n.element)) cmds.push({ type: "removeNode", view: viewId, element: n.element });

  const edges = new Set(source ? source.edges.map((e) => e.relationship) : (p.relationships ?? []).map((r) => r.id));
  const orders = new Map(source?.edges.map((e) => [e.relationship, e.order]));
  for (const id of edges) {
    const cur = view.edges.find((e) => e.relationship === id);
    if (cur && cur.order === orders.get(id)) continue;
    const edge: ViewEdge = { ...(cur ?? {}), relationship: id, order: orders.get(id) };
    if (edge.order === undefined) delete edge.order;
    cmds.push({ type: "putEdge", view: viewId, edge });
  }
  // A relationship the text still declares only leaves this view (its end was left out of the view);
  // one whose declaration was deleted leaves the model too, unless another view shows it.
  const declared = new Set((p.relationships ?? []).map((r) => r.id));
  for (const e of view.edges)
    if (!edges.has(e.relationship) && canDropEdge(e.relationship))
      cmds.push(declared.has(e.relationship) ? { type: "removeEdge", view: viewId, relationship: e.relationship } : dropRelationship(ws, viewId, e.relationship));
  if (source && source.name !== view.name && source.properties.key === undefined) cmds.push({ type: "updateView", id: viewId, patch: { name: source.name } });
  return cmds;
}

// Names as a language without spaces or accents writes them: "Café Orders" and "CafeOrders" agree.
const loose = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
const differs = (a: unknown, b: unknown) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
const sameText = (a: unknown, b: unknown) => (a ?? "") === (b ?? "");
/** How alike two relationships of one type between one pair are, most alike first. */
const RELATIONSHIP_TIERS: ((x: Relationship, r: Relationship) => boolean)[] = [
  (x, r) => RELATIONSHIP_FIELDS.every((k) => !differs((x as Record<string, unknown>)[k], (r as Record<string, unknown>)[k])) && !differs(x.properties, r.properties),
  (x, r) => sameText(x.label, r.label) && sameText(x.technology, r.technology),
  (x, r) => sameText(x.label, r.label),
  (x, r) => sameText(x.technology, r.technology),
  () => true,
];

/**
 * A text the editor shows, read back by its importer, and which model element or relationship each
 * of its declarations stands for. Edits are compared with the anchor, so only what changed in the
 * text changes in the model.
 */
export interface RoundTripAnchor {
  patch: ModelPatch;
  elements: Map<Id, Id>;
  relationships: Map<Id, Id>;
}

/**
 * Anchor a parsed text on the model. `known` gives patch element id -> model id where the caller
 * already knows it (after applying an edit); otherwise elements are matched by type and name, then
 * by the name as the language had to spell it (an identifier without spaces), then, among elements
 * on the view, by that spelling with another type (CML writes an external system as a context).
 */
export function roundTripAnchor(ws: Workspace, viewId: Id, patch: ModelPatch, known?: ReadonlyMap<Id, Id>): RoundTripAnchor {
  const shown = new Set(ws.views[viewId]?.nodes.map((n) => n.element));
  const hints = new Map<Id, Id>();
  if (known) {
    for (const [k, v] of known) if (ws.elements[v] || ws.relationships[v]) hints.set(k, v);
  } else {
    const pool = Object.values(ws.elements).sort((a, b) => Number(shown.has(b.id)) - Number(shown.has(a.id)));
    const used = new Set<Id>();
    // Parents before children, so a declaration nested in another is matched under its parent's
    // element: two systems that each hold an "API" keep their own.
    const decls = patch.elements ?? [];
    const byId = new Map(decls.map((b) => [b.id, b]));
    const depth = (b: Element, n = 0): number => (b.parent && byId.has(b.parent) && n < 32 ? depth(byId.get(b.parent)!, n + 1) : n);
    const ordered = [...decls].sort((a, b) => depth(a) - depth(b));
    // Where the declaration's parent is known, the element must be under that parent's element.
    const sameParent = (e: Element, b: Element) => !b.parent || !hints.has(b.parent) || e.parent === hints.get(b.parent);
    const passes: ((e: Element, b: Element) => boolean)[] = [
      (e, b) => e.type === b.type && e.name === b.name,
      (e, b) => e.type === b.type && loose(e.name) === loose(b.name),
      (e, b) => shown.has(e.id) && loose(e.name) === loose(b.name),
      // What the language writes as another kind of thing (CML writes a container inside a context
      // as a Module): the same spelling under the same parent.
      (e, b) => !!b.parent && hints.has(b.parent) && loose(e.name) === loose(b.name),
    ];
    // Stricter passes first over every declaration, so a loose match never takes an element that
    // an exact one would have. A declaration whose parent is not matched yet waits for it; only at
    // the end may it match without its parent.
    const unmatchedParent = (b: Element) => !!b.parent && byId.has(b.parent) && !hints.has(b.parent);
    for (const relaxed of [false, true])
      for (let grew = true; grew; ) {
        grew = false;
        for (const pass of passes)
          for (const b of ordered) {
            if (hints.has(b.id) || (!relaxed && unmatchedParent(b))) continue;
            const m = pool.find((e) => !used.has(e.id) && sameParent(e, b) && pass(e, b));
            if (m) (hints.set(b.id, m.id), used.add(m.id), (grew = true));
          }
      }
  }
  // Relationships: of those joining the same two elements with the same type, the one on this view
  // first (two views can each show an "Orders" between the same pair), then the most alike.
  const onView = new Set(ws.views[viewId]?.edges.map((e) => e.relationship));
  const takenRels = new Set([...hints.values()].filter((v) => ws.relationships[v]));
  // Off the view, only one that says the same: never a different relationship from another view.
  const alike: ((x: Relationship, r: Relationship) => boolean)[] = [
    ...RELATIONSHIP_TIERS.map((fits) => (x: Relationship, r: Relationship) => onView.has(x.id) && fits(x, r)),
    (x, r) => sameText(x.label, r.label) && sameText(x.technology, r.technology),
  ];
  const rels = Object.values(ws.relationships);
  for (const fits of alike)
    for (const r of patch.relationships ?? []) {
      const [s, t] = [hints.get(r.source), hints.get(r.target)];
      if (hints.has(r.id) || !s || !t) continue;
      const x = rels.find((x) => !takenRels.has(x.id) && x.type === r.type && x.source === s && x.target === t && fits(x, r));
      if (x) (hints.set(r.id, x.id), takenRels.add(x.id));
    }
  // Re-key with the model's own names and types, so relationships match by their ends.
  const fixed: ModelPatch = { ...patch, elements: (patch.elements ?? []).map((b) => (hints.has(b.id) ? { ...b, name: ws.elements[hints.get(b.id)!].name, type: ws.elements[hints.get(b.id)!].type } : b)) };
  const rec = reconcilePatch(ws, fixed, hints);
  const elements = new Map<Id, Id>();
  (patch.elements ?? []).forEach((b, i) => ws.elements[rec.elements![i].id] && elements.set(b.id, rec.elements![i].id));
  const relationships = new Map<Id, Id>();
  (patch.relationships ?? []).forEach((r, i) => ws.relationships[rec.relationships![i].id] && relationships.set(r.id, rec.relationships![i].id));
  return { patch, elements, relationships };
}

const ELEMENT_FIELDS = ["name", "type", "description", "owner", "tags", "lifecycle", "links", "facets"] as const;
const RELATIONSHIP_FIELDS = ["type", "label", "technology", "description", "multiplicity"] as const;

/** Copy onto `into` only the fields (and properties) where `edited` differs from `base`. */
function applyChanged<T extends { properties: Record<string, unknown> }>(into: T, base: T, edited: T, fields: readonly string[]): T {
  const out = structuredClone(into) as unknown as Record<string, unknown> & { properties: Record<string, unknown> };
  for (const k of fields) {
    const [a, b] = [(base as Record<string, unknown>)[k], (edited as Record<string, unknown>)[k]];
    if (!differs(a, b)) continue;
    if (b === undefined) delete out[k];
    else out[k] = structuredClone(b);
  }
  const props = { ...out.properties };
  for (const k of new Set([...Object.keys(base.properties), ...Object.keys(edited.properties)])) {
    if (!differs(base.properties[k], edited.properties[k])) continue;
    if (edited.properties[k] === undefined) delete props[k];
    else props[k] = structuredClone(edited.properties[k]);
  }
  out.properties = props;
  return out as unknown as T;
}

/**
 * Line up an edited text with its anchor (the text it was edited from), so an edit in another
 * language changes only what was edited:
 * - a declaration is the same element when its identifier (`sourceKeys`) is unchanged, or, in a
 *   language without identifiers, when its type and name are; nothing is guessed from order or counts;
 * - of a known declaration only the fields that differ from the anchor are applied, so what the
 *   language writes lossily (links, typed properties, an identifier-style name) keeps its model value;
 * - elements and relationships the language cannot express are reported as not representable, so
 *   leaving them out of the text does not remove them.
 */
export function alignRoundTrip(ws: Workspace, viewId: Id, anchor: RoundTripAnchor, edited: ModelPatch) {
  const base = anchor.patch;
  const baseEls = base.elements ?? [];
  const editToBase = new Map<Id, Id>();
  const free = new Set(baseEls.map((b) => b.id));
  const keyOf = (p: ModelPatch, id: Id) => p.sourceKeys?.[id];
  for (const e of edited.elements ?? []) {
    const k = keyOf(edited, e.id);
    const b = k !== undefined ? baseEls.find((x) => free.has(x.id) && keyOf(base, x.id) === k) : baseEls.find((x) => free.has(x.id) && keyOf(base, x.id) === undefined && x.type === e.type && x.name === e.name);
    if (b) (editToBase.set(e.id, b.id), free.delete(b.id));
  }
  const baseById = new Map(baseEls.map((b) => [b.id, b]));
  const hints = new Map<Id, Id>();
  for (const [e, b] of editToBase) {
    const m = anchor.elements.get(b);
    if (m && ws.elements[m]) hints.set(e, m);
  }
  const toModel = (id: Id | undefined) => (id === undefined ? undefined : hints.get(id) ?? id);
  // A declaration the anchor could not tie to the model is how the language spelled something it
  // cannot express (a container written as a CML Module…). Left as it was, it stands for nothing new.
  const unchanged = <T extends { properties: Record<string, unknown> }>(a: T, b: T, fields: readonly string[]) =>
    fields.every((k) => !differs((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) && !differs(a.properties, b.properties);
  const echo = new Set<Id>();
  for (const e of edited.elements ?? []) {
    const bid = editToBase.get(e.id);
    const b = bid && baseById.get(bid);
    if (b && !anchor.elements.has(b.id) && unchanged(b, e, ELEMENT_FIELDS) && (e.parent ? editToBase.get(e.parent) : undefined) === b.parent) echo.add(e.id);
  }
  const elements = (edited.elements ?? []).filter((e) => !echo.has(e.id)).map((e) => {
    const m = hints.get(e.id);
    if (!m) return e;
    const b = baseById.get(editToBase.get(e.id)!)!;
    const out = applyChanged(ws.elements[m], b, e, ELEMENT_FIELDS);
    const [was, now] = [b.parent && (anchor.elements.get(b.parent) ?? b.parent), toModel(e.parent)];
    if (was !== now && !(e.parent && echo.has(e.parent))) {
      if (now) out.parent = now;
      else delete out.parent;
    }
    return { ...out, id: e.id };
  });

  // Relationships: the same one when its type and both ends are the same declarations.
  const baseRels = base.relationships ?? [];
  const freeRels = new Set(baseRels.map((r) => r.id));
  // Parallel relationships (two between the same pair, of the same type) pair up unchanged ones
  // first, then by label and technology, then by either, so editing one edits that one and leaves
  // its neighbour, with its technology and properties, where it was.
  const relPair = new Map<Id, (typeof baseRels)[number]>();
  for (const fits of RELATIONSHIP_TIERS)
    for (const r of edited.relationships ?? []) {
      if (relPair.has(r.id)) continue;
      const [s, t] = [editToBase.get(r.source), editToBase.get(r.target)];
      const br = s && t ? baseRels.find((x) => freeRels.has(x.id) && x.type === r.type && x.source === s && x.target === t && fits(x, r)) : undefined;
      if (br) (relPair.set(r.id, br), freeRels.delete(br.id));
    }
  const relEcho = new Set<Id>();
  const relationships = (edited.relationships ?? []).flatMap((r) => {
    const br = relPair.get(r.id);
    const mr = br && anchor.relationships.get(br.id);
    if (br && !mr && (echo.has(r.source) || echo.has(r.target) || unchanged(br, r, RELATIONSHIP_FIELDS))) return (relEcho.add(r.id), []);
    if (echo.has(r.source) || echo.has(r.target)) return (relEcho.add(r.id), []);
    if (!br || !mr || !ws.relationships[mr]) return [r];
    hints.set(r.id, mr);
    return [{ ...applyChanged(ws.relationships[mr], br, r, RELATIONSHIP_FIELDS), id: r.id, source: r.source, target: r.target }];
  });

  const view = ws.views[viewId];
  const views = (edited.views ?? []).map((v, i) => ({
    ...v,
    name: view && base.views?.[i] && base.views[i].name === v.name ? view.name : v.name,
    nodes: v.nodes.filter((n) => !echo.has(n.element)).map((n) => (n.parent && echo.has(n.parent) ? (({ parent: _p, ...rest }) => rest)(n) : n)),
    edges: v.edges.filter((e) => !relEcho.has(e.relationship)),
  }));
  // What leaving out of the text may remove from the view is what the anchor text listed in the view
  // itself, not every element it declares: a Structurizr dynamic view lists only its steps, so an
  // element no step uses is not in the text and must stay.
  const listed = base.views?.[0];
  const representable = listed
    ? {
        elements: new Set(listed.nodes.map((n) => anchor.elements.get(n.element)).filter((x): x is Id => !!x)),
        relationships: new Set(listed.edges.map((e) => anchor.relationships.get(e.relationship)).filter((x): x is Id => !!x)),
      }
    : { elements: new Set(anchor.elements.values()), relationships: new Set(anchor.relationships.values()) };
  return { patch: { ...edited, elements, relationships, views }, hints, representable };
}
