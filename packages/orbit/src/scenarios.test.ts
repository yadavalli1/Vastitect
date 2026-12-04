import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_MAPPINGS, presentationType, validate, type Registry, type Workspace } from "@vastitecture/core";
import { R, T, evaluate, ofType } from "@vastitecture/notation-orbit";
import { archimateRelationshipTypeOf, archimateTypeOf, writeExchange } from "@vastitecture/io-archimate";
import {
  BANKING_OBJECTIVE,
  BILL_OBJECTIVE,
  CLAIMS_OBJECTIVE,
  COST_OBJECTIVE,
  DOWNTIME_RISK,
  FRAUD_RISK,
  KYC_RISK,
  OEE_OBJECTIVE,
  SCENARIOS,
  SLIP,
  banking,
  insurance,
  manufacturing,
  retail,
  simulate,
  telecom,
  weekDate,
  type SimulationResult,
} from "./index";
import { invariants, replay, testRegistry } from "./testkit";

let reg: Registry;
beforeAll(async () => {
  reg = await testRegistry();
});
const el = (ws: Workspace, name: string) => {
  const hits = Object.values(ws.elements).filter((e) => e.name === name);
  expect(hits, name).toHaveLength(1);
  return hits[0];
};
const obj = (r: SimulationResult, week: number, name: string) => r.weeks[week].objectives.find((o) => o.name === name)!;
const titles = (r: SimulationResult, week: number, agent?: string) => r.weeks[week].decided.filter((d) => !agent || d.agent === agent).map((d) => d.title);

describe.each(SCENARIOS.map((s) => [s.id, s] as const))("scenario %s", (_, scenario) => {
  let r: SimulationResult;
  beforeAll(() => {
    r = simulate(scenario, reg);
  });

  it("keeps every invariant after every week", () => {
    for (const w of r.weeks) expect(invariants(replay(r.initial, r.weeks.slice(0, w.week + 1).flatMap((x) => x.patches)), weekDate(scenario.start, w.week)), `week ${w.week}`).toEqual([]);
  });

  it("changes the model only through the patches it applied, so replaying them gives the same workspace", () => {
    expect(replay(r.initial, r.weeks.flatMap((w) => w.patches))).toEqual(r.workspace);
  });

  it("applies without review only evidence refreshes and metric values with their arithmetic", () => {
    for (const w of r.weeks)
      for (const d of w.decided.filter((d) => d.review === "auto" && d.agent !== "Person")) {
        expect(["Scout", "Tracker"]).toContain(d.agent);
        if (d.agent === "Scout") expect(d.title).toMatch(/^Refresh evidence/);
      }
    expect(r.weeks.flatMap((w) => w.decided).filter((d) => d.decision === "failed")).toEqual([]);
  });

  it("adds no invalid relationships or unknown types to the model", () => {
    const before = validate(r.initial, reg).filter((p) => p.severity === "error").length;
    expect(validate(r.workspace, reg).filter((p) => p.severity === "error")).toHaveLength(before);
    const last = r.weeks[r.weeks.length - 1].problems;
    expect(last.filter((p) => ["orbit:invalid-link", "orbit:score-out-of-range", "orbit:mitigation-out-of-range", "orbit:orphan-uncertainty", "orbit:unexposed-uncertainty"].includes(p.code))).toEqual([]);
  });
});

