/**
 * Scout (Sense): files new signals and refreshes existing ones. Observations come from discovery
 * connectors, cost exports, traces, incident tools, work items or news; `senseModel` also reads facts
 * already in the model (fit, lifecycle). Refreshing evidence and dates on an existing signal is applied
 * without review; a new signal, or a change to what a signal claims, is reviewed.
 */
import type { Element, PropertyValue } from "@vastitecture/core";
import { Links, R, T, directionOf, evaluate, isInternal, ofType, type Quadrant } from "@vastitecture/notation-orbit";
import type { ElementSpec, ModelSpec } from "@vastitecture/spec";
import { neighbourhood } from "./scope";
import { isoDate, propose, type AgentContext, type AgentResult, type Proposal } from "./proposal";

export interface Observation {
  /** The signal's name: one fact, stated plainly. Matching names refresh an existing signal. */
  name: string;
  quadrant: Quadrant;
  evidence?: string;
  /** "<kind>:<detail>", e.g. traces:kyc-vendor, cost:aws, news:identity-wallets. The kind sets the half-life. */
  source: string;
  /** 0 to 1: 0.5 for an analyst estimate, 0.9 for a metric read from a connector. */
  confidence: number;
  /** Defaults to the loop's clock. */
  observedAt?: string;
  /** Names or ids of the elements the evidence is about. */
  concerns: string[];
  halfLifeDays?: number;
  /** Optional hints for the Analyst: how likely and how large, 1 to 5, and what could happen. */
  likelihood?: number;
  impact?: number;
  scenario?: string;
  /** Pin the signal to objectives by name instead of finding them through the architecture. */
  objective?: string;
}

/** Properties that only refresh the evidence (no review) versus those that change the claim (review). */
const REFRESH_KEYS = ["evidence", "observedAt", "confidence", "source"] as const;

function signalProps(o: Observation, now: Date): Record<string, PropertyValue> {
  const p: Record<string, PropertyValue> = {
    quadrant: o.quadrant,
    origin: isInternal(o.quadrant) ? "internal" : "external",
    source: o.source,
    confidence: o.confidence,
    observedAt: o.observedAt ?? isoDate(now),
  };
  if (o.evidence !== undefined) p.evidence = o.evidence;
  if (o.halfLifeDays !== undefined) p.halfLifeDays = o.halfLifeDays;
  if (o.likelihood !== undefined) p.likelihoodHint = o.likelihood;
  if (o.impact !== undefined) p.impactHint = o.impact;
  if (o.scenario !== undefined) p.scenario = o.scenario;
  if (o.objective !== undefined) p.objective = o.objective;
  return p;
}

const resolve = (ctx: AgentContext, ref: string): Element | undefined => ctx.ws.elements[ref] ?? Object.values(ctx.ws.elements).find((e) => e.name === ref && !e.type.startsWith("orbit:"));

