import { describe, expect, it } from "vitest";
import { Registry, emptyWorkspace, makeElement, makeRelationship, makeView } from "@vastitecture/core";
import { markdownToHtml } from "./markdown";
import { clearOffset, contrastInk, edgePoints, endLabelPoint, findFreeSpot, labelPoint, parallelEdgeGroups, parallelLabels, parallelWaypoint, parseIconPath } from "./shapes";
import { viewToSvg } from "./svg";

describe("markdown", () => {
  it("renders the common subset and escapes HTML", () => {
    const html = markdownToHtml("# Title\n\nSome **bold** and `code` with a [link](https://example.com).\n\n- one\n- two\n\n```\n<script>x</script>\n```\n\n<img src=x onerror=alert(1)>");
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">link</a>');
    expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<img");
    expect(markdownToHtml("[x](javascript:alert(1))")).not.toContain("<a");
  });

  it("never lets a link replace the page it is on", () => {
    expect(markdownToHtml("[x](../other.md)")).toContain('target="_blank" rel="noopener noreferrer"');
    expect(markdownToHtml("[x](#part)")).toBe('<p><a href="#part">x</a></p>');
    // "//host" goes to another site while looking like a path in this one
    for (const href of ["//evil.example", "/\\evil.example"]) expect(markdownToHtml(`[x](${href})`)).not.toContain("<a");
    expect(markdownToHtml("[x](/docs/a.md)")).toContain('href="/docs/a.md"');
  });

  it("finishes on headings with Unicode line separators", () => {
    expect(markdownToHtml("# One\u2028two\n\ntext")).toBe("<h1>One\u2028two</h1>\n<p>text</p>");
    expect(markdownToHtml("## a\u2029")).toContain("<h2>");
  });
});

