/**
 * The ORBIT loop: Sense → Assess → Decide → Monitor, with the Auditor checking every pass. Each agent
 * only proposes; the loop applies a proposal through the model store's `applyPatch` command (the same
 * write path, and undo history, as the app's review dialog) when it is auto-applied or a person approves it.
 */
import { ModelStore, checkRules, type ModelPatch, type Problem, type Registry, type Workspace } from "@vastitecture/core";
import { audit, evaluate, ofType, T, type Health } from "@vastitecture/notation-orbit";
import type { ModelSpec } from "@vastitecture/spec";
import { assess, rescore } from "./analyst";
import { digest, type DigestEntry } from "./digest";
import { isEmptyPatch, patchFor, ProposalError, type AgentName, type AgentResult, type Proposal } from "./proposal";
import { observe, senseModel, type Observation } from "./scout";
import { strategize } from "./strategist";
import { record, recompute, type Breach, type Reading } from "./tracker";

export type Decision = "approve" | "reject" | "defer";
/** A person reviewing a proposal. The default approves everything. */
export type Reviewer = (p: Proposal, ws: Workspace) => Decision;
export const approveAll: Reviewer = () => "approve";

export interface PassInput {
  /** Changes people make directly (commit objectives, rename a treatment, adjust a mitigation). */
  edits?: { title: string; spec: ModelSpec | ((ws: Workspace) => ModelSpec) }[];
  observations?: Observation[];
  readings?: Reading[];
  /** Let the Scout also read fit and lifecycle facts from the model near committed objectives. */
  senseModel?: boolean;
}

export interface Decided {
  agent: AgentName;
  title: string;
  review: Proposal["review"];
  decision: Decision | "auto" | "failed";
  rationale: string[];
  error?: string;
}

export interface ObjectiveSnapshot {
  name: string;
  confidence: number;
  health: Health;
  pace: number;
  D: number;
  U: number;
}

export interface PassResult {
  date: string;
  decided: Decided[];
  notes: string[];
  breaches: Breach[];
  problems: Problem[];
  objectives: ObjectiveSnapshot[];
  digest: DigestEntry[];
  /** Every patch applied in this pass, in order. */
  patches: ModelPatch[];
}

export function snapshot(ws: Workspace, now: Date): ObjectiveSnapshot[] {
  const ev = evaluate(ws, now);
  return ofType(ws, T.Objective)
    .filter((o) => o.properties.status !== "draft")
    .map((o) => {
      const s = ev.objectives.get(o.id)!;
      return { name: o.name, confidence: s.confidence, health: s.health, pace: s.pace, D: s.D, U: s.U };
    });
}

/** The Auditor as an agent: the ORBIT checks plus the workspace's own architecture rules. It never edits. */
export function auditor(ws: Workspace, now: Date): Problem[] {
  return [...audit(ws, now), ...checkRules(ws, ws.rules, { now }).flatMap((r) => r.problems)];
}

export function runPass(store: ModelStore, reg: Registry, now: Date, input: PassInput = {}, reviewer: Reviewer = approveAll): PassResult {
  const start = store.state;
  const res: PassResult = { date: now.toISOString().slice(0, 10), decided: [], notes: [], breaches: [], problems: [], objectives: [], digest: [], patches: [] };
  const ctx = () => ({ ws: store.state, reg, now });

  const apply = (agent: AgentName, title: string, spec: ModelSpec) => {
    const { patch } = patchFor(store.state, spec, reg);
    if (isEmptyPatch(patch)) return;
    store.dispatch({ type: "applyPatch", patch }, { label: `${agent}: ${title}` });
    res.patches.push(patch);
  };
  /** Proposals made against one state are re-based onto the current one before they are applied. */
  const settle = (out: AgentResult) => {
    res.notes.push(...out.notes);
    for (const p of out.proposals) {
      const decision: Decision | "auto" = p.review === "auto" ? "auto" : reviewer(p, store.state);
      const entry: Decided = { agent: p.agent, title: p.title, review: p.review, decision, rationale: p.rationale };
      try {
        if (decision === "auto" || decision === "approve") apply(p.agent, p.title, p.spec);
        else if (decision === "reject" && p.onReject) apply(p.agent, `rejected: ${p.title}`, p.onReject);
      } catch (e) {
        if (!(e instanceof ProposalError)) throw e;
        entry.decision = "failed";
        entry.error = e.message;
      }
      res.decided.push(entry);
    }
  };

  for (const e of input.edits ?? []) {
    apply("Person", e.title, typeof e.spec === "function" ? e.spec(store.state) : e.spec);
    res.decided.push({ agent: "Person", title: e.title, review: "auto", decision: "auto", rationale: [] });
  }
  // Sense
  if (input.observations?.length) settle(observe(ctx(), input.observations));
  if (input.senseModel) settle(senseModel(ctx()));
  // Monitor: values first, so the assessment sees this week's numbers
  if (input.readings?.length) settle(record(ctx(), input.readings));
  const first = recompute(ctx());
  res.breaches.push(...first.breaches);
  settle(first);
  // Assess
  settle(assess(ctx()));
  settle(rescore(ctx()));
  settle(recompute(ctx()));
  // Decide
  settle(strategize(ctx()));
  // Monitor again: the scores after this pass's decisions
  const last = recompute(ctx());
  res.breaches.push(...last.breaches);
  settle(last);

  res.problems = auditor(store.state, now);
  res.objectives = snapshot(store.state, now);
  res.digest = digest(start, store.state, now);
  return res;
}

export interface ScenarioWeek extends PassInput {
  week: number;
}

export interface Scenario {
  id: string;
  industry: string;
  name: string;
  description: string;
  /** Monday of week 0. */
  start: string;
  weeks: number;
  build(): Workspace;
  events: ScenarioWeek[];
  reviewer?: Reviewer;
  /** Run the Scout over the model's own facts every week. */
  senseModel?: boolean;
}

export interface SimulationResult {
  scenario: string;
  initial: Workspace;
  workspace: Workspace;
  weeks: (PassResult & { week: number })[];
  store: ModelStore;
}

export const weekDate = (start: string, week: number) => new Date(Date.parse(`${start}T00:00:00Z`) + week * 7 * 86_400_000);

/** Run a scenario week by week. Weeks with no events still run the loop: signals age, periods advance. */
export function simulate(scenario: Scenario, reg: Registry, opts: { reviewer?: Reviewer; weeks?: number } = {}): SimulationResult {
  const initial = scenario.build();
  const store = new ModelStore(initial);
  const reviewer = opts.reviewer ?? scenario.reviewer ?? approveAll;
  const weeks: SimulationResult["weeks"] = [];
  for (let w = 0; w <= (opts.weeks ?? scenario.weeks); w++) {
    const events = scenario.events.filter((e) => e.week === w);
    const input: PassInput = {
      edits: events.flatMap((e) => e.edits ?? []),
      observations: events.flatMap((e) => e.observations ?? []),
      readings: events.flatMap((e) => e.readings ?? []),
      senseModel: scenario.senseModel || events.some((e) => e.senseModel),
    };
    weeks.push({ week: w, ...runPass(store, reg, weekDate(scenario.start, w), input, reviewer) });
  }
  return { scenario: scenario.id, initial, workspace: store.state, weeks, store };
}
