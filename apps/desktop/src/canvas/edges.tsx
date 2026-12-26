import { memo, useContext, useEffect, useRef, useState } from "react";
import { EdgeLabelRenderer, useInternalNode, useReactFlow, useStoreApi, type Edge, type EdgeProps } from "@xyflow/react";
import type { Id } from "@vastitecture/core";
import { dashArray, edgePoints, endLabelPoint, labelLane, labelPoint, markerGeom, parallelWaypoint, pointsToPath, type Point } from "@vastitecture/render";
import { dispatch, model, registry, useApp, useModel } from "../state";
import { followPointer } from "../ui";
import { t } from "../i18n";
import { CanvasContext } from "./context";

export type ModelEdgeData = {
  viewId?: Id;
  relationship?: Id;
  implied?: boolean;
  via?: number;
  order?: number;
  waypoints?: Point[];
  parallelIndex?: number;
  parallelTotal?: number;
};
export type ModelEdgeType = Edge<ModelEdgeData, "model">;

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const proj = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + proj * dx), p.y - (a.y + proj * dy));
}

function insertSegmentIndex(pts: Point[], p: Point): number {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = distToSegment(p, pts[i], pts[i + 1]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Floating edge: clipped to the node borders, with parallel separation, interactive bend points, line style and markers. */
export const ModelEdge = memo(function ModelEdge({ source, target, data, selected }: EdgeProps<ModelEdgeType>) {
  const s = useInternalNode(source);
  const tg = useInternalNode(target);
  const rel = useModel((ws) => (data?.relationship ? ws.relationships[data.relationship] : undefined));
  const { highlight, overlay } = useContext(CanvasContext);
  const rf = useReactFlow();
  const flow = useStoreApi();
  const presenting = useApp((st) => st.presenting);
  const [dragWps, setDragWps] = useState<Point[] | null>(null);
  const stopDrag = useRef<() => void>();
  useEffect(() => () => stopDrag.current?.(), []);

  if (!s || !tg) return null;
  const rect = (n: NonNullable<typeof s>) => ({
    x: n.internals.positionAbsolute.x,
    y: n.internals.positionAbsolute.y,
    w: n.measured.width ?? n.width ?? 0,
    h: n.measured.height ?? n.height ?? 0,
  });
  const sr = rect(s);
  const tr = rect(tg);
  const explicitWps = dragWps ?? data?.waypoints;
  const autoWp = !explicitWps?.length && (data?.parallelTotal ?? 1) > 1 ? parallelWaypoint(sr, tr, data?.parallelIndex ?? 0, data!.parallelTotal!) : undefined;
  const effectiveWps = explicitWps?.length ? explicitWps : autoWp ? [autoWp] : undefined;
  const pts = edgePoints(sr, tr, effectiveWps);
  const def = rel ? registry.relationshipType(rel.type) : undefined;
  const stroke = selected ? "var(--accent)" : "var(--node-stroke)";
  const dim = highlight && !(highlight.has(source) && highlight.has(target));
  const markers = [
    markerGeom(data?.implied ? "open" : def?.targetMarker ?? "arrow", pts[pts.length - 1], pts[pts.length - 2]),
    markerGeom(def?.sourceMarker, pts[0], pts[1]),
  ];
  const text = data?.implied
    ? ""
    : [data?.order !== undefined ? `${data.order}.` : "", rel?.label ?? "", rel?.technology ? `[${rel.technology}]` : ""].filter(Boolean).join(" ");
  // The canvas label is 11px text with 5px side padding.
  const mid =
    text &&
    labelPoint(pts, text.length * 6.5 + 12, 17, {
      ends: [sr, tr],
      others: [...flow.getState().nodeLookup.values()].filter((n) => n.type === "shape").map(rect),
      lane: explicitWps?.length ? 0 : labelLane(data?.parallelIndex ?? 0, data?.parallelTotal ?? 1),
    });
  const ends = def?.endLabels;
  const d = pointsToPath(pts);
  const canEditWaypoints = !presenting && !data?.implied && !!data?.relationship && !!data?.viewId;

  const onAddWaypoint = (e: React.MouseEvent) => {
    if (!canEditWaypoints) return;
    e.stopPropagation();
    const view = model.state.views[data!.viewId!];
    const cur = view?.edges.find((edge) => edge.relationship === data!.relationship);
    if (!cur) return;
    const flowPos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const pt = { x: Math.round(flowPos.x), y: Math.round(flowPos.y) };
    const base = [...(cur.waypoints ?? [])];
    const idx = base.length ? insertSegmentIndex(pts, pt) : 0;
    base.splice(idx, 0, pt);
    dispatch({ type: "putEdge", view: data!.viewId!, edge: { ...cur, waypoints: base } }, t("Add bend point"));
  };

  return (
    <g
      role="img"
      className={`vedge${dim ? " dim" : ""}${rel && overlay?.relationships?.[rel.id] ? ` tone-${overlay.relationships[rel.id]}` : ""}`}
      aria-label={rel ? `${def?.name ?? rel.type}${rel.label ? `: ${rel.label}` : ""}` : t("implied relationship")}
    >
      <path d={d} fill="none" stroke="transparent" strokeWidth={14} className="react-flow__edge-interaction" onDoubleClick={onAddWaypoint} />
      <path d={d} fill="none" stroke={stroke} strokeWidth={selected ? 2.2 : 1.3} strokeDasharray={data?.implied ? "2 4" : dashArray(def?.line)} />
      {markers.map((m, i) => m && <path key={i} d={m.d} stroke={stroke} strokeWidth={1.3} fill={m.fill === "stroke" ? stroke : m.fill === "bg" ? "var(--bg)" : "none"} />)}
      <EdgeLabelRenderer>
        {mid && (
          <div className="vedge-label nodrag nopan" onDoubleClick={onAddWaypoint} style={{ transform: `translate(-50%,-50%) translate(${mid.x}px,${mid.y}px)`, opacity: dim ? 0.15 : 1 }}>
            {text}
          </div>
        )}
        {selected &&
          canEditWaypoints &&
          (explicitWps ?? []).map((wp, i) => (
            <div
              key={i}
              role="button"
              tabIndex={0}
              aria-label={t("Bend point")}
              data-testid="edge-waypoint"
              className="edge-waypoint nodrag nopan"
              title={t("Drag to bend edge, double-click to remove")}
              style={{ left: wp.x, top: wp.y }}
              onPointerDown={(e) => {
                if (e.button !== 0 || !data?.relationship || !data?.viewId) return;
                e.preventDefault();
                e.stopPropagation();
                const base = [...(data.waypoints ?? [])];
                const from = { x: e.clientX, y: e.clientY };
                let latest: Point[] | undefined;
                stopDrag.current?.();
                stopDrag.current = followPointer(
                  e.pointerId,
                  (ev) => {
                    // A click is not a move: the point would jump to where the pointer happens to be.
                    if (!latest && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 3) return;
                    const flowPos = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
                    latest = base.map((p, idx) => (idx === i ? { x: Math.round(flowPos.x), y: Math.round(flowPos.y) } : p));
                    setDragWps(latest);
                  },
                  (released) => {
                    setDragWps(null);
                    if (!released || !latest || (latest[i].x === base[i].x && latest[i].y === base[i].y)) return;
                    const view = model.state.views[data.viewId!];
                    const cur = view?.edges.find((edge) => edge.relationship === data.relationship);
                    if (cur) dispatch({ type: "putEdge", view: data.viewId!, edge: { ...cur, waypoints: latest } }, t("Move bend point"));
                  },
                );
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                const view = model.state.views[data!.viewId!];
                const cur = view?.edges.find((edge) => edge.relationship === data!.relationship);
                if (!cur) return;
                const next = (cur.waypoints ?? []).filter((_, idx) => idx !== i);
                dispatch({ type: "putEdge", view: data!.viewId!, edge: { ...cur, waypoints: next.length ? next : undefined } }, t("Remove bend point"));
              }}
            />
          ))}
        {!data?.implied &&
          (["source", "target"] as const).map((end) => {
            const m = rel?.multiplicity?.[end];
            if (!m) return null;
            // The canvas label is 11px text with 5px side padding; role end labels sit 16px in.
            const p = endLabelPoint(pts, end, { w: m.length * 6.5 + 12, h: 17 }, { avoid: [sr, tr], from: ends ? 30 : 0 });
            return (
              <div key={end} className="vedge-label vedge-multiplicity nodrag nopan" data-testid={`multiplicity-${end}`} style={{ transform: `translate(-50%,-50%) translate(${p.x}px,${p.y}px)`, opacity: dim ? 0.15 : 1 }}>
                {m}
              </div>
            );
          })}
        {ends &&
          [0, 1].map((i) => {
            const a = i ? pts[pts.length - 1] : pts[0];
            const b = i ? pts[pts.length - 2] : pts[1];
            const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
            const x = a.x + ((b.x - a.x) / len) * 16;
            const y = a.y + ((b.y - a.y) / len) * 16;
            return (
              <div key={i} className="vedge-label" style={{ transform: `translate(-50%,-50%) translate(${x}px,${y}px)`, fontWeight: 700, border: "1px solid var(--node-stroke)" }}>
                {ends[i]}
              </div>
            );
          })}
      </EdgeLabelRenderer>
    </g>
  );
});
