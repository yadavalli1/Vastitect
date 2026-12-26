import {
  ancestors,
  childrenOf,
  makeElement,
  makeRelationship,
  makeView,
  newId,
  presentationType,
  viewsContaining,
  type Annotation,
  type Command,
  type Element,
  type Id,
  type Relationship,
  type TypeId,
  type View,
  type ViewNode,
  type LayoutDirection,
} from "@vastitecture/core";
import { DARK, LIGHT, absoluteRects, clearOffset, findFreeSpot, hiddenNodes, viewToSvg, type FramedRect } from "@vastitecture/render";
import { createElkEngines } from "@vastitecture/layout";
import ELK from "elkjs/lib/elk-api.js";
import ElkWorker from "elkjs/lib/elk-worker.min.js?worker";
import { app, currentWorkspaceSession, dispatch, model, openViewTab, registry, select, set, toast } from "./state";
import { saveFile } from "./platform";
import { recordDiagnostic } from "./diagnostics";
import { t } from "./i18n";

/** ELK runs in a Web Worker so layout never blocks the canvas. */
export function registerLayouts() {
  const elk = new ELK({ workerFactory: () => new ElkWorker() });
  for (const e of createElkEngines(elk)) registry.registerLayout(e);
}

export const sizeOf = (type: TypeId): [number, number] => registry.elementType(type)?.size ?? [150, 80];

const uniqueName = (base: string, extraUsed = new Set<string>()) => {
  const names = new Set([...Object.values(model.state.elements).map((e) => e.name), ...extraUsed]);
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
};

/** Commands that show an element's existing relationships to nodes already in the view. */
function edgesFor(view: View, element: Id, alsoPresent: Id[] = []): Command[] {
  const present = new Set([...view.nodes.map((n) => n.element), ...alsoPresent, element]);
  const shown = new Set(view.edges.map((e) => e.relationship));
  return Object.values(model.state.relationships)
    .filter((r) => (r.source === element || r.target === element) && present.has(r.source) && present.has(r.target) && !shown.has(r.id))
    // Only the view's own notation is shown automatically; other relationships can be switched on per element.
    .filter((r) => r.type.startsWith(view.notation + ":"))
    .map((r) => ({ type: "putEdge" as const, view: view.id, edge: { relationship: r.id } }));
}

/**
 * Where a node added by clicking (not dropping) goes: a free spot in the part of the view on screen,
 * so the new node is visible and covers nothing already drawn.
 */
export function visibleFreeSpot(viewId: Id, w: number, h: number): { x: number; y: number } {
  const view = model.state.views[viewId];
  const vp = app.getState().viewports[viewId] ?? { x: 0, y: 0, zoom: 1 };
  const box = typeof document !== "undefined" ? document.querySelector<HTMLElement>('[data-testid="canvas"]') : null;
  const zoom = vp.zoom || 1;
  const visible = { x: -vp.x / zoom, y: -vp.y / zoom, w: (box?.clientWidth || 900) / zoom, h: (box?.clientHeight || 600) / zoom };
  const byEl = new Map(view?.nodes.map((n) => [n.element, n]));
  const origin = (n: { parent?: Id } | undefined, depth = 0): { x: number; y: number } => {
    const p = n?.parent ? byEl.get(n.parent) : undefined;
    if (!p || depth > 50) return { x: 0, y: 0 };
    const o = origin(p, depth + 1);
    return { x: o.x + p.x, y: o.y + p.y };
  };
  const taken = [
    ...(view?.nodes ?? []).map((n) => ({ ...n, ...((o) => ({ x: o.x + n.x, y: o.y + n.y }))(origin(n)) })),
    ...(view?.annotations ?? []).filter((a) => a.kind !== "group"),
  ].map(({ x, y, w, h }) => ({ x, y, w, h }));
  return findFreeSpot(taken, visible, w, h);
}

export function createElementInView(viewId: Id, type: TypeId, pos: { x: number; y: number }, name?: string, parentNode?: Id): Id {
  const view = model.state.views[viewId];
  const def = registry.elementType(type);
  const [w, h] = sizeOf(type);
  const el = makeElement(type, uniqueName(name ?? def?.name ?? "Element"), parentNode ? { parent: parentNode } : {});
  dispatch(
    [
      { type: "addElement", element: el },
      { type: "putNode", view: view.id, node: { element: el.id, x: pos.x, y: pos.y, w, h, ...(parentNode ? { parent: parentNode } : {}) } },
    ],
    t("Add {type}", { type: def?.name ?? type }),
  );
  select([el.id]);
  return el.id;
}