describe("banking: the spec's walkthrough, run as a simulation", () => {
  let r: SimulationResult;
  beforeAll(() => {
    r = simulate(banking, reg);
  });

  it("promotes the existing ArchiMate goal to an objective, keeping its links and its place on the motivation view", () => {
    const o = el(r.workspace, BANKING_OBJECTIVE);
    expect(o.type).toBe(T.Objective);
    expect(Object.values(r.workspace.relationships).some((x) => x.type === "archimate:Realization" && x.target === o.id && r.workspace.elements[x.source].name === "Digital Banking")).toBe(true);
    expect(presentationType(r.workspace, o, "archimate", reg)).toBe("archimate:Goal");
    const view = Object.values(r.workspace.views).find((v) => v.name === "Regulation and goals")!;
    expect(view.nodes.some((n) => n.element === o.id)).toBe(true);
  });

  it("week 5: Scout files four signals, Analyst scores three uncertainties, Strategist drafts three treatments and one SO play", () => {
    expect(titles(r, 5, "Scout")).toHaveLength(4);
    expect(titles(r, 5, "Analyst").sort()).toEqual([
      `Score downside: ${KYC_RISK} (L4 × I4 = -16)`,
      "Score downside: Mainframe account opening keeps manual steps until Cloud Core takes over (L3 × I3 = -9)",
      "Score upside: Wallet credentials cut the identity check to one step (L2 × I5 = 10)",
    ]);
    expect(titles(r, 5, "Strategist").sort()).toEqual([
      "Draft SO play: Cloud Core Banking opens accounts by API in seconds + Reusable digital identity wallets can share a verified identity in one step",
      "Draft treatment: Accept: Mainframe account opening keeps manual steps until Cloud Core takes over",
      "Draft treatment: Exploit: Wallet credentials cut the identity check to one step",
      `Draft treatment: Reduce: ${KYC_RISK}`,
    ]);
    for (const d of r.weeks[5].decided.filter((d) => d.agent === "Analyst" || d.agent === "Strategist")) expect(d.review).toBe("required");
    const kyc = r.weeks[5].decided.find((d) => d.title.startsWith(`Score downside: ${KYC_RISK}`))!;
    expect(kyc.rationale.join(" ")).toContain("floor 3 from KYC & AML Screening (Business critical)");
  });

  it("week 6: confidence 0.51, at risk (H 0.75, D 0.68, U 0.4), the KYC risk at −16 → −8 after the second vendor", () => {
    expect(obj(r, 6, BANKING_OBJECTIVE)).toEqual({ name: BANKING_OBJECTIVE, confidence: 0.51, health: "at risk", pace: 0.75, D: 0.68, U: 0.4 });
    expect(r.weeks[6].notes).toContain(`"KYC vendor error rate" is amber at 1.4: re-score "${KYC_RISK}" this week`);
  });

  it("week 7: the error rate turns red, the Analyst proposes likelihood 5, residual −10, D 0.76, and the owner's digest says so", () => {
    expect(r.weeks[7].breaches).toEqual([{ indicator: "KYC vendor error rate", from: "amber", to: "red", value: 2.3 }]);
    expect(titles(r, 7, "Analyst")).toEqual([`Re-score after red indicator: ${KYC_RISK} (likelihood 4 → 5)`]);
    const o = obj(r, 7, BANKING_OBJECTIVE);
    expect(o.D).toBe(0.76);
    expect(o.confidence).toBeCloseTo(o.pace - 0.38 + 0.1, 5);
    expect(o.confidence).toBeLessThan(obj(r, 6, BANKING_OBJECTIVE).confidence);
    const d = r.weeks[7].digest.find((x) => x.objective === BANKING_OBJECTIVE)!;
    expect(d.owner).toBe("Head of Digital");
    expect(d.redIndicators).toEqual(["KYC vendor error rate"]);
    expect(d.lines[0]).toMatch(/^Open an account in under 10 minutes: confidence 0\.\d\d → 0\.\d\d \(at risk\)$/);
  });

  it("re-scores once per breach: week 8 is still red and nothing new is proposed", () => {
    expect(titles(r, 8, "Analyst")).toEqual([]);
    const kyc = evaluate(r.workspace, weekDate(banking.start, 12)).uncertainties.get(el(r.workspace, KYC_RISK).id)!;
    expect(kyc).toMatchObject({ likelihood: 5, inherent: -20, residual: -10 });
  });

  it("drafts next quarter's objective in the last week, carrying over key results not met", () => {
    expect(titles(r, 11, "Strategist")).toEqual(["Draft next period: Open an account in under 10 minutes (2027-Q2)"]);
    const next = el(r.workspace, "Open an account in under 10 minutes (2027-Q2)");
    expect(next.properties).toMatchObject({ status: "draft", period: "2027-Q2", follows: el(r.workspace, BANKING_OBJECTIVE).id });
    const krs = Object.values(r.workspace.relationships).filter((x) => x.type === R.Measures && x.target === next.id).map((x) => r.workspace.elements[x.source]);
    expect(krs.map((k) => [k.name, k.properties.baseline]).sort()).toEqual([["Applicants who finish on their phone (2027-Q2)", 63], ["Median onboarding time (2027-Q2)", 15]]);
  });

  it("without the treatment the objective is off track at 0.35 and the Auditor holds the risk open", () => {
    const rejectKyc = simulate(banking, reg, { weeks: 6, reviewer: (p) => (p.agent === "Strategist" && p.title.includes(KYC_RISK) ? "reject" : "approve") });
    expect(obj(rejectKyc, 6, BANKING_OBJECTIVE)).toMatchObject({ confidence: 0.35, health: "off track", D: 1 });
    expect(rejectKyc.weeks[6].problems.find((p) => p.code === "orbit:above-appetite")?.message).toContain(KYC_RISK);
    // each rejection is recorded, and the next standard response is drafted instead
    expect(ofType(rejectKyc.workspace, T.Treatment).filter((t) => t.properties.status === "rejected").map((t) => t.properties.strategy).sort()).toEqual(["reduce", "transfer"]);
  });

  it("exports ORBIT to the ArchiMate exchange format as motivation and strategy elements with their relationships", () => {
    const xml = writeExchange(r.workspace, { typeOf: archimateTypeOf(r.workspace), relationshipTypeOf: archimateRelationshipTypeOf(r.workspace) });
    for (const t of ["Goal", "Outcome", "Assessment", "CourseOfAction"]) expect(xml).toContain(`xsi:type="${t}"`);
    expect(xml).toContain(`<name xml:lang="en">${KYC_RISK}</name>`);
    const influences = (xml.match(/xsi:type="Influence"/g) ?? []).length;
    const affectsAndTreats = Object.values(r.workspace.relationships).filter((x) => x.type === R.Affects || x.type === R.Treats).length;
    expect(influences).toBeGreaterThanOrEqual(affectsAndTreats);
    expect(r.workspace.mappings).toEqual(DEFAULT_MAPPINGS);
  });

  it("can be undone step by step in the model store, like any reviewed diff", () => {
    const store = r.store;
    const before = store.state;
    expect(store.canUndo).toBe(true);
    store.undo();
    expect(store.state).not.toBe(before);
    store.redo();
    expect(store.state).toEqual(before);
  });
});

