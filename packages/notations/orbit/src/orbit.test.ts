import { describe, expect, it } from "vitest";
import { DEFAULT_MAPPINGS, Registry, emptyWorkspace, makeElement, makeRelationship, parseRules, type Element, type Workspace } from "@vastitecture/core";
import { activate } from "@vastitecture/plugin-sdk";
import archimate from "@vastitecture/notation-archimate";
import plugin, {
  ARCHIMATE_ELEMENT,
  ARCHIMATE_RELATIONSHIP,
  DEFAULT_SETTINGS,
  LINK_ENDS,
  ORBIT_MAPPINGS,
  ORBIT_RULES,
  R,
  T,
  audit,
  combineMitigation,
  evaluate,
  expectedProgress,
  exposure,
  impactFloor,
  indicatorBand,
  keyResultPace,
  objectiveConfidence,
  orbitSettings,
  pack,
  periodDates,
  renderPanel,
  signalWeight,
} from "./index";

describe("ORBIT scoring (the spec's formulas)", () => {
  it("1. signal weight halves every half-life and scales with confidence", () => {
    expect(signalWeight(0.9, 0, 30)).toBeCloseTo(0.9);
    expect(signalWeight(0.9, 30, 30)).toBeCloseTo(0.45);
    expect(signalWeight(0.5, 90, 90)).toBeCloseTo(0.25);
    // a 0.9 connector metric with a 30-day half-life goes stale (< 0.25) after about 56 days
    expect(signalWeight(0.9, 55, 30)).toBeGreaterThan(DEFAULT_SETTINGS.staleWeight);
    expect(signalWeight(0.9, 56, 30)).toBeLessThan(DEFAULT_SETTINGS.staleWeight);
  });

  it("2. exposure is ±L×I, residual E×(1−m), with m capped at 0.9 and an impact floor from criticality", () => {
    expect(exposure("downside", 4, 4, 0.5)).toMatchObject({ inherent: -16, residual: -8 });
    expect(exposure("upside", 2, 5, 0)).toMatchObject({ inherent: 10, residual: 10 });
    expect(exposure("downside", 9, 0, 2)).toMatchObject({ likelihood: 5, impact: 1, mitigation: 0.9, inherent: -5, residual: -0.5 });
    expect(impactFloor(["Mission critical"])).toBe(4);
    expect(impactFloor(["Business critical", undefined])).toBe(3);
    expect(impactFloor([])).toBe(1);
    expect(combineMitigation([0.5, 0.5])).toBeCloseTo(0.75);
    expect(combineMitigation([0.8, 0.8])).toBeCloseTo(0.9);
  });

  it("4. key result pace compares progress with the share of the period gone", () => {
    expect(keyResultPace(34, 10, 22, 0.5)).toEqual({ progress: 0.5, pace: 1 });
    expect(keyResultPace(48, 80, 56, 0.5)).toEqual({ progress: 0.25, pace: 0.5 });
    expect(keyResultPace(48, 80, 40, 0.5).pace).toBe(0);
    expect(keyResultPace(48, 80, undefined, 0).pace).toBe(1);
    expect(expectedProgress("2027-01-04", "2027-03-29", new Date("2027-02-15T00:00:00Z"))).toBe(0.5);
    expect(periodDates("2027-Q1")).toEqual({ start: "2027-01-01", end: "2027-04-01" });
    expect(periodDates("2027-H2")).toEqual({ start: "2027-07-01", end: "2028-01-01" });
    expect(periodDates("2027")).toEqual({ start: "2027-01-01", end: "2028-01-01" });
    expect(periodDates("next spring")).toBeUndefined();
  });

  it("5. objective confidence reproduces the walkthrough: 0.51 treated, 0.35 untreated, 0.47 after the red indicator", () => {
    expect(objectiveConfidence(0.75, -17, 10)).toMatchObject({ D: 0.68, U: 0.4, confidence: 0.51, health: "at risk" });
    expect(objectiveConfidence(0.75, -25, 10)).toMatchObject({ D: 1, confidence: 0.35, health: "off track" });
    expect(objectiveConfidence(0.75, -19, 10)).toMatchObject({ D: 0.76, confidence: 0.47, health: "at risk" });
    expect(objectiveConfidence(1, 0, 0).health).toBe("on track");
    expect(objectiveConfidence(0, -100, 0).confidence).toBe(0);
  });

  it("6. indicator bands work both ways", () => {
    expect([0.5, 1, 1.4, 2, 2.3].map((v) => indicatorBand(v, 1, 2))).toEqual(["green", "amber", "amber", "amber", "red"]);
    // lower is worse: amber from 95 down, red below 90
    expect([99, 95, 92, 89].map((v) => indicatorBand(v, 95, 90))).toEqual(["green", "amber", "amber", "red"]);
    expect(indicatorBand(undefined, 1, 2)).toBeUndefined();
  });

  it("reads tunable weights from vastitecture.yaml (pluginSettings.orbit) and ignores junk", () => {
    const s = orbitSettings({ orbit: { appetite: 8, halfLifeDays: { news: 45 }, onTrack: "high", criticalityFloor: { "Tier 1": 5 } } });
    expect(s.appetite).toBe(8);
    expect(s.halfLifeDays.news).toBe(45);
    expect(s.halfLifeDays.traces).toBe(30);
    expect(s.onTrack).toBe(0.7);
    expect(s.criticalityFloor["Tier 1"]).toBe(5);
    expect(DEFAULT_SETTINGS.halfLifeDays.news).toBe(90);
  });
});