/** Place an existing model element into a view. Returns false when the notation has no mapping for it. */
export function placeElement(viewId: Id, elementId: Id, pos: { x: number; y: number }): boolean {
  const ws = model.state;
  const view = ws.views[viewId];
  const el = ws.elements[elementId];
  if (!view || !el) return false;
  if (view.nodes.some((n) => n.element === elementId)) {
    select([elementId]);
    toast(t("{name} is already in this view", { name: el.name }));
    return true;
  }
  const type = presentationType(ws, el, view.notation, registry);
  if (!type) return false;
  const [w, h] = sizeOf(type);
  dispatch([{ type: "putNode", view: viewId, node: { element: elementId, x: pos.x, y: pos.y, w, h } }, ...edgesFor(view, elementId)], t("Add to view"));
  select([elementId]);
  return true;
}

export function connect(viewId: Id, source: Id, target: Id, type: TypeId): Id {
  const rel = makeRelationship(type, source, target);
  dispatch(
    [
      { type: "addRelationship", relationship: rel },
      { type: "putEdge", view: viewId, edge: { relationship: rel.id } },
    ],
    t("Connect"),
  );
  select([], [rel.id]);
  return rel.id;
}

/** Tab: create an element of the same type connected to the selected one, ready to rename. */
export function createConnected(viewId: Id, from: Id) {
  const ws = model.state;
  const view = ws.views[viewId];
  const node = view.nodes.find((n) => n.element === from);
  const src = ws.elements[from];
  if (!node || !src) return;
  const type = presentationType(ws, src, view.notation, registry) ?? src.type;
  const [w, h] = sizeOf(type);
  const siblings = view.nodes.filter((n) => n.parent === node.parent);
  let y = node.y;
  const x = node.x + node.w + 80;
  while (siblings.some((n) => Math.abs(n.x - x) < w && Math.abs(n.y - y) < h + 10)) y += h + 30;
  const el = makeElement(type, uniqueName(registry.elementType(type)?.name ?? "Element"), src.parent ? { parent: src.parent } : {});
  const relType = registry.validRelationships(view.notation, type, type, view.viewpoint).types[0];
  const cmds: Command[] = [
    { type: "addElement", element: el },
    { type: "putNode", view: viewId, node: { element: el.id, x, y, w, h, ...(node.parent ? { parent: node.parent } : {}) } },
  ];
  if (relType) {
    const rel = makeRelationship(relType, from, el.id);
    cmds.push({ type: "addRelationship", relationship: rel }, { type: "putEdge", view: viewId, edge: { relationship: rel.id } });
  }
  dispatch(cmds, t("Add connected element"));
  select([el.id]);
  set({ renaming: el.id });
}

/**
 * Delete: removes from the model when the element lives only in this view, otherwise just from this view.
 * `fromModel` forces deletion everywhere.
 */
export function deleteSelection(fromModel = false) {
  const { selection, activeView } = app.getState();
  const cmds: Command[] = [];
  for (const id of selection.relationships) {
    if (id.startsWith("implied:")) continue;
    cmds.push({ type: "removeRelationship", id });
  }
  // Delete takes elements off this view and keeps them in the model (the Model list still has them);
  // only Shift+Delete removes them from the model, with their relationships (#66). A selected
  // relationship is deleted, as the canvas menu's "Delete relationship" says.
  for (const id of selection.elements) cmds.push(fromModel || !activeView ? { type: "removeElement", id } : { type: "removeNode", view: activeView, element: id });
  if (!cmds.length) return;
  dispatch(cmds, t("Delete"));
  select();
  if (!fromModel && activeView && selection.elements.length) toast(t("Removed from this view. Still in the model (Shift+Delete removes from the model)."));
}

let annotationSelection: () => Id[] = () => [];
/** The canvas keeps which annotations are selected; it tells the commands here through this. */
export const provideAnnotationSelection = (fn: () => Id[]) => {
  annotationSelection = fn;
  return () => void (annotationSelection === fn && (annotationSelection = () => []));
};
export const selectedAnnotations = () => annotationSelection();

