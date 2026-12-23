import { packOf, type Element, type Id, type ModelPatch, type Relationship, type TypeId, type View, type Workspace } from "./model";
import type { Registry } from "./registry";

/** Chain of ancestors by model containment, nearest first. */
export function ancestors(ws: Workspace, id: Id): Id[] {
  const out: Id[] = [];
  const seen = new Set([id]);
  for (let p = ws.elements[id]?.parent; p && ws.elements[p] && !seen.has(p); p = ws.elements[p].parent) {
    out.push(p);
    seen.add(p);
  }
  return out;
}

export function childrenOf(ws: Workspace, id: Id): Element[] {
  return Object.values(ws.elements).filter((e) => e.parent === id);
}

export function descendants(ws: Workspace, id: Id): Id[] {
  const byParent = new Map<Id, Id[]>();
  for (const e of Object.values(ws.elements)) if (e.parent) byParent.set(e.parent, [...(byParent.get(e.parent) ?? []), e.id]);
  const out: Id[] = [];
  const walk = (p: Id) => {
    for (const c of byParent.get(p) ?? []) {
      if (out.includes(c)) continue;
      out.push(c);
      walk(c);
    }
  };
  walk(id);
  return out;
}

/** Views that contain a placement of the element. */
export function viewsContaining(ws: Workspace, element: Id): View[] {
  return Object.values(ws.views).filter((v) => v.nodes.some((n) => n.element === element));
}

/**
 * How an element is presented in a notation: its own type if it belongs there, an explicit facet,
 * or the first candidate from the workspace mapping table. Undefined means "no mapping".
 */
export function presentationType(ws: Workspace, element: Element, notation: string, reg?: Registry): TypeId | undefined {
  if (packOf(element.type) === notation) return element.type;
  const facet = element.facets?.[notation]?.type;
  if (facet) return facet;
  for (const rule of ws.mappings) {
    const inRule = Object.values(rule.members).some((types) => types.includes(element.type));
    const candidates = rule.members[notation];
    if (inRule && candidates?.length) return candidates.find((c) => !reg || reg.elementType(c)) ?? candidates[0];
  }
  return undefined;
}

/** Types in other notations that the mapping table treats as the same concept as `type`. */
export function equivalentTypes(ws: Workspace, type: TypeId): TypeId[] {
  const out = new Set<TypeId>([type]);
  for (const rule of ws.mappings) {
    const all = Object.values(rule.members).flat();
    if (all.includes(type)) for (const t of all) out.add(t);
  }
  return [...out];
}

export interface ImpliedRelationship {
  id: string;
  source: Id;
  target: Id;
  /** The real relationships this one summarises. */
  via: Id[];
}

/**
 * Relationships between hidden descendants lifted to their nearest visible ancestors:
 * a link between two containers implies one between their parent systems.
 */
export function impliedRelationships(ws: Workspace, view: View, reg?: Registry, visibleOverride?: Set<Id>): ImpliedRelationship[] {
  const visible = visibleOverride ?? new Set(view.nodes.map((n) => n.element));
  const shown = new Set(view.edges.map((e) => e.relationship));
  const explicitPairs = new Set<string>();
  for (const id of shown) {
    const r = ws.relationships[id];
    if (r && visible.has(r.source) && visible.has(r.target)) explicitPairs.add(`${r.source}>${r.target}`);
  }
  const lift = (id: Id) => (visible.has(id) ? id : ancestors(ws, id).find((a) => visible.has(a)));
  const out = new Map<string, ImpliedRelationship>();
  for (const r of Object.values(ws.relationships)) {
    if (visible.has(r.source) && visible.has(r.target)) continue;
    if (reg?.relationshipType(r.type)?.rollup === false) continue;
    const s = lift(r.source);
    const t = lift(r.target);
    if (!s || !t || s === t) continue;
    if (ancestors(ws, s).includes(t) || ancestors(ws, t).includes(s)) continue;
    const key = `${s}>${t}`;
    if (explicitPairs.has(key)) continue;
    const cur = out.get(key);
    if (cur) cur.via.push(r.id);
    else out.set(key, { id: `implied:${key}`, source: s, target: t, via: [r.id] });
  }
  return [...out.values()];
}