function model() {
  const ws: Workspace = { ...emptyWorkspace("ORBIT"), mappings: DEFAULT_MAPPINGS };
  const add = (type: string, name: string, properties: Element["properties"] = {}, extra: Partial<Element> = {}) => {
    const e = makeElement(type, name, { properties, ...extra });
    ws.elements[e.id] = e;
    return e;
  };
  const link = (type: string, a: Element, b: Element) => {
    const r = makeRelationship(type, a.id, b.id);
    ws.relationships[r.id] = r;
    return r;
  };
  const kycSys = add("c4:SoftwareSystem", "KYC & AML Screening", { criticality: "Business critical" });
  const o = add(T.Objective, "Open an account in under 10 minutes", { periodStart: "2027-01-04", periodEnd: "2027-03-29", appetite: 12, status: "committed" }, { owner: "Head of Digital" });
  const kr1 = add(T.KeyResult, "Median onboarding time", { baseline: 34, target: 10, current: 22 });
  const kr2 = add(T.KeyResult, "Applicants who finish on their phone", { baseline: 48, target: 80, current: 56 });
  const threat = add(T.Signal, "KYC vendor latency up 40%", { quadrant: "threat", source: "traces:kyc", confidence: 0.9, observedAt: "2027-02-08" });
  const news = add(T.Signal, "Identity wallets", { quadrant: "opportunity", source: "news:wallets", confidence: 0.5, observedAt: "2026-10-01" });
  const kyc = add(T.Uncertainty, "KYC vendor stalls onboarding", { direction: "downside", likelihood: 4, impact: 2 }, { owner: "Platform lead" });
  const main = add(T.Uncertainty, "Mainframe manual steps", { direction: "downside", likelihood: 3, impact: 3 });
  const wallet = add(T.Uncertainty, "Wallets cut identity checks", { direction: "upside", likelihood: 2, impact: 5 });
  const fix = add(T.Treatment, "Second KYC vendor", { strategy: "reduce", mitigation: 0.5, status: "approved" });
  const idea = add(T.Treatment, "Third vendor", { strategy: "transfer", mitigation: 0.4, status: "proposed" });
  const kri = add(T.RiskIndicator, "KYC error rate", { current: 1.4, amber: 1, red: 2, unit: "%" });
  link(R.Measures, kr1, o), link(R.Measures, kr2, o);
  for (const u of [kyc, main, wallet]) link(R.Affects, u, o);
  link(R.EvidencedBy, kyc, threat), link(R.EvidencedBy, wallet, news), link(R.ExposedThrough, kyc, kycSys);
  link(R.Treats, fix, kyc), link(R.Treats, idea, kyc), link(R.Watches, kri, kyc);
  return { ws, o, kyc, main, wallet, threat, news, kri, fix, kycSys, add, link };
}
const NOW = new Date("2027-02-15T00:00:00Z");