describe("svg export", () => {
  it("draws nodes that are inside each other instead of overflowing the stack", () => {
    const ws = emptyWorkspace();
    const a = makeElement("x:Box", "A"), b = makeElement("x:Box", "B");
    Object.assign(ws.elements, { [a.id]: a, [b.id]: b });
    const at = { x: 0, y: 0, w: 100, h: 50 };
    const v = makeView("x", "V", { nodes: [{ element: a.id, ...at, parent: b.id }, { element: b.id, ...at, parent: a.id }] });
    const svg = viewToSvg(ws, v, new Registry());
    expect(svg).toContain(">A</text>");
    expect(svg).toContain(">B</text>");
  });

  it("draws every node with an accessible label and every edge", () => {
    const reg = new Registry();
    reg.registerPack({ id: "x", name: "X", elementTypes: [{ id: "x:Box", name: "Box", shape: "rect" }], relationshipTypes: [{ id: "x:Uses", name: "Uses" }], viewpoints: [] });
    const ws = emptyWorkspace();
    const a = makeElement("x:Box", "A & B"), b = makeElement("x:Box", "C");
    const r = makeRelationship("x:Uses", a.id, b.id, { label: "calls <api>" });
    ws.elements[a.id] = a;
    ws.elements[b.id] = b;
    ws.relationships[r.id] = r;
    const v = makeView("x", "V", { nodes: [{ element: a.id, x: 0, y: 0, w: 100, h: 50 }, { element: b.id, x: 200, y: 0, w: 100, h: 50 }], edges: [{ relationship: r.id }] });
    const svg = viewToSvg(ws, v, reg);
    expect(svg).toContain('aria-label="Box: A &amp; B"');
    expect(svg).toContain("calls &lt;api&gt;");
    expect(svg.match(/<path d="M/g)!.length).toBeGreaterThanOrEqual(3);
  });

  it("keeps a short edge's line and arrowhead visible beside its label (#85)", () => {
    const reg = new Registry();
    reg.registerPack({ id: "x", name: "X", elementTypes: [{ id: "x:Box", name: "Box", shape: "rect" }], relationshipTypes: [{ id: "x:Uses", name: "Uses" }], viewpoints: [] });
    const ws = emptyWorkspace();
    const a = makeElement("x:Box", "Web"), b = makeElement("x:Box", "Api");
    const r = makeRelationship("x:Uses", a.id, b.id, { label: "Uses" });
    Object.assign(ws.elements, { [a.id]: a, [b.id]: b });
    ws.relationships[r.id] = r;
    // Web straight above Api, 30px apart: the gap a generated container view leaves.
    const v = makeView("x", "V", { nodes: [{ element: a.id, x: 0, y: 0, w: 160, h: 80 }, { element: b.id, x: 0, y: 110, w: 160, h: 80 }], edges: [{ relationship: r.id }] });
    const svg = viewToSvg(ws, v, reg);
    const rect = /<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="16"[^>]*fill-opacity="0.85"/.exec(svg)!;
    const [x, w] = [Number(rect[1]), Number(rect[3])];
    // The vertical line runs at x = 80; the label box is beside it, not over it.
    expect(x > 80 || x + w < 80).toBe(true);
    // The arrowhead is drawn after the label.
    expect(svg.lastIndexOf("<path")).toBeGreaterThan(svg.indexOf('fill-opacity="0.85"'));

    // A long edge keeps its label in the middle, over the line.
    const far = makeView("x", "V", { nodes: [{ element: a.id, x: 0, y: 0, w: 160, h: 80 }, { element: b.id, x: 0, y: 400, w: 160, h: 80 }], edges: [{ relationship: r.id }] });
    const r2 = /<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="16"/.exec(viewToSvg(ws, far, reg))!;
    expect(Number(r2[1])).toBeLessThan(80);
    expect(Number(r2[1]) + Number(r2[3])).toBeGreaterThan(80);
  });

  it("writes relationship multiplicities at the ends they belong to", () => {
    const reg = new Registry();
    reg.registerPack({ id: "x", name: "X", elementTypes: [{ id: "x:Box", name: "Box", shape: "rect" }], relationshipTypes: [{ id: "x:Uses", name: "Uses" }], viewpoints: [] });
    const ws = emptyWorkspace();
    const a = makeElement("x:Box", "A"), b = makeElement("x:Box", "B");
    const r = makeRelationship("x:Uses", a.id, b.id, { multiplicity: { source: "1..*", target: "0..1" } });
    Object.assign(ws.elements, { [a.id]: a, [b.id]: b });
    ws.relationships[r.id] = r;
    const v = makeView("x", "V", { nodes: [{ element: a.id, x: 0, y: 0, w: 100, h: 50 }, { element: b.id, x: 300, y: 0, w: 100, h: 50 }], edges: [{ relationship: r.id }] });
    const svg = viewToSvg(ws, v, reg);
    const at = (s: string) => Number(new RegExp(`<text x="([\\d.-]+)"[^>]*>${s.replace(/[.*]/g, "\\$&")}</text>`).exec(svg)?.[1]);
    expect(at("1..*")).toBeGreaterThan(100);
    expect(at("1..*")).toBeLessThan(150);
    expect(at("0..1")).toBeLessThan(300);
    expect(at("0..1")).toBeGreaterThan(250);
  });

  describe("a label wider than the gap between its nodes (#98)", () => {
    const box = { w: 116, h: 16 };
    const covers = (p: { x: number; y: number }, r: { x: number; y: number; w: number; h: number }) =>
      p.x + box.w / 2 > r.x && p.x - box.w / 2 < r.x + r.w && p.y + box.h / 2 > r.y && p.y - box.h / 2 < r.y + r.h;
    const a = { x: 0, y: 0, w: 140, h: 60 };
    it.each([
      ["side by side", { x: 180, y: 0, w: 140, h: 60 }],
      ["side by side, right to left", { x: -180, y: 0, w: 140, h: 60 }],
      ["stacked closer than the label is high", { x: 0, y: 70, w: 140, h: 60 }],
      ["diagonal", { x: 170, y: 75, w: 140, h: 60 }],
      ["next to a much taller node", { x: 180, y: -200, w: 140, h: 460 }],
    ])("covers neither node: %s", (_name, b) => {
      const p = labelPoint(edgePoints(a, b), box.w, box.h, { ends: [a, b] });
      expect(covers(p, a)).toBe(false);
      expect(covers(p, b)).toBe(false);
    });

    it("stays by its line on a diagonal edge into a wide container", () => {
      const app = { x: 0, y: 0, w: 150, h: 86 };
      const api = { x: 48, y: 124, w: 374, h: 172 };
      const pts = edgePoints(app, api);
      const p = labelPoint(pts, 150, 17, { ends: [app, api] });
      const gap = Math.max(pts[0].x - (p.x + 75), p.x - 75 - pts[1].x, p.y - 8.5 - pts[1].y, pts[0].y - (p.y + 8.5));
      expect(gap).toBeLessThan(25);
    });

    it("does not cover the title or the collapse button of a container around an end", () => {
      const inner = { x: 20, y: 300, w: 140, h: 60 };
      const container = { x: 0, y: 260, w: 180, h: 130 };
      const title = { x: 0, y: 260, w: 160, h: 32 }, button = { x: 0, y: 362, w: 28, h: 28 };
      for (const other of [{ x: 20, y: 160, w: 140, h: 60 }, { x: 20, y: 430, w: 140, h: 60 }]) {
        const p = labelPoint(edgePoints(other, inner), box.w, box.h, { ends: [other, inner], others: [container] });
        for (const r of [title, button, other, inner]) expect(covers(p, r)).toBe(false);
      }
    });

    it("slides along a long edge that passes another node, rather than covering it", () => {
      const b = { x: 700, y: 0, w: 140, h: 60 };
      const between = { x: 350, y: 0, w: 140, h: 60 };
      const p = labelPoint(edgePoints(a, b), box.w, box.h, { ends: [a, b], others: [between] });
      expect(p.y).toBeCloseTo(30);
      expect(covers(p, between)).toBe(false);
      expect(p.x - box.w / 2).toBeGreaterThan(a.x + a.w);
      expect(p.x + box.w / 2).toBeLessThan(b.x);
    });

    it("prefers the side with no other node, and is not stopped by a container around its ends", () => {
      const b = { x: 180, y: 0, w: 140, h: 60 };
      const below = { x: 0, y: 65, w: 320, h: 60 };
      const container = { x: -400, y: -400, w: 1000, h: 1000 };
      const p = labelPoint(edgePoints(a, b), box.w, box.h, { ends: [a, b], others: [a, b, below, container] });
      expect(covers(p, below)).toBe(false);
      expect(p.y).toBeLessThan(0);
      expect(p.y).toBeGreaterThan(-30);
    });
  });

  describe("labels of parallel edges", () => {
    const names = ["first long label", "second long label", "third label", "4th"];
    const a = { x: 0, y: 0, w: 140, h: 70 };
    type P = { x: number; y: number };
    const toSegment = (p: P, s: P, e: P) => {
      const t = Math.max(0, Math.min(1, ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / ((e.x - s.x) ** 2 + (e.y - s.y) ** 2 || 1)));
      return Math.hypot(p.x - s.x - t * (e.x - s.x), p.y - s.y - t * (e.y - s.y));
    };
    const toLine = (p: P, pts: P[]) => Math.min(...pts.slice(1).map((e, i) => toSegment(p, pts[i], e)));
    const place = (b: typeof a, n: number, flip = false) => {
      const edges = names.slice(0, n).map((t, i) => {
        const [from, to] = flip && i % 2 ? [b, a] : [a, b];
        const wp = parallelWaypoint(from, to, i, n);
        return { pts: edgePoints(from, to, wp ? [wp] : []), w: t.length * 6.5 + 12, h: 17 };
      });
      return { edges, labels: parallelLabels(edges, { ends: [a, b], others: [a, b] }) };
    };
    const gaps: [string, typeof a][] = [
      ["side by side, 47 apart", { ...a, x: 187 }],
      ["side by side, 20 apart", { ...a, x: 160 }],
      ["far apart", { ...a, x: 540 }],
      ["stacked, 30 apart", { ...a, y: 100 }],
      ["stacked, 200 apart", { ...a, y: 270 }],
      ["diagonal", { ...a, x: 170, y: 110 }],
    ];
    const cases = gaps.flatMap(([name, b]) => [2, 3, 4].flatMap((n) => [false, true].map((flip) => [name, n, flip ? "both ways" : "one way", b, flip] as const)));

    it.each(cases)("belong to one line each and cover nothing: %s, %i %s", (_name, n, _way, b, flip) => {
      const { edges, labels } = place(b, n, flip);
      const box = (i: number) => ({ x: labels[i]!.at.x - edges[i].w / 2, y: labels[i]!.at.y - 8.5, w: edges[i].w, h: 17 });
      const overlap = (p: typeof a, q: typeof a) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
      labels.forEach((l, i) => {
        for (const r of [a, b]) expect(overlap(box(i), r)).toBe(false);
        for (let k = 0; k < i; k++) expect(overlap(box(i), box(k))).toBe(false);
        // On its own line, or joined to it: the connector starts on the line and ends at the label, crossing no other label.
        if (!l!.leader) return expect(toLine(l!.at, edges[i].pts)).toBeLessThan(0.01);
        const [from, to] = l!.leader;
        expect(toLine(from, edges[i].pts)).toBeLessThan(0.01);
        expect(overlap({ x: to.x - 1, y: to.y - 1, w: 2, h: 2 }, box(i))).toBe(true);
        for (let k = 0; k < n; k++) if (k !== i) for (let t = 0; t <= 1; t += 0.05) expect(overlap({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, w: 0, h: 0 }, box(k))).toBe(false);
      });
    });

    it("stay on their lines when there is room, and skip edges without a label", () => {
      expect(place({ ...a, x: 540 }, 3).labels.every((l) => !l!.leader)).toBe(true);
      const { edges } = place({ ...a, x: 187 }, 3);
      edges[1].w = 0;
      expect(parallelLabels(edges, { ends: [a, { ...a, x: 187 }] })[1]).toBeUndefined();
    });
  });

  it("keeps end labels clear of the nodes and the line on a diagonal edge (#22)", () => {
    const src = { x: 0, y: 0, w: 120, h: 55 }, tgt = { x: 190, y: 110, w: 120, h: 55 };
    const pts = edgePoints(src, tgt);
    const box = { w: 30, h: 17 };
    const len = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const ux = (pts[1].x - pts[0].x) / len, uy = (pts[1].y - pts[0].y) / len;
    for (const end of ["source", "target"] as const) {
      const p = endLabelPoint(pts, end, box, { avoid: [src, tgt] });
      for (const r of [src, tgt]) {
        const overlaps = p.x + box.w / 2 > r.x && p.x - box.w / 2 < r.x + r.w && p.y + box.h / 2 > r.y && p.y - box.h / 2 < r.y + r.h;
        expect(overlaps).toBe(false);
      }
      // Distance from the label's centre to the line is more than half its extent across the line.
      const dist = Math.abs((p.x - pts[0].x) * -uy + (p.y - pts[0].y) * ux);
      expect(dist).toBeGreaterThan((Math.abs(uy) * box.w + Math.abs(ux) * box.h) / 2 + 5);
      // And it stays at its own end of the edge.
      const tAlong = (p.x - pts[0].x) * ux + (p.y - pts[0].y) * uy;
      if (end === "source") expect(tAlong).toBeLessThan(len / 2);
      else expect(tAlong).toBeGreaterThan(len / 2);
    }
  });

  it("moves a duplicate clear of its original and of its neighbours (#44)", () => {
    const actor = { x: 100, y: 100, w: 120, h: 55 }, role = { x: 300, y: 100, w: 120, h: 55 };
    const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const o = clearOffset([actor], [actor, role]);
    const copy = { ...actor, x: actor.x + o.x, y: actor.y + o.y };
    expect(overlaps(copy, actor)).toBe(false);
    expect(overlaps(copy, role)).toBe(false);
    // Beside the original is taken by the role, so the copy goes below.
    expect(o).toEqual({ x: 0, y: 85 });
    // With room to the right, it goes there.
    expect(clearOffset([actor], [actor])).toEqual({ x: 150, y: 0 });
    // Nodes inside another container do not count.
    expect(clearOffset([actor], [actor, { ...role, frame: "group" }])).toEqual({ x: 150, y: 0 });
    // Pasting into another view keeps the spot when it is free.
    expect(clearOffset([actor], [role], 30, true)).toEqual({ x: 0, y: 0 });
    // Boxed in on every side: to the right of everything.
    const ring = [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => ({ x: 100 + i * 150, y: 100 + j * 85, w: 120, h: 55 })));
    expect(clearOffset([actor], ring)).toEqual({ x: 370 - 100 + 30, y: 0 });
  });

  it("never lets a style fill break out of its attribute", () => {
    const reg = new Registry();
    reg.registerPack({ id: "x", name: "X", elementTypes: [{ id: "x:Box", name: "Box", shape: "rect" }], relationshipTypes: [], viewpoints: [] });
    const ws = emptyWorkspace();
    const a = makeElement("x:Box", "A");
    ws.elements[a.id] = a;
    const bad = '#fff"/><script>alert(1)</script><path d="';
    const v = makeView("x", "V", { nodes: [{ element: a.id, x: 0, y: 0, w: 100, h: 50, style: { fill: bad } }] });
    const svg = viewToSvg(ws, v, reg);
    expect(svg).not.toContain("<script");
    const ok = makeView("x", "V", { nodes: [{ element: a.id, x: 0, y: 0, w: 100, h: 50, style: { fill: "#a1b2c3" } }] });
    expect(viewToSvg(ws, ok, reg)).toContain('fill="#a1b2c3"');
  });

  it("separates parallel and bidirectional edges in SVG and helper geometry", () => {
    const groups = parallelEdgeGroups([
      { source: "a", target: "b" },
      { source: "b", target: "a" },
      { source: "a", target: "c" },
    ]);
    expect(groups).toEqual([
      { index: 0, total: 2 },
      { index: 1, total: 2 },
      { index: 0, total: 1 },
    ]);
    const sr = { x: 0, y: 0, w: 100, h: 50 };
    const tr = { x: 300, y: 0, w: 100, h: 50 };
    const wp0 = parallelWaypoint(sr, tr, 0, 2)!;
    const wp1 = parallelWaypoint(tr, sr, 1, 2)!;
    expect(wp0.y).not.toBe(wp1.y);
    expect(parallelWaypoint(sr, tr, 0, 1)).toBeUndefined();
  });

  it("parses vector path icons, picks high-contrast ink, and draws corner icon paths", () => {
    expect(parseIconPath("path:M2 2H12V12H2Z")).toBe("M2 2H12V12H2Z");
    expect(parseIconPath("path:")).toBeNull();
    expect(parseIconPath("emoji")).toBeNull();
    expect(parseIconPath('path:M2 2"/><script>')).toBeNull();

    expect(contrastInk("#fef3c7")).toBe("#0f172a");
    expect(contrastInk("#1e1b4b")).toBe("#f8fafc");
    expect(contrastInk("#0f172a")).toBe("#f8fafc");
    expect(contrastInk(undefined, "#334155")).toBe("#334155");
    expect(contrastInk("rgb(30, 27, 75)")).toBe("#f8fafc");
    expect(contrastInk("rgba(254,243,199,0.9)")).toBe("#0f172a");
    expect(contrastInk("#1e1b4bff")).toBe("#f8fafc");
    expect(contrastInk("lightyellow", "#0f172a")).toBe("#0f172a");

    const reg = new Registry();
    reg.registerPack({
      id: "x",
      name: "X",
      elementTypes: [{ id: "x:Svc", name: "Service", shape: "rounded", fill: "#1e293b", icon: "path:M2 2H12V12H2Z" }],
      relationshipTypes: [],
      viewpoints: [],
    });
    const ws = emptyWorkspace();
    const el = makeElement("x:Svc", "Gateway");
    ws.elements[el.id] = el;
    const v = makeView("x", "V", { nodes: [{ element: el.id, x: 10, y: 20, w: 140, h: 64 }] });
    const svg = viewToSvg(ws, v, reg);
    expect(svg).toContain('fill="#f8fafc"');
    expect(svg).toContain('<g transform="translate(120 6)"><path d="M2 2H12V12H2Z" fill="none" stroke="#f8fafc"');
  });
});

describe("placing a new box", () => {
  const visible = { x: 400, y: 100, w: 800, h: 500 };
  const overlaps = (p: { x: number; y: number }, r: { x: number; y: number; w: number; h: number }, w: number, h: number) => p.x < r.x + r.w && r.x < p.x + w && p.y < r.y + r.h && r.y < p.y + h;
  it("picks a visible spot that covers nothing, near the middle of the screen", () => {
    const centre = { x: 710, y: 310, w: 180, h: 80 };
    const p = findFreeSpot([centre], visible, 150, 65);
    expect(overlaps(p, centre, 150, 65)).toBe(false);
    expect(p.x).toBeGreaterThanOrEqual(visible.x);
    expect(p.y).toBeGreaterThanOrEqual(visible.y);
    expect(p.x + 150).toBeLessThanOrEqual(visible.x + visible.w);
    expect(p.y + 65).toBeLessThanOrEqual(visible.y + visible.h);
  });
  it("still lands on screen when the screen is full", () => {
    const p = findFreeSpot([visible], visible, 150, 65);
    expect(p.x).toBeGreaterThan(visible.x);
    expect(p.x + 150).toBeLessThan(visible.x + visible.w);
  });
});