export type Direction = "dependsOn" | "usedBy";

/** Which way a relationship means "depends on": [dependent, dependency], or undefined for none. */
export function dependencyEdge(r: Relationship, reg?: Registry): [Id, Id] | undefined {
  const dep = reg?.relationshipType(r.type)?.dependency ?? "forward";
  if (dep === "none") return undefined;
  return dep === "forward" ? [r.source, r.target] : [r.target, r.source];
}

/**
 * Transitive impact. "usedBy": everything that (directly or indirectly) depends on the element —
 * what breaks if it is retired. "dependsOn": everything the element needs.
 * A dependency on a child counts as a dependency on its parent, and retiring a parent retires its children.
 * A parent that is only affected through one of its children does not affect its other children.
 */
export function impact(ws: Workspace, start: Id, direction: Direction, reg?: Registry): Map<Id, { depth: number; via?: Id }> {
  const fwd = new Map<Id, { to: Id; rel: Id }[]>();
  for (const r of Object.values(ws.relationships)) {
    const e = dependencyEdge(r, reg);
    if (!e) continue;
    const [dependent, dependency] = e;
    const [from, to] = direction === "dependsOn" ? [dependent, dependency] : [dependency, dependent];
    fwd.set(from, [...(fwd.get(from) ?? []), { to, rel: r.id }]);
  }
  const result = new Map<Id, { depth: number; via?: Id }>();
  const kids = new Map<Id, Id[]>();
  for (const e of Object.values(ws.elements)) if (e.parent) kids.set(e.parent, [...(kids.get(e.parent) ?? []), e.id]);
  const seen = new Set<Id>();
  const opened = new Set<Id>();
  // One step at a time, so every element gets its shortest distance: containment costs no step.
  // `whole` is false for a parent reached through a child: the rest of what it contains is not affected.
  type Visit = { id: Id; via?: Id; whole: boolean };
  let level: Visit[] = [{ id: start, whole: true }];
  for (let depth = 0; level.length; depth++) {
    const next: Visit[] = [];
    for (let i = 0; i < level.length; i++) {
      const { id, via, whole } = level[i];
      if (!ws.elements[id]) continue;
      if (!seen.has(id)) {
        seen.add(id);
        if (id !== start) result.set(id, { depth, via });
        for (const { to, rel } of fwd.get(id) ?? []) {
          next.push({ id: to, via: rel, whole: true });
          if (direction === "usedBy") for (const a of ancestors(ws, to)) next.push({ id: a, via: rel, whole: false });
        }
      }
      // Containment: children go with the parent (retire), and a parent needs what its children need.
      if (whole && !opened.has(id)) {
        opened.add(id);
        for (const c of kids.get(id) ?? []) level.push({ id: c, whole: true });
      }
    }
    level = next;
  }
  return result;
}

export interface PatchDiff {
  added: { kind: "element" | "relationship" | "view" | "decision"; id: Id; label: string }[];
  changed: { kind: "element" | "relationship" | "view" | "decision"; id: Id; label: string; fields: { field: string; before: unknown; after: unknown }[] }[];
  removed: { kind: "element" | "relationship" | "view" | "decision"; id: Id; label: string }[];
}

const relLabel = (ws: Workspace, r: Relationship, extra: Record<Id, Element> = {}) =>
  `${(ws.elements[r.source] ?? extra[r.source])?.name ?? r.source} → ${(ws.elements[r.target] ?? extra[r.target])?.name ?? r.target}${r.label ? ` (${r.label})` : ""}`;

