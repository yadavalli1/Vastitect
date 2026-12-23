/** Regression tests for the ORBIT findings of the December 2026 repository review. */
import { describe, expect, it } from "vitest";
import { Registry, emptyWorkspace, makeElement, makeRelationship, validate, type Element, type Workspace } from "@vastitecture/core";
import { LINK_ENDS, ORBIT_MAPPINGS, R, T, audit, evaluate, expectedProgress, pack } from "./index";

const now = new Date("2027-02-15T00:00:00Z");
const build = (els: Element[], links: [string, Element, Element][]): Workspace => ({
  ...emptyWorkspace("o"),
  elements: Object.fromEntries(els.map((e) => [e.id, e])),
  relationships: Object.fromEntries(links.map(([t, a, b], i) => [`r${i}`, makeRelationship(t, a.id, b.id, { id: `r${i}` })])),
});

describe("ORBIT scores", () => {
  it("an unreadable reading date never turns scores into NaN", () => {
    const o = makeElement(T.Objective, "O", { properties: { period: "2027-Q1" } });
    const kr = (asOf: string | undefined) => makeElement(T.KeyResult, "K", { properties: { baseline: 0, target: 10, current: 5, ...(asOf ? { asOf } : {}) } });
    const score = (asOf?: string) => {
      const k = kr(asOf);
      const ev = evaluate(build([o, k], [[R.Measures, k, o]]), now);
      return { expected: ev.keyResults.get(k.id)!.expected, confidence: ev.objectives.get(o.id)!.confidence };
    };
    expect(score("last week")).toEqual(score());
    expect(Number.isFinite(score("2027-13-45").confidence)).toBe(true);
    expect(expectedProgress("2027-01-01", "2027-04-01", new Date(NaN))).toBe(0);
  });
});

describe("ORBIT validity and the Auditor", () => {
  it("allow the same links", () => {
    const reg = new Registry();
    reg.registerPack(pack);
    const types = pack.elementTypes.map((t) => t.id);
    for (const r of Object.keys(LINK_ENDS))
      for (const s of types)
        for (const t of types) {
          const a = makeElement(s, "a", { id: "a" }), b = makeElement(t, "b", { id: "b" });
          const refused = audit(build([a, b], [[r, a, b]]), now).some((p) => p.code === "orbit:invalid-link");
          expect(reg.validRelationships("orbit", s, t).types.includes(r), `${r} ${s} → ${t}`).toBe(!refused);
        }
  });
  it("still let an uncertainty land on any architecture element", () => {
    const reg = new Registry();
    reg.registerPack(pack);
    expect(reg.validRelationships("orbit", T.Uncertainty, "archimate:Capability").types).toContain(R.ExposedThrough);
    const u = makeElement(T.Uncertainty, "U"), c = makeElement("archimate:Capability", "C");
    expect(validate(build([u, c], [[R.ExposedThrough, u, c]]), reg).filter((p) => p.code === "invalid-relationship")).toEqual([]);
  });
  it("accept an architecture element that only maps to an ORBIT type", () => {
    const reg = new Registry();
    reg.registerPack(pack);
    const u = makeElement(T.Uncertainty, "U"), o = makeElement("archimate:Outcome", "O");
    const ws = { ...build([u, o], [[R.ExposedThrough, u, o]]), mappings: ORBIT_MAPPINGS };
    expect(validate(ws, reg).filter((p) => p.code === "invalid-relationship")).toEqual([]);
    expect(audit(ws, now).filter((p) => p.code === "orbit:invalid-link")).toEqual([]);
  });
  it("treat an empty impact as not set, not as zero", () => {
    for (const impact of [null, ""]) {
      const u = makeElement(T.Uncertainty, "U", { properties: { impact, likelihood: impact } }), c = makeElement("c4:SoftwareSystem", "C", { properties: { criticality: "Mission critical" } });
      const codes = audit(build([u, c], [[R.ExposedThrough, u, c]]), now).map((p) => p.code);
      expect(codes).not.toContain("orbit:impact-below-floor");
      expect(codes).not.toContain("orbit:score-out-of-range");
    }
  });
});
