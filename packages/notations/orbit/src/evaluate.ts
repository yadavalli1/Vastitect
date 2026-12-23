/**
 * Reads the ORBIT part of a workspace and computes every score from it: signal weights, exposures,
 * key result pace, indicator bands and objective confidence. Nothing here writes to the model; the
 * Tracker agent turns these numbers into a reviewable patch.
 */
import type { Element, Id, Relationship, Workspace } from "@vastitecture/plugin-sdk";
import {
  combineMitigation,
  daysBetween,
  expectedProgress,
  exposure,
  halfLifeFor,
  impactFloor,
  indicatorBand,
  keyResultPace,
  objectiveConfidence,
  orbitSettings,
  periodDates,
  round2,
  signalWeight,
  type OrbitSettings,
} from "./scoring";
import { R, T, type Band, type Direction, type Health } from "./vocab";

export const num = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
export const str = (v: unknown): string | undefined => (v === undefined || v === null || v === "" ? undefined : String(v));

/** Relationship lookups by end and type. */
export class Links {
  private outs = new Map<Id, Relationship[]>();
  private ins = new Map<Id, Relationship[]>();
  constructor(readonly ws: Workspace) {
    for (const r of Object.values(ws.relationships)) {
      if (!ws.elements[r.source] || !ws.elements[r.target]) continue;
      this.outs.set(r.source, [...(this.outs.get(r.source) ?? []), r]);
      this.ins.set(r.target, [...(this.ins.get(r.target) ?? []), r]);
    }
  }
  out = (id: Id, type?: string) => (this.outs.get(id) ?? []).filter((r) => !type || r.type === type);
  in = (id: Id, type?: string) => (this.ins.get(id) ?? []).filter((r) => !type || r.type === type);
  targets = (id: Id, type: string) => this.out(id, type).map((r) => this.ws.elements[r.target]);
  sources = (id: Id, type: string) => this.in(id, type).map((r) => this.ws.elements[r.source]);
}

export const ofType = (ws: Workspace, type: string) => Object.values(ws.elements).filter((e) => e.type === type).sort((a, b) => a.name.localeCompare(b.name));

export interface SignalScore { id: Id; quadrant: string; weight: number; ageDays: number; halfLifeDays: number; stale: boolean }
export interface UncertaintyScore {
  id: Id;
  direction: Direction;
  likelihood: number;
  impact: number;
  impactFloor: number;
  mitigation: number;
  inherent: number;
  residual: number;
  objectives: Id[];
  exposedThrough: Id[];
  evidence: Id[];
  /** Treatments that are not rejected. */
  treatments: Id[];
  /** Downside residual beyond the appetite of an objective it affects. */
  overAppetite: boolean;
}
export interface KeyResultScore {
  id: Id;
  /** Share of the period gone when the value was read. */
  expected: number;
  progress: number;
  pace: number;
  weight: number;
  /** Has a baseline and a target. */
  measured: boolean;
  /** Has a current value. */
  read: boolean;
}
export interface IndicatorScore { id: Id; band?: Band; value?: number }
export interface ObjectiveScore {
  id: Id;
  appetite: number;
  expected: number;
  keyResults: Id[];
  uncertainties: Id[];
  /** Weighted mean pace of the key results (H). */
  pace: number;
  downside: number;
  upside: number;
  D: number;
  U: number;
  confidence: number;
  health: Health;
}
export interface OrbitEvaluation {
  now: Date;
  settings: OrbitSettings;
  signals: Map<Id, SignalScore>;
  uncertainties: Map<Id, UncertaintyScore>;
  keyResults: Map<Id, KeyResultScore>;
  indicators: Map<Id, IndicatorScore>;
  objectives: Map<Id, ObjectiveScore>;
}

/** Start and end of an objective's period: explicit dates, else the `period` label (2027-Q1). */
export function objectivePeriod(o: Element): { start?: string; end?: string } {
  const p = periodDates(str(o.properties.period));
  return { start: str(o.properties.periodStart) ?? p?.start, end: str(o.properties.periodEnd) ?? p?.end };
}

