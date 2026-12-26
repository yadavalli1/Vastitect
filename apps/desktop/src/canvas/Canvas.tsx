import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  ConnectionMode,
  Controls,
  MiniMap,
  ViewportPortal,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
} from "@xyflow/react";
import { impact, impliedRelationships, presentationType, type Command, type Id, type TypeId, type View } from "@vastitecture/core";
import { absoluteRects, hiddenNodes, parallelEdgeGroups } from "@vastitecture/render";
import { app, dispatch, model, registry, saveViewport, select, set, toast, useApp, useModel, useRegistryVersion } from "../state";
import {
  addAnnotation,
  connect,
  copySelection,
  createConnected,
  createElementInView,
  cutSelection,
  deleteSelection,
  drillDown,
  duplicateSelection,
  hasClipboard,
  pasteSelection,
  placeElement,
  provideAnnotationSelection,
  runLayout,
  sizeOf,
  toggleCollapse,
} from "../ops";
import { t } from "../i18n";
import { AnnotationNode, ShapeNode } from "./nodes";
import { edgeText, ModelEdge, type ModelEdgeData } from "./edges";
import { CanvasContext } from "./context";
import { Chooser, type ChooserItem } from "./Chooser";
import { ContextMenu } from "../panels/ContextMenu";
import { MOD, type MenuEntry } from "../ui";
import {
  ClipboardCopy,
  Copy,
  Edit3,
  EyeOff,
  FolderDown,
  GitBranch,
  Maximize,
  Maximize2,
  Minimize2,
  Network,
  RotateCcw,
  Scissors,
  SquareDashed,
  StickyNote,
  Trash2,
} from "lucide-react";

const nodeTypes = { shape: ShapeNode, annotation: AnnotationNode };
const edgeTypes = { model: ModelEdge };

export const DND_TYPE = "application/x-vastitecture-type";
export const DND_ELEMENT = "application/x-vastitecture-element";

function buildNodes(view: View, selected: Set<Id>): Node[] {
  const ws = model.state;
  const hidden = hiddenNodes(view);
  const present = new Set(view.nodes.map((n) => n.element));
  const parents = new Set(view.nodes.map((n) => n.parent).filter(Boolean) as Id[]);
  const childrenByParent = new Map<Id, Id[]>();
  for (const e of Object.values(ws.elements)) {
    if (e.parent) {
      const list = childrenByParent.get(e.parent);
      if (list) list.push(e.id);
      else childrenByParent.set(e.parent, [e.id]);
    }
  }
  const depth = new Map<Id, number>();
  const byId = new Map(view.nodes.map((n) => [n.element, n]));
  const d = (id: Id, guard = 0): number => {
    if (depth.has(id)) return depth.get(id)!;
    const p = byId.get(id)?.parent;
    const v = p && byId.has(p) && guard < 50 ? d(p, guard + 1) + 1 : 0;
    depth.set(id, v);
    return v;
  };
  const out: Node[] = view.annotations.map((a) => ({
    id: `ann:${a.id}`,
    type: "annotation",
    position: { x: a.x, y: a.y },
    width: a.w,
    height: a.h,
    zIndex: a.kind === "group" ? -1 : 0,
    selected: selected.has(`ann:${a.id}`),
    data: { viewId: view.id, kind: a.kind, text: a.text ?? "" },
  }));
  for (const n of [...view.nodes].sort((a, b) => d(a.element) - d(b.element))) {
    const el = ws.elements[n.element];
    if (!el) continue;
    const hasKids = parents.has(n.element);
    out.push({
      id: n.element,
      type: "shape",
      position: { x: n.x, y: n.y },
      width: n.w,
      height: n.h,
      parentId: n.parent && byId.has(n.parent) ? n.parent : undefined,
      hidden: hidden.has(n.element),
      selected: selected.has(n.element),
      zIndex: d(n.element),
      ariaLabel: el.name,
      data: {
        viewId: view.id,
        notation: view.notation,
        hasKids,
        collapsed: !!n.collapsed,
        canExpand: !hasKids && (childrenByParent.get(n.element)?.some((cid) => !present.has(cid)) ?? false),
        fill: n.style?.fill as string | undefined,
      },
    });
  }
  return out;
}

function nestedIn(view: View, child: Id, ancestor: Id): boolean {
  for (let p = view.nodes.find((n) => n.element === child)?.parent, i = 0; p && i < 50; p = view.nodes.find((n) => n.element === p)?.parent, i++) if (p === ancestor) return true;
  return false;
}

/** What a screen reader says for a connection: its type, its ends by name, and its label (#75). */
function edgeLabel(type: string, source = "?", target = "?", label?: string) {
  return label ? t("{type} from {source} to {target}: {label}", { type, source, target, label }) : t("{type} from {source} to {target}", { type, source, target });
}

