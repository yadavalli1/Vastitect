/** Regression tests for the ORBIT loop findings of the December 2026 repository review. */
import { beforeAll, describe, expect, it } from "vitest";
import { ModelStore, emptyWorkspace, makeElement, makeRelationship, type Element, type Registry, type Workspace } from "@vastitecture/core";
import { R, T, ofType } from "@vastitecture/notation-orbit";
import { rescore, recompute, runPass, strategize, weekDate, type Reviewer } from "./index";
import { testRegistry } from "./testkit";

let reg: Registry;
beforeAll(async () => void (reg = await testRegistry()));
const START = "2027-01-04";

/** One objective, one risk to it and a number of red indicators watching the risk. */
const risky = (reds: number, u: Element["properties"] = {}, extra: Element[] = []): Workspace => {
  const ws = emptyWorkspace("T");
  const els = [
    makeElement(T.Objective, "Goal", { id: "o", properties: { period: "2027-Q1", status: "committed", appetite: 25 } }),
    makeElement(T.Uncertainty, "Outage", { id: "u", properties: { direction: "downside", likelihood: 2, impact: 3, status: "open", ...u } }),
    ...Array.from({ length: reds }, (_, i) => makeElement(T.RiskIndicator, `KRI ${i}`, { id: `k${i}`, properties: { current: 90, amber: 50, red: 80, asOf: START, source: "metrics:x" } })),
    ...extra,
  ];
  for (const e of els) ws.elements[e.id] = e;
  const link = (type: string, a: string, b: string) => (ws.relationships[`${a}-${b}`] = makeRelationship(type, a, b, { id: `${a}-${b}` }));
  link(R.Affects, "u", "o");
  for (let i = 0; i < reds; i++) link(R.Watches, `k${i}`, "u");
  return ws;
};
const passes = (ws: Workspace, n: number, reviewer?: Reviewer) => {
  const store = new ModelStore(ws);
  const titles: string[][] = [];
  for (let w = 0; w < n; w++) titles.push(runPass(store, reg, weekDate(START, w), {}, reviewer).decided.map((d) => d.title));
  return { store, rescored: titles.map((t) => t.filter((x) => x.startsWith("Re-score")).length), titles };
};
const likelihood = (s: ModelStore) => s.state.elements.u.properties.likelihood;

describe("re-scoring after a red indicator", () => {
  it("raises likelihood once per breach when two indicators are red", () => {
    const { store, rescored } = passes(risky(2), 4);
    expect(rescored).toEqual([1, 0, 0, 0]);
    expect(likelihood(store)).toBe(3);
  });
  it("remembers a rejection for every indicator it covered", () => {
    const { store, rescored } = passes(risky(2), 3, (p) => (p.title.startsWith("Re-score") ? "reject" : "approve"));
    expect(rescored).toEqual([1, 0, 0]);
    expect(likelihood(store)).toBe(2);
  });
  it("counts an indicator that turns red later as a new breach", () => {
    const ws = risky(2);
    ws.elements.k1.properties.current = 10;
    const { store } = passes(ws, 1);
    const pass = runPass(store, reg, weekDate(START, 1), { readings: [{ name: "KRI 1", value: 95 }] });
    expect(pass.decided.filter((d) => d.title.startsWith("Re-score"))).toHaveLength(1);
    expect(likelihood(store)).toBe(4);
    expect(passes(store.state, 3).rescored).toEqual([0, 0, 0]);
  });
  it("still knows a breach that an earlier version recorded", () => {
    expect(passes(risky(1, { rescoredFor: `k0@${START}` }), 2).rescored).toEqual([0, 0]);
  });
  it("leaves a closed risk alone", () => {
    expect(passes(risky(1, { status: "closed" }), 2).rescored).toEqual([0, 0]);
  });
  it("shows the exposure with the impact floor applied", () => {
    const ws = risky(1, {}, [makeElement("c4:SoftwareSystem", "Core", { id: "s", properties: { criticality: "Mission critical" } })]);
    ws.relationships.e = makeRelationship(R.ExposedThrough, "u", "s", { id: "e" });
    const now = weekDate(START, 0);
    const store = new ModelStore(ws);
    const inherent = (w: Workspace) => ofType(w, T.Uncertainty)[0].properties.inherent;
    const pre = recompute({ ws, reg, now });
    store.dispatch({ type: "applyPatch", patch: pre.proposals[0].patch });
    const p = rescore({ ws: store.state, reg, now }).proposals[0];
    store.dispatch({ type: "applyPatch", patch: p.patch });
    const proposed = inherent(store.state);
    const after = recompute({ ws: store.state, reg, now }).proposals[0];
    if (after) store.dispatch({ type: "applyPatch", patch: after.patch });
    expect(proposed).toBe(inherent(store.state));
  });
  it("stamps an indicator that is already red with no date", () => {
    const ws = risky(1);
    Object.assign(ws.elements.k0.properties, { band: "red" });
    const { store, rescored } = passes(ws, 3);
    expect(store.state.elements.k0.properties.redSince).toBe(START);
    expect(rescored).toEqual([1, 0, 0]);
    // no date anywhere: later passes must not see a new breach each week
    const undated = risky(1);
    delete undated.elements.k0.properties.asOf;
    Object.assign(undated.elements.k0.properties, { band: "red" });
    expect(passes(undated, 3).rescored).toEqual([1, 0, 0]);
  });
});

describe("drafting the next period", () => {
  const drafts = (props: Element["properties"], now = "2027-06-01") => {
    const ws = emptyWorkspace("T");
    ws.elements.o = makeElement(T.Objective, "Goal", { id: "o", properties: { status: "committed", ...props } });
    return strategize({ ws, reg, now: new Date(`${now}T00:00:00Z`) }).proposals.map((p) => p.title);
  };
  it("skips dates that are not dates, or run backwards", () => {
    expect(drafts({ periodStart: "2027-01-01", periodEnd: "2027-04-01" })).toHaveLength(1);
    expect(drafts({ periodStart: "soon", periodEnd: "2027-04-01" })).toEqual([]);
    expect(drafts({ periodStart: "2027-01-01", periodEnd: "later" })).toEqual([]);
    expect(drafts({ periodStart: "2027-04-01", periodEnd: "2027-01-01" })).toEqual([]);
  });
  it("does not draft a rejected next period again", () => {
    const ws = emptyWorkspace("T");
    ws.elements.o = makeElement(T.Objective, "Goal", { id: "o", properties: { status: "committed", period: "2026-Q4" } });
    const { titles } = passes(ws, 3, () => "reject");
    expect(titles.flat().filter((t) => t.startsWith("Draft next period"))).toHaveLength(1);
  });
});