interface ClipboardData {
  sourceView: Id;
  elements: Element[];
  nodes: ViewNode[];
  /** Where each node is on the canvas: a nested node's own position counts from its container. */
  places: Map<Id, { x: number; y: number }>;
  relationships: Relationship[];
  annotations: Annotation[];
}

let clipboard: ClipboardData | undefined;
export const hasClipboard = () => !!clipboard && (clipboard.elements.length > 0 || clipboard.annotations.length > 0);

/** Copy selected elements (plus internal relationships) and annotations into the session clipboard. */
export function copySelection(selectedAnnotationIds: Id[] = []): number {
  const { activeView, selection } = app.getState();
  const ws = model.state;
  const view = activeView ? ws.views[activeView] : undefined;
  if (!view) return 0;
  const selectedIds = new Set(selection.elements);
  const elements = selection.elements.map((id) => ws.elements[id]).filter(Boolean).map((e) => structuredClone(e));
  const nodes = view.nodes.filter((n) => selectedIds.has(n.element)).map((n) => structuredClone(n));
  const shown = new Set(view.edges.map((e) => e.relationship));
  const relationships = Object.values(ws.relationships)
    .filter((r) => selectedIds.has(r.source) && selectedIds.has(r.target) && (shown.has(r.id) || selection.relationships.includes(r.id)))
    .map((r) => structuredClone(r));
  const annSet = new Set(selectedAnnotationIds);
  const annotations = view.annotations.filter((a) => annSet.has(a.id)).map((a) => structuredClone(a));
  const total = elements.length + annotations.length;
  if (!total) return 0;
  clipboard = { sourceView: view.id, elements, nodes, places: absoluteRects(view), relationships, annotations };
  toast(t("Copied {count} item(s)", { count: total }));
  return total;
}

export function cutSelection(selectedAnnotationIds: Id[] = []) {
  const count = copySelection(selectedAnnotationIds);
  if (!count) return;
  const { activeView, selection } = app.getState();
  const ws = model.state;
  const cmds: Command[] = [];
  let kept = 0;
  if (activeView) {
    for (const id of selectedAnnotationIds) {
      cmds.push({ type: "removeAnnotation", view: activeView, id });
    }
  }
  for (const id of selection.relationships) {
    if (!id.startsWith("implied:")) cmds.push({ type: "removeRelationship", id });
  }
  for (const id of selection.elements) {
    const elsewhere = viewsContaining(ws, id).filter((v) => v.id !== activeView).length;
    if (!elsewhere || !activeView) cmds.push({ type: "removeElement", id });
    else {
      cmds.push({ type: "removeNode", view: activeView, element: id });
      kept++;
    }
  }
  if (!cmds.length) return;
  dispatch(cmds, t("Cut"));
  select();
  if (kept) toast(t("Removed from this view. Still used in other views (Shift+Delete removes from the model)."));
}