/** What applying a patch would change, for the review dialog. */
export function diffPatch(ws: Workspace, patch: ModelPatch): PatchDiff {
  const d: PatchDiff = { added: [], changed: [], removed: [] };
  const incoming = Object.fromEntries((patch.elements ?? []).map((e) => [e.id, e]));
  const fields = (a: object, b: object) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((k) => JSON.stringify((a as Record<string, unknown>)[k]) !== JSON.stringify((b as Record<string, unknown>)[k]))
      .map((k) => ({ field: k, before: (a as Record<string, unknown>)[k], after: (b as Record<string, unknown>)[k] }));
  for (const e of patch.elements ?? []) {
    const cur = ws.elements[e.id];
    if (!cur) d.added.push({ kind: "element", id: e.id, label: `${e.name} (${e.type})` });
    else {
      const f = fields(cur, e);
      if (f.length) d.changed.push({ kind: "element", id: e.id, label: cur.name, fields: f });
    }
  }
  for (const r of patch.relationships ?? []) {
    const cur = ws.relationships[r.id];
    if (!cur) d.added.push({ kind: "relationship", id: r.id, label: relLabel(ws, r, incoming) });
    else {
      const f = fields(cur, r);
      if (f.length) d.changed.push({ kind: "relationship", id: r.id, label: relLabel(ws, cur), fields: f });
    }
  }
  for (const v of patch.views ?? []) {
    const cur = ws.views[v.id];
    if (!cur) d.added.push({ kind: "view", id: v.id, label: `${v.name} (${v.notation})` });
    else {
      const f = fields(cur, v);
      if (f.length) d.changed.push({ kind: "view", id: v.id, label: cur.name, fields: f });
    }
  }
  for (const a of patch.adrs ?? []) {
    const cur = ws.adrs[a.id];
    if (!cur) d.added.push({ kind: "decision", id: a.id, label: `${a.id} ${a.title}` });
    else if (JSON.stringify(cur) !== JSON.stringify(a)) d.changed.push({ kind: "decision", id: a.id, label: `${a.id} ${a.title}`, fields: fields(cur, a) });
  }
  for (const id of patch.removeElements ?? []) if (ws.elements[id]) d.removed.push({ kind: "element", id, label: ws.elements[id].name });
  for (const id of patch.removeRelationships ?? [])
    if (ws.relationships[id]) d.removed.push({ kind: "relationship", id, label: relLabel(ws, ws.relationships[id]) });
  for (const id of patch.removeViews ?? []) if (ws.views[id]) d.removed.push({ kind: "view", id, label: ws.views[id].name });
  for (const id of patch.removeAdrs ?? []) if (ws.adrs[id]) d.removed.push({ kind: "decision", id, label: `${id} ${ws.adrs[id].title}` });
  return d;
}

/**
 * One changed field of a review diff, in words a person can check: a view's nodes, edges and
 * annotations are summarised by what was added, removed or moved instead of shown as raw JSON.
 */