describe("retail: a signal fades and is refreshed", () => {
  let r: SimulationResult;
  beforeAll(() => {
    r = simulate(retail, reg);
  });
  const stale = (week: number) => r.weeks[week].problems.filter((p) => p.code === "orbit:stale-signal").map((p) => r.workspace.elements[p.target.id!].name);

  it("reads weak fit from the model as weaknesses, with model: sources", () => {
    const fromModel = ofType(r.workspace, T.Signal).filter((s) => String(s.properties.source).startsWith("model:"));
    expect(fromModel.map((s) => s.name)).toContain("Warehouse System has technical fit Insufficient");
    expect(fromModel.every((s) => s.properties.quadrant === "weakness" || s.properties.quadrant === "strength")).toBe(true);
  });

  it("goes stale after about eight weeks on a 30-day half-life, and a refresh needs no review", () => {
    expect(stale(8)).toEqual([]);
    expect(stale(9).sort()).toEqual(["Cloud spend for the shop rose 35% in a month", "The payment provider had two outages last peak"]);
    const refresh = r.weeks[10].decided.find((d) => d.agent === "Scout")!;
    expect(refresh).toMatchObject({ title: "Refresh evidence: Cloud spend for the shop rose 35% in a month", review: "auto", decision: "auto" });
    expect(stale(10)).toEqual(["The payment provider had two outages last peak"]);
    expect(r.weeks[10].notes).toContain('Analyst skipped stale signal "The payment provider had two outages last peak" (weight 0.21); the Scout should refresh or retire it');
  });

  it("raises impact to the floor of the Mission critical shop", () => {
    const u = evaluate(r.workspace, weekDate(retail.start, 2)).uncertainties.get(el(r.workspace, "Peak traffic doubles the cloud bill and forces throttling").id)!;
    expect(u).toMatchObject({ impact: 4, impactFloor: 4 });
  });

  it("pairs signals about the same system in its TOWS play", () => {
    expect(titles(r, 1, "Strategist")).toContain("Draft ST play: Payment Provider is current and technically excellent + The payment provider had two outages last peak");
  });
});