export function observe(ctx: AgentContext, observations: Observation[]): AgentResult {
  const proposals: Proposal[] = [];
  const notes: string[] = [];
  const existing = new Map(ofType(ctx.ws, T.Signal).map((s) => [s.name, s]));
  for (const o of observations) {
    const about = o.concerns.map((c) => resolve(ctx, c));
    const missing = o.concerns.filter((_, i) => !about[i]);
    if (missing.length) {
      notes.push(`Scout skipped "${o.name}": no element named ${missing.map((m) => `"${m}"`).join(", ")}`);
      continue;
    }
    const props = signalProps(o, ctx.now);
    const old = existing.get(o.name);
    if (!old) {
      const spec: ModelSpec = {
        elements: [{ name: o.name, type: T.Signal, description: o.evidence, properties: props }],
        relationships: about.map((e) => ({ from: o.name, to: e!.id, type: R.Concerns })),
      };
      proposals.push(propose(ctx.ws, ctx.reg, { agent: "Scout", title: `New ${o.quadrant}: ${o.name}`, review: "required", spec, rationale: [`${o.source}, confidence ${o.confidence}${o.evidence ? `: ${o.evidence}` : ""}`] }));
      continue;
    }
    const refresh: Record<string, PropertyValue> = {};
    const claim: Record<string, PropertyValue> = {};
    for (const [k, v] of Object.entries(props)) {
      if (old.properties[k] === v) continue;
      ((REFRESH_KEYS as readonly string[]).includes(k) ? refresh : claim)[k] = v;
    }
    const linked = new Set(new Links(ctx.ws).targets(old.id, R.Concerns).map((e) => e.id));
    const newLinks = about.filter((e) => !linked.has(e!.id)).map((e) => ({ from: old.id, to: e!.id, type: R.Concerns }));
    if (Object.keys(refresh).length)
      proposals.push(propose(ctx.ws, ctx.reg, { agent: "Scout", title: `Refresh evidence: ${o.name}`, review: "auto", spec: { elements: [{ id: old.id, name: old.name, properties: refresh }] }, rationale: [`Re-read ${o.source} on ${props.observedAt}`] }));
    if (Object.keys(claim).length || newLinks.length)
      proposals.push(propose(ctx.ws, ctx.reg, { agent: "Scout", title: `Update signal: ${o.name}`, review: "required", spec: { elements: [{ id: old.id, name: old.name, properties: claim }], relationships: newLinks }, rationale: [`Changed: ${[...Object.keys(claim), ...(newLinks.length ? ["concerns"] : [])].join(", ")}`] }));
  }
  return { proposals, notes };
}

const WEAK_FIT = new Set(["Insufficient", "Unreasonable", "Poor"]);
const ARCH_TYPES = new Set(["archimate:Capability", "archimate:ApplicationComponent", "c4:SoftwareSystem"]);

/**
 * Signals read from the model itself, near committed objectives: weak functional or technical fit
 * and systems being retired (weaknesses), and strong, current systems (strengths).
 */
export function senseModel(ctx: AgentContext, depth = 2): AgentResult {
  const known = new Set(ofType(ctx.ws, T.Signal).map((s) => s.name));
  const near = new Set<string>();
  for (const o of ofType(ctx.ws, T.Objective).filter((o) => o.properties.status === "committed")) for (const id of neighbourhood(ctx.ws, o.id, depth).keys()) near.add(id);
  const obs: Observation[] = [];
  for (const id of near) {
    const e = ctx.ws.elements[id];
    if (!e || !ARCH_TYPES.has(e.type)) continue;
    const fn = String(e.properties.functionalFit ?? ""), tech = String(e.properties.technicalFit ?? "");
    const phase = e.lifecycle?.phase;
    const facts: [string, Quadrant, string][] = [];
    if (WEAK_FIT.has(fn)) facts.push([`${e.name} has functional fit ${fn}`, "weakness", "model:functionalFit"]);
    if (WEAK_FIT.has(tech)) facts.push([`${e.name} has technical fit ${tech}`, "weakness", "model:technicalFit"]);
    if ((phase === "phaseOut" || phase === "endOfLife") && e.properties.criticality === "Mission critical") facts.push([`${e.name} is being retired (${phase})`, "weakness", "model:lifecycle"]);
    if (tech === "Excellent" && (phase === "active" || phase === "phaseIn") && fn !== "Insufficient") facts.push([`${e.name} is current and technically excellent`, "strength", "model:technicalFit"]);
    for (const [name, quadrant, source] of facts) if (!known.has(name)) obs.push({ name, quadrant, source, confidence: 0.9, concerns: [e.id], evidence: `From the model: ${source.slice(6)} on ${e.name}` });
  }
  obs.sort((a, b) => a.name.localeCompare(b.name));
  return observe(ctx, obs);
}

/** Current weights, for reports: which signals are fading and which point which way. */
export function signalSummary(ctx: AgentContext) {
  const ev = evaluate(ctx.ws, ctx.now);
  return ofType(ctx.ws, T.Signal).map((s) => ({ name: s.name, direction: directionOf(String(s.properties.quadrant)), ...ev.signals.get(s.id)! }));
}

export type { ElementSpec };
