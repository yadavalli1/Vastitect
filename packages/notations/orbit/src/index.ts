import { definePlugin, type MappingRule, type NotationPack } from "@vastitecture/plugin-sdk";
import { audit } from "./audit";
import { renderPanel } from "./panel";
import { ARCHIMATE_ELEMENT, ARCHIMATE_RELATIONSHIP, BANDS, DIRECTIONS, HEALTH, OBJECTIVE_STATUS, ORIGINS, QUADRANTS, R, STRATEGIES, T, TREATMENT_STATUS, UNCERTAINTY_STATUS } from "./vocab";

export * from "./vocab";
export * from "./scoring";
export * from "./evaluate";
export * from "./audit";
export * from "./panel";

const G = "ORBIT";
/** What "any architecture element" leaves out, as in the Auditor: every ORBIT item but an objective. */
const NOT_ARCHITECTURE = Object.values(T).filter((t) => t !== T.Objective);
const n = (key: string, label: string) => ({ key, label, type: "number" as const, group: G });
const s = (key: string, label: string) => ({ key, label, type: "string" as const, group: G });
const e = (key: string, label: string, options: readonly string[]) => ({ key, label, type: "enum" as const, options: [...options], group: G });
const d = (key: string, label: string) => ({ key, label, type: "date" as const, group: G });

/**
 * ORBIT joins SWOT, risk and OKRs in one model anchored on the objective: Objectives, Risks and
 * opportunities (uncertainties), Baseline signals (the SWOT), Indicators (key results and key risk
 * indicators) and Treatments. Every item is an ordinary element, so it sits in the same model as the
 * capabilities, applications and data it lands on.
 */
