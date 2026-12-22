import { describe, expect, it } from "vitest";
import ELK from "elkjs/lib/elk.bundled.js";
import { createElkEngines } from "./index";

const engines = createElkEngines(new ELK());
const overlap = (a: { x: number; y: number; w?: number; h?: number }, b: typeof a) =>
  a.x < b.x + b.w! && b.x < a.x + a.w! && a.y < b.y + b.h! && b.y < a.y + a.h!;

describe("layout", () => {
  it.each(["layered", "force", "radial", "box"])("%s places nodes without overlap", async (id) => {
    const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, w: 120, h: 60 }));
    const edges = nodes.slice(1).map((n, i) => ({ id: `e${i}`, source: `n${Math.floor(i / 2)}`, target: n.id }));
    const r = await engines.find((e) => e.id === id)!.layout({ nodes, edges });
    const placed = Object.values(r);
    expect(placed).toHaveLength(12);
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(overlap(placed[i], placed[j])).toBe(false);
  });

  it.each(["layered", "force", "radial", "box"])("%s lays out an element called root, and containers that contain each other", async (id) => {
    const size = { w: 120, h: 60 };
    const nodes = [{ id: "root", ...size }, { id: "in", ...size, parent: "root" }, { id: "a", ...size, parent: "b" }, { id: "b", ...size, parent: "a" }, { id: "self", ...size, parent: "self" }];
    const r = await engines.find((e) => e.id === id)!.layout({ nodes, edges: [{ id: "e", source: "root", target: "self" }] });
    expect(Object.keys(r).sort()).toEqual(["a", "b", "in", "root", "self"]);
    expect(Object.values(r).every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
  });

  it("radial keeps unconnected elements and other components apart instead of stacking them", async () => {
    // The shape of the Retail "Application landscape": a small chain, an element only pointed at, and four with no edges.
    const nodes = ["shop", "placement", "customer", "order", "wms", "pay", "mail", "crm"].map((id) => ({ id, w: 180, h: 70 }));
    const edges = [["shop", "placement"], ["placement", "customer"], ["shop", "order"], ["wms", "order"]].map(([source, target], i) => ({ id: `e${i}`, source, target }));
    const r = await engines.find((e) => e.id === "radial")!.layout({ nodes, edges });
    expect(Object.keys(r).sort()).toEqual(nodes.map((n) => n.id).sort());
    const placed = Object.values(r);
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(overlap(placed[i], placed[j])).toBe(false);
  });

  it("radial keeps a view with a large nested container compact (#48)", async () => {
    // The shape of ArchiSurance's Actor Cooperation view: actors round one big organisation box that
    // holds departments, two of them nested again; most edges cross container borders.
    const leaf = (id: string, parent?: string, w = 120, h = 60) => ({ id, w, h, ...(parent ? { parent } : {}) });
    const nodes = [
      ...["intermediary", "collab", "bank", "customer", "gim", "mail", "phone", "email"].map((id) => leaf(id, undefined, id.length < 6 ? 20 : 120, id.length < 6 ? 22 : 60)),
      leaf("org", undefined, 900, 360),
      ...["hrm", "product", "finance", "ssc"].map((id) => leaf(id, "org")),
      leaf("front", "org", 380, 130),
      leaf("back", "org", 340, 120),
      leaf("crm", "front"),
      leaf("irm", "front"),
      leaf("legal", "back"),
      leaf("car", "back"),
      leaf("home", "back"),
    ];
    const pairs = [["customer", "crm"], ["intermediary", "irm"], ["bank", "finance"], ["collab", "customer"], ["collab", "intermediary"], ["customer", "mail"], ["customer", "phone"], ["gim", "ssc"], ["email", "crm"], ["crm", "legal"], ["irm", "car"], ["finance", "home"]];
    const edges = pairs.map(([source, target], i) => ({ id: `e${i}`, source, target }));
    const extent = (r: Record<string, { x: number; y: number; w?: number; h?: number }>) => {
      const top = nodes.filter((n) => !n.parent).map((n) => r[n.id]);
      return [Math.max(...top.map((p) => p.x + p.w!)), Math.max(...top.map((p) => p.y + p.h!))];
    };
    const layered = extent(await engines.find((e) => e.id === "layered")!.layout({ nodes, edges }));
    const r = await engines.find((e) => e.id === "radial")!.layout({ nodes, edges });
    const radial = extent(r);
    expect(radial[0] * radial[1]).toBeLessThan(4 * layered[0] * layered[1]);
    for (const n of nodes) {
      const sibs = nodes.filter((m) => m.id < n.id && m.parent === n.parent);
      for (const m of sibs) expect(overlap(r[n.id], r[m.id]), `${n.id} overlaps ${m.id}`).toBe(false);
      if (n.parent) expect(r[n.id].x + r[n.id].w! <= r[n.parent].w! && r[n.id].y + r[n.id].h! <= r[n.parent].h!, `${n.id} inside ${n.parent}`).toBe(true);
    }
  });

  it("nests children inside their container and sizes the container", async () => {
    const r = await engines[0].layout({
      nodes: [
        { id: "sys", w: 100, h: 100 },
        { id: "a", w: 120, h: 60, parent: "sys" },
        { id: "b", w: 120, h: 60, parent: "sys" },
        { id: "ext", w: 120, h: 60 },
      ],
      edges: [
        { id: "1", source: "a", target: "b" },
        { id: "2", source: "b", target: "ext" },
      ],
    });
    expect(r.sys.w!).toBeGreaterThan(120);
    expect(r.a.x).toBeGreaterThanOrEqual(0);
    expect(r.a.y + 60).toBeLessThanOrEqual(r.sys.h!);
  });

  it("lays out 300 nodes in under a second", async () => {
    const nodes = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, w: 140, h: 70 }));
    const edges = Array.from({ length: 400 }, (_, i) => ({ id: `e${i}`, source: `n${(i * 7) % 300}`, target: `n${(i * 13 + 5) % 300}` }));
    await engines[0].layout({ nodes: nodes.slice(0, 5), edges: [] }); // warm up
    const t0 = performance.now();
    const r = await engines[0].layout({ nodes, edges });
    const ms = performance.now() - t0;
    expect(Object.keys(r)).toHaveLength(300);
    console.log(`300 nodes: ${ms.toFixed(0)}ms`);
    expect(ms).toBeLessThan(1000);
  });
});