function cloneItemsIntoView(view: View, data: ClipboardData, label: string) {
  const cmds: Command[] = [];
  const usedNames = new Set<string>();
  const idMap = new Map<Id, Id>();
  const newEls: Id[] = [];
  for (const orig of data.elements) {
    const id = newId();
    idMap.set(orig.id, id);
  }
  for (const orig of data.elements) {
    const id = idMap.get(orig.id)!;
    const name = uniqueName(orig.name, usedNames);
    usedNames.add(name);
    // The container may be missing here: deleted since, or in the workspace this was copied from.
    const parent = orig.parent && (idMap.get(orig.parent) ?? (model.state.elements[orig.parent] ? orig.parent : undefined));
    const clone: Element = { ...structuredClone(orig), id, name, ...(parent ? { parent } : {}) };
    if (!parent) delete clone.parent;
    cmds.push({ type: "addElement", element: clone });
    newEls.push(id);
  }
  const presentNodes = new Set(view.nodes.map((n) => n.element));
  // Copies land clear of what is already there, so both the original and the copy can be read (#44).
  const frameOf = (n: { parent?: Id }) => (n.parent && presentNodes.has(n.parent) ? n.parent : undefined);
  // Out of its container, a node goes where it was seen, not to its position inside that container.
  const placeOf = (n: ViewNode) => (n.parent && !idMap.has(n.parent) && !frameOf(n) ? data.places.get(n.element) ?? n : n);
  const moving: FramedRect[] = [
    ...data.nodes.filter((n) => idMap.has(n.element) && !(n.parent && idMap.has(n.parent))).map((n) => ({ x: placeOf(n).x, y: placeOf(n).y, w: n.w, h: n.h, frame: frameOf(n) })),
    ...data.annotations.map((a) => ({ x: a.x, y: a.y, w: a.w, h: a.h })),
  ];
  const obstacles: FramedRect[] = [...view.nodes.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h, frame: n.parent })), ...view.annotations.map((a) => ({ x: a.x, y: a.y, w: a.w, h: a.h }))];
  const offset = clearOffset(moving, obstacles, 30, data.sourceView !== view.id);
  for (const n of data.nodes) {
    const element = idMap.get(n.element);
    if (!element) continue;
    const mappedParent = n.parent && idMap.get(n.parent);
    const parent = mappedParent ? mappedParent : n.parent && presentNodes.has(n.parent) ? n.parent : undefined;
    const shift = parent && mappedParent ? { x: 0, y: 0 } : offset;
    cmds.push({
      type: "putNode",
      view: view.id,
      node: { ...structuredClone(n), element, x: Math.round(placeOf(n).x + shift.x), y: Math.round(placeOf(n).y + shift.y), ...(parent ? { parent } : { parent: undefined }) },
    });
  }
  for (const r of data.relationships) {
    const source = idMap.get(r.source);
    const target = idMap.get(r.target);
    if (!source || !target) continue;
    const rel: Relationship = { ...structuredClone(r), id: newId(), source, target };
    cmds.push({ type: "addRelationship", relationship: rel }, { type: "putEdge", view: view.id, edge: { relationship: rel.id } });
  }
  for (const a of data.annotations) {
    cmds.push({
      type: "putAnnotation",
      view: view.id,
      annotation: { ...structuredClone(a), id: newId(), x: Math.round(a.x + offset.x), y: Math.round(a.y + offset.y) },
    });
  }
  if (!cmds.length) return;
  dispatch(cmds, label);
  if (newEls.length) select(newEls);
}

/** Duplicate the current selection beside itself, clear of other nodes, as a single undo step. */
export function duplicateSelection(selectedAnnotationIds: Id[] = []) {
  const { activeView, selection } = app.getState();
  const ws = model.state;
  const view = activeView ? ws.views[activeView] : undefined;
  if (!view) return;
  const selectedIds = new Set(selection.elements);
  const elements = selection.elements.map((id) => ws.elements[id]).filter(Boolean);
  const nodes = view.nodes.filter((n) => selectedIds.has(n.element));
  const shown = new Set(view.edges.map((e) => e.relationship));
  const relationships = Object.values(ws.relationships).filter((r) => selectedIds.has(r.source) && selectedIds.has(r.target) && shown.has(r.id));
  const annSet = new Set(selectedAnnotationIds);
  const annotations = view.annotations.filter((a) => annSet.has(a.id));
  if (!elements.length && !annotations.length) return;
  cloneItemsIntoView(view, { sourceView: view.id, elements, nodes, places: absoluteRects(view), relationships, annotations }, t("Duplicate"));
}