export const pack: NotationPack = {
  id: "orbit",
  name: "ORBIT strategy",
  description: "Objectives, risks and opportunities, SWOT signals, key results and risk indicators, and treatments in one model.",
  elementTypes: [
    {
      id: T.Objective, name: "Objective", category: "Objectives", shape: "rounded", fill: "#ede9fe", icon: "path:M2 7A5 5 0 1 0 12 7A5 5 0 1 0 2 7M5 7A2 2 0 1 0 9 7A2 2 0 1 0 5 7", badge: "Objective", size: [200, 90],
      properties: [s("period", "Period (e.g. 2027-Q1)"), d("periodStart", "Period start"), d("periodEnd", "Period end"), n("appetite", "Risk appetite (largest residual downside)"), e("status", "Status", OBJECTIVE_STATUS), n("confidence", "Confidence (computed)"), e("health", "Health (computed)", HEALTH)],
    },
    {
      id: T.KeyResult, name: "Key result", category: "Objectives", shape: "rounded", fill: "#ddd6fe", icon: "path:M3 2V12M3 2.5H11L9 5L11 7.5H3", badge: "Key result", size: [190, 80],
      properties: [s("metric", "Metric"), s("unit", "Unit"), n("baseline", "Baseline"), n("target", "Target"), n("current", "Current"), n("weight", "Weight"), s("source", "Source (connector:query)"), d("asOf", "As of"), n("progress", "Progress (computed)"), n("pace", "Pace (computed)")],
    },
    {
      id: T.Signal, name: "Signal", category: "Signals", shape: "note", fill: "#fef9c3", badge: "Signal", size: [180, 80],
      properties: [e("quadrant", "Quadrant", QUADRANTS), e("origin", "Origin", ORIGINS), { key: "evidence", label: "Evidence", type: "text", group: G }, s("source", "Source (kind:detail)"), n("confidence", "Confidence (0 to 1)"), n("halfLifeDays", "Half-life (days)"), d("observedAt", "Observed"), n("likelihoodHint", "Likelihood hint (1 to 5)"), n("impactHint", "Impact hint (1 to 5)"), s("scenario", "What could happen")],
      variants: [{ property: "quadrant", values: { strength: { fill: "#dcfce7", badge: "Strength" }, weakness: { fill: "#fee2e2", badge: "Weakness" }, opportunity: { fill: "#dbeafe", badge: "Opportunity" }, threat: { fill: "#fed7aa", badge: "Threat" } } }],
    },
    {
      id: T.Uncertainty, name: "Uncertainty", category: "Risks and opportunities", shape: "hexagon", fill: "#fecaca", badge: "Risk", size: [200, 90],
      properties: [e("direction", "Direction", DIRECTIONS), n("likelihood", "Likelihood (1 to 5)"), n("impact", "Impact (1 to 5)"), n("inherent", "Inherent exposure (computed)"), n("mitigation", "Claimed mitigation (0 to 0.9)"), n("residual", "Residual exposure (computed)"), s("velocity", "Velocity"), { key: "rationale", label: "Rationale", type: "text", group: G }, e("status", "Status", UNCERTAINTY_STATUS)],
      variants: [{ property: "direction", values: { upside: { fill: "#bbf7d0", badge: "Opportunity" }, downside: { fill: "#fecaca", badge: "Risk" } } }],
    },
    {
      id: T.RiskIndicator, name: "Risk indicator", category: "Indicators", shape: "pill", fill: "#e0f2fe", icon: "path:M7 2L12 11.5H2ZM7 5.5V8M7 9.8V10.1", badge: "KRI", size: [190, 70],
      properties: [s("metric", "Metric"), s("unit", "Unit"), n("current", "Current"), n("green", "Green (target)"), n("amber", "Amber from"), n("red", "Red from"), s("source", "Source (connector:query)"), d("asOf", "As of"), e("band", "Band (computed)", BANDS)],
    },
    {
      id: T.Treatment, name: "Treatment", category: "Treatments", shape: "chevron", fill: "#fde68a", badge: "Treatment", size: [200, 80],
      properties: [e("strategy", "Strategy", STRATEGIES), n("mitigation", "Mitigation claimed (0 to 0.9)"), d("due", "Due"), e("status", "Status", TREATMENT_STATUS)],
    },
  ],
  relationshipTypes: [
    { id: R.Measures, name: "Measures", line: "dashed", targetMarker: "triangle", dependency: "none" },
    { id: R.Affects, name: "Affects", line: "dashed", targetMarker: "open", dependency: "none" },
    { id: R.EvidencedBy, name: "Evidenced by", line: "dotted", targetMarker: "arrow", dependency: "none" },
    { id: R.ExposedThrough, name: "Exposed through", line: "dotted", targetMarker: "arrow", dependency: "none", rollup: false },
    { id: R.Concerns, name: "Concerns", line: "dotted", targetMarker: "arrow", dependency: "none", rollup: false },
    { id: R.Watches, name: "Watches", line: "dotted", targetMarker: "arrow", dependency: "none" },
    { id: R.Treats, name: "Treats", line: "dashed", targetMarker: "open", dependency: "none" },
    { id: R.Combines, name: "Combines", line: "dotted", targetMarker: "arrow", dependency: "none" },
  ],
  viewpoints: [
    { id: "orbit:swot-board", name: "SWOT board", description: "Signals in four quadrants; the side panel fades stale ones.", elementTypes: [T.Signal] },
    { id: "orbit:exposure-heatmap", name: "Exposure heat map", description: "Uncertainties placed by likelihood and impact, with the treatments and indicators on them.", elementTypes: [T.Uncertainty, T.Treatment, T.RiskIndicator] },
    { id: "orbit:objective-tree", name: "Objective tree", description: "One objective with its key results, uncertainties, treatments and the architecture they land on.", layout: { direction: "DOWN" } },
  ],
  validity: {
    mode: "rules",
    rules: [
      { source: T.KeyResult, target: T.Objective, types: [R.Measures] },
      { source: T.Uncertainty, target: T.Objective, types: [R.Affects] },
      { source: T.Uncertainty, target: T.Signal, types: [R.EvidencedBy] },
      { source: T.RiskIndicator, target: T.Uncertainty, types: [R.Watches] },
      { source: T.Treatment, target: T.Uncertainty, types: [R.Treats] },
      { source: T.Treatment, target: T.Signal, types: [R.Combines] },
      { source: T.Uncertainty, target: "*", except: { target: NOT_ARCHITECTURE }, types: [R.ExposedThrough] },
      { source: T.Signal, target: "*", except: { target: NOT_ARCHITECTURE }, types: [R.Concerns] },
    ],
  },
  drillDown: [{ type: T.Objective, viewpoint: "orbit:objective-tree" }],
  reports: [
    { id: "orbit:risk-register", name: "ORBIT risk and opportunity register", kind: "catalog", rows: [T.Uncertainty], fields: ["name", "owner", "direction", "likelihood", "impact", "inherent", "mitigation", "residual", "status", "rationale"] },
    { id: "orbit:scorecard", name: "ORBIT objective scorecard", kind: "catalog", rows: [T.Objective, T.KeyResult], fields: ["name", "type", "owner", "period", "confidence", "health", "baseline", "target", "current", "pace"] },
    { id: "orbit:swot", name: "ORBIT SWOT signals", kind: "catalog", rows: [T.Signal], fields: ["name", "quadrant", "origin", "source", "confidence", "observedAt", "evidence"] },
    { id: "orbit:exposure-matrix", name: "Where uncertainties land", kind: "matrix", rows: [T.Uncertainty], columns: ["archimate:Capability", "concept:business-system", "archimate:DataObject", "archimate:WorkPackage"] },
  ],
};