function buildEdges(view: View, selected: Set<Id>): Edge[] {
  const ws = model.state;
  const hidden = hiddenNodes(view);
  const visible = new Set(view.nodes.filter((n) => !hidden.has(n.element)).map((n) => n.element));
  const out: Edge[] = [];
  for (const e of view.edges) {
    const r = ws.relationships[e.relationship];
    if (!r || e.hidden || !visible.has(r.source) || !visible.has(r.target)) continue;
    // Nesting already shows the relationship between a node and the node it sits inside.
    if (nestedIn(view, r.source, r.target) || nestedIn(view, r.target, r.source)) continue;
    out.push({
      id: r.id,
      type: "model",
      source: r.source,
      target: r.target,
      selected: selected.has(r.id),
      ariaLabel: edgeLabel(registry.relationshipType(r.type)?.name ?? r.type, ws.elements[r.source]?.name, ws.elements[r.target]?.name, r.label),
      data: { viewId: view.id, relationship: r.id, order: e.order, waypoints: e.waypoints },
      zIndex: 1000,
    });
  }
  if (view.properties.showImplied !== false)
    for (const i of impliedRelationships(ws, view, registry, visible))
      out.push({
        id: i.id,
        type: "model",
        source: i.source,
        target: i.target,
        selectable: false,
        ariaLabel: edgeLabel(t("Implied relationship"), ws.elements[i.source]?.name, ws.elements[i.target]?.name),
        data: { viewId: view.id, implied: true, via: i.via.length },
        zIndex: 1000,
      });
  const groups = parallelEdgeGroups(out);
  return out.map((edge, idx) => {
    const { index, total } = groups[idx];
    if (total < 2) return edge;
    const parallel = out
      .filter((o) => (o.source === edge.source && o.target === edge.target) || (o.source === edge.target && o.target === edge.source))
      .map((o) => {
        const d = o.data as ModelEdgeData;
        return { id: o.id, source: o.source, text: d.relationship ? edgeText(d.order, ws.relationships[d.relationship]) : "", waypoints: d.waypoints };
      });
    return { ...edge, data: { ...edge.data, parallelIndex: index, parallelTotal: total, parallel } };
  });
}

