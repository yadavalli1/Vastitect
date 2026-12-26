import type { Marker, ShapeKind } from "@vastitecture/core";

export interface ShapePart {
  d: string;
  /** body: filled + stroked. detail: stroked only. shade: darker overlay. */
  role: "body" | "detail" | "shade";
}
export interface ShapeGeom {
  parts: ShapePart[];
  /** Box the label is centred in. */
  label: { x: number; y: number; w: number; h: number };
  /** Label anchored to the top (containers). */
  top?: boolean;
  dashed?: boolean;
}

const rr = (x: number, y: number, w: number, h: number, r: number) => {
  r = Math.min(r, w / 2, h / 2);
  return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
};
const ell = (cx: number, cy: number, rx: number, ry: number) => `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
const poly = (pts: [number, number][]) => "M" + pts.map((p) => `${p[0]} ${p[1]}`).join("L") + "Z";

/** Geometry for a declarative shape at a given size. Shared by the canvas and the SVG exporter. */
export function shapeGeom(kind: ShapeKind, w: number, h: number): ShapeGeom {
  const full = { x: 6, y: 4, w: w - 12, h: h - 8 };
  switch (kind) {
    case "rounded":
      return { parts: [{ d: rr(0, 0, w, h, 12), role: "body" }], label: full };
    case "pill":
      return { parts: [{ d: rr(0, 0, w, h, h / 2), role: "body" }], label: full };
    case "ellipse":
      return { parts: [{ d: ell(w / 2, h / 2, w / 2, h / 2), role: "body" }], label: { x: w * 0.15, y: h * 0.15, w: w * 0.7, h: h * 0.7 } };
    case "diamond":
      return { parts: [{ d: poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]), role: "body" }], label: { x: w * 0.2, y: h * 0.25, w: w * 0.6, h: h * 0.5 } };
    case "person": {
      const r = Math.min(w, h) * 0.19;
      const top = r * 1.7;
      return {
        parts: [
          { d: rr(0, top, w, h - top, 14), role: "body" },
          { d: ell(w / 2, r, r, r), role: "body" },
        ],
        label: { x: 6, y: top + r * 0.35, w: w - 12, h: h - top - r * 0.35 - 4 },
      };
    }
    case "cylinder": {
      const ry = Math.min(12, h * 0.15);
      return {
        parts: [
          { d: `M0 ${ry}A${w / 2} ${ry} 0 0 1 ${w} ${ry}V${h - ry}A${w / 2} ${ry} 0 0 1 0 ${h - ry}Z`, role: "body" },
          { d: `M0 ${ry}A${w / 2} ${ry} 0 0 0 ${w} ${ry}`, role: "detail" },
        ],
        label: { x: 6, y: ry * 2, w: w - 12, h: h - ry * 3 },
      };
    }
    case "hexagon": {
      const o = Math.min(w * 0.18, 24);
      return { parts: [{ d: poly([[o, 0], [w - o, 0], [w, h / 2], [w - o, h], [o, h], [0, h / 2]]), role: "body" }], label: { x: o, y: 4, w: w - 2 * o, h: h - 8 } };
    }
    case "octagon": {
      const o = Math.min(w, h) * 0.22;
      return { parts: [{ d: poly([[o, 0], [w - o, 0], [w, o], [w, h - o], [w - o, h], [o, h], [0, h - o], [0, o]]), role: "body" }], label: full };
    }
    case "note": {
      const f = Math.min(16, w / 4, h / 4);
      return {
        parts: [
          { d: poly([[0, 0], [w - f, 0], [w, f], [w, h], [0, h]]), role: "body" },
          { d: `M${w - f} 0V${f}H${w}`, role: "detail" },
        ],
        label: full,
      };
    }
    case "folder": {
      const t = Math.min(14, h / 4);
      return {
        parts: [{ d: `M0 0H${w * 0.4}L${w * 0.4 + t} ${t}H${w}V${h}H0Z`, role: "body" }, { d: `M0 ${t}H${w * 0.4 + t}`, role: "detail" }],
        label: { x: 6, y: t + 2, w: w - 12, h: h - t - 6 },
        top: true,
      };
    }
    case "component":
      return {
        parts: [
          { d: rr(8, 0, w - 8, h, 3), role: "body" },
          { d: rr(0, h * 0.2, 16, 9, 1), role: "body" },
          { d: rr(0, h * 0.2 + 16, 16, 9, 1), role: "body" },
        ],
        label: { x: 20, y: 4, w: w - 26, h: h - 8 },
      };
    case "parallelogram": {
      const o = Math.min(18, w / 5);
      return { parts: [{ d: poly([[o, 0], [w, 0], [w - o, h], [0, h]]), role: "body" }], label: { x: o, y: 4, w: w - 2 * o, h: h - 8 } };
    }
    case "node3d": {
      const o = Math.min(10, w / 8, h / 8);
      return {
        parts: [
          { d: poly([[0, o], [o, 0], [w, 0], [w, h - o], [w - o, h], [0, h]]), role: "body" },
          { d: `M0 ${o}H${w - o}V${h}M${w - o} ${o}L${w} 0`, role: "detail" },
        ],
        label: { x: 6, y: o + 2, w: w - o - 12, h: h - o - 6 },
        top: true,
      };
    }
    case "chevron": {
      const o = Math.min(18, w / 5);
      return { parts: [{ d: poly([[0, 0], [w - o, 0], [w, h / 2], [w - o, h], [0, h], [o, h / 2]]), role: "body" }], label: { x: o, y: 4, w: w - 2 * o, h: h - 8 } };
    }
    case "document":
    case "wave": {
      const a = Math.min(10, h / 6);
      return {
        parts: [{ d: `M0 0H${w}V${h - a}C${w * 0.75} ${h - 3 * a} ${w * 0.25} ${h + a} 0 ${h - a}Z`, role: "body" }],
        label: { x: 6, y: 4, w: w - 12, h: h - 2 * a - 6 },
      };
    }
    case "group":
      return { parts: [{ d: rr(0, 0, w, h, 6), role: "body" }], label: { x: 8, y: 4, w: w - 16, h: h - 8 }, top: true, dashed: true };
    case "sticky":
      return { parts: [{ d: rr(0, 0, w, h, 2), role: "body" }, { d: poly([[w - 14, h], [w, h - 14], [w, h]]), role: "shade" }], label: full };
    case "rect":
    default:
      return { parts: [{ d: rr(0, 0, w, h, 2), role: "body" }], label: full };
  }
}

export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point {
  w: number;
  h: number;
}

/** Point where the segment from the rect centre towards `to` crosses the rect border. */
export function borderPoint(r: Rect, to: Point): Point {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = to.x - cx;
  const dy = to.y - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const s = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity);
  return { x: cx + dx * s, y: cy + dy * s };
}

const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Poly-line for an edge between two rects through optional waypoints, clipped to the borders. */
export function edgePoints(source: Rect, target: Rect, waypoints: Point[] = []): Point[] {
  const first = waypoints[0] ?? centre(target);
  const last = waypoints[waypoints.length - 1] ?? centre(source);
  return [borderPoint(source, first), ...waypoints, borderPoint(target, last)];
}

/** Group edges sharing the same unordered endpoint pair so parallel or bidirectional edges separate cleanly. */
export function parallelEdgeGroups(edges: { source: string; target: string }[]): { index: number; total: number }[] {
  const buckets = new Map<string, number[]>();
  edges.forEach((e, i) => {
    const key = e.source < e.target ? `${e.source}\0${e.target}` : `${e.target}\0${e.source}`;
    const list = buckets.get(key) ?? [];
    list.push(i);
    buckets.set(key, list);
  });
  const out = edges.map(() => ({ index: 0, total: 1 }));
  for (const list of buckets.values()) {
    list.forEach((edgeIdx, index) => {
      out[edgeIdx] = { index, total: list.length };
    });
  }
  return out;
}

/** Virtual midpoint for an edge without manual waypoints when multiple edges connect the same two nodes. */
export function parallelWaypoint(source: Rect, target: Rect, index: number, total: number, gap = 28): Point | undefined {
  if (total <= 1) return undefined;
  const cs = centre(source);
  const ct = centre(target);
  const swap = !(cs.x < ct.x || (cs.x === ct.x && cs.y <= ct.y));
  const p0 = swap ? ct : cs;
  const p1 = swap ? cs : ct;
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return undefined;
  const offset = (index - (total - 1) / 2) * gap;
  if (Math.abs(offset) < 0.01) return undefined;
  const nx = -dy / len;
  const ny = dx / len;
  return { x: Math.round((p0.x + p1.x) / 2 + nx * offset), y: Math.round((p0.y + p1.y) / 2 + ny * offset) };
}

export const pointsToPath = (pts: Point[]) => "M" + pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L");

const pathLength = (pts: Point[]) => pts.reduce((sum, p, i) => (i ? sum + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);

/** The point `dist` along a path from its start. */
function pointAlong(pts: Point[], dist: number): Point {
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (dist <= seg && seg > 0) {
      const t = dist / seg;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
    }
    dist -= seg;
  }
  return pts[0];
}

export const midPoint = (pts: Point[]): Point => pointAlong(pts, pathLength(pts) / 2);

/**
 * What a label of an edge between `ends` should keep off, from the nodes in a diagram. A container around
 * an end is not in the way, since the edge itself is drawn inside it, but its title (top left) and its
 * collapse button (bottom left) are.
 */
function obstacles(ends: Rect[], nodes: Rect[] = []): Rect[] {
  return nodes.flatMap((o) => {
    if (!ends.some((r) => o.x <= r.x && o.y <= r.y && o.x + o.w >= r.x + r.w && o.y + o.h >= r.y + r.h)) return [o];
    if (ends.some((r) => o.x === r.x && o.y === r.y && o.w === r.w && o.h === r.h)) return []; // the end itself
    return [{ x: o.x, y: o.y, w: Math.min(o.w, 160), h: 32 }, { x: o.x, y: o.y + o.h - 28, w: 28, h: 28 }];
  });
}

/**
 * Where to centre a w×h label on an edge: on its line, as near the middle as the nodes in `others`
 * allow. When it would cover so much of a short edge that its line and arrowhead could not be seen
 * (two stacked boxes a small gap apart), or would cover one of the nodes it joins (`ends`), the label
 * goes to the nearest spot beside the line that is clear of both ends (#85, #98) and, where there is
 * room, of the others. Edges that share both ends are placed together, by `parallelLabels`.
 */
export function labelPoint(pts: Point[], w: number, h: number, opts: { ends?: Rect[]; others?: Rect[] } = {}): Point {
  const total = pathLength(pts);
  const m = pointAlong(pts, total / 2);
  let seg = { dx: 0, dy: 0, len: 0 };
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x, dy = pts[i].y - pts[i - 1].y, len = Math.hypot(dx, dy);
    if (len > seg.len) seg = { dx, dy, len };
  }
  if (!seg.len) return m;
  const [ux, uy] = [seg.dx / seg.len, seg.dy / seg.len];
  const ends = opts.ends ?? [];
  const others = obstacles(ends, opts.others);
  const hits = (c: Point, rects: Rect[], gap: number) =>
    rects.some((r) => c.x + w / 2 + gap > r.x && c.x - w / 2 - gap < r.x + r.w && c.y + h / 2 + gap > r.y && c.y - h / 2 - gap < r.y + r.h);

  // On the line, leaving at least 14px of it visible on each side for the line and its arrowhead.
  const slack = (total - 28 - (Math.abs(ux) * w + Math.abs(uy) * h)) / 2;
  const onLine = slack >= 0 && !hits(m, ends, 2);
  if (onLine)
    for (let d = 0; d <= slack; d += 4)
      for (const side of [1, -1]) {
        const p = pointAlong(pts, total / 2 + d * side);
        if (!hits(p, ends, 2) && !hits(p, others, 2)) return p;
      }

  // Beside the line: straight away from it, or level with or above/below its middle, whichever is nearest.
  const across = Math.abs(uy) * w + Math.abs(ux) * h;
  const directions = [{ x: -uy, y: ux }, { x: 1, y: 0 }, { x: 0, y: 1 }].flatMap((d) => {
    const away = Math.abs(d.y * ux - d.x * uy);
    return away < 0.2 ? [] : [1, -1].map((side) => ({ x: d.x * side, y: d.y * side, from: (across / 2 + 6) / away }));
  });
  const nearest = Math.min(...directions.map((d) => d.from));
  // Far enough to pass either end, whatever the angle.
  const reach = nearest + w + h + ends.reduce((sum, r) => sum + r.w + r.h, 0);
  let clearOfEnds: Point | undefined;
  for (let off = nearest; off <= reach; off += 4)
    for (const d of directions) {
      const p = { x: m.x + d.x * off, y: m.y + d.y * off };
      if (off < d.from || hits(p, ends, 4)) continue;
      if (!hits(p, others, 4)) return p;
      clearOfEnds ??= p;
    }
  return onLine ? m : (clearOfEnds ?? { x: m.x - uy * nearest, y: m.y + ux * nearest });
}

type Segment = [Point, Point];

/** Whether a segment touches a rectangle grown by `gap` on every side. */
function segmentHits([a, b]: Segment, r: Rect, gap = 0): boolean {
  let t0 = 0, t1 = 1;
  for (const [p, d, lo, hi] of [[a.x, b.x - a.x, r.x - gap, r.x + r.w + gap], [a.y, b.y - a.y, r.y - gap, r.y + r.h + gap]]) {
    if (Math.abs(d) < 1e-9) {
      if (p <= lo || p >= hi) return false;
      continue;
    }
    const u = (lo - p) / d, v = (hi - p) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
  }
  return t0 < t1;
}

function segmentsCross([a, b]: Segment, [c, d]: Segment): boolean {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);
}

const segmentsOf = (pts: Point[]): Segment[] => pts.slice(1).map((p, i) => [pts[i], p]);

export interface PlacedLabel {
  /** Centre of the label. */
  at: Point;
  /** From a point on the label's own edge to the label, when the label does not sit on its edge. */
  leader?: Segment;
}

/**
 * Where to put the labels of parallel edges: edges between the same two nodes, a small distance apart.
 * A label goes on its own line where it fits there without covering the others. Otherwise it is moved
 * clear of the nodes and joined to its line by a `leader`, because distance alone no longer tells which
 * line it names. All labels are placed together, so that one does not block the way of the next.
 */
export function parallelLabels(edges: { pts: Point[]; w: number; h: number }[], opts: { ends: Rect[]; others?: Rect[] }): (PlacedLabel | undefined)[] {
  const blocked = [...opts.ends, ...obstacles(opts.ends, opts.others)];
  const lines = edges.map((e) => segmentsOf(e.pts));
  const reach = opts.ends.reduce((sum, r) => sum + r.w + r.h, 0);
  const boxAt = (c: Point, w: number, h: number): Rect => ({ x: c.x - w / 2, y: c.y - h / 2, w, h });
  const overlap = (a: Rect, b: Rect, gap: number) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
  const covered = (box: Rect, except = -1) => lines.filter((l, i) => i !== except && l.some((seg) => segmentHits(seg, box, 2))).length;

  type Align = "middle" | "after" | "before";
  const attempt = (order: number[], align: Align, offArrows: boolean) => {
    const out: (PlacedLabel | undefined)[] = edges.map(() => undefined);
    const boxes: Rect[] = [];
    const leaders: Segment[] = [];
    let total = 0;
    for (const i of order) {
      const { pts, w, h } = edges[i];
      let best: { cost: number; label: PlacedLabel; box: Rect } | undefined;
      const offer = (cost: number, at: Point, leader?: Segment) => {
        if (best && cost >= best.cost) return;
        const box = boxAt(at, w, h);
        if (blocked.some((r) => overlap(box, r, leader ? 4 : 2)) || boxes.some((r) => overlap(box, r, 4)) || leaders.some((l) => segmentHits(l, box, 3))) return;
        cost += 60 * covered(box, leader ? -1 : i);
        if (!best || cost < best.cost) best = { cost, label: { at, leader }, box };
      };
      const len = pathLength(pts);
      // On the line, with at least 14px of it visible on each side.
      const long = lines[i].reduce((a, b) => (Math.hypot(b[1].x - b[0].x, b[1].y - b[0].y) > Math.hypot(a[1].x - a[0].x, a[1].y - a[0].y) ? b : a));
      const longLen = Math.hypot(long[1].x - long[0].x, long[1].y - long[0].y) || 1;
      const slack = (len - 28 - (Math.abs(long[1].x - long[0].x) * w + Math.abs(long[1].y - long[0].y) * h) / longLen) / 2;
      for (let d = 0; d <= slack; d += 4) for (const side of [1, -1]) offer(d * 0.3, pointAlong(pts, len / 2 + d * side));
      // Beside it, at the end of a leader that leaves the line sideways or straight up or down.
      for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const from = pointAlong(pts, len * f);
        // Not on an arrowhead.
        const nearEnd = Math.min(f, 1 - f) * len < 15 && f !== 0.5 && offArrows ? 25 : 0;
        const near = pointAlong(pts, Math.min(len, len * f + 1));
        for (const dir of [{ x: 0, y: 1 }, { x: 0, y: -1 }, { x: 1, y: 0 }, { x: -1, y: 0 }]) {
          if (Math.abs(dir.x * (near.y - from.y) - dir.y * (near.x - from.x)) < 0.3) continue; // along the line itself
          // Across the leader, the label is centred on it or starts beside it, leaving room for the next leader.
          const across = dir.x ? "y" : "x";
          const shift = align === "middle" ? 0 : ((dir.x ? h : w) / 2 - 6) * (align === "after" ? 1 : -1);
          const prefer = align === "middle" ? Math.abs(f - 0.5) * 4 : 6 - (from[across] - pts[0][across]) * (align === "after" ? 0.05 : -0.05);
          for (let L = 8; L <= reach + w + h; L += 4) {
            const tip = { x: from.x + dir.x * L, y: from.y + dir.y * L };
            const leader: Segment = [from, tip];
            if (blocked.some((r) => segmentHits(leader, r, 1)) || boxes.some((r) => segmentHits(leader, r, 3))) break;
            const cost = 10 + L + prefer + nearEnd + 15 * lines.filter((l, k) => k !== i && l.some((seg) => segmentsCross(leader, seg))).length + 30 * leaders.filter((l) => segmentsCross(leader, l)).length;
            if (best && cost >= best.cost) break;
            const at = { x: tip.x + (dir.x * w) / 2, y: tip.y + (dir.y * h) / 2 };
            at[across] += shift;
            offer(cost, at, leader);
          }
        }
      }
      if (!best) {
        total += 1000;
        const at = labelPoint(pts, w, h, { ends: opts.ends, others: [...(opts.others ?? []), ...boxes] });
        best = { cost: 0, label: { at, leader: [pointAlong(pts, len / 2), at] }, box: boxAt(at, w, h) };
      }
      total += best.cost;
      out[i] = best.label;
      boxes.push(best.box);
      if (best.label.leader) leaders.push(best.label.leader);
    }
    return { total, out };
  };

  const labelled = edges.map((_, i) => i).filter((i) => edges[i].w > 0);
  const middle = (edges.length - 1) / 2;
  const outerFirst = [...labelled].sort((a, b) => Math.abs(b - middle) - Math.abs(a - middle));
  let best: ReturnType<typeof attempt> | undefined;
  // In a very small gap there is only room for every connector when some start at an arrowhead.
  for (const offArrows of [true, false]) {
    for (const align of ["middle", "after", "before"] as const)
      for (const order of [outerFirst, [...outerFirst].reverse()]) {
        const next = attempt(order, align, offArrows);
        if (!best || next.total < best.total) best = next;
        if (best.total < 1) return best.out;
      }
    if (best!.total < 1000) break;
  }
  return best!.out;
}

/**
 * A spot for a new w×h box inside `visible` (the part of the diagram on screen) that overlaps none of
 * `taken`, keeping a gap. Spots nearest the middle of the screen win. When the screen is full, the
 * middle of the screen is returned, so the box is at least visible.
 */
export function findFreeSpot(taken: Rect[], visible: Rect, w: number, h: number, gap = 24, step = 20): Point {
  const inset = 16;
  const minX = visible.x + inset, minY = visible.y + inset;
  const maxX = visible.x + visible.w - inset - w, maxY = visible.y + visible.h - inset - h;
  const cx = visible.x + visible.w / 2 - w / 2, cy = visible.y + visible.h / 2 - h / 2;
  const snap = (v: number) => Math.round(v / step) * step;
  if (maxX < minX || maxY < minY) return { x: snap(cx), y: snap(cy) };
  const free = (x: number, y: number) => taken.every((r) => x + w + gap <= r.x || r.x + r.w + gap <= x || y + h + gap <= r.y || r.y + r.h + gap <= y);
  const spots: Point[] = [];
  for (let y = snap(minY); y <= maxY; y += step) for (let x = snap(minX); x <= maxX; x += step) if (x >= minX && y >= minY) spots.push({ x, y });
  spots.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
  return spots.find((p) => free(p.x, p.y)) ?? { x: snap(cx), y: snap(cy) };
}

/** A box on a diagram and the container it is positioned in (undefined: the view itself). */
export interface FramedRect extends Rect {
  frame?: string;
}

/**
 * How far to move a copy of `moving` (a duplicate or paste) so that it covers nothing already in its
 * container. Beside the originals is tried first, then below, diagonally, left and above; when all
 * are taken the copy goes to the right of everything. `allowInPlace` tries no move at all first
 * (pasting into another view, where the same spot may be free).
 */
export function clearOffset(moving: FramedRect[], obstacles: FramedRect[], gap = 30, allowInPlace = false): Point {
  if (!moving.length) return { x: gap, y: gap };
  const minX = Math.min(...moving.map((r) => r.x)), minY = Math.min(...moving.map((r) => r.y));
  const w = Math.max(...moving.map((r) => r.x + r.w)) - minX, h = Math.max(...moving.map((r) => r.y + r.h)) - minY;
  const dx = w + gap, dy = h + gap;
  const free = (o: Point) =>
    moving.every((m) =>
      obstacles.every((r) => r.frame !== m.frame || m.x + o.x + m.w + gap / 2 <= r.x || r.x + r.w + gap / 2 <= m.x + o.x || m.y + o.y + m.h + gap / 2 <= r.y || r.y + r.h + gap / 2 <= m.y + o.y),
    );
  const candidates: Point[] = [...(allowInPlace ? [{ x: 0, y: 0 }] : []), { x: dx, y: 0 }, { x: 0, y: dy }, { x: dx, y: dy }, { x: -dx, y: 0 }, { x: 0, y: -dy }];
  const hit = candidates.find(free);
  if (hit) return hit;
  const right = Math.max(...[...moving, ...obstacles].map((r) => r.x + r.w));
  return { x: right + gap - minX, y: 0 };
}

/**
 * Where to centre a w×h label at one end of an edge (a multiplicity or role). The label sits beside
 * the line, clear of it and of the end marker, and is slid along the line until it no longer covers
 * any of `avoid` (the nodes the edge joins). Both sides of the line are tried and the one that lets
 * the label sit nearest its end wins, so on a diagonal it does not hug the node border.
 */
export function endLabelPoint(
  pts: Point[],
  end: "source" | "target",
  box: { w: number; h: number },
  opts: { avoid?: Rect[]; from?: number; gap?: number } = {},
): Point {
  const a = end === "source" ? pts[0] : pts[pts.length - 1];
  const b = end === "source" ? pts[1] : pts[pts.length - 2];
  if (!b) return a;
  const gap = opts.gap ?? 4;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
  // Half the label's extent along the line and across it.
  const along = (Math.abs(ux) * box.w + Math.abs(uy) * box.h) / 2;
  const across = (Math.abs(uy) * box.w + Math.abs(ux) * box.h) / 2;
  // Markers are at most 6 either side of the line.
  const side = across + Math.max(gap, 7);
  const t0 = Math.max(opts.from ?? 0, along + gap);
  const tMax = Math.max(t0, len / 2 - along);
  const hits = (c: Point) =>
    (opts.avoid ?? []).some((r) => c.x + box.w / 2 + gap > r.x && c.x - box.w / 2 - gap < r.x + r.w && c.y + box.h / 2 + gap > r.y && c.y - box.h / 2 - gap < r.y + r.h);
  let best: { t: number; p: Point } | undefined;
  for (const dir of [1, -1]) {
    for (let t = t0; t <= tMax + 0.01; t += 2) {
      const p = { x: a.x + ux * t - uy * side * dir, y: a.y + uy * t + ux * side * dir };
      if (hits(p)) continue;
      if (!best || t < best.t) best = { t, p };
      break;
    }
  }
  return best?.p ?? { x: a.x + ux * t0 - uy * side, y: a.y + uy * t0 + ux * side };
}

export interface MarkerGeom {
  d: string;
  /** stroke: filled with the line colour. bg: filled with the background. none: open. */
  fill: "stroke" | "bg" | "none";
}

/** Arrowhead drawn at `tip`, pointing away from `from`. */
export function markerGeom(kind: Marker | undefined, tip: Point, from: Point): MarkerGeom | undefined {
  if (!kind || kind === "none") return undefined;
  const a = Math.atan2(tip.y - from.y, tip.x - from.x);
  const p = (len: number, off: number): string => {
    const x = tip.x - Math.cos(a) * len + Math.sin(a) * off;
    const y = tip.y - Math.sin(a) * len - Math.cos(a) * off;
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  };
  switch (kind) {
    case "arrow":
      return { d: `M${p(11, 4.5)}L${p(0, 0)}L${p(11, -4.5)}Z`, fill: "stroke" };
    case "open":
      return { d: `M${p(11, 5)}L${p(0, 0)}L${p(11, -5)}`, fill: "none" };
    case "half":
      return { d: `M${p(11, 5)}L${p(0, 0)}`, fill: "none" };
    case "triangle":
      return { d: `M${p(13, 6)}L${p(0, 0)}L${p(13, -6)}Z`, fill: "bg" };
    case "diamond":
      return { d: `M${p(0, 0)}L${p(8, 4.5)}L${p(16, 0)}L${p(8, -4.5)}Z`, fill: "bg" };
    case "filledDiamond":
      return { d: `M${p(0, 0)}L${p(8, 4.5)}L${p(16, 0)}L${p(8, -4.5)}Z`, fill: "stroke" };
    case "circle":
    case "filledCircle": {
      const cx = tip.x - Math.cos(a) * 4;
      const cy = tip.y - Math.sin(a) * 4;
      return { d: `M${(cx - 4).toFixed(1)} ${cy.toFixed(1)}a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z`, fill: kind === "circle" ? "bg" : "stroke" };
    }
  }
}

export const dashArray = (line?: "solid" | "dashed" | "dotted") => (line === "dashed" ? "6 4" : line === "dotted" ? "2 4" : undefined);

/** Greedy word wrap using an average glyph width; good enough for labels in exported SVG. */
export function wrapText(text: string, width: number, fontSize = 12): string[] {
  const max = Math.max(4, Math.floor(width / (fontSize * 0.55)));
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/)) {
    if (cur && (cur + " " + word).length > max) {
      lines.push(cur);
      cur = word;
    } else cur = cur ? cur + " " + word : word;
  }
  if (cur) lines.push(cur);
  return lines;
}

const VALID_ICON_PATH_RE = /^[MLHVCSQTAZmlhvcsqtaz0-9.,\s+-]+$/;

/** Extracts an SVG path `d` string from a `"path:..."` icon token, or null otherwise. */
export function parseIconPath(icon: string | undefined): string | null {
  if (!icon || !icon.startsWith("path:")) return null;
  const d = icon.slice(5).trim();
  if (!d || !VALID_ICON_PATH_RE.test(d)) return null;
  return d;
}

/** Red, green and blue (0–1) of a hex (#rgb, #rgba, #rrggbb, #rrggbbaa) or rgb()/rgba() colour, if it is one. */
function parseRgb(color: string): [number, number, number] | undefined {
  const raw = color.trim();
  const fn = /^rgba?\(\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)/i.exec(raw);
  if (fn) {
    const ch = (v: string, pct: string) => Math.min(1, Math.max(0, pct ? Number(v) / 100 : Number(v) / 255));
    return [ch(fn[1], fn[2]), ch(fn[3], fn[4]), ch(fn[5], fn[6])];
  }
  let hex = raw.startsWith("#") ? raw.slice(1) : raw;
  if (/^[0-9a-fA-F]{3,4}$/.test(hex)) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  else if (/^[0-9a-fA-F]{8}$/.test(hex)) hex = hex.slice(0, 6);
  else if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined;
  return [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255];
}

/**
 * Chooses high-contrast slate (#0f172a) or paper (#f8fafc) ink against a fill colour. For a colour
 * it cannot read (a colour name, hsl()), it returns `fallback`: callers pass dark ink there, since
 * custom fills are usually light, rather than the theme's text colour, which is light in dark mode.
 */
export function contrastInk(color: string | undefined, fallback = "#0f172a"): string {
  const rgb = color ? parseRgb(color) : undefined;
  if (!rgb) return fallback;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const L = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  return L > 0.193 ? "#0f172a" : "#f8fafc";
}

