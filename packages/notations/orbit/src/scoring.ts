/**
 * ORBIT scoring. Every number is simple, visible and tunable per workspace (vastitecture.yaml,
 * `pluginSettings.orbit`). These functions are pure: they take numbers and return numbers.
 */
import type { Band, Health } from "./vocab";

export interface OrbitSettings {
  /** Largest residual downside an objective accepts when it sets none itself (1 to 25). */
  appetite: number;
  /** Signal half-life in days by source kind (the text before ":" in `source`). */
  halfLifeDays: Record<string, number>;
  /** Half-life for a source kind not listed. */
  defaultHalfLifeDays: number;
  /** A signal whose weight drops below this is stale. */
  staleWeight: number;
  /** How much summed downside and upside residual move objective confidence. */
  downsideFactor: number;
  upsideFactor: number;
  /** Confidence at or above `onTrack` is on track; at or above `atRisk` is at risk; below is off track. */
  onTrack: number;
  atRisk: number;
  /** Impact floor by criticality of the elements an uncertainty is exposed through. */
  criticalityFloor: Record<string, number>;
  /** Mitigation a treatment may claim at most (and all treatments together). */
  maxMitigation: number;
}

export const DEFAULT_SETTINGS: OrbitSettings = {
  appetite: 12,
  halfLifeDays: { traces: 30, runtime: 30, metrics: 30, cost: 30, incidents: 30, cmdb: 60, model: 90, news: 90, market: 90, analyst: 90, regulator: 180, workshop: 180 },
  defaultHalfLifeDays: 180,
  staleWeight: 0.25,
  downsideFactor: 0.5,
  upsideFactor: 0.25,
  onTrack: 0.7,
  atRisk: 0.4,
  criticalityFloor: { "Mission critical": 4, "Business critical": 3 },
  maxMitigation: 0.9,
};

/** Workspace settings merged over the defaults. Unknown or non-numeric values are ignored. */
export function orbitSettings(pluginSettings: Record<string, unknown> | undefined): OrbitSettings {
  const raw = (pluginSettings?.orbit ?? {}) as Record<string, unknown>;
  const out: OrbitSettings = structuredClone(DEFAULT_SETTINGS);
  for (const k of ["appetite", "defaultHalfLifeDays", "staleWeight", "downsideFactor", "upsideFactor", "onTrack", "atRisk", "maxMitigation"] as const)
    if (typeof raw[k] === "number" && Number.isFinite(raw[k])) out[k] = raw[k] as number;
  for (const k of ["halfLifeDays", "criticalityFloor"] as const)
    if (raw[k] && typeof raw[k] === "object") for (const [key, v] of Object.entries(raw[k] as object)) if (typeof v === "number") out[k][key] = v;
  return out;
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** Two decimals: what the model stores, so small drifts do not churn diffs. */
export const round2 = (v: number) => Math.round(v * 100) / 100;

const DAY = 86_400_000;
export function daysBetween(from: string | undefined, to: Date): number {
  if (!from) return 0;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(from) ? `${from}T00:00:00Z` : from);
  return Number.isFinite(t) ? Math.max(0, (to.getTime() - t) / DAY) : 0;
}

/** The half-life for a source such as "traces:kyc-vendor" or "news:identity-wallets". */
export function halfLifeFor(source: string | undefined, s: OrbitSettings): number {
  const kind = (source ?? "").split(":")[0].trim().toLowerCase();
  return s.halfLifeDays[kind] ?? s.defaultHalfLifeDays;
}

/** 1. Signal weight: w = c · 2^(−age / h). */
export function signalWeight(confidence: number, ageDays: number, halfLifeDays: number): number {
  return clamp(confidence, 0, 1) * Math.pow(2, -Math.max(0, ageDays) / Math.max(1, halfLifeDays));
}

