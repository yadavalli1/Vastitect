/**
 * Tracker (Monitor): records key result and risk indicator values and writes the scores computed from
 * them (pace, exposure, bands, objective confidence). Values from a declared source, and the arithmetic
 * on them, are applied without review; a value for something with no declared source is reviewed.
 */
import type { Element, PropertyValue } from "@vastitecture/core";
import { T, evaluate, num, ofType } from "@vastitecture/notation-orbit";
import type { ElementSpec } from "@vastitecture/spec";
import { isoDate, isEmptyPatch, propose, type AgentContext, type AgentResult, type Proposal } from "./proposal";

export interface Reading {
  /** Name or id of a key result or risk indicator. */
  name: string;
  value: number;
  asOf?: string;
}

export function record(ctx: AgentContext, readings: Reading[]): AgentResult {
  const declared: ElementSpec[] = [];
  const undeclared: ElementSpec[] = [];
  const notes: string[] = [];
  const targets = [...ofType(ctx.ws, T.KeyResult), ...ofType(ctx.ws, T.RiskIndicator)];
  for (const r of readings) {
    const e = targets.find((x) => x.id === r.name || x.name === r.name);
    if (!e) {
      notes.push(`Tracker has no key result or risk indicator named "${r.name}"`);
      continue;
    }
    const asOf = r.asOf ?? isoDate(ctx.now);
    if (num(e.properties.current) === r.value && e.properties.asOf === asOf) continue;
    (e.properties.source ? declared : undeclared).push({ id: e.id, name: e.name, properties: { current: r.value, asOf } });
  }
  const proposals: Proposal[] = [];
  if (declared.length) proposals.push(propose(ctx.ws, ctx.reg, { agent: "Tracker", title: `Record ${declared.length} metric value(s)`, review: "auto", spec: { elements: declared }, rationale: declared.map((d) => `${d.name}: ${d.properties!.current} (from its declared source)`) }));
  if (undeclared.length) proposals.push(propose(ctx.ws, ctx.reg, { agent: "Tracker", title: `Record ${undeclared.length} value(s) with no declared source`, review: "required", spec: { elements: undeclared }, rationale: undeclared.map((d) => `${d.name}: ${d.properties!.current}, typed in or from an undeclared source`) }));
  return { proposals, notes };
}

export interface Breach {
  indicator: string;
  from?: string;
  to: string;
  value?: number;
}

/** Write every computed score that changed. Returns the indicator band changes as breaches. */
export function recompute(ctx: AgentContext): AgentResult & { breaches: Breach[] } {
  const ev = evaluate(ctx.ws, ctx.now);
  const edits: ElementSpec[] = [];
  const breaches: Breach[] = [];
  const set = (e: Element, values: Record<string, PropertyValue | undefined>) => {
    const changed: Record<string, PropertyValue> = {};
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) {
        if (e.properties[k] !== undefined) changed[k] = null;
      } else if (e.properties[k] !== v) changed[k] = v;
    }
    if (Object.keys(changed).length) edits.push({ id: e.id, name: e.name, properties: changed });
  };
  for (const u of ofType(ctx.ws, T.Uncertainty)) {
    const s = ev.uncertainties.get(u.id)!;
    set(u, { inherent: s.inherent, residual: s.residual });
  }
  for (const k of ofType(ctx.ws, T.KeyResult)) {
    const s = ev.keyResults.get(k.id);
    if (s?.measured) set(k, { progress: s.progress, pace: s.pace });
  }
  for (const i of ofType(ctx.ws, T.RiskIndicator)) {
    const band = ev.indicators.get(i.id)?.band;
    const old = i.properties.band as string | undefined;
    // An indicator marked red by hand or by an import may have no date yet: the breach is dated from now on.
    const redSince = band === "red" ? String((old === "red" ? i.properties.redSince : undefined) ?? i.properties.asOf ?? isoDate(ctx.now)) : undefined;
    set(i, { band, redSince });
    if (band && band !== old) breaches.push({ indicator: i.name, from: old, to: band, value: num(i.properties.current) });
  }
  for (const o of ofType(ctx.ws, T.Objective)) {
    if (o.properties.status === "draft") continue;
    const s = ev.objectives.get(o.id)!;
    set(o, { confidence: s.confidence, health: s.health });
  }
  const proposals: Proposal[] = [];
  if (edits.length) {
    const p = propose(ctx.ws, ctx.reg, { agent: "Tracker", title: `Recompute ${edits.length} score(s)`, review: "auto", spec: { elements: edits }, rationale: ["Arithmetic from the scoring rules on the values in the model"] });
    if (!isEmptyPatch(p.patch)) proposals.push(p);
  }
  return { proposals, notes: breaches.map((b) => `"${b.indicator}" ${b.from ? `went ${b.from} → ${b.to}` : `is ${b.to}`}${b.value !== undefined ? ` at ${b.value}` : ""}`), breaches };
}