export function describeFieldChange(ws: Workspace, patch: ModelPatch, field: string, before: unknown, after: unknown): string {
  const incoming = Object.fromEntries((patch.elements ?? []).map((e) => [e.id, e]));
  const incomingRels = Object.fromEntries((patch.relationships ?? []).map((r) => [r.id, r]));
  const elName = (id: Id) => (ws.elements[id] ?? incoming[id])?.name || id;
  const relName = (id: Id) => {
    const r = ws.relationships[id] ?? incomingRels[id];
    return r ? relLabel(ws, r, incoming) : id;
  };
  const list = (xs: string[]) => (xs.length > 4 ? `${xs.slice(0, 4).join(", ")} and ${xs.length - 4} more` : xs.join(", "));
  const keyed = (key: string, name: (id: Id) => string, noun: string) => {
    const a = new Map(((before as Record<string, unknown>[] | undefined) ?? []).map((x) => [String(x[key]), x]));
    const b = new Map(((after as Record<string, unknown>[] | undefined) ?? []).map((x) => [String(x[key]), x]));
    const added = [...b.keys()].filter((k) => !a.has(k)).map(name);
    const removed = [...a.keys()].filter((k) => !b.has(k)).map(name);
    const changed = [...b.keys()].filter((k) => a.has(k) && JSON.stringify(a.get(k)) !== JSON.stringify(b.get(k)));
    const moved = noun === "node" ? changed.filter((k) => { const x = a.get(k)!, y = b.get(k)!; return x.x !== y.x || x.y !== y.y || x.w !== y.w || x.h !== y.h; }).length : 0;
    const parts = [
      added.length ? `added ${list(added)}` : "",
      removed.length ? `removed ${list(removed)}` : "",
      moved ? `${moved} ${noun}(s) moved or resized` : "",
      changed.length - moved ? `${changed.length - moved} ${noun}(s) restyled` : "",
    ].filter(Boolean);
    return `${a.size} → ${b.size} ${noun}(s)${parts.length ? `: ${parts.join("; ")}` : ""}`;
  };
  if (field === "nodes") return keyed("element", elName, "node");
  if (field === "edges") return keyed("relationship", relName, "edge");
  if (field === "annotations") return keyed("id", (id) => id, "annotation");
  return describeValueChange(before, after);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isScalarList = (v: unknown): v is unknown[] => Array.isArray(v) && v.every((x) => x === null || typeof x !== "object");

/**
 * A changed value in words: objects (properties, style, multiplicity…) name only the keys that
 * changed, and lists of plain values name only the items added or removed, so a one-line edit
 * deep in a discovered element is not hidden inside a cut-off JSON blob.
 */
function describeValueChange(before: unknown, after: unknown): string {
  const cut = (s: string) => (s.length > 160 ? s.slice(0, 157) + "…" : s);
  const show = (v: unknown) => cut(v === undefined ? "∅" : typeof v === "string" ? v : JSON.stringify(v));
  if ((isPlainObject(before) || before === undefined) && (isPlainObject(after) || after === undefined) && (before || after)) {
    const a = before ?? {}, b = after ?? {};
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    if (keys.length) return keys.map((k) => `${k}: ${describeValueChange(a[k], b[k])}`).join("; ");
  }
  if ((isScalarList(before) || before === undefined) && (isScalarList(after) || after === undefined) && (before || after)) {
    const a = (before ?? []).map(String), b = (after ?? []).map(String);
    const quote = (x: string) => `"${cut(x)}"`;
    const removed = a.filter((x) => !b.includes(x)), added = b.filter((x) => !a.includes(x));
    if (removed.length + added.length) {
      const items = (xs: string[]) => (xs.length > 4 ? `${xs.slice(0, 4).map(quote).join(", ")} and ${xs.length - 4} more` : xs.map(quote).join(", "));
      return [removed.length ? `removed ${items(removed)}` : "", added.length ? `added ${items(added)}` : ""].filter(Boolean).join("; ");
    }
    return "reordered";
  }
  return `${show(before)} → ${show(after)}`;
}

/**
 * What an earlier run of the same connector found that this run no longer reports (#87): elements it
 * discovered under a parent this run reports again (a service removed from a Compose file), and
 * relationships it discovered between two elements this run reports again (a removed depends_on).
 * Hand-drawn relationships are left alone, and so are relationships found before connectors marked
 * theirs (0.8.1 and earlier), since they cannot be told apart. Give it the reconciled patch; the result goes in the patch's
 * remove lists, so the review shows each removal before anything changes.
 */
export function staleDiscovered(ws: Workspace, patch: ModelPatch): { removeElements: Id[]; removeRelationships: Id[] } {
  const sources = new Set((patch.elements ?? []).map((e) => e.properties.discoveredBy).filter((x): x is string => typeof x === "string"));
  const reported = new Set((patch.elements ?? []).map((e) => e.id));
  const reportedRels = new Set((patch.relationships ?? []).map((r) => r.id));
  const by = (e: Element | undefined) => (e && typeof e.properties.discoveredBy === "string" && sources.has(e.properties.discoveredBy) ? e.properties.discoveredBy : undefined);
  const removeElements = Object.values(ws.elements)
    .filter((e) => !reported.has(e.id) && by(e) && e.parent && reported.has(e.parent) && by(ws.elements[e.parent]) === by(e))
    .map((e) => e.id);
  const gone = new Set(removeElements);
  const removeRelationships = Object.values(ws.relationships)
    .filter((r) => {
      if (reportedRels.has(r.id) || !reported.has(r.source) || !reported.has(r.target)) return false;
      const s = by(ws.elements[r.source]);
      if (!s || by(ws.elements[r.target]) !== s) return false;
      return r.properties.discoveredBy === s;
    })
    .map((r) => r.id)
    .filter((id) => !gone.has(ws.relationships[id].source) && !gone.has(ws.relationships[id].target));
  return { removeElements, removeRelationships };
}

/**
 * What a workspace export left out (#56), found by reading the exported file back with its importer:
 * the model's elements, relationships and views that have no counterpart in `readBack`, matched by
 * name (relationships by both ends' names and label). Placements of exported elements in a view that
 * was not exported count with that view, not as omitted elements.
 */
export function exportOmissions(ws: Workspace, readBack: ModelPatch): { elements: string[]; relationships: string[]; views: string[] } {
  const take = (pool: Map<string, number>, key: string) => {
    const n = pool.get(key) ?? 0;
    if (n > 0) pool.set(key, n - 1);
    return n > 0;
  };
  const count = (keys: string[]) => keys.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<string, number>());
  const back = readBack.elements ?? [];
  const nameOf = new Map(back.map((e) => [e.id, e.name]));
  const els = count(back.map((e) => e.name));
  const rels = count((readBack.relationships ?? []).map((r) => `${nameOf.get(r.source)}→${nameOf.get(r.target)}`));
  const views = count((readBack.views ?? []).map((v) => v.name));
  const n = (id: Id) => ws.elements[id]?.name ?? id;
  return {
    elements: Object.values(ws.elements).filter((e) => !take(els, e.name)).map((e) => e.name),
    relationships: Object.values(ws.relationships)
      .filter((r) => !take(rels, `${n(r.source)}→${n(r.target)}`))
      .map((r) => `${n(r.source)} → ${n(r.target)}${r.label ? ` (${r.label})` : ""}`),
    views: Object.values(ws.views).filter((v) => !take(views, v.name)).map((v) => v.name),
  };
}