/** 2. Exposure: E = ±L·I (downside negative), R = E·(1 − m). */
export function exposure(direction: string, likelihood: number, impact: number, mitigation: number, s: OrbitSettings = DEFAULT_SETTINGS) {
  const L = clamp(Math.round(likelihood), 1, 5);
  const I = clamp(Math.round(impact), 1, 5);
  const m = clamp(mitigation, 0, s.maxMitigation);
  const inherent = (direction === "upside" ? 1 : -1) * L * I;
  return { likelihood: L, impact: I, mitigation: m, inherent, residual: round2(inherent * (1 - m)) };
}

/** Several treatments together: m = 1 − Π(1 − mᵢ), capped. */
export function combineMitigation(ms: number[], s: OrbitSettings = DEFAULT_SETTINGS): number {
  return clamp(1 - ms.reduce((acc, m) => acc * (1 - clamp(m, 0, s.maxMitigation)), 1), 0, s.maxMitigation);
}

/** The lowest impact an uncertainty may have, from the criticality of what it lands on. */
export function impactFloor(criticalities: unknown[], s: OrbitSettings = DEFAULT_SETTINGS): number {
  return Math.max(1, ...criticalities.map((c) => s.criticalityFloor[String(c)] ?? 1));
}

/** 4. Key result pace: p = (current − baseline)/(target − baseline); pace = min(1, p/e). */
export function keyResultPace(baseline: number, target: number, current: number | undefined, expected: number) {
  const span = target - baseline;
  const progress = current === undefined || span === 0 ? 0 : (current - baseline) / span;
  const pace = expected <= 0 ? 1 : clamp(progress / expected, 0, 1);
  return { progress: round2(progress), pace: round2(pace) };
}

/** Share of a period that has passed, 0 to 1. */
export function expectedProgress(start: string | undefined, end: string | undefined, now: Date): number {
  if (!start || !end) return 0;
  const a = Date.parse(`${start}T00:00:00Z`), b = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a || !Number.isFinite(now.getTime())) return 0;
  return clamp((now.getTime() - a) / (b - a), 0, 1);
}

/** "2027-Q1" → first and last day of the quarter; "2027-H2", "2027" likewise. */
export function periodDates(period: string | undefined): { start: string; end: string } | undefined {
  const m = /^(\d{4})(?:-(Q[1-4]|H[12]))?$/.exec((period ?? "").trim());
  if (!m) return undefined;
  const y = Number(m[1]);
  const [from, months] = !m[2] ? [0, 12] : m[2][0] === "Q" ? [(Number(m[2][1]) - 1) * 3, 3] : [(Number(m[2][1]) - 1) * 6, 6];
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { start: iso(new Date(Date.UTC(y, from, 1))), end: iso(new Date(Date.UTC(y, from + months, 1))) };
}

/** 5. Objective confidence: C = clamp(H − 0.5·D + 0.25·U, 0, 1). D and U are summed residuals / 25, capped at 1. */
export function objectiveConfidence(health: number, downside: number, upside: number, s: OrbitSettings = DEFAULT_SETTINGS) {
  const D = clamp(Math.abs(downside) / 25, 0, 1);
  const U = clamp(Math.abs(upside) / 25, 0, 1);
  const confidence = round2(clamp(health - s.downsideFactor * D + s.upsideFactor * U, 0, 1));
  return { D: round2(D), U: round2(U), confidence, health: healthOf(confidence, s) };
}

export const healthOf = (c: number, s: OrbitSettings = DEFAULT_SETTINGS): Health => (c >= s.onTrack ? "on track" : c >= s.atRisk ? "at risk" : "off track");

/**
 * 6. Risk indicator band. `amber` and `red` are where those bands start. When red is above amber,
 * higher is worse (red when the value is over `red`); when red is below amber, lower is worse.
 */
export function indicatorBand(value: number | undefined, amber: number | undefined, red: number | undefined): Band | undefined {
  if (value === undefined || amber === undefined || red === undefined) return undefined;
  if (red >= amber) return value > red ? "red" : value >= amber ? "amber" : "green";
  return value < red ? "red" : value <= amber ? "amber" : "green";
}
