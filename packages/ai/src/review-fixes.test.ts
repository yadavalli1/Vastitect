/** Regression tests for the assistant findings of the December 2026 repository review. */
import { describe, expect, it } from "vitest";
import { DEFAULT_MAPPINGS, ModelStore, Registry, dependencyEdge, emptyWorkspace, makeElement, makeRelationship, makeView, type Workspace } from "@vastitecture/core";
import { pack as c4 } from "../../notations/c4/src/index";
import { pack as archimate } from "../../notations/archimate/src/index";
import { pack as ddd } from "../../notations/ddd/src/index";
import { changesToPatch, extractJson, translateView } from "./index";

const reg = new Registry();
for (const p of [c4, archimate, ddd]) reg.registerPack(p);

describe("extractJson", () => {
  it("reads an object whose text holds a fenced block", () => {
    const o = { title: "Use a queue", body: 'Run:\n```json\n{"a": 1}\n```\nthen `b`.' };
    expect(extractJson(JSON.stringify(o))).toEqual(o);
    expect(extractJson("Here it is:\n" + JSON.stringify(o))).toEqual(o);
    expect(extractJson("Here it is:\n```json\n" + JSON.stringify(o, null, 2) + "\n```\nAnything else?")).toEqual(o);
  });
  it("still finds a fenced object after prose with braces", () => {
    expect(extractJson('The {placeholder} is filled in:\n```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(() => extractJson("no object")).toThrow(/no JSON object/);
    expect(() => extractJson('{"a": ')).toThrow(/incomplete/);
    expect(() => extractJson("{a: 1}")).toThrow(/could not be read/);
    expect(() => extractJson("[1, 2]")).toThrow(/no JSON object/);
  });
});

describe("translateView", () => {
  const translate = (from: string, relType: string, types: [string, string], to: string) => {
    const ws: Workspace = { ...emptyWorkspace("S", ["c4", "archimate", "ddd"]), mappings: DEFAULT_MAPPINGS };
    const a = makeElement(types[0], "A"), b = makeElement(types[1], "B");
    const r = makeRelationship(relType, a.id, b.id, { label: "feeds" });
    const v = makeView(from, "V", { nodes: [a, b].map((e, i) => ({ element: e.id, x: i * 300, y: 0, w: 100, h: 50 })), edges: [{ relationship: r.id }] });
    Object.assign(ws, { elements: { [a.id]: a, [b.id]: b }, relationships: { [r.id]: r }, views: { [v.id]: v } });
    const patch = translateView(ws, reg, v.id, to);
    const next = patch.relationships![0];
    const name = (id: string) => (id === a.id ? "A" : "B");
    return { before: dependencyEdge(r, reg)!.map(name), after: dependencyEdge(next, reg)!.map(name), next, ends: `${name(next.source)} ${next.type} ${name(next.target)}`, report: patch.report!.join("\n") };
  };
  it("keeps who depends on whom when the target notation points the other way", () => {
    // "A serves B" is "B uses A" in C4
    const c = translate("archimate", "archimate:Serving", ["archimate:ApplicationComponent", "archimate:ApplicationComponent"], "c4");
    expect(c.ends).toBe("B c4:Uses A");
    expect(c.after).toEqual(c.before);
    expect(c.next.label).toBeUndefined();
    expect(c.next.properties).toMatchObject({ originalLabel: "feeds", documentation: "A feeds B" });
    expect(c.report).toMatch(/point the other way/);
    expect(c.report).not.toMatch(/provider serves the user/);
  });
  it("leaves the direction alone when both notations agree", () => {
    const same = translate("ddd", "ddd:UpstreamDownstream", ["ddd:BoundedContext", "ddd:BoundedContext"], "archimate");
    expect(same.after).toEqual(same.before);
    expect(same.ends).toMatch(/^A archimate:Serving B$/);
  });
});

describe("chat changes that remove elements", () => {
  it("do not bring a removed element back, or leave anything pointing at it", () => {
    const ws: Workspace = { ...emptyWorkspace("S", ["c4"]), mappings: DEFAULT_MAPPINGS };
    const sys = makeElement("c4:SoftwareSystem", "Shop"), old = makeElement("c4:Container", "Old API", { parent: sys.id }), db = makeElement("c4:Container", "DB", { parent: old.id });
    const r = makeRelationship("c4:Uses", old.id, db.id);
    const v = makeView("c4", "V", { nodes: [sys, old, db].map((e, i) => ({ element: e.id, x: i * 200, y: 0, w: 100, h: 50, ...(e === db ? { parent: old.id } : {}) })), edges: [{ relationship: r.id }], subject: old.id });
    Object.assign(ws, { elements: Object.fromEntries([sys, old, db].map((e) => [e.id, e])), relationships: { [r.id]: r }, views: { [v.id]: v } });
    const vocab = { elementIds: new Set(["c4:Container"]), relationshipIds: new Set(["c4:Uses"]), notation: "c4" };
    const patch = changesToPatch(ws, reg, {
      elements: [{ name: "New API", type: "c4:Container", parent: "Old API" }],
      relationships: [{ source: "New API", target: "DB", type: "c4:Uses" }, { source: "New API", target: "Old API", type: "c4:Uses" }],
      updates: [{ name: "Old API", description: "retired" }],
      remove: ["Old API", "Old API"],
    }, vocab, { viewId: v.id });
    const s = new ModelStore(ws);
    s.dispatch({ type: "applyPatch", patch });
    const out = s.state;
    expect(Object.values(out.elements).map((e) => e.name).sort()).toEqual(["DB", "New API", "Shop"]);
    expect(Object.values(out.elements).every((e) => !e.parent || out.elements[e.parent])).toBe(true);
    expect(Object.values(out.relationships).every((x) => out.elements[x.source] && out.elements[x.target])).toBe(true);
    const view = out.views[v.id];
    expect(view.nodes.every((n) => out.elements[n.element] && (!n.parent || out.elements[n.parent]))).toBe(true);
    expect(view.edges.map((e) => e.relationship)).toEqual(Object.keys(out.relationships));
    expect(view.subject).toBeUndefined();
    expect(patch.removeElements).toEqual([old.id]);
    expect(patch.report![0]).toMatch(/1 new element\(s\), 1 relationship\(s\), 0 update\(s\) and 1 removal\(s\)/);
  });
});