/** Cross-notation mapping: ORBIT items appear on ArchiMate motivation views and in exchange-format exports. */
export const ORBIT_MAPPINGS: MappingRule[] = [
  ...Object.entries(ARCHIMATE_ELEMENT).map(([type, am]) => ({ concept: `orbit-${type.slice(6).toLowerCase()}`, label: `ORBIT ${type.slice(6)}`, members: { orbit: [type], archimate: [am] } })),
  ...Object.entries(ARCHIMATE_RELATIONSHIP).map(([type, am]) => ({ concept: `orbit-${type.slice(6).toLowerCase()}`, label: `ORBIT ${type.slice(6)} relationship`, members: { orbit: [type], archimate: [am] } })),
];

/** Architecture rules for an ORBIT workspace, written with the rule kinds every workspace has. */
export const ORBIT_RULES = [
  { id: "orbit-objectives-measured", description: "Every objective has an owner and at least one key result", severity: "warning", match: { type: T.Objective }, require: ["owner"], minIncoming: { type: R.Measures } },
  { id: "orbit-uncertainties-owned", description: "Every uncertainty has an owner", severity: "warning", match: { type: T.Uncertainty }, require: ["owner"] },
  { id: "orbit-uncertainties-land", description: "Every uncertainty affects an objective and lands on the architecture", severity: "warning", match: { type: T.Uncertainty }, minOutgoing: { type: R.ExposedThrough } },
  { id: "orbit-appetite", description: "Residual downside beyond the default appetite needs an owner and a treatment", severity: "error", match: { type: T.Uncertainty }, when: [{ property: "residual", op: "lt", value: -12 }], require: ["owner"], minIncoming: { type: R.Treats } },
  { id: "orbit-signals-dated", description: "Signals were observed in the last 180 days", severity: "info", match: { type: T.Signal }, maxAgeDays: { property: "observedAt", days: 180 } },
];

export default definePlugin({
  manifest: { id: "vastitecture.orbit", name: "ORBIT strategy", version: "0.1.0", apiVersion: "1.0.0", capabilities: ["notation", "validator", "panel"] },
  activate(ctx) {
    ctx.notations.register(pack);
    ctx.validators.register({ id: "orbit-auditor", run: (ws) => audit(ws) });
    ctx.panels.register({ id: "orbit", title: "ORBIT", render: (ws) => renderPanel(ws) });
  },
});