/** Paste into the active view: places references in a different view when compatible, or clones elements. */
export function pasteSelection(asNew = false) {
  if (!clipboard) return;
  const { activeView } = app.getState();
  const ws = model.state;
  const view = activeView ? ws.views[activeView] : undefined;
  if (!view) return;

  if (!asNew && clipboard.sourceView !== view.id && clipboard.elements.length) {
    const present = new Set(view.nodes.map((n) => n.element));
    const placeable = clipboard.elements.filter((orig) => {
      const el = ws.elements[orig.id];
      return el && !present.has(el.id) && !!presentationType(ws, el, view.notation, registry);
    });
    if (placeable.length === clipboard.elements.length) {
      const cmds: Command[] = [];
      const placedIds: Id[] = [];
      const pasted = new Set(clipboard.nodes.map((n) => n.element));
      for (const n of clipboard.nodes) {
        const el = ws.elements[n.element];
        if (!el) continue;
        const pType = presentationType(ws, el, view.notation, registry)!;
        // A container pasted with what is in it keeps its contents and its size, and a node pasted without
        // its container goes where it was seen.
        const parent = n.parent && pasted.has(n.parent) ? n.parent : undefined;
        const at = parent ? n : clipboard.places.get(n.element) ?? n;
        const holds = clipboard.nodes.some((k) => k.parent === n.element);
        const [w, h] = holds || pType === presentationType(ws, el, ws.views[clipboard.sourceView]?.notation ?? view.notation, registry) ? [n.w, n.h] : sizeOf(pType);
        cmds.push({ type: "putNode", view: view.id, node: { element: el.id, x: Math.round(at.x), y: Math.round(at.y), w, h, ...(parent ? { parent } : {}), ...(holds && n.collapsed ? { collapsed: true } : {}) } });
        placedIds.push(el.id);
      }
      const seen = new Set<string>();
      for (const id of placedIds) {
        for (const c of edgesFor(view, id, placedIds)) {
          if (c.type === "putEdge" && !seen.has(c.edge.relationship)) {
            seen.add(c.edge.relationship);
            cmds.push(c);
          }
        }
      }
      for (const a of clipboard.annotations) {
        cmds.push({ type: "putAnnotation", view: view.id, annotation: { ...structuredClone(a), id: newId() } });
      }
      if (cmds.length) {
        dispatch(cmds, t("Paste"));
        select(placedIds);
      }
      return;
    }
  }
  cloneItemsIntoView(view, clipboard, t("Paste"));
}

export function createView(notation: string, viewpoint: string | undefined, name: string, extra: Partial<View> = {}): Id {
  const view = makeView(notation, name, { viewpoint, ...extra });
  dispatch({ type: "addView", view }, t("New view"));
  openViewTab(view.id);
  select();
  return view.id;
}

export function duplicateView(viewId: Id): Id | undefined {
  const src = model.state.views[viewId];
  if (!src) return undefined;
  const names = new Set(Object.values(model.state.views).map((v) => v.name));
  let name = `${src.name} (copy)`;
  for (let i = 2; names.has(name); i++) name = `${src.name} (copy ${i})`;
  const copy: View = {
    ...structuredClone(src),
    id: newId(),
    name,
    annotations: src.annotations.map((a) => ({ ...structuredClone(a), id: newId() })),
  };
  dispatch({ type: "addView", view: copy }, t("Duplicate view"));
  openViewTab(copy.id);
  select();
  return copy.id;
}

/** Double-click: open (or create) the child view defined by the pack's drill-down rule. */
export function drillDown(viewId: Id, elementId: Id, opts: { create?: boolean } = {}): boolean {
  const ws = model.state;
  const view = ws.views[viewId];
  const el = ws.elements[elementId];
  if (!view || !el) return false;
  const type = presentationType(ws, el, view.notation, registry) ?? el.type;
  const rule = registry.packs.get(view.notation)?.drillDown?.find((d) => d.type === type);
  if (!rule) return false;
  const existing = Object.values(ws.views).find((v) => v.subject === elementId && v.viewpoint === rule.viewpoint);
  if (existing) {
    openViewTab(existing.id, { from: viewId });
    select();
    return true;
  }
  if (opts.create === false) return false;
  const vp = registry.viewpoint(view.notation, rule.viewpoint);
  const kids = childrenOf(ws, elementId);
  const [pw, ph] = [Math.max(360, Math.ceil(Math.sqrt(kids.length || 1)) * 200 + 60), Math.max(240, Math.ceil(kids.length / Math.ceil(Math.sqrt(kids.length || 1))) * 130 + 80)];
  const cols = Math.ceil(Math.sqrt(kids.length || 1));
  const nodes: ViewNode[] = [
    { element: elementId, x: 200, y: 120, w: pw, h: ph },
    ...kids.map((k, i) => {
      const [w, h] = sizeOf(presentationType(ws, k, view.notation, registry) ?? k.type);
      return { element: k.id, x: 30 + (i % cols) * 200, y: 50 + Math.floor(i / cols) * 130, w, h, parent: elementId };
    }),
  ];
  const child = makeView(view.notation, `${el.name} – ${vp?.name ?? rule.viewpoint}`, { viewpoint: rule.viewpoint, subject: elementId, nodes });
  // Bring along neighbours the children talk to, and the relationships between everything shown.
  const inside = new Set([elementId, ...kids.map((k) => k.id)]);
  const neighbours = new Set<Id>();
  for (const r of Object.values(ws.relationships)) {
    const a = inside.has(r.source), b = inside.has(r.target);
    if (a !== b) {
      const other = a ? r.target : r.source;
      const top = [other, ...ancestors(ws, other)].find((x) => !ancestors(ws, x).length || !inside.has(ws.elements[x].parent!)) ?? other;
      if (!inside.has(top) && presentationType(ws, ws.elements[top], view.notation, registry)) neighbours.add(ws.elements[other].parent === elementId ? other : top);
    }
  }
  let i = 0;
  for (const n of neighbours) {
    const [w, h] = sizeOf(presentationType(ws, ws.elements[n], view.notation, registry)!);
    child.nodes.push({ element: n, x: 200 + i++ * 190, y: 120 + ph + 90, w, h });
  }
  const present = new Set(child.nodes.map((n) => n.element));
  child.edges = Object.values(ws.relationships)
    .filter((r) => present.has(r.source) && present.has(r.target) && r.type.startsWith(view.notation + ":"))
    .map((r) => ({ relationship: r.id }));
  dispatch({ type: "addView", view: child }, t("Open child view"));
  openViewTab(child.id, { from: viewId });
  select();
  void runLayout(child.id, undefined, { appendToLastUndo: true });
  return true;
}