function Inner({ viewId }: { viewId: Id }) {
  const view = useModel((ws) => ws.views[viewId]);
  const elements = useModel((ws) => ws.elements);
  const relationships = useModel((ws) => ws.relationships);
  const mappings = useModel((ws) => ws.mappings);
  const regVersion = useRegistryVersion();
  const selection = useApp((s) => s.selection);
  const impactMode = useApp((s) => s.impact);
  const focus = useApp((s) => s.focus);
  const presenting = useApp((s) => s.presenting);
  const showMinimap = useApp((s) => s.showMinimap);
  const snapGrid = useApp((s) => s.snapGrid);
  const rf = useReactFlow();
  const wrap = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const [nodes, setNodes] = useState<Node[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [chooser, setChooser] = useState<{ x: number; y: number; title: string; items: ChooserItem[]; search?: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[]; label: string } | null>(null);
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});

  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  useEffect(() => provideAnnotationSelection(() => nodesRef.current.filter((n) => n.selected && n.id.startsWith("ann:")).map((n) => n.id.slice(4))), []);

  // Model -> canvas. Local state only exists so drags stay smooth; the model is authoritative.
  useEffect(() => {
    if (!view) return;
    const sel = new Set([...app.getState().selection.elements, ...app.getState().selection.relationships]);
    setNodes((prev) => {
      const extra = new Set(prev.filter((n) => n.selected && n.id.startsWith("ann:")).map((n) => n.id));
      return buildNodes(view, new Set([...sel, ...extra]));
    });
    setEdges(buildEdges(view, sel));
  }, [view, elements, relationships, mappings, regVersion]);

  // Keep a single selected or renamed element in sight: an element made from the keyboard (Tab,
  // duplicate, palette Enter) can land outside the visible canvas, where typing would rename it unseen.
  const renaming = useApp((s) => s.renaming);
  useEffect(() => {
    const id = renaming ?? (selection.elements.length === 1 && !selection.relationships.length ? selection.elements[0] : undefined);
    if (!id) return;
    const timer = setTimeout(() => {
      const v = model.state.views[viewId];
      const r = v && absoluteRects(v).get(id);
      const box = wrap.current?.getBoundingClientRect();
      if (!r || !box || !box.width) return;
      const a = rf.flowToScreenPosition({ x: r.x, y: r.y });
      const b = rf.flowToScreenPosition({ x: r.x + r.w, y: r.y + r.h });
      // Renaming needs the whole node in view; a plain selection only pans when most of it is hidden,
      // so clicking or dragging a node near the edge never moves the canvas under the pointer.
      const margin = renaming ? 16 : 0;
      const visW = Math.max(0, Math.min(b.x, box.right - margin) - Math.max(a.x, box.left + margin));
      const visH = Math.max(0, Math.min(b.y, box.bottom - margin) - Math.max(a.y, box.top + margin));
      const shown = (visW * visH) / Math.max(1, (b.x - a.x) * (b.y - a.y));
      if (shown >= (renaming ? 0.999 : 0.5)) return;
      void rf.setCenter(r.x + r.w / 2, r.y + r.h / 2, { zoom: rf.getZoom(), duration: 150 });
    }, 60);
    return () => clearTimeout(timer);
  }, [selection, renaming, viewId, rf]);

  useEffect(() => {
    const sel = new Set([...selection.elements, ...selection.relationships]);
    setNodes((ns) => ns.map((n) => (n.id.startsWith("ann:") || n.selected === sel.has(n.id) ? n : { ...n, selected: sel.has(n.id) })));
    setEdges((es) => es.map((e) => (e.selected === sel.has(e.id) ? e : { ...e, selected: sel.has(e.id) })));
  }, [selection]);

  useEffect(() => {
    let fitTimer: ReturnType<typeof setTimeout> | undefined;
    let vpTimer: ReturnType<typeof setTimeout> | undefined;
    const syncZoom = () => set({ zoom: rf.getZoom() });
    const fit = () => {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        void rf.fitView({ padding: 0.15, duration: 200, maxZoom: 1.2 }).then(() => {
          const vp = rf.getViewport();
          saveViewport(viewId, vp);
        });
      }, 60);
    };
    const onZoom = (e: Event) => {
      const targetZoom = (e as CustomEvent<number>).detail;
      if (typeof targetZoom !== "number" || !Number.isFinite(targetZoom)) return;
      void rf.zoomTo(targetZoom, { duration: 150 }).then(() => {
        saveViewport(viewId, rf.getViewport());
      });
      set({ zoom: targetZoom });
    };
    const savedVp = app.getState().viewports[viewId];
    if (savedVp) {
      vpTimer = setTimeout(() => {
        void rf.setViewport(savedVp, { duration: 0 }).then(syncZoom);
      }, 30);
    } else {
      fit();
    }
    window.addEventListener("vastitecture:fit", fit);
    window.addEventListener("vastitecture:zoom", onZoom);
    return () => {
      clearTimeout(fitTimer);
      clearTimeout(vpTimer);
      window.removeEventListener("vastitecture:fit", fit);
      window.removeEventListener("vastitecture:zoom", onZoom);
    };
  }, [viewId, rf]);

  // Selection changes are overlaid on React Flow's last rendered selection and flushed once per tick.
  // Reading rf.getNodes() alone would miss them: a marquee selects during pointer moves, and React
  // has not re-rendered (so the store still holds the old flags) when the microtask runs.
  const pendingSel = useRef(new Map<string, boolean>());
  const queueSelection = useCallback(
    (changes: (NodeChange | EdgeChange)[]) => {
      let any = false;
      for (const c of changes) if (c.type === "select") (pendingSel.current.set(c.id, c.selected), (any = true));
      if (!any) return;
      queueMicrotask(() => {
        const pending = pendingSel.current;
        if (!pending.size) return;
        pendingSel.current = new Map();
        const on = (id: string, was: boolean | undefined) => pending.get(id) ?? !!was;
        select(
          rf.getNodes().filter((n) => !n.id.startsWith("ann:") && on(n.id, n.selected)).map((n) => n.id),
          rf.getEdges().filter((e) => on(e.id, e.selected)).map((e) => e.id),
        );
      });
    },
    [rf],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      setNodes((ns) => applyNodeChanges(changes, ns));
      const v = model.state.views[viewId];
      if (!v) return;
      const moved: { element: Id; x: number; y: number }[] = [];
      const cmds: Command[] = [];
      for (const c of changes) {
        if (c.type !== "position" || c.dragging || !c.position) continue;
        if (c.id.startsWith("ann:")) {
          const a = v.annotations.find((x) => `ann:${x.id}` === c.id);
          if (a && (a.x !== Math.round(c.position.x) || a.y !== Math.round(c.position.y)))
            cmds.push({ type: "putAnnotation", view: viewId, annotation: { ...a, x: Math.round(c.position.x), y: Math.round(c.position.y) } });
          continue;
        }
        const n = v.nodes.find((x) => x.element === c.id);
        if (n && (Math.round(n.x) !== Math.round(c.position.x) || Math.round(n.y) !== Math.round(c.position.y)))
          moved.push({ element: c.id, x: Math.round(c.position.x), y: Math.round(c.position.y) });
      }
      if (moved.length) cmds.push({ type: "updateNodes", view: viewId, nodes: moved });
      if (cmds.length) dispatch(cmds, t("Move"));
      queueSelection(changes);
    },
    [viewId, queueSelection],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      setEdges((es) => applyEdgeChanges(changes, es));
      queueSelection(changes);
    },
    [queueSelection],
  );

  const onNodeDrag = useCallback(
    (_: unknown, node: Node) => {
      if (node.id.startsWith("ann:")) {
        setGuides({});
        return;
      }
      const v = model.state.views[viewId];
      if (!v) return;
      const rects = absoluteRects(v);
      const cur = rects.get(node.id);
      if (!cur) return;
      const parentRect = node.parentId ? rects.get(node.parentId) : undefined;
      const ax = node.position.x + (parentRect?.x ?? 0);
      const ay = node.position.y + (parentRect?.y ?? 0);
      const aw = node.measured?.width ?? node.width ?? cur.w;
      const ah = node.measured?.height ?? node.height ?? cur.h;
      const xs = [ax, ax + aw / 2, ax + aw];
      const ys = [ay, ay + ah / 2, ay + ah];
      const hidden = hiddenNodes(v);
      let gx: number | undefined;
      let gy: number | undefined;
      let bestDx = 6;
      let bestDy = 6;
      for (const other of v.nodes) {
        if (other.element === node.id || hidden.has(other.element)) continue;
        const r = rects.get(other.element);
        if (!r) continue;
        for (const ox of [r.x, r.x + r.w / 2, r.x + r.w]) {
          for (const cx of xs) {
            const d = Math.abs(cx - ox);
            if (d <= bestDx) {
              bestDx = d;
              gx = ox;
            }
          }
        }
        for (const oy of [r.y, r.y + r.h / 2, r.y + r.h]) {
          for (const cy of ys) {
            const d = Math.abs(cy - oy);
            if (d <= bestDy) {
              bestDy = d;
              gy = oy;
            }
          }
        }
      }
      setGuides((prev) => (prev.x === gx && prev.y === gy ? prev : { x: gx, y: gy }));
    },
    [viewId],
  );

  /** After a drag, nest all dragged nodes into the container they were dropped on (or lift them out). */
  const onNodeDragStop = useCallback(
    (_: unknown, node: Node, draggedNodes: Node[] = []) => {
      setGuides({});
      const v = model.state.views[viewId];
      if (!v) return;
      const targets = (draggedNodes.length ? draggedNodes : [node]).filter((n) => !n.id.startsWith("ann:"));
      if (!targets.length) return;
      const targetIds = new Set(targets.map((n) => n.id));
      const rects = absoluteRects(v);
      const hidden = hiddenNodes(v);
      const nodeUpdates: { element: Id; parent?: Id; x: number; y: number }[] = [];
      const cmds: Command[] = [];
      for (const dn of targets) {
        const me = v.nodes.find((n) => n.element === dn.id);
        if (!me) continue;
        // A child dragged alongside its container moves with the container rigidly.
        if (me.parent && targetIds.has(me.parent)) continue;
        const r = rects.get(dn.id);
        if (!r) continue;
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        const container = v.nodes
          .filter((n) => n.element !== dn.id && !targetIds.has(n.element) && !nestedIn(v, n.element, dn.id) && !hidden.has(n.element) && !n.collapsed)
          .filter((n) => {
            const el = model.state.elements[n.element];
            const def = el && registry.elementType(presentationType(model.state, el, v.notation, registry) ?? el.type);
            const mine = model.state.elements[dn.id];
            const myType = mine && (presentationType(model.state, mine, v.notation, registry) ?? mine.type);
            if (Array.isArray(def?.container)) return def.container.includes(myType);
            return def?.container || def?.nestable || (v.nodes.some((k) => k.parent === n.element) && mine?.parent === n.element);
          })
          .map((n) => ({ n, r: rects.get(n.element)! }))
          .filter(({ r: c }) => cx > c.x && cx < c.x + c.w && cy > c.y && cy < c.y + c.h)
          .sort((a, b) => a.r.w * a.r.h - b.r.w * b.r.h)[0];
        const newParent = container?.n.element;
        if (newParent === me.parent) continue;
        const base = newParent ? rects.get(newParent)! : { x: 0, y: 0 };
        nodeUpdates.push({ element: dn.id, parent: newParent, x: Math.round(r.x - base.x), y: Math.round(r.y - base.y) });
        const el = model.state.elements[dn.id];
        // Model containment follows the drawing only when that is unambiguous: no parent yet, or moved between containers in this view.
        if (newParent && el && el.parent !== newParent && (!el.parent || v.nodes.some((n) => n.element === el.parent))) {
          cmds.push({ type: "updateElement", id: dn.id, patch: { parent: newParent } });
        }
      }
      if (nodeUpdates.length) cmds.unshift({ type: "updateNodes", view: viewId, nodes: nodeUpdates });
      if (cmds.length) model.dispatch(cmds, { label: t("Move"), coalesce: true, context: { view: viewId } });
    },
    [viewId],
  );

  const typeOf = (id: Id) => {
    const el = model.state.elements[id];
    return el ? presentationType(model.state, el, view.notation, registry) ?? el.type : "";
  };

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target || c.source === c.target) return;
      const { types, strict } = registry.validRelationships(view.notation, typeOf(c.source), typeOf(c.target), view.viewpoint);
      if (!types.length) return toast(strict ? t("No relationship is valid between these two elements") : t("This notation defines no relationships"));
      if (types.length === 1) return void connect(viewId, c.source, c.target, types[0]);
      const { source, target } = c;
      setChooser({
        x: pointer.current.x,
        y: pointer.current.y,
        title: t("Relationship type"),
        items: types.map((ty) => ({ id: ty, label: registry.relationshipType(ty)?.name ?? ty, run: () => connect(viewId, source, target, ty) })),
      });
    },
    [view?.notation, view?.viewpoint, viewId],
  );

  /** Items for quick-add: palette types first, then existing elements that can be shown here. */
  const quickAddItems = useCallback(
    (pos: { x: number; y: number }): ChooserItem[] => {
      const palette = registry.paletteFor(view.notation, view.viewpoint);
      const present = new Set(view.nodes.map((n) => n.element));
      return [
        ...palette.map((d) => ({ id: d.id, label: d.name, shape: d.shape, fill: d.fill, hint: d.category ?? t("New"), run: () => (createElementInView(viewId, d.id, pos), set({ renaming: app.getState().selection.elements[0] })) })),
        ...Object.values(model.state.elements)
          .filter((e) => !present.has(e.id) && presentationType(model.state, e, view.notation, registry))
          .slice(0, 400)
          .map((e) => {
            const def = registry.elementType(e.type);
            return { id: e.id, label: e.name, shape: def?.shape, fill: def?.fill, hint: t("Existing: {type}", { type: def?.name ?? e.type }), run: () => void placeElement(viewId, e.id, pos) };
          }),
      ];
    },
    [view, viewId],
  );

  const dropExisting = (id: Id, pos: { x: number; y: number }, at: { x: number; y: number }) => {
    if (placeElement(viewId, id, pos)) return;
    // No mapping for this notation: offer to create one.
    const el = model.state.elements[id];
    const options = registry.paletteFor(view.notation, view.viewpoint);
    setChooser({
      x: at.x,
      y: at.y,
      title: t("No mapping from {type} to {notation}. Show it as:", { type: registry.elementType(el.type)?.name ?? el.type, notation: registry.packs.get(view.notation)?.name ?? view.notation }),
      items: options.flatMap((d) => [
        {
          id: d.id,
          label: d.name,
          shape: d.shape,
          fill: d.fill,
          hint: t("This element only"),
          run: () => {
            dispatch({ type: "updateElement", id, patch: { facets: { ...el.facets, [view.notation]: { ...el.facets?.[view.notation], type: d.id } } } }, t("Set presentation"));
            placeElement(viewId, id, pos);
          },
        },
        {
          id: d.id + "#rule",
          label: d.name,
          shape: d.shape,
          fill: d.fill,
          hint: t("Every {type} (add mapping rule)", { type: registry.elementType(el.type)?.name ?? el.type }),
          run: () => {
            const pack = el.type.slice(0, el.type.indexOf(":"));
            dispatch({ type: "setMappings", mappings: [...model.state.mappings, { concept: `${el.type}=${d.id}`.replace(/[^\w=-]+/g, "-").toLowerCase(), members: { [pack]: [el.type], [view.notation]: [d.id] } }] }, t("Add mapping"));
            placeElement(viewId, id, pos);
          },
        },
      ]),
    });
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const pos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const type = e.dataTransfer.getData(DND_TYPE) as TypeId;
    const existing = e.dataTransfer.getData(DND_ELEMENT);
    if (type) {
      const [w, h] = sizeOf(type);
      createElementInView(viewId, type, { x: Math.round(pos.x - w / 2), y: Math.round(pos.y - h / 2) });
    } else if (existing) dropExisting(existing, { x: Math.round(pos.x - 70), y: Math.round(pos.y - 35) }, { x: e.clientX, y: e.clientY });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target !== document.body && !wrap.current?.contains(target)) return;
    if (target.closest("input, textarea, select, [contenteditable], [role='dialog'], [role='menu']")) return;
    // An open context menu or chooser takes Escape first: the selection stays as it is.
    if (e.key === "Escape" && (menu || chooser)) {
      setMenu(null);
      setChooser(null);
      wrap.current?.focus();
      e.preventDefault();
      return;
    }
    // Every other key belongs to the open menu, wherever the focus is: nothing changes behind it.
    if (menu || chooser) return;
    // While presenting, keys only move around: nothing in the model changes.
    if (presenting && !(e.key === "Escape" || (e.key.startsWith("Arrow") && !e.shiftKey))) return;
    const sel = app.getState().selection;
    if (e.key === "Delete" || e.key === "Backspace") {
      const anns = nodes.filter((n) => n.selected && n.id.startsWith("ann:"));
      if (anns.length) dispatch(anns.map((n) => ({ type: "removeAnnotation" as const, view: viewId, id: n.id.slice(4) })), t("Delete annotation"));
      deleteSelection(e.shiftKey);
      e.preventDefault();
    } else if (e.key === "Enter" || e.key === "F2") {
      if (sel.elements.length === 1) {
        set({ renaming: sel.elements[0] });
        e.preventDefault();
      }
    } else if (e.key === "Tab" && !e.shiftKey && sel.elements.length === 1 && target !== document.body) {
      // Only with the canvas focused: elsewhere (after a search, say) Tab moves focus as usual (#55).
      createConnected(viewId, sel.elements[0]);
      e.preventDefault();
    } else if (e.key.startsWith("Arrow") && !e.altKey && !e.ctrlKey && !e.metaKey) {
      // Keyboard navigation: with Shift, nudge the selection; otherwise move to the nearest node in that direction,
      // preferring nodes connected to the current one.
      const v = model.state.views[viewId];
      const dx = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      const dy = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
      e.preventDefault();
      if (e.shiftKey && sel.elements.length) {
        // What sits inside a selected container already moves with it.
        const nodesSel = v.nodes.filter((n) => sel.elements.includes(n.element) && !sel.elements.some((id) => id !== n.element && nestedIn(v, n.element, id)));
        dispatch({ type: "updateNodes", view: viewId, nodes: nodesSel.map((n) => ({ element: n.element, x: n.x + dx * 10, y: n.y + dy * 10 })) }, t("Move"), { coalesce: true });
        return;
      }
      const rects = absoluteRects(v);
      const hidden = hiddenNodes(v);
      const cur = sel.elements[0] && rects.get(sel.elements[0]);
      const candidates = v.nodes.filter((n) => !hidden.has(n.element) && n.element !== sel.elements[0]);
      if (!cur) {
        const first = candidates.sort((a, b) => rects.get(a.element)!.y - rects.get(b.element)!.y || rects.get(a.element)!.x - rects.get(b.element)!.x)[0];
        if (first) select([first.element]);
        return;
      }
      const cx = cur.x + cur.w / 2, cy = cur.y + cur.h / 2;
      const linked = new Set(Object.values(model.state.relationships).flatMap((r) => (r.source === sel.elements[0] ? [r.target] : r.target === sel.elements[0] ? [r.source] : [])));
      const best = candidates
        .map((n) => {
          const r = rects.get(n.element)!;
          const ox = r.x + r.w / 2 - cx, oy = r.y + r.h / 2 - cy;
          const along = ox * dx + oy * dy;
          const across = Math.abs(ox * dy) + Math.abs(oy * dx);
          return { n, along, score: along + across * 2 - (linked.has(n.element) ? 200 : 0) };
        })
        .filter((c) => c.along > 5)
        .sort((a, b) => a.score - b.score)[0];
      if (best) {
        select([best.n.element]);
        const r = rects.get(best.n.element)!;
        rf.setCenter(r.x + r.w / 2, r.y + r.h / 2, { duration: 150, zoom: rf.getZoom() });
        const el = model.state.elements[best.n.element];
        const live = document.getElementById("canvas-live");
        if (live && el) live.textContent = `${registry.elementType(el.type)?.name ?? el.type}: ${el.name}${linked.has(best.n.element) ? ", " + t("connected") : ""}`;
      }
    } else if (e.key === "Escape") {
      select();
      setChooser(null);
    } else if (e.key.length === 1 && /[\p{L}\p{N}]/u.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Press a key and type to search the palette and the model.
      const box = wrap.current!.getBoundingClientRect();
      const inside = pointer.current.x > box.left && pointer.current.x < box.right && pointer.current.y > box.top && pointer.current.y < box.bottom;
      const at = inside ? pointer.current : { x: box.left + box.width / 2, y: box.top + box.height / 3 };
      const pos = rf.screenToFlowPosition(at);
      setChooser({ ...at, title: t("Add element"), search: e.key, items: quickAddItems({ x: Math.round(pos.x), y: Math.round(pos.y) }) });
      e.preventDefault();
    }
  };

  const keyRef = useRef(onKeyDown);
  keyRef.current = onKeyDown;
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // Impact highlight and focus mode: both reduce to "which elements stay lit".
  const highlight = useMemo(() => {
    if (!selection.elements.length || (!impactMode && !focus)) return null;
    const lit = new Set<Id>(selection.elements);
    for (const id of selection.elements) {
      if (impactMode) for (const k of impact(model.state, id, impactMode, registry).keys()) lit.add(k);
      else for (const r of Object.values(relationships)) if (r.source === id || r.target === id) lit.add(r.source).add(r.target);
    }
    // Keep containers of lit nodes visible.
    for (const n of view?.nodes ?? []) if (lit.has(n.element)) for (let p = n.parent; p && !lit.has(p); p = view!.nodes.find((x) => x.element === p)?.parent) lit.add(p);
    return lit;
  }, [selection.elements, impactMode, focus, relationships, elements, view]);
  const overlay = useApp((s) => s.overlay);
  const ctx = useMemo(() => ({ highlight, overlay }), [highlight, overlay]);

  const onNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: Node) => {
      e.preventDefault();
      if (node.id.startsWith("ann:")) {
        setMenu({
          x: e.clientX,
          y: e.clientY,
          label: t("Annotation actions"),
          items: [
            {
              label: t("Delete annotation"),
              icon: Trash2,
              danger: true,
              shortcut: "Del",
              onSelect: () => dispatch({ type: "removeAnnotation", view: viewId, id: node.id.slice(4) }, t("Delete annotation")),
            },
          ],
        });
        return;
      }
      const v = model.state.views[viewId];
      if (!v) return;
      const curSel = app.getState().selection;
      const activeIds = curSel.elements.includes(node.id) ? curSel.elements : (select([node.id]), [node.id]);
      const annIds = nodes.filter((n) => n.selected && n.id.startsWith("ann:")).map((n) => n.id.slice(4));
      const nodeData = node.data as { hasKids?: boolean; collapsed?: boolean; canExpand?: boolean } | undefined;
      const el = model.state.elements[node.id];
      const pType = el && (presentationType(model.state, el, v.notation, registry) ?? el.type);
      const canDrill = !!(pType && registry.packs.get(v.notation)?.drillDown?.some((d) => d.type === pType));
      const items: MenuEntry[] = [
        ...(activeIds.length === 1 ? [{ label: t("Rename"), icon: Edit3, shortcut: "F2", onSelect: () => set({ renaming: node.id }) }] : []),
        { label: t("Copy"), icon: ClipboardCopy, shortcut: `${MOD}C`, onSelect: () => void copySelection(annIds) },
        { label: t("Cut"), icon: Scissors, shortcut: `${MOD}X`, onSelect: () => cutSelection(annIds) },
        { label: t("Duplicate"), icon: Copy, shortcut: `${MOD}D`, onSelect: () => duplicateSelection(annIds) },
      ];
      if (canDrill || nodeData?.hasKids || nodeData?.canExpand) {
        items.push("separator");
        if (canDrill) items.push({ label: t("Drill down"), icon: FolderDown, onSelect: () => void drillDown(viewId, node.id) });
        if (nodeData?.hasKids || nodeData?.canExpand) {
          items.push({
            label: nodeData.collapsed ? t("Expand") : t("Collapse"),
            icon: nodeData.collapsed ? Maximize2 : Minimize2,
            onSelect: () => toggleCollapse(viewId, node.id),
          });
        }
      }
      items.push(
        "separator",
        { label: t("Delete from view"), icon: EyeOff, shortcut: "Del", onSelect: () => deleteSelection(false) },
        { label: t("Delete from model"), icon: Trash2, danger: true, shortcut: "⇧Del", onSelect: () => deleteSelection(true) },
      );
      setMenu({ x: e.clientX, y: e.clientY, label: t("Element actions"), items });
    },
    [nodes, viewId],
  );

  const onEdgeContextMenu = useCallback(
    (e: React.MouseEvent, edge: Edge) => {
      e.preventDefault();
      if ((edge.data as { implied?: boolean } | undefined)?.implied) return;
      select([], [edge.id]);
      const v = model.state.views[viewId];
      const cur = v?.edges.find((x) => x.relationship === edge.id);
      if (!cur) return;
      const flowPos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const pt = { x: Math.round(flowPos.x), y: Math.round(flowPos.y) };
      const items: MenuEntry[] = [
        {
          label: t("Add bend point"),
          icon: GitBranch,
          onSelect: () => dispatch({ type: "putEdge", view: viewId, edge: { ...cur, waypoints: [...(cur.waypoints ?? []), pt] } }, t("Add bend point")),
        },
        ...(cur.waypoints?.length
          ? [
              {
                label: t("Clear bend points"),
                icon: RotateCcw,
                onSelect: () => dispatch({ type: "putEdge", view: viewId, edge: { ...cur, waypoints: undefined } }, t("Clear bend points")),
              },
            ]
          : []),
        "separator",
        {
          label: t("Delete relationship"),
          icon: Trash2,
          danger: true,
          shortcut: "Del",
          onSelect: () => {
            dispatch({ type: "removeRelationship", id: edge.id }, t("Delete"));
            select();
          },
        },
      ];
      setMenu({ x: e.clientX, y: e.clientY, label: t("Relationship actions"), items });
    },
    [rf, viewId],
  );

  const onPaneContextMenu = useCallback(
    (e: MouseEvent | React.MouseEvent) => {
      e.preventDefault();
      const flowPos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const pos = { x: Math.round(flowPos.x), y: Math.round(flowPos.y) };
      const items: MenuEntry[] = [
        ...(hasClipboard() ? [{ label: t("Paste"), icon: ClipboardCopy, shortcut: `${MOD}V`, onSelect: () => pasteSelection() }] : []),
        { label: t("Add note"), icon: StickyNote, onSelect: () => addAnnotation(viewId, "note", pos) },
        { label: t("Add annotation group"), icon: SquareDashed, onSelect: () => addAnnotation(viewId, "group", pos) },
        "separator",
        { label: t("Auto-layout"), icon: Network, onSelect: () => void runLayout(viewId) },
        { label: t("Zoom to fit"), icon: Maximize, shortcut: `${MOD}0`, onSelect: () => void window.dispatchEvent(new CustomEvent("vastitecture:fit")) },
      ];
      setMenu({ x: e.clientX, y: e.clientY, label: t("Canvas actions"), items });
    },
    [rf, viewId],
  );

  if (!view) return null;
  return (
    <div
      ref={wrap}
      className="w-full h-full"
      data-testid="canvas"
      tabIndex={0}
      role="application"
      aria-roledescription={t("diagram")}
      aria-label={t("Diagram {name}. Arrow keys move between elements, Shift+arrows move them, Enter renames, Tab adds a connected element, a letter searches the palette.", { name: view?.name ?? "" })}
      onMouseMove={(e) => (pointer.current = { x: e.clientX, y: e.clientY })}
      onDragOver={(e) => (e.preventDefault(), (e.dataTransfer.dropEffect = "copy"))}
      onDrop={onDrop}
    >
      <CanvasContext.Provider value={ctx}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onMoveEnd={(_, vp) => saveViewport(viewId, vp)}
          onConnect={onConnect}
          onNodeDoubleClick={(_, n) => {
            if (n.id.startsWith("ann:")) return;
            if (!drillDown(viewId, n.id, { create: !presenting }) && !presenting) set({ renaming: n.id });
          }}
          nodesDraggable={!presenting}
          nodesConnectable={!presenting}
          onNodeContextMenu={presenting ? undefined : onNodeContextMenu}
          onEdgeContextMenu={presenting ? undefined : onEdgeContextMenu}
          onPaneContextMenu={presenting ? undefined : onPaneContextMenu}
          onPaneClick={() => (select(), setChooser(null), setMenu(null), wrap.current?.focus())}
          onNodeClick={() => (setMenu(null), wrap.current?.focus())}
          connectionMode={ConnectionMode.Loose}
          connectionRadius={28}
          deleteKeyCode={null}
          multiSelectionKeyCode={["Shift", "Meta", "Control"]}
          selectionOnDrag={false}
          minZoom={0.05}
          maxZoom={3}
          snapToGrid={snapGrid}
          snapGrid={[5, 5]}
          elevateNodesOnSelect={false}
          proOptions={{ hideAttribution: true }}
          aria-label={t("Diagram canvas: {name}", { name: view.name })}
        >
          <Background gap={20} />
          {(guides.x !== undefined || guides.y !== undefined) && (
            <ViewportPortal>
              {guides.x !== undefined && (
                <div style={{ position: "absolute", left: guides.x, top: -4000, width: 1, height: 8000, background: "var(--accent)", opacity: 0.7, pointerEvents: "none" }} />
              )}
              {guides.y !== undefined && (
                <div style={{ position: "absolute", left: -4000, top: guides.y, width: 8000, height: 1, background: "var(--accent)", opacity: 0.7, pointerEvents: "none" }} />
              )}
            </ViewportPortal>
          )}
          {registry.viewpoint(view.notation, view.viewpoint)?.timeline && (
            <ViewportPortal>
              <div aria-label={t("Timeline")} data-testid="timeline" style={{ position: "absolute", left: -100, top: -46, width: 6000, pointerEvents: "none", color: "var(--muted)", fontSize: 12 }}>
                <div style={{ borderTop: "2px dashed var(--muted)", position: "relative" }}>
                  <svg width="10" height="10" viewBox="0 0 10 10" style={{ position: "absolute", right: -8, top: -6 }} aria-hidden>
                    <path d="M2 1L9 5L2 9Z" fill="currentColor" />
                  </svg>
                </div>
                <span className="inline-flex items-center gap-1">
                  {t("time")}
                  <svg width="12" height="10" viewBox="0 0 12 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M1 5H10M7 2L10.5 5L7 8" />
                  </svg>
                </span>
              </div>
            </ViewportPortal>
          )}
          {!presenting && <Controls showInteractive={false} position="bottom-left" />}
          {!presenting && showMinimap && <MiniMap pannable zoomable position="bottom-right" nodeColor="var(--border-strong)" nodeBorderRadius={3} maskColor="color-mix(in srgb, var(--bg) 60%, transparent)" ariaLabel={t("Minimap")} />}
        </ReactFlow>
      </CanvasContext.Provider>
      {overlay && !presenting && (
        <div className="overlay-banner" role="status" data-testid="overlay-banner">
          {overlay.title} <button className="btn ghost sm" onClick={() => set({ overlay: undefined })}>{t("Clear")}</button>
        </div>
      )}
      {chooser && <Chooser {...chooser} onClose={() => (setChooser(null), wrap.current?.focus())} />}
      {menu && <ContextMenu {...menu} onClose={() => (setMenu(null), wrap.current?.focus())} />}
      <div id="canvas-live" aria-live="polite" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }} />
    </div>
  );
}

export function Canvas({ viewId }: { viewId: Id }) {
  return (
    <ReactFlowProvider key={viewId}>
      <Inner viewId={viewId} />
    </ReactFlowProvider>
  );
}