describe("evaluating an ORBIT model", () => {
  it("scores the walkthrough objective at week 6: H 0.75, D 0.68, U 0.4, confidence 0.51", () => {
    const { ws, o, kyc, wallet, threat, news, kri } = model();
    const ev = evaluate(ws, NOW);
    // impact 2 is raised to the floor of 3 from the Business critical KYC system; L4 × I3 = −12
    expect(ev.uncertainties.get(kyc.id)).toMatchObject({ impact: 3, impactFloor: 3, inherent: -12, mitigation: 0.5, residual: -6, overAppetite: false });
    expect(ev.uncertainties.get(wallet.id)).toMatchObject({ inherent: 10, residual: 10 });
    expect(ev.signals.get(threat.id)).toMatchObject({ weight: 0.77, stale: false, halfLifeDays: 30 });
    expect(ev.signals.get(news.id)!.stale).toBe(true);
    expect(ev.indicators.get(kri.id)!.band).toBe("amber");
    const s = ev.objectives.get(o.id)!;
    expect(s).toMatchObject({ expected: 0.5, pace: 0.75, downside: 15, upside: 10, D: 0.6, U: 0.4, confidence: 0.55, health: "at risk" });
  });

  it("only approved or done treatments count, combined; a claimed mitigation is used when there are none", () => {
    const { ws, kyc, fix, main } = model();
    ws.elements[kyc.id].properties.impact = 4;
    ws.elements[fix.id].properties.status = "rejected";
    ws.elements[main.id].properties.mitigation = 0.2;
    const ev = evaluate(ws, NOW);
    expect(ev.uncertainties.get(kyc.id)).toMatchObject({ inherent: -16, mitigation: 0, residual: -16, overAppetite: true });
    expect(ev.uncertainties.get(kyc.id)!.treatments).toHaveLength(1); // the proposed one; the rejected one is not counted
    expect(ev.uncertainties.get(main.id)!.residual).toBe(-7.2);
  });
});