/** Expand or collapse a container in place. Expanding a container with no child nodes pulls its model children in. */
export function toggleCollapse(viewId: Id, elementId: Id) {
  const ws = model.state;
  const view = ws.views[viewId];
  const node = view.nodes.find((n) => n.element === elementId);
  if (!node) return;
  const hasKids = view.nodes.some((n) => n.parent === elementId);
  if (hasKids) {
    // Collapsing shrinks the container back to its compact size, so it no longer covers its
    // neighbours; expanding grows it again to fit the children it holds.
    const el = ws.elements[elementId];
    const type = el && presentationType(ws, el, view.notation, registry);
    const [cw, ch] = type ? sizeOf(type) : [node.w, node.h];
    let size: { w: number; h: number };
    if (node.collapsed) {
      const kids = view.nodes.filter((n) => n.parent === elementId);
      size = { w: Math.max(node.w, ...kids.map((k) => k.x + k.w + 24)), h: Math.max(node.h, ...kids.map((k) => k.y + k.h + 24)) };
    } else size = { w: Math.min(node.w, cw), h: Math.min(node.h, ch) };
    dispatch({ type: "updateNodes", view: viewId, nodes: [{ element: elementId, collapsed: !node.collapsed, ...size }] }, node.collapsed ? t("Expand") : t("Collapse"));
    return;
  }
  const kids = childrenOf(ws, elementId).filter((k) => !view.nodes.some((n) => n.element === k.id) && presentationType(ws, k, view.notation, registry));
  if (!kids.length) return toast(t("Nothing to expand"));
  const cols = Math.ceil(Math.sqrt(kids.length));
  const cmds: Command[] = [];
  const ids: Id[] = [];
  kids.forEach((k, i) => {
    const [w, h] = sizeOf(presentationType(ws, k, view.notation, registry)!);
    ids.push(k.id);
    cmds.push({ type: "putNode", view: viewId, node: { element: k.id, x: 24 + (i % cols) * 180, y: 50 + Math.floor(i / cols) * 120, w, h, parent: elementId } });
  });
  cmds.unshift({
    type: "updateNodes",
    view: viewId,
    nodes: [{ element: elementId, w: Math.max(node.w, cols * 180 + 40), h: Math.max(node.h, Math.ceil(kids.length / cols) * 120 + 70), collapsed: undefined }],
  });
  for (const k of ids) cmds.push(...edgesFor(view, k, ids));
  const seen = new Set<string>();
  dispatch(cmds.filter((c) => c.type !== "putEdge" || (!seen.has(c.edge.relationship) && seen.add(c.edge.relationship))), t("Expand"));
}

/** The newest layout started for each view: an older one that finishes later is dropped. */
const layoutRuns = new Map<Id, number>();

