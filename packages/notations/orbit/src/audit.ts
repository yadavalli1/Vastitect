/**
 * The Auditor: checks the whole ORBIT model and reports problems. It never edits the model.
 * Problems use codes `orbit:<check>` so the problems panel and the CLI can filter and count them.
 */
import type { Problem, Workspace } from "@vastitecture/plugin-sdk";
import { evaluate, num, ofType, str, type OrbitEvaluation } from "./evaluate";
import { QUADRANTS, R, T } from "./vocab";

/** Which element types each ORBIT relationship may connect ("*" = any element). */
export const LINK_ENDS: Record<string, [string[], string[]]> = {
  [R.Measures]: [[T.KeyResult], [T.Objective]],
  [R.Affects]: [[T.Uncertainty], [T.Objective]],
  [R.EvidencedBy]: [[T.Uncertainty], [T.Signal]],
  [R.ExposedThrough]: [[T.Uncertainty], ["*"]],
  [R.Concerns]: [[T.Signal], ["*"]],
  [R.Watches]: [[T.RiskIndicator], [T.Uncertainty]],
  [R.Treats]: [[T.Treatment], [T.Uncertainty]],
  [R.Combines]: [[T.Treatment], [T.Signal]],
};

export function audit(ws: Workspace, now: Date = new Date(), ev: OrbitEvaluation = evaluate(ws, now)): Problem[] {
  const out: Problem[] = [];
  const el = (id: string) => ({ kind: "element" as const, id });
  const add = (code: string, severity: Problem["severity"], message: string, target: Problem["target"]) => out.push({ code: `orbit:${code}`, severity, message, target });
  const name = (id: string) => `"${ws.elements[id]?.name ?? id}"`;

  for (const r of Object.values(ws.relationships)) {
    const ends = LINK_ENDS[r.type];
    const s = ws.elements[r.source], t = ws.elements[r.target];
    if (!ends || !s || !t) continue;
    const ok = (types: string[], type: string) => types.includes("*") ? !type.startsWith("orbit:") || type === T.Objective : types.includes(type);
    if (!ok(ends[0], s.type) || !ok(ends[1], t.type))
      add("invalid-link", "error", `${r.type} cannot go from ${name(s.id)} (${s.type}) to ${name(t.id)} (${t.type}); it connects ${ends[0].join("/")} to ${ends[1].join("/").replace("*", "an architecture element")}`, { kind: "relationship", id: r.id });
  }

  for (const o of ofType(ws, T.Objective)) {
    const sc = ev.objectives.get(o.id)!;
    if (!sc.keyResults.length) add("objective-without-key-results", "warning", `Objective ${name(o.id)} has no key results: nothing measures it`, el(o.id));
    if (!o.owner?.trim()) add("objective-without-owner", "warning", `Objective ${name(o.id)} has no owner`, el(o.id));
    if (o.properties.status === "committed" && !sc.expected && !o.properties.period && !o.properties.periodStart) add("objective-without-period", "warning", `Objective ${name(o.id)} is committed but has no period`, el(o.id));
  }
  for (const k of ofType(ws, T.KeyResult)) {
    const s = ev.keyResults.get(k.id);
    if (!s) add("key-result-unlinked", "warning", `Key result ${name(k.id)} measures no objective`, el(k.id));
    else if (!s.measured) add("key-result-without-target", "warning", `Key result ${name(k.id)} needs a baseline and a target`, el(k.id));
    else if (!s.read && s.expected >= 0.25) add("key-result-without-value", "info", `Key result ${name(k.id)} has no value a quarter into its period`, el(k.id));
  }
  for (const sg of ofType(ws, T.Signal)) {
    const s = ev.signals.get(sg.id)!;
    if (!QUADRANTS.includes(sg.properties.quadrant as never)) add("signal-without-quadrant", "error", `Signal ${name(sg.id)} needs a quadrant: ${QUADRANTS.join(", ")}`, el(sg.id));
    if (s.stale) add("stale-signal", "warning", `Signal ${name(sg.id)} is stale: weight ${s.weight.toFixed(2)} after ${s.ageDays} days (half-life ${s.halfLifeDays}). Refresh or retire it`, el(sg.id));
  }
  for (const u of ofType(ws, T.Uncertainty)) {
    const s = ev.uncertainties.get(u.id)!;
    for (const k of ["likelihood", "impact"] as const) {
      // An emptied field (null or "") is not set, as in the scores.
      const v = Number(u.properties[k]);
      if (str(u.properties[k]) !== undefined && !(Number.isInteger(v) && v >= 1 && v <= 5)) add("score-out-of-range", "error", `Uncertainty ${name(u.id)}: ${k} must be a whole number from 1 to 5`, el(u.id));
    }
    if ((num(u.properties.impact) ?? Infinity) < s.impactFloor) add("impact-below-floor", "warning", `Uncertainty ${name(u.id)}: impact ${u.properties.impact} is below ${s.impactFloor}, the floor for the critical elements it lands on`, el(u.id));
    if (!s.objectives.length) add("orphan-uncertainty", "warning", `Uncertainty ${name(u.id)} affects no objective`, el(u.id));
    if (!s.exposedThrough.length) add("unexposed-uncertainty", "warning", `Uncertainty ${name(u.id)} lands on no architecture element (add orbit:ExposedThrough)`, el(u.id));
    if (!s.evidence.length) add("unevidenced-uncertainty", "info", `Uncertainty ${name(u.id)} rests on no signal`, el(u.id));
    else if (s.evidence.every((id) => ev.signals.get(id)?.stale)) add("stale-evidence", "info", `Uncertainty ${name(u.id)} rests only on stale signals`, el(u.id));
    if (s.overAppetite) {
      const missing = [!u.owner?.trim() && "an owner", !s.treatments.length && "a treatment"].filter(Boolean);
      if (missing.length) add("above-appetite", "error", `Uncertainty ${name(u.id)} has residual ${s.residual}, beyond appetite, and needs ${missing.join(" and ")}`, el(u.id));
    }
  }
  for (const i of ofType(ws, T.RiskIndicator)) {
    if (!ws.relationships || !Object.values(ws.relationships).some((r) => r.type === R.Watches && r.source === i.id)) add("indicator-unlinked", "warning", `Risk indicator ${name(i.id)} watches no uncertainty`, el(i.id));
    if (ev.indicators.get(i.id)?.band === "red") add("indicator-red", "warning", `Risk indicator ${name(i.id)} is red at ${i.properties.current}${i.properties.unit ? ` ${i.properties.unit}` : ""}`, el(i.id));
  }
  for (const t of ofType(ws, T.Treatment)) {
    const m = t.properties.mitigation;
    if (m !== undefined && !(Number(m) >= 0 && Number(m) <= ev.settings.maxMitigation)) add("mitigation-out-of-range", "error", `Treatment ${name(t.id)}: mitigation must be between 0 and ${ev.settings.maxMitigation}`, el(t.id));
    if (!Object.values(ws.relationships).some((r) => r.type === R.Treats && r.source === t.id)) add("treatment-unlinked", "warning", `Treatment ${name(t.id)} treats no uncertainty`, el(t.id));
  }
  return out;
}