describe("insurance: a person rejects a draft", () => {
  let r: SimulationResult;
  beforeAll(() => {
    r = simulate(insurance, reg);
  });

  it("records the rejection, keeps the Auditor's error until a treatment is approved, then drafts the next response", () => {
    expect(r.weeks[1].decided.find((d) => d.title === `Draft treatment: Reduce: ${FRAUD_RISK}`)?.decision).toBe("reject");
    expect(el(r.workspace, `Reduce: ${FRAUD_RISK}`).properties.status).toBe("rejected");
    expect(r.weeks[1].problems.map((p) => p.code)).toContain("orbit:above-appetite");
    expect(r.weeks[2].decided.find((d) => d.agent === "Strategist")).toMatchObject({ title: `Draft treatment: Transfer: ${FRAUD_RISK}`, decision: "approve" });
    expect(r.weeks[2].problems.map((p) => p.code)).not.toContain("orbit:above-appetite");
    expect(evaluate(r.workspace, weekDate(insurance.start, 2)).uncertainties.get(el(r.workspace, FRAUD_RISK).id)!.residual).toBe(-9.6);
    // the rejected strategy is never proposed again
    expect(r.weeks.flatMap((w) => w.decided).filter((d) => d.title.startsWith("Draft treatment: Reduce")).length).toBe(1);
    expect(obj(r, 4, CLAIMS_OBJECTIVE)).toMatchObject({ health: "on track", D: 0.38 });
  });
});

describe("telecom: one fact, two judgements", () => {
  let r: SimulationResult;
  beforeAll(() => {
    r = simulate(telecom, reg);
  });

  it("scores one signal against two objectives as two uncertainties", () => {
    const sig = el(r.workspace, "The charging vendor moved the cut-over date twice");
    const us = Object.values(r.workspace.relationships).filter((x) => x.type === R.EvidencedBy && x.target === sig.id).map((x) => r.workspace.elements[x.source].name);
    expect(us.sort()).toEqual([`${SLIP} (${COST_OBJECTIVE})`, `${SLIP} (${BILL_OBJECTIVE})`]);
  });

  it("holds impact at the architecture floor until the exposure is re-pointed, then accepts the lower impact", () => {
    const cost = el(r.workspace, `${SLIP} (${COST_OBJECTIVE})`);
    const at = (w: number) => evaluate(replay(r.initial, r.weeks.slice(0, w + 1).flatMap((x) => x.patches)), weekDate(telecom.start, w)).uncertainties.get(cost.id)!;
    expect(at(2)).toMatchObject({ impact: 4, impactFloor: 4, inherent: -12 });
    expect(r.weeks[2].problems.find((p) => p.code === "orbit:impact-below-floor")?.target.id).toBe(cost.id);
    expect(at(3)).toMatchObject({ impact: 2, impactFloor: 1, inherent: -6 });
    expect(r.weeks[3].problems.some((p) => p.code === "orbit:impact-below-floor")).toBe(false);
    expect(evaluate(r.workspace, weekDate(telecom.start, 4)).uncertainties.get(el(r.workspace, `${SLIP} (${BILL_OBJECTIVE})`).id)!.inherent).toBe(-12);
  });
});

describe("manufacturing: an indicator over a quarter", () => {
  let r: SimulationResult;
  beforeAll(() => {
    r = simulate(manufacturing, reg);
  });

  it("tracks every band change and re-scores once per red breach", () => {
    expect(r.weeks.flatMap((w) => w.breaches.map((b) => `${w.week}:${b.to}`))).toEqual(["2:green", "3:amber", "4:red", "6:amber", "7:green", "8:red", "9:green"]);
    expect(r.weeks.flatMap((w) => titles(w.week === undefined ? r : r, w.week, "Analyst").filter((t) => t.startsWith("Re-score")).map((t) => `${w.week}:${t.slice(-6)}`))).toEqual(["4:3 → 4)", "8:4 → 5)"]);
  });

  it("drafts a stronger response when a re-score pushes residual beyond appetite despite accepted treatments", () => {
    expect(titles(r, 8, "Strategist")).toEqual([`Draft treatment: Reduce: ${DOWNTIME_RISK}`]);
    const u = evaluate(r.workspace, weekDate(manufacturing.start, 9)).uncertainties.get(el(r.workspace, DOWNTIME_RISK).id)!;
    expect(u).toMatchObject({ inherent: -20, mitigation: 0.63, residual: -7.5, overAppetite: false });
  });

  it("carries only the unmet key result into next quarter's draft, from where it ended", () => {
    const next = el(r.workspace, `${OEE_OBJECTIVE} (2027-Q2)`);
    const krs = Object.values(r.workspace.relationships).filter((x) => x.type === R.Measures && x.target === next.id).map((x) => r.workspace.elements[x.source]);
    expect(krs.map((k) => [k.name, k.properties.baseline, k.properties.target])).toEqual([["Overall equipment effectiveness (2027-Q2)", 72, 75]]);
    expect(obj(r, 12, OEE_OBJECTIVE).health).toBe("on track");
  });
});