export function evaluate(ws: Workspace, now: Date = new Date(), settings: OrbitSettings = orbitSettings(ws.pluginSettings)): OrbitEvaluation {
  const links = new Links(ws);
  const ev: OrbitEvaluation = { now, settings, signals: new Map(), uncertainties: new Map(), keyResults: new Map(), indicators: new Map(), objectives: new Map() };

  for (const s of ofType(ws, T.Signal)) {
    const halfLifeDays = num(s.properties.halfLifeDays) ?? halfLifeFor(str(s.properties.source), settings);
    const ageDays = daysBetween(str(s.properties.observedAt), now);
    const raw = signalWeight(num(s.properties.confidence) ?? 0.5, ageDays, halfLifeDays);
    ev.signals.set(s.id, { id: s.id, quadrant: String(s.properties.quadrant ?? ""), weight: round2(raw), ageDays: Math.floor(ageDays), halfLifeDays, stale: raw < settings.staleWeight });
  }

  const appetiteOf = (o: Element) => num(o.properties.appetite) ?? settings.appetite;
  for (const u of ofType(ws, T.Uncertainty)) {
    const direction: Direction = u.properties.direction === "upside" ? "upside" : "downside";
    const exposedThrough = links.targets(u.id, R.ExposedThrough).map((e) => e.id);
    const floor = impactFloor(exposedThrough.map((id) => ws.elements[id].properties.criticality), settings);
    const treatments = links.sources(u.id, R.Treats).filter((t) => t.properties.status !== "rejected");
    const counted = treatments.filter((t) => t.properties.status === "approved" || t.properties.status === "done").map((t) => num(t.properties.mitigation)).filter((m): m is number => m !== undefined);
    const mitigation = counted.length ? combineMitigation(counted, settings) : (num(u.properties.mitigation) ?? 0);
    const x = exposure(direction, num(u.properties.likelihood) ?? 3, Math.max(num(u.properties.impact) ?? 3, floor), mitigation, settings);
    const objectives = links.targets(u.id, R.Affects).filter((o) => o.type === T.Objective).map((o) => o.id);
    ev.uncertainties.set(u.id, {
      id: u.id,
      direction,
      likelihood: x.likelihood,
      impact: x.impact,
      impactFloor: floor,
      mitigation: round2(x.mitigation),
      inherent: x.inherent,
      residual: x.residual,
      objectives,
      exposedThrough,
      evidence: links.targets(u.id, R.EvidencedBy).map((e) => e.id),
      treatments: treatments.map((t) => t.id),
      overAppetite: direction === "downside" && objectives.some((o) => -x.residual > appetiteOf(ws.elements[o])),
    });
  }

  for (const i of ofType(ws, T.RiskIndicator)) {
    const value = num(i.properties.current);
    ev.indicators.set(i.id, { id: i.id, value, band: indicatorBand(value, num(i.properties.amber), num(i.properties.red)) });
  }

  for (const o of ofType(ws, T.Objective)) {
    const { start, end } = objectivePeriod(o);
    const expected = round2(expectedProgress(start, end, now));
    const krs = links.sources(o.id, R.Measures).filter((k) => k.type === T.KeyResult);
    let sum = 0, weights = 0, read = 0;
    for (const k of krs) {
      const baseline = num(k.properties.baseline), target = num(k.properties.target), current = num(k.properties.current);
      const measured = baseline !== undefined && target !== undefined;
      const weight = num(k.properties.weight) ?? 1;
      // a value is compared with how far the period had gone when it was read, not with today
      const asOf = str(k.properties.asOf);
      const readOn = new Date(asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? `${asOf}T00:00:00Z` : (asOf ?? NaN));
      // (a date that cannot be read counts as not given)
      const due = current !== undefined && Number.isFinite(readOn.getTime()) ? round2(expectedProgress(start, end, readOn)) : expected;
      const p = measured ? keyResultPace(baseline, target, current, due) : { progress: 0, pace: 0 };
      ev.keyResults.set(k.id, { id: k.id, expected: due, ...p, weight, measured, read: current !== undefined });
      // key results with no value yet do not count; one with no baseline or target counts as zero
      if (measured && current === undefined) continue;
      sum += p.pace * weight;
      weights += weight;
      read++;
    }
    const us = links.sources(o.id, R.Affects).filter((u) => ev.uncertainties.has(u.id)).map((u) => ev.uncertainties.get(u.id)!);
    const downside = us.filter((u) => u.direction === "downside").reduce((a, u) => a + Math.abs(u.residual), 0);
    const upside = us.filter((u) => u.direction === "upside").reduce((a, u) => a + Math.abs(u.residual), 0);
    // no key results: nothing shows progress (0). Key results with no values yet: assume on pace until the first reading.
    const pace = weights ? round2(sum / weights) : krs.length && !read ? 1 : 0;
    const c = objectiveConfidence(pace, downside, upside, settings);
    ev.objectives.set(o.id, { id: o.id, appetite: appetiteOf(o), expected, keyResults: krs.map((k) => k.id), uncertainties: us.map((u) => u.id), pace, downside: round2(downside), upside: round2(upside), ...c });
  }
  return ev;
}
