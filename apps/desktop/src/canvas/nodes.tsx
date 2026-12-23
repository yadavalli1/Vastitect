import { memo, useContext, useEffect, useRef, useState } from "react";
import { Handle, NodeResizer, Position, useConnection, type Node, type NodeProps } from "@xyflow/react";
import { Minus, Plus } from "lucide-react";
import { presentationType, resolveLook, type Id } from "@vastitecture/core";
import { contrastInk, parseIconPath, shapeGeom } from "@vastitecture/render";
import { app, dispatch, model, registry, set, useApp, useModel } from "../state";
import { renameElement, toggleCollapse } from "../ops";
import { t } from "../i18n";
import { CanvasContext } from "./context";

export const focusCanvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true });

export type ShapeNodeData = { viewId: Id; notation: string; hasKids: boolean; canExpand: boolean; collapsed: boolean; fill?: string };
export type ShapeNodeType = Node<ShapeNodeData, "shape">;

function RenameInput({ id, name }: { id: Id; name: string }) {
  const [value, setValue] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  const mounted = useRef(performance.now());
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  // Ending the edit moves focus to the canvas, which blurs this input before it unmounts:
  // the first ending wins, so Escape's blur cannot turn into a commit.
  const ended = useRef(false);
  const done = (commit: boolean) => {
    if (ended.current) return;
    ended.current = true;
    if (commit) renameElement(id, value);
    if (app.getState().renaming === id) set({ renaming: undefined });
    focusCanvas();
  };
  // The canvas may hide or remount a freshly created node while it measures it, which blurs the field;
  // that must not end the rename. If the field is still here afterwards it gets the focus back, unless
  // the user moved on to something else, which ends the rename as at any other time.
  const settle = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(settle.current), []);
  const latest = useRef(done);
  latest.current = done;
  const onBlur = () => {
    if (!ref.current?.isConnected) return;
    const early = 300 - (performance.now() - mounted.current);
    if (early <= 0) return done(true);
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const field = ref.current;
      if (!field?.isConnected || document.activeElement === field) return;
      if (document.activeElement && document.activeElement !== document.body) latest.current(true);
      else field.focus();
    }, early);
  };
  return (
    <input
      ref={ref}
      className="input nodrag nopan"
      aria-label={t("Element name")}
      // The label around it is coloured for the node's fill; the field has its own theme background.
      style={{ pointerEvents: "all", textAlign: "center", fontWeight: 600, color: "var(--text)" }}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={onBlur}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") done(true);
        if (e.key === "Escape") {
          e.preventDefault();
          done(false);
        }
      }}
    />
  );
}