/** The reconciled patch with `staleDiscovered`'s removals added, and taken out of the patch's views too. */
export function withStaleRemoved(ws: Workspace, patch: ModelPatch): ModelPatch {
  const stale = staleDiscovered(ws, patch);
  if (!stale.removeElements.length && !stale.removeRelationships.length) return patch;
  const gone = new Set(stale.removeElements);
  const goneRels = new Set([...stale.removeRelationships, ...Object.values(ws.relationships).filter((r) => gone.has(r.source) || gone.has(r.target)).map((r) => r.id)]);
  return {
    ...patch,
    removeElements: [...(patch.removeElements ?? []), ...stale.removeElements],
    removeRelationships: [...(patch.removeRelationships ?? []), ...stale.removeRelationships],
    views: (patch.views ?? []).map((v) => ({ ...v, nodes: v.nodes.filter((n) => !gone.has(n.element)), edges: v.edges.filter((e) => !goneRels.has(e.relationship)) })),
  };
}

/**
 * Re-key a freshly discovered patch onto existing model ids so re-running a connector updates
 * instead of duplicating. Elements match on `properties.externalId`, else on type + name;
 * relationships on type + source + target. User-edited fields the patch leaves empty are kept.
 */
export function reconcilePatch(ws: Workspace, patch: ModelPatch, hints?: ReadonlyMap<Id, Id>): ModelPatch {
  const byExternal = new Map<string, Element>();
  const byName = new Map<string, Element>();
  for (const e of Object.values(ws.elements)) {
    if (typeof e.properties.externalId === "string") byExternal.set(e.properties.externalId, e);
    byName.set(`${e.type}|${e.name}`, e);
  }
  const remap = new Map<Id, Id>();
  const claimed = new Set<Id>();
  for (const e of patch.elements ?? []) {
    const hinted = hints?.get(e.id);
    if (hinted && ws.elements[hinted]) claimed.add(hinted);
  }
  const elements = (patch.elements ?? []).map((e) => {
    // A hint (from a text editor that knows which declaration was edited) names the element, and the
    // patch element is then complete: it replaces the model's as it is, with no merging.
    const hinted = hints?.get(e.id);
    if (hinted && ws.elements[hinted]) {
      remap.set(e.id, hinted);
      return { ...e, id: hinted };
    }
    let match = (typeof e.properties.externalId === "string" && byExternal.get(e.properties.externalId)) || byName.get(`${e.type}|${e.name}`);
    // From a text editor (hints given), a declaration the editor could not tie to an element is new
    // unless the same-named element sits under the same parent and no other declaration has it: a
    // new "API" in Alpha is not Beta's "API".
    if (match && hints) {
      const parent = e.parent && (hints.get(e.parent) ?? remap.get(e.parent) ?? e.parent);
      if (claimed.has(match.id) || (match.parent ?? undefined) !== (parent || undefined)) match = undefined;
    }
    if (!match) return { ...e };
    if (hints) claimed.add(match.id);
    remap.set(e.id, match.id);
    return {
      ...match,
      ...e,
      id: match.id,
      description: e.description ?? match.description,
      owner: e.owner ?? match.owner,
      tags: [...new Set([...match.tags, ...e.tags])],
      properties: { ...match.properties, ...e.properties },
      links: e.links.length ? e.links : match.links,
      lifecycle: e.lifecycle ?? match.lifecycle,
      facets: e.facets ?? match.facets,
    };
  });
  const m = (id: Id) => remap.get(id) ?? id;
  for (const e of elements) if (e.parent) e.parent = m(e.parent);
  // Several relationships can join the same pair with the same type (Orders and Returns): each one
  // in the patch takes its own, the one with the same label first, and none is taken twice.
  const existing = new Map<string, Relationship[]>();
  for (const r of Object.values(ws.relationships)) {
    const k = `${r.type}|${r.source}|${r.target}`;
    existing.set(k, [...(existing.get(k) ?? []), r]);
  }
  const taken = new Set<Id>();
  for (const r of patch.relationships ?? []) {
    const hinted = hints?.get(r.id);
    if (hinted && ws.relationships[hinted]) taken.add(hinted);
  }
  const ends = (patch.relationships ?? []).map((r) => ({ ...r, source: m(r.source), target: m(r.target) }));
  const matches = new Map<number, Relationship>();
  const sameAs: ((x: Relationship, r: Relationship) => boolean)[] = [
    (x, r) => (x.label ?? "") === (r.label ?? "") && (x.technology ?? "") === (r.technology ?? ""),
    (x, r) => (x.label ?? "") === (r.label ?? ""),
    () => true,
  ];
  // From a text editor (hints given) a relationship it could not tie to the model is new unless one
  // says exactly the same: it never takes over a different relationship shown on another view.
  for (const fits of hints ? sameAs.slice(0, 1) : sameAs)
    ends.forEach((next, i) => {
      if (matches.has(i) || (hints?.get(next.id) && ws.relationships[hints.get(next.id)!])) return;
      const found = (existing.get(`${next.type}|${next.source}|${next.target}`) ?? []).find((x) => !taken.has(x.id) && fits(x, next));
      if (found) (matches.set(i, found), taken.add(found.id));
    });
  const relationships = (patch.relationships ?? []).map((r, i) => {
    const next = { ...r, source: m(r.source), target: m(r.target) };
    // Hinted like an element: complete as it is, so a label cleared in the text stays cleared.
    const hinted = hints?.get(r.id);
    if (hinted && ws.relationships[hinted]) return { ...next, id: hinted };
    const match = matches.get(i);
    // A connector that finds what a person already drew (a depends_on matching a hand-drawn Web → Api)
    // leaves it as drawn: its label stays, and it is not marked as found, so a later run that no longer
    // finds the dependency does not offer to remove it (#87).
    if (match && typeof next.properties.discoveredBy === "string" && match.properties.discoveredBy === undefined) return match;
    // From a text editor, a declaration that says exactly what an existing relationship says is that
    // relationship, as it is: the text cannot carry its properties, so they are not cleared.
    if (match && hints) return match;
    return match
      ? { ...match, ...next, id: match.id, label: next.label ?? match.label, technology: next.technology ?? match.technology, properties: { ...match.properties, ...next.properties } }
      : next;
  });
  const relMap = new Map((patch.relationships ?? []).map((r, i) => [r.id, relationships[i].id]));
  const layout = new Set(patch.layout ?? []);
  const views = (patch.views ?? []).map((v) => {
    const fresh = {
      ...v,
      subject: v.subject && m(v.subject),
      nodes: v.nodes.map((n) => ({ ...n, element: m(n.element), ...(n.parent ? { parent: m(n.parent) } : {}) })),
      edges: v.edges.map((e) => ({ ...e, relationship: relMap.get(e.relationship) ?? e.relationship })),
    };
    // A view with the same name and viewpoint is the one an earlier run created: keep its layout, add what is new.
    const cur = Object.values(ws.views).find((x) => x.notation === v.notation && x.viewpoint === v.viewpoint && x.name === v.name);
    if (!cur) return fresh;
    layout.delete(v.id);
    const known = new Set(cur.nodes.map((n) => n.element));
    const added = fresh.nodes.filter((n) => !known.has(n.element));
    if (added.length) layout.add(cur.id);
    const edges = new Set(cur.edges.map((e) => e.relationship));
    return { ...cur, nodes: [...cur.nodes, ...added], edges: [...cur.edges, ...fresh.edges.filter((e) => !edges.has(e.relationship))] };
  });
  return { ...patch, elements, relationships, views, ...(patch.layout ? { layout: [...layout] } : {}) };
}