/** Auto-layout. Manual positions are only replaced when the user asks (or after an import). */
export async function runLayout(viewId: Id, algorithm?: string, opts: boolean | { silent?: boolean; appendToLastUndo?: boolean } = false) {
  const silent = typeof opts === "boolean" ? opts : !!opts.silent;
  const appendToLastUndo = typeof opts === "boolean" ? false : !!opts.appendToLastUndo;
  // Remember which undo step to join now: layout is async, and the user may make another edit meanwhile.
  const appendTo = appendToLastUndo ? model.lastUndoEntry : undefined;
  const session = currentWorkspaceSession();
  const view = model.state.views[viewId];
  if (!view) return;
  const run = (layoutRuns.get(viewId) ?? 0) + 1;
  layoutRuns.set(viewId, run);
  performance.mark("vastitecture:layout-start");
  const vp = registry.viewpoint(view.notation, view.viewpoint);
  const engine = registry.layouts.get(algorithm ?? vp?.layout?.algorithm ?? "layered");
  if (!engine) return;
  const hidden = hiddenNodes(view);
  const hasKids = new Set(view.nodes.filter((n) => n.parent && !hidden.has(n.element)).map((n) => n.parent!));
  try {
    const result = await engine.layout({
      direction: (["DOWN", "RIGHT", "LEFT", "UP"].includes(String(view.properties.direction)) ? (view.properties.direction as LayoutDirection) : undefined) ?? vp?.layout?.direction ?? "DOWN",
      nodes: view.nodes.filter((n) => !hidden.has(n.element)).map((n) => ({ id: n.element, w: n.w, h: n.h, parent: n.parent, direction: n.direction })),
      edges: view.edges
        .map((e) => model.state.relationships[e.relationship])
        .filter(Boolean)
        .map((r) => ({ id: r.id, source: r.source, target: r.target })),
    });
    performance.measure("vastitecture:layout", "vastitecture:layout-start");
    if (session !== currentWorkspaceSession() || layoutRuns.get(viewId) !== run) return;
    // The step this belongs to was undone meanwhile: adding to the model now would also clear redo.
    if (appendTo && model.isUndone(appendTo)) return;
    const latest = model.state.views[viewId];
    if (!latest) return;
    const nodes = Object.entries(result).map(([element, p]) => ({ element, x: p.x, y: p.y, ...(hasKids.has(element) && p.w ? { w: p.w, h: p.h } : {}) }));
    const cmds: Command[] = [
      { type: "updateNodes", view: viewId, nodes },
      ...latest.edges.filter((e) => e.waypoints?.length).map((e) => ({ type: "putEdge" as const, view: viewId, edge: { ...e, waypoints: undefined } })),
    ];
    if (silent) model.dispatch(cmds, { label: t("Auto-layout"), coalesce: false, context: { view: viewId }, appendTo });
    else dispatch(cmds, t("Auto-layout"), { appendTo });
    if (app.getState().activeView === viewId) window.dispatchEvent(new CustomEvent("vastitecture:fit"));
  } catch (e) {
    recordDiagnostic("error", `Auto-layout failed: ${e instanceof Error ? e.message : String(e)}`);
    toast(t("Auto-layout failed: {error}", { error: e instanceof Error ? e.message : String(e) }));
  }
}

