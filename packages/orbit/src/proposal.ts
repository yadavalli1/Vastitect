import type { ModelPatch, Registry, Workspace } from "@vastitecture/core";
import { applySpec, specPatch, type ModelSpec } from "@vastitecture/spec";

export type AgentName = "Scout" | "Analyst" | "Strategist" | "Tracker" | "Auditor" | "Person";

/**
 * One change an agent wants to make. It is written as a model spec (the same format agents use through
 * `vastitecture apply` and the MCP server) and shown as a ModelPatch diff. `review: "auto"` is only for
 * the changes the ORBIT spec lets an agent make alone: refreshing evidence on an existing signal and
 * recording metric values and the scores computed from them.
 */
export interface Proposal {
  agent: AgentName;
  title: string;
  review: "auto" | "required";
  spec: ModelSpec;
  /** What applying it would change, against the workspace it was made for. */
  patch: ModelPatch;
  /** Why: the inputs behind each number, so a person can challenge it. */
  rationale: string[];
  /** Recorded when a person rejects it, so the decision is remembered and not proposed again. */
  onReject?: ModelSpec;
}

export class ProposalError extends Error {}

/** The patch a spec makes on a workspace. Throws when the spec does not apply. */
export function patchFor(ws: Workspace, spec: ModelSpec, reg: Registry): { patch: ModelPatch; next: Workspace } {
  const res = applySpec(ws, spec, reg);
  if (res.errors.length) throw new ProposalError(res.errors.join("; "));
  return { patch: specPatch(ws, res.workspace).patch, next: res.workspace };
}

export function propose(ws: Workspace, reg: Registry, p: Omit<Proposal, "patch">): Proposal {
  return { ...p, patch: patchFor(ws, p.spec, reg).patch };
}

export const isEmptyPatch = (p: ModelPatch) =>
  !p.elements?.length && !p.relationships?.length && !p.views?.length && !p.adrs?.length && !p.removeElements?.length && !p.removeRelationships?.length && !p.removeViews?.length;

export interface AgentContext {
  ws: Workspace;
  reg: Registry;
  /** The loop's clock: scores, ages and expected progress are computed at this time. */
  now: Date;
}

export interface AgentResult {
  proposals: Proposal[];
  notes: string[];
}

export const isoDate = (d: Date) => d.toISOString().slice(0, 10);