/** One renderer for every notation: the pack's declarative shape decides how the element looks. */
export const ShapeNode = memo(function ShapeNode({ id, data, selected, width, height }: NodeProps<ShapeNodeType>) {
  const el = useModel((ws) => ws.elements[id]);
  const mappings = useModel((ws) => ws.mappings);
  const renaming = useApp((s) => s.renaming === id);
  const { highlight, overlay } = useContext(CanvasContext);
  const connecting = useConnection((c) => c.inProgress);
  const presenting = useApp((s) => s.presenting);
  if (!el) return null;
  const w = width ?? 150;
  const h = height ?? 80;
  void mappings; // re-render when the mapping table changes
  const type = presentationType(model.state, el, data.notation, registry) ?? el.type;
  const def = registry.elementType(type) ?? registry.elementType(el.type);
  const look = resolveLook(def, el.properties);
  const g = shapeGeom(look.shape, w, h);
  const fill = data.fill ?? look.fill;
  const ink = fill && !g.dashed ? contrastInk(fill, "#0f172a") : "var(--text)";
  const iconD = parseIconPath(look.icon);
  const top = g.top || def?.container === true || data.hasKids;
  const tech = typeof el.properties.technology === "string" ? el.properties.technology : "";
  const dim = highlight && !highlight.has(id);
  const label = `${def?.name ?? el.type}: ${el.name}`;
  return (
    <div className={`vnode${dim ? " dim" : ""}${overlay?.elements[id] ? ` tone-${overlay.elements[id].tone}` : ""}`} role="group" aria-label={label} data-element={id} data-type={type}>
      <NodeResizer
        isVisible={!!selected && !presenting}
        minWidth={40}
        minHeight={30}
        onResizeEnd={(_, p) =>
          dispatch(
            {
              type: "updateNodes",
              view: data.viewId,
              nodes: [{ element: id, x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.width), h: Math.round(p.height) }],
            },
            t("Resize"),
          )
        }
      />
      <svg width={w} height={h} style={{ position: "absolute", inset: 0, overflow: "visible" }} aria-hidden>
        {g.parts.map((p, i) =>
          p.role === "shade" ? (
            <path key={i} d={p.d} fill="#000" fillOpacity={0.15} />
          ) : (
            <path
              key={i}
              className="shape-body"
              d={p.d}
              fill={p.role === "detail" || g.dashed ? "transparent" : fill ?? "var(--node-fill)"}
              stroke="var(--node-stroke)"
              strokeWidth={1.5}
              strokeDasharray={g.dashed ? "6 4" : undefined}
            />
          ),
        )}
      </svg>
      <div
        className={`vnode-label${top ? " top" : ""}`}
        style={{ left: g.label.x, top: g.label.y, width: g.label.w, height: g.label.h, color: ink }}
      >
        {renaming ? (
          <RenameInput id={id} name={el.name} />
        ) : (
          <>
            <span className="vnode-name">{el.name}</span>
            {look.badge && <span className="vnode-badge">[{look.badge}{tech ? `: ${tech}` : ""}]</span>}
            {!top && el.description && h > 105 && <span className="vnode-desc">{el.description}</span>}
          </>
        )}
      </div>
      {overlay?.elements[id]?.badge && <span className={`vnode-mark tone-${overlay.elements[id].tone}`}>{overlay.elements[id].badge}</span>}
      {iconD && w >= 44 && h >= 28 && (
        <span className="vnode-icon" style={{ color: ink }} aria-hidden>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
            <path d={iconD} />
          </svg>
        </span>
      )}
      {(data.hasKids || data.canExpand) && (
        <button
          className="vnode-toggle nodrag"
          aria-label={data.collapsed || !data.hasKids ? t("Expand") : t("Collapse")}
          onClick={(e) => {
            e.stopPropagation();
            toggleCollapse(data.viewId, id);
          }}
        >
          {data.collapsed || !data.hasKids ? <Plus size={11} strokeWidth={2.2} aria-hidden /> : <Minus size={11} strokeWidth={2.2} aria-hidden />}
        </button>
      )}
      {[Position.Top, Position.Right, Position.Bottom, Position.Left].map((p) => (
        <Handle key={p} id={p} className="vnode-handle" type="source" position={p} />
      ))}
      <Handle id="in" className="vnode-target" type="target" position={Position.Top} isConnectableStart={false} style={{ pointerEvents: connecting ? "all" : "none" }} />
    </div>
  );
});

export type NoteNodeType = Node<{ viewId: Id; kind: string; text: string }, "annotation">;

export const AnnotationNode = memo(function AnnotationNode({ id, data, selected, width, height }: NodeProps<NoteNodeType>) {
  const [editing, setEditing] = useState(false);
  const presenting = useApp((s) => s.presenting);
  const annId = id.startsWith("ann:") ? id.slice(4) : id;
  const update = (patch: object) => {
    const cur = model.state.views[data.viewId]?.annotations.find((a) => a.id === annId);
    if (cur) dispatch({ type: "putAnnotation", view: data.viewId, annotation: { ...cur, ...patch } }, t("Edit annotation"));
  };
  const cls = data.kind === "note" ? "vnode-sticky" : undefined;
  const style: React.CSSProperties =
    data.kind === "group"
      ? { border: "1.5px dashed var(--muted)", borderRadius: 6 }
      : data.kind === "note"
        ? { borderRadius: "var(--radius)", boxShadow: "var(--shadow-sm)" }
        : {};
  return (
    <div className={cls} style={{ width: width ?? 160, height: height ?? 60, padding: 8, fontSize: 12, whiteSpace: "pre-wrap", ...style }} onDoubleClick={() => !presenting && setEditing(true)} aria-label={t("Annotation")}>
      <NodeResizer
        isVisible={!!selected && !presenting}
        minWidth={40}
        minHeight={20}
        onResizeEnd={(_, p) => update({ x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.width), h: Math.round(p.height) })}
      />
      {editing ? (
        <textarea
          autoFocus
          className="nodrag nopan"
          style={{ width: "100%", height: "100%", background: "transparent", border: 0, resize: "none", color: "inherit" }}
          defaultValue={data.text}
          onKeyDown={(e) => e.stopPropagation()}
          onBlur={(e) => {
            setEditing(false);
            if (e.target.value !== data.text) update({ text: e.target.value });
          }}
        />
      ) : (
        data.text
      )}
    </div>
  );
});