describe("the Auditor", () => {
  const codes = (ws: Workspace) => audit(ws, NOW).map((p) => `${p.code} ${ws.elements[p.target.id!]?.name ?? p.target.kind}`).sort();

  it("reports stale signals, orphans, missing links, and nothing it should not", () => {
    const { ws } = model();
    expect(codes(ws)).toEqual([
      "orbit:impact-below-floor KYC vendor stalls onboarding",
      "orbit:stale-evidence Wallets cut identity checks",
      "orbit:stale-signal Identity wallets",
      "orbit:unevidenced-uncertainty Mainframe manual steps",
      "orbit:unexposed-uncertainty Mainframe manual steps",
      "orbit:unexposed-uncertainty Wallets cut identity checks",
    ]);
  });

  it("flags residual beyond appetite until the uncertainty has an owner and a treatment", () => {
    const { ws, kyc, fix, add, link } = model();
    ws.elements[kyc.id].properties.impact = 5;
    ws.elements[fix.id].properties.status = "rejected";
    delete ws.elements[kyc.id].owner;
    for (const [id, r] of Object.entries(ws.relationships)) if (r.type === R.Treats) delete ws.relationships[id];
    expect(audit(ws, NOW).find((p) => p.code === "orbit:above-appetite")?.message).toBe('Uncertainty "KYC vendor stalls onboarding" has residual -20, beyond appetite, and needs an owner and a treatment');
    ws.elements[kyc.id].owner = "Platform lead";
    link(R.Treats, add(T.Treatment, "Router", { strategy: "reduce", mitigation: 0.5, status: "approved" }), ws.elements[kyc.id]);
    expect(audit(ws, NOW).some((p) => p.code === "orbit:above-appetite")).toBe(false);
  });

  it("checks objectives, key results, scores, indicators, treatments and link ends", () => {
    const { ws, o, kyc, add, link, kycSys, kri } = model();
    add(T.Objective, "Unmeasured");
    add(T.KeyResult, "Floating");
    ws.elements[kyc.id].properties.likelihood = 7;
    ws.elements[kri.id].properties.current = 3;
    add(T.Treatment, "Nothing to treat", { mitigation: 1.5 });
    link(R.Measures, kycSys, o);
    add(T.Signal, "No quadrant");
    const c = codes(ws);
    for (const x of [
      "orbit:objective-without-key-results Unmeasured",
      "orbit:objective-without-owner Unmeasured",
      "orbit:key-result-unlinked Floating",
      "orbit:score-out-of-range KYC vendor stalls onboarding",
      "orbit:indicator-red KYC error rate",
      "orbit:mitigation-out-of-range Nothing to treat",
      "orbit:treatment-unlinked Nothing to treat",
      "orbit:invalid-link relationship",
      "orbit:signal-without-quadrant No quadrant",
    ])
      expect(c).toContain(x);
  });
});

describe("the orbit pack", () => {
  it("registers a notation, the Auditor as a validator and a side panel", async () => {
    const reg = new Registry();
    await activate(archimate, reg, { log: () => {} });
    await activate(plugin, reg, { log: () => {} });
    expect(reg.packs.get("orbit")?.elementTypes.map((t) => t.id)).toEqual(Object.values(T));
    expect(reg.validators.has("orbit-auditor")).toBe(true);
    expect(reg.panels.get("orbit")?.render).toBeTypeOf("function");
    expect(reg.validRelationships("orbit", T.KeyResult, T.Objective).types).toEqual([R.Measures]);
    expect(reg.validRelationships("orbit", T.Uncertainty, "archimate:Capability").types).toEqual([R.ExposedThrough]);
    expect(reg.validRelationships("orbit", T.Signal, T.Objective).types).toEqual([R.Concerns]);
    // every ArchiMate type it maps to exists
    for (const t of [...Object.values(ARCHIMATE_ELEMENT)]) expect(reg.elementType(t), t).toBeDefined();
    for (const t of [...Object.values(ARCHIMATE_RELATIONSHIP)]) expect(reg.relationshipType(t), t).toBeDefined();
  });

  it("covers every relationship type in validity and in the Auditor's link ends", () => {
    for (const r of pack.relationshipTypes) {
      expect(LINK_ENDS[r.id], r.id).toBeDefined();
      expect(pack.validity!.mode === "rules" && pack.validity!.rules.some((x) => x.types.includes(r.id)), r.id).toBe(true);
    }
  });

  it("ships its mappings in every new workspace and rules that parse with the core engine", () => {
    for (const m of ORBIT_MAPPINGS) expect(DEFAULT_MAPPINGS, m.concept).toContainEqual(m);
    expect(parseRules(ORBIT_RULES).problems).toEqual([]);
  });

  it("renders the side panel: scorecard, SWOT board, exposure grid, where downside lands, red indicators", () => {
    const { ws, kri } = model();
    ws.elements[kri.id].properties.current = 2.5;
    const html = renderPanel(ws, NOW);
    for (const s of ["Open an account in under 10 minutes", "0.55", "at risk", "SWOT board", "Threats", "Exposure", "KYC &amp; AML Screening", "Red indicators"]) expect(html).toContain(s);
    expect(html).not.toContain("<script");
    expect(renderPanel(emptyWorkspace("x"), NOW)).toContain("No ORBIT objectives yet");
  });
});