export function alignSelection(mode: "left" | "right" | "top" | "bottom" | "hcenter" | "vcenter" | "hspace" | "vspace") {
  const { activeView, selection } = app.getState();
  const view = activeView && model.state.views[activeView];
  if (!view) return;
  // Compared where they are on the canvas: a nested node's own position counts from its container.
  const rects = absoluteRects(view);
  const nodes = view.nodes.filter((n) => selection.elements.includes(n.element)).map((n) => ({ ...n, ...rects.get(n.element)! }));
  if (nodes.length < 2) return toast(t("Select at least two elements"));
  const min = (f: (n: ViewNode) => number) => Math.min(...nodes.map(f));
  const max = (f: (n: ViewNode) => number) => Math.max(...nodes.map(f));
  let patch: (n: ViewNode, i: number) => { x?: number; y?: number };
  switch (mode) {
    case "left": { const v = min((n) => n.x); patch = () => ({ x: v }); break; }
    case "right": { const v = max((n) => n.x + n.w); patch = (n) => ({ x: v - n.w }); break; }
    case "top": { const v = min((n) => n.y); patch = () => ({ y: v }); break; }
    case "bottom": { const v = max((n) => n.y + n.h); patch = (n) => ({ y: v - n.h }); break; }
    case "hcenter": { const v = (min((n) => n.x) + max((n) => n.x + n.w)) / 2; patch = (n) => ({ x: v - n.w / 2 }); break; }
    case "vcenter": { const v = (min((n) => n.y) + max((n) => n.y + n.h)) / 2; patch = (n) => ({ y: v - n.h / 2 }); break; }
    case "hspace": {
      const sorted = [...nodes].sort((a, b) => a.x - b.x);
      const gap = (max((n) => n.x + n.w) - min((n) => n.x) - sorted.reduce((s, n) => s + n.w, 0)) / (sorted.length - 1);
      let x = sorted[0].x;
      const xs = new Map(sorted.map((n) => { const v = x; x += n.w + gap; return [n.element, v]; }));
      patch = (n) => ({ x: xs.get(n.element)! });
      break;
    }
    case "vspace": {
      const sorted = [...nodes].sort((a, b) => a.y - b.y);
      const gap = (max((n) => n.y + n.h) - min((n) => n.y) - sorted.reduce((s, n) => s + n.h, 0)) / (sorted.length - 1);
      let y = sorted[0].y;
      const ys = new Map(sorted.map((n) => { const v = y; y += n.h + gap; return [n.element, v]; }));
      patch = (n) => ({ y: ys.get(n.element)! });
      break;
    }
  }
  const byId = new Map(view.nodes.map((n) => [n.element, n]));
  const target = new Map(nodes.map((n, i) => [n.element, { x: n.x, y: n.y, ...patch(n, i) }]));
  /** Where a node ends up: one that is not aligned itself moves with its container. */
  const endsAt = (id: Id, depth = 0): { x: number; y: number } => {
    const n = byId.get(id);
    const done = target.get(id);
    if (done || !n) return done ?? { x: 0, y: 0 };
    const base = n.parent && depth < 50 ? endsAt(n.parent, depth + 1) : { x: 0, y: 0 };
    return { x: base.x + n.x, y: base.y + n.y };
  };
  const moved = nodes.map((n) => {
    const base = n.parent ? endsAt(n.parent) : { x: 0, y: 0 };
    const to = target.get(n.element)!;
    return { element: n.element, x: to.x - base.x, y: to.y - base.y };
  });
  dispatch({ type: "updateNodes", view: view.id, nodes: moved }, t("Align"));
}

export function addAnnotation(viewId: Id, kind: "note" | "group" | "text", pos: { x: number; y: number }) {
  const size = kind === "group" ? { w: 300, h: 200 } : kind === "note" ? { w: 160, h: 90 } : { w: 160, h: 30 };
  dispatch({ type: "putAnnotation", view: viewId, annotation: { id: newId(), kind, ...pos, ...size, text: kind === "group" ? t("Group") : t("Note") } }, t("Add annotation"));
}

export function svgOf(viewId: Id): string {
  return viewToSvg(model.state, model.state.views[viewId], registry, app.getState().theme === "dark" ? DARK : LIGHT);
}

export async function svgToPng(svg: string, scale = 2): Promise<Blob> {
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error("Could not rasterise SVG"));
      img.src = url;
    });
    const maxDim = Math.max(img.width || 1, img.height || 1);
    const safeScale = Math.min(scale, 8192 / maxDim);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * safeScale));
    canvas.height = Math.max(1, Math.round(img.height * safeScale));
    const ctx = canvas.getContext("2d")!;
    ctx.scale(safeScale, safeScale);
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("PNG encoding failed"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

const fileBase = (viewId: Id) => model.state.views[viewId].name.replace(/[^\w.-]+/g, "-").toLowerCase() || "view";

export async function exportSvg(viewId: Id) {
  await saveFile(`${fileBase(viewId)}.svg`, svgOf(viewId), "image/svg+xml");
}
export async function exportPng(viewId: Id) {
  await saveFile(`${fileBase(viewId)}.png`, await svgToPng(svgOf(viewId)), "image/png");
}

export function renameElement(id: Id, name: string) {
  const cur = model.state.elements[id];
  if (cur && name.trim() && cur.name !== name.trim()) dispatch({ type: "updateElement", id, patch: { name: name.trim() } }, t("Rename"));
}

/** Formalise: turn an element into a typed element of another pack, keeping its identity and placements. */
export function retype(id: Id, type: TypeId) {
  dispatch({ type: "updateElement", id, patch: { type } }, t("Change type"));
}
