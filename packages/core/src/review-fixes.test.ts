/** Regression tests for the Medium and Low core findings of the December 2026 repository review. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ModelStore, Registry, checkRules, comparePlateaus, dataExposure, diffWorkspaces, emptyWorkspace, exists, fromFiles, makeElement, makeRelationship, makeView, presenceAt,
  reconcilePatch, rulesFromYaml, toFiles, validate, SettingsSchema, type Element, type Relationship, type Workspace,
} from "./index";
import { zodToJsonSchema } from "zod-to-json-schema";
import { applySpec } from "../../spec/src/index";

const el = (id: string, extra: Partial<Element> = {}) => makeElement("x:Thing", id, { id, ...extra });
const rel = (id: string, source: string, target: string, extra: Partial<Relationship> = {}) => makeRelationship("x:Uses", source, target, { id, ...extra });
const model = (els: Element[], rels: Relationship[] = []): Workspace => ({ ...emptyWorkspace("t"), elements: Object.fromEntries(els.map((e) => [e.id, e])), relationships: Object.fromEntries(rels.map((r) => [r.id, r])) });
const reg = () => {
  const r = new Registry();
  r.registerPack({ id: "x", name: "X", elementTypes: [{ id: "x:Thing", name: "Thing" }], relationshipTypes: [{ id: "x:Uses", name: "Uses" }], viewpoints: [] } as never);
  return r;
};

describe("lifecycle", () => {
  it("an element in its end-of-life phase without dates is retired", () => {
    const e = el("a", { lifecycle: { phase: "endOfLife" } });
    expect(presenceAt(e, "2027-01-01")).toBe("retired");
    expect(exists(presenceAt(e, "2027-01-01"))).toBe(false);
    expect(presenceAt(el("b", { lifecycle: { phase: "active" } }), "2027-01-01")).toBe("active");
    expect(comparePlateaus(model([e]), "2027-01-01", "2028-01-01").retired).toEqual([]);
  });
});

describe("data exposure", () => {
  const conf = (id: string, external = false) => el(id, { properties: { dataClassification: "confidential", ...(external ? { external: true } : {}) } });
  const found = (w: Workspace) => dataExposure(w).findings.map((f) => f.element).sort();
  it("does not depend on the order elements are listed in", () => {
    const rels = [rel("r", "in", "out")];
    expect(found(model([conf("in"), conf("out", true)], rels))).toEqual(["out"]);
    expect(found(model([conf("out", true), conf("in")], rels))).toEqual(["out"]);
    // also when the data travels through an element with no classification of its own
    const via = [rel("r1", "in", "mid"), rel("r2", "mid", "out")];
    expect(found(model([conf("out", true), el("mid"), conf("in")], via))).toEqual(["out"]);
    expect(found(model([conf("in"), el("mid"), conf("out", true)], via))).toEqual(["out"]);
  });
  it("two external systems that can see each other's data are both reported, in any order", () => {
    const rels = [rel("r1", "p", "mid"), rel("r2", "mid", "q")];
    for (const els of [[conf("p", true), el("mid"), conf("q", true)], [conf("q", true), conf("p", true), el("mid")]]) expect(found(model(els, rels))).toEqual(["p", "q"]);
  });
});

describe("reconcilePatch", () => {
  it("keeps properties of a rediscovered relationship that the connector does not report", () => {
    const ws = model([el("a"), el("b")], [rel("r", "a", "b", { technology: "HTTPS", properties: { discoveredBy: "c", dataFlow: "none" } })]);
    const out = reconcilePatch(ws, { elements: [el("a2", { name: "a" }), el("b2", { name: "b" })], relationships: [rel("n", "a2", "b2", { technology: undefined, properties: { discoveredBy: "c", calls: 3 } })] });
    expect(out.relationships![0]).toMatchObject({ id: "r", technology: "HTTPS", properties: { discoveredBy: "c", dataFlow: "none", calls: 3 } });
  });
  it("does not change the patch it is given", () => {
    const child = el("new", { parent: "a2" });
    const patch = { elements: [el("a2", { name: "a" }), child] };
    const out = reconcilePatch(model([el("a")]), patch);
    expect(out.elements![1].parent).toBe("a");
    expect(child.parent).toBe("a2");
  });
  it("keeps the positions of an import that has its own, and lays out one that has none", () => {
    const ws = model([el("a")]);
    ws.views.v = makeView("x", "Map", { id: "v", nodes: [{ element: "a", x: 0, y: 0, w: 10, h: 10 }] });
    const next = makeView("x", "Map", { id: "v2", nodes: [{ element: "b", x: 50, y: 0, w: 10, h: 10 }] });
    const placed = reconcilePatch(ws, { elements: [el("b")], views: [next] });
    expect(placed.layout).toBeUndefined();
    expect(placed.views![0].nodes.map((n) => [n.element, n.x])).toEqual([["a", 0], ["b", 50]]);
    expect(reconcilePatch(ws, { elements: [el("b")], views: [next], layout: ["v2"] }).layout).toEqual(["v"]);
  });
});

describe("comments", () => {
  const withComments = () => {
    const ws = model([el("a"), el("b")], [rel("r", "a", "b")]);
    ws.views.v = makeView("x", "V", { id: "v" });
    const c = (id: string, kind: "element" | "relationship" | "view", target: string) => ({ id, target: { kind, id: target }, author: "", date: "2027-01-01", text: "hi" });
    ws.comments = { ce: c("ce", "element", "a"), cr: c("cr", "relationship", "r"), cv: c("cv", "view", "v"), keep: c("keep", "element", "b") };
    return ws;
  };
  const left = (ws: Workspace) => Object.keys(ws.comments ?? {}).sort();
  it("go with the relationship or view they are on", () => {
    const run = (c: Parameters<ModelStore["dispatch"]>[0]) => {
      const s = new ModelStore(withComments());
      s.dispatch(c);
      const after = left(s.state);
      s.undo();
      expect(left(s.state)).toEqual(["ce", "cr", "cv", "keep"]);
      return after;
    };
    expect(run({ type: "removeRelationship", id: "r" })).toEqual(["ce", "cv", "keep"]);
    expect(run({ type: "removeView", id: "v" })).toEqual(["ce", "cr", "keep"]);
    expect(run({ type: "removeElement", id: "a" })).toEqual(["cv", "keep"]);
    expect(run({ type: "applyPatch", patch: { removeViews: ["v"], removeRelationships: ["r"] } })).toEqual(["ce", "keep"]);
  });
  it("go with what a model spec removes", () => {
    const r = applySpec(withComments(), { remove: { elements: ["a"], views: ["V"] } }, reg());
    expect(r.errors).toEqual([]);
    expect(left(r.workspace)).toEqual(["keep"]);
    expect(left(applySpec(withComments(), { remove: { relationships: [{ from: "a", to: "b" }] } }, reg()).workspace)).toEqual(["ce", "cv", "keep"]);
  });
  it("never share a file", () => {
    const ws = withComments();
    const long = "c".repeat(60);
    for (const id of ["A.b", "a-b", long + "1", long + "2"]) ws.comments![id] = { ...ws.comments!.ce, id };
    const { files } = toFiles(ws);
    expect(left(fromFiles(files).workspace)).toEqual(left(ws));
    expect(toFiles(fromFiles(files).workspace).files).toEqual(files);
    // a comment file that cannot be read is left alone
    expect(toFiles(withComments(), {}, new Set(["comments/ce.yaml"])).files).toHaveProperty(["comments/ce-2.yaml"]);
  });
});

describe("rules and validation", () => {
  const rule = [{ id: "tiered", require: ["property:tier"] }];
  it("a property set to null does not satisfy a requirement", () => {
    expect(checkRules(model([el("a", { properties: { tier: null } })]), rule)[0].problems).toHaveLength(1);
    expect(checkRules(model([el("a", { properties: { tier: 0 } })]), rule)[0].problems).toHaveLength(0);
  });
  it("a date in a rule stays text, as in the workspace file", () => {
    const rules = rulesFromYaml("- id: old\n  match:\n    property:\n      golive: 2027-01-01\n  require: [owner]\n");
    expect(rules).toMatchObject([{ match: { property: { golive: "2027-01-01" } } }]);
    expect(checkRules(model([el("a", { properties: { golive: "2027-01-01" } })]), rules)[0].problems).toHaveLength(1);
  });
  it("reports relationships of an unknown notation, or with no notation", () => {
    const ws = model([el("a"), el("b")], [rel("r1", "a", "b", { type: "nope:Uses" }), rel("r2", "a", "b", { type: "Uses" }), rel("r3", "a", "b")]);
    expect(validate(ws, reg()).filter((p) => p.code === "unknown-type").map((p) => p.target)).toEqual([{ kind: "relationship", id: "r1" }, { kind: "relationship", id: "r2" }]);
    expect(validate(ws, new Registry()).filter((p) => p.code === "unknown-type")).toEqual([]);
  });
  it("the published settings schema is the one generated from the code", () => {
    const file = JSON.parse(readFileSync(new URL("../../schema/settings.schema.json", import.meta.url), "utf8"));
    expect(Object.keys(file.properties)).toContain("rules");
    expect(file).toMatchObject(JSON.parse(JSON.stringify(zodToJsonSchema(SettingsSchema, { target: "jsonSchema7", $refStrategy: "none" }))));
  });
});

describe("diffWorkspaces", () => {
  it("lists added, changed and removed decisions", () => {
    const adr = (id: string, title: string) => ({ id, title, status: "accepted", elements: [], body: "" });
    const base = { ...model([]), adrs: { "1": adr("1", "One"), "2": adr("2", "Two") } };
    const head = { ...model([]), adrs: { "2": adr("2", "Two!"), "3": adr("3", "Three") } };
    const d = diffWorkspaces(base, head);
    expect([d.added, d.changed, d.removed].map((l) => l.map((x) => `${x.kind} ${x.id}`))).toEqual([["decision 3"], ["decision 2"], ["decision 1"]]);
  });
});
