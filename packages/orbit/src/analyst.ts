/**
 * Analyst (Assess): turns signals into uncertainties scored against an objective, with the reasoning
 * behind each number, and re-scores an uncertainty when its risk indicator turns red. Nothing it
 * writes is applied without review.
 */
import type { Element, Id } from "@vastitecture/core";
import { Links, R, T, clamp, directionOf, evaluate, exposure, impactFloor, num, ofType } from "@vastitecture/notation-orbit";
import type { ModelSpec } from "@vastitecture/spec";
import { concerns, objectivesFor } from "./scope";
import { propose, type AgentContext, type AgentResult, type Proposal } from "./proposal";

/** The name of an uncertainty: what could happen, from the signal's scenario, else the signal itself. */
function uncertaintyName(ws: { elements: Record<Id, Element> }, signal: Element, objective: Element, several: boolean): string {
  const base = String(signal.properties.scenario ?? "").trim() || `${signal.name}: effect on "${objective.name}"`;
  const name = several ? `${base} (${objective.name})` : base;
  const taken = new Set(Object.values(ws.elements).map((e) => e.name));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`)) return `${name} ${i}`;
}

export function assess(ctx: AgentContext): AgentResult {
  const { ws, now } = ctx;
  const ev = evaluate(ws, now);
  const links = new Links(ws);
  const scopes = new Map();
  const proposals: Proposal[] = [];
  const notes: string[] = [];
  const reserved = new Set<string>();
  for (const s of ofType(ws, T.Signal)) {
    const q = String(s.properties.quadrant);
    if (q === "strength") continue; // strengths enable plays; they are not uncertainties on their own
    if (!["weakness", "threat", "opportunity"].includes(q)) continue;
    const sc = ev.signals.get(s.id)!;
    if (sc.stale) {
      notes.push(`Analyst skipped stale signal "${s.name}" (weight ${sc.weight}); the Scout should refresh or retire it`);
      continue;
    }
    const about = concerns(links, s);
    const objectives = objectivesFor(ws, links, s, scopes);
    if (!objectives.length) {
      notes.push(`Analyst found no committed objective that "${s.name}" bears on`);
      continue;
    }
    for (const o of objectives) {
      const done = links.sources(s.id, R.EvidencedBy).some((u) => links.targets(u.id, R.Affects).some((x) => x.id === o.id));
      if (done) continue;
      const direction = directionOf(q);
      const hintL = num(s.properties.likelihoodHint), hintI = num(s.properties.impactHint);
      const conf = num(s.properties.confidence) ?? 0.5;
      const aged = sc.weight < conf / 2;
      const likelihood = clamp((hintL ?? 3) - (aged ? 1 : 0), 1, 5);
      const crit = about.filter((e) => e.properties.criticality);
      const floor = impactFloor(about.map((e) => e.properties.criticality), ev.settings);
      const impact = clamp(Math.max(hintI ?? 3, floor), 1, 5);
      const x = exposure(direction, likelihood, impact, 0, ev.settings);
      let name = uncertaintyName(ws, s, o, objectives.length > 1);
      while (reserved.has(name)) name += " (again)";
      reserved.add(name);
      const owner = [...crit].sort((a, b) => impactFloor([b.properties.criticality]) - impactFloor([a.properties.criticality]))[0]?.owner ?? o.owner;
      const rationale = [
        `Likelihood ${likelihood}: ${hintL !== undefined ? `the Scout's estimate ${hintL}` : "default 3, no estimate given"}${aged ? ", one step lower because the evidence is past one half-life" : ""} (signal weight ${sc.weight})`,
        `Impact ${impact}: ${hintI !== undefined ? `estimate ${hintI}` : "default 3"}${floor > 1 ? `, floor ${floor} from ${crit.map((e) => `${e.name} (${e.properties.criticality})`).join(", ")}` : ""}`,
        `Inherent exposure ${x.inherent} on "${o.name}" (appetite ${ev.objectives.get(o.id)?.appetite})`,
      ];
      const spec: ModelSpec = {
        elements: [{ name, type: T.Uncertainty, ...(owner ? { owner } : {}), description: `${direction === "downside" ? "Risk" : "Opportunity"} for "${o.name}", from the ${q} "${s.name}".`, properties: { direction, likelihood, impact, inherent: x.inherent, residual: x.residual, status: "open", rationale: rationale.join(". ") } }],
        relationships: [{ from: name, to: o.id, type: R.Affects }, { from: name, to: s.id, type: R.EvidencedBy }, ...about.map((e) => ({ from: name, to: e.id, type: R.ExposedThrough }))],
      };
      proposals.push(propose(ws, ctx.reg, { agent: "Analyst", title: `Score ${direction}: ${name} (L${likelihood} × I${impact} = ${x.inherent})`, review: "required", spec, rationale }));
    }
  }
  return { proposals, notes };
}

/**
 * Red proposes raising likelihood by one step, once per breach (the Tracker stamps `redSince` when an
 * indicator turns red). Indicators that turn red together are one proposal and one step. The breaches
 * already dealt with, applied or rejected, are kept in `rescoredFor` as `indicator id@red since`, one
 * per indicator. Amber asks for a weekly re-score: it is reported, not changed.
 */
export function rescore(ctx: AgentContext): AgentResult {
  const { ws } = ctx;
  const ev = evaluate(ws, ctx.now);
  const links = new Links(ws);
  const proposals: Proposal[] = [];
  const notes: string[] = [];
  const indicators = ofType(ws, T.RiskIndicator);
  const since = (i: Element) => String(i.properties.redSince ?? i.properties.asOf ?? "");
  const stamp = (i: Element) => `${i.id}@${since(i)}`;
  for (const u of ofType(ws, T.Uncertainty)) {
    if (u.properties.status === "closed") continue;
    const watching = indicators.filter((i) => links.targets(i.id, R.Watches).some((x) => x.id === u.id));
    for (const i of watching) if (i.properties.band === "amber") notes.push(`"${i.name}" is amber at ${i.properties.current}: re-score "${u.name}" this week`);
    const known = String(u.properties.rescoredFor ?? "").split(",").filter(Boolean);
    const breaches = watching.filter((i) => i.properties.band === "red" && !known.includes(stamp(i)));
    if (!breaches.length) continue;
    const { likelihood: L, impact, direction } = ev.uncertainties.get(u.id)!;
    const next = Math.min(5, L + 1);
    if (next === L) {
      notes.push(`${breaches.map((i) => `"${i.name}"`).join(", ")} ${breaches.length > 1 ? "are" : "is"} red but "${u.name}" is already at likelihood 5: consider a stronger treatment`);
      continue;
    }
    const x = exposure(direction, next, impact, 0, ev.settings);
    const rationale = [...breaches.map((i) => `"${i.name}" turned red at ${i.properties.current}${i.properties.unit ? ` ${i.properties.unit}` : ""} (red from ${i.properties.red}) on ${since(i)}`), `Likelihood ${L} → ${next}: inherent ${x.inherent}`];
    const rescoredFor = [...known.filter((k) => !breaches.some((i) => k.startsWith(`${i.id}@`))), ...breaches.map(stamp)].join(",");
    const edit = (properties: Element["properties"]): ModelSpec => ({ elements: [{ id: u.id, name: u.name, properties: { ...properties, rescoredFor } }] });
    proposals.push(propose(ws, ctx.reg, { agent: "Analyst", title: `Re-score after red indicator: ${u.name} (likelihood ${L} → ${next})`, review: "required", spec: edit({ likelihood: next, inherent: x.inherent }), rationale, onReject: edit({}) }));
  }
  return { proposals, notes };
}