/** Free-text + field search over elements. Supports `type:`, `tag:`, `owner:`, `phase:` and `no:owner|description`. */
export function searchElements(ws: Workspace, query: string): Element[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return Object.values(ws.elements).filter((e) =>
    terms.every((t) => {
      const [k, v] = t.includes(":") ? [t.slice(0, t.indexOf(":")), t.slice(t.indexOf(":") + 1)] : ["", t];
      switch (k) {
        case "type":
          return e.type.toLowerCase().includes(v);
        case "tag":
          return e.tags.some((x) => x.toLowerCase().includes(v));
        case "owner":
          return (e.owner ?? "").toLowerCase().includes(v);
        case "phase":
          return (e.lifecycle?.phase ?? "").toLowerCase() === v;
        case "no":
          return v === "owner" ? !e.owner : v === "description" ? !e.description : true;
        default:
          return `${e.name} ${e.description ?? ""} ${e.type} ${e.tags.join(" ")}`.toLowerCase().includes(t);
      }
    }),
  );
}

/** What changed between two versions of a workspace (for pull-request summaries and the visual diff). */
export function diffWorkspaces(base: Workspace, head: Workspace): PatchDiff {
  const changed = <T extends { id: Id }>(a: Record<Id, T>, b: Record<Id, T>) => Object.values(b).filter((x) => JSON.stringify(a[x.id]) !== JSON.stringify(x));
  const gone = (a: Record<Id, unknown>, b: Record<Id, unknown>) => Object.keys(a).filter((id) => !b[id]);
  return diffPatch(base, {
    elements: changed(base.elements, head.elements),
    relationships: changed(base.relationships, head.relationships),
    views: changed(base.views, head.views),
    adrs: changed(base.adrs, head.adrs),
    removeElements: gone(base.elements, head.elements),
    removeRelationships: gone(base.relationships, head.relationships),
    removeViews: gone(base.views, head.views),
    removeAdrs: gone(base.adrs, head.adrs),
  });
}
