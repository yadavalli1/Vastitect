/**
 * Scenarios: realistic quarters on the industry samples, used to test the loop end to end and to show
 * it from the command line (`vastitecture orbit simulate <id>`). Every number is illustrative.
 */
import type { Workspace } from "@vastitecture/core";
import { R, T } from "@vastitecture/notation-orbit";
import { buildBanking, buildInsurance, buildManufacturing, buildOnlineShop, buildTelecom } from "@vastitecture/samples";
import type { ElementSpec, ModelSpec } from "@vastitecture/spec";
import type { Reviewer, Scenario, ScenarioWeek } from "./loop";
import type { Reading } from "./tracker";

const edit = (title: string, spec: ModelSpec | ((ws: Workspace) => ModelSpec)) => ({ title, spec });

/**
 * Commit an existing ArchiMate goal as an ORBIT objective: the same element changes type, so it keeps its
 * place on ArchiMate views (shown as a Goal through the mapping table) and every link it already has.
 */
export function promoteGoal(name: string, objective: Omit<ElementSpec, "name" | "type">, rest: ModelSpec = {}) {
  return (ws: Workspace): ModelSpec => {
    const goal = Object.values(ws.elements).find((e) => e.name === name && (e.type === "archimate:Goal" || e.type === T.Objective));
    return { ...rest, elements: [{ ...(goal ? { id: goal.id } : {}), name, type: T.Objective, ...objective }, ...(rest.elements ?? [])] };
  };
}
const series = (name: string, points: Record<number, number>): ScenarioWeek[] => Object.entries(points).map(([w, value]) => ({ week: Number(w), readings: [{ name, value }] }));
/** Merge week entries so each week has one event list. */
function weeks(...lists: ScenarioWeek[][]): ScenarioWeek[] {
  const by = new Map<number, ScenarioWeek>();
  for (const e of lists.flat()) {
    const w = by.get(e.week) ?? { week: e.week };
    by.set(e.week, {
      ...w,
      ...(e.edits ? { edits: [...(w.edits ?? []), ...e.edits] } : {}),
      ...(e.observations ? { observations: [...(w.observations ?? []), ...e.observations] } : {}),
      ...(e.readings ? { readings: [...(w.readings ?? []), ...(e.readings as Reading[])] } : {}),
      ...(e.senseModel ? { senseModel: true } : {}),
    });
  }
  return [...by.values()].sort((a, b) => a.week - b.week);
}

// ---------------------------------------------------------------- banking (the spec's walkthrough)
export const BANKING_OBJECTIVE = "Open an account in under 10 minutes";
export const KYC_RISK = "KYC vendor slowdown or outage stalls onboarding";

export const banking: Scenario = {
  id: "banking",
  industry: "Banking",
  name: "Northbridge Bank: faster onboarding",
  description: "The spec's walkthrough. A KYC vendor slows down, a second vendor is approved, and its error rate turns red in week 7.",
  start: "2027-01-04",
  weeks: 12,
  build: buildBanking,
  events: weeks(
    [
      {
        week: 0,
        edits: [
          edit("Commit the onboarding objective", promoteGoal(BANKING_OBJECTIVE, { owner: "Head of Digital", properties: { period: "2027-Q1", periodStart: "2027-01-04", periodEnd: "2027-03-29", appetite: 12, status: "committed" } }, {
            elements: [
              { name: "Median onboarding time", type: T.KeyResult, owner: "Digital Channels", properties: { metric: "onboarding_minutes_p50", unit: "min", baseline: 34, target: 10, source: "traces:onboarding" } },
              { name: "Applicants who finish on their phone", type: T.KeyResult, owner: "Digital Channels", properties: { metric: "mobile_completion", unit: "%", baseline: 48, target: 80, source: "analytics:onboarding-funnel" } },
            ],
            relationships: [
              { from: "Median onboarding time", to: BANKING_OBJECTIVE, type: R.Measures },
              { from: "Applicants who finish on their phone", to: BANKING_OBJECTIVE, type: R.Measures },
            ],
          })),
        ],
      },
      {
        week: 5,
        observations: [
          { name: "Cloud Core Banking opens accounts by API in seconds", quadrant: "strength", source: "model:lifecycle", confidence: 0.9, concerns: ["Cloud Core Banking"], evidence: "Lifecycle phaseIn, technical fit Excellent" },
          { name: "Customer Onboarding has functional fit Insufficient", quadrant: "weakness", source: "model:functionalFit", confidence: 0.9, concerns: ["Customer Onboarding"], likelihood: 3, impact: 3, scenario: "Mainframe account opening keeps manual steps until Cloud Core takes over" },
          { name: "Reusable digital identity wallets can share a verified identity in one step", quadrant: "opportunity", source: "news:identity-wallets", confidence: 0.5, concerns: ["Know Your Customer"], likelihood: 2, impact: 5, scenario: "Wallet credentials cut the identity check to one step" },
          { name: "The KYC vendor's p95 latency rose 40% over 30 days", quadrant: "threat", source: "traces:kyc-vendor", confidence: 0.9, concerns: ["KYC & AML Screening"], likelihood: 4, impact: 4, scenario: KYC_RISK },
        ],
      },
      {
        week: 6,
        edits: [
          edit("Watch the KYC vendor's error rate", {
            elements: [{ name: "KYC vendor error rate", type: T.RiskIndicator, owner: "Financial Crime", properties: { metric: "kyc_error_rate", unit: "%", green: 0.5, amber: 1, red: 2, source: "traces:kyc-vendor-errors" } }],
            relationships: [{ from: "KYC vendor error rate", to: KYC_RISK, type: R.Watches }],
          }),
        ],
      },
    ],
    series("Median onboarding time", { 2: 31, 4: 26, 6: 22, 7: 20, 8: 19, 10: 15, 12: 11 }),
    series("Applicants who finish on their phone", { 2: 50, 4: 53, 6: 56, 7: 57, 8: 59, 10: 63, 12: 68 }),
    series("KYC vendor error rate", { 6: 1.4, 7: 2.3, 8: 2.1, 9: 1.6, 10: 0.9 }),
  ),
};

// ---------------------------------------------------------------- retail: a fading signal
export const RETAIL_OBJECTIVE = "Take peak-season orders without losing any";

export const retail: Scenario = {
  id: "retail",
  industry: "Retail",
  name: "Online Shop: peak season",
  description: "The Scout reads weak fit from the model; a cost signal is never refreshed, goes stale in week 9 and is refreshed in week 10.",
  start: "2027-09-06",
  weeks: 12,
  build: buildOnlineShop,
  senseModel: true,
  events: weeks(
    [
      {
        week: 0,
        edits: [
          edit("Commit the peak-season objective", {
            elements: [
              { name: RETAIL_OBJECTIVE, type: T.Objective, owner: "Head of E-commerce", properties: { period: "2027-Q4", periodStart: "2027-09-06", periodEnd: "2027-11-29", appetite: 10, status: "committed" } },
              { name: "Checkout success rate", type: T.KeyResult, owner: "Shop Team", properties: { unit: "%", baseline: 97, target: 99.5, source: "metrics:checkout" } },
              { name: "Orders shipped the same day", type: T.KeyResult, owner: "Fulfilment", properties: { unit: "%", baseline: 80, target: 95, source: "metrics:fulfilment" } },
            ],
            relationships: [
              { from: "Online Shop", to: RETAIL_OBJECTIVE, type: "archimate:Realization" },
              { from: "Warehouse System", to: RETAIL_OBJECTIVE, type: "archimate:Realization" },
              { from: "Checkout success rate", to: RETAIL_OBJECTIVE, type: R.Measures },
              { from: "Orders shipped the same day", to: RETAIL_OBJECTIVE, type: R.Measures },
            ],
          }),
        ],
      },
      {
        week: 1,
        observations: [
          { name: "Cloud spend for the shop rose 35% in a month", quadrant: "threat", source: "cost:aws", confidence: 0.9, concerns: ["Online Shop"], likelihood: 3, impact: 2, scenario: "Peak traffic doubles the cloud bill and forces throttling" },
          { name: "The payment provider had two outages last peak", quadrant: "threat", source: "incidents:payments", confidence: 0.9, concerns: ["Payment Provider"], likelihood: 3, impact: 5, scenario: "A payment outage at peak loses orders" },
        ],
      },
      { week: 10, observations: [{ name: "Cloud spend for the shop rose 35% in a month", quadrant: "threat", source: "cost:aws", confidence: 0.9, concerns: ["Online Shop"], likelihood: 3, impact: 2, evidence: "Re-read the October bill: still 30% up" }] },
    ],
    series("Checkout success rate", { 2: 97.4, 4: 97.9, 6: 98.4, 8: 98.8, 10: 99.1, 12: 99.4 }),
    series("Orders shipped the same day", { 2: 81, 4: 83, 6: 86, 8: 88, 10: 91, 12: 93 }),
  ),
};

// ---------------------------------------------------------------- insurance: a person says no
export const CLAIMS_OBJECTIVE = "Settle simple claims in 48 hours";
export const FRAUD_RISK = "Fraud scoring flags too many honest claims for manual review";

/** Rejects the Strategist's first draft for the fraud risk ("reduce"), approves the rest. */
export const rejectFirstFraudDraft: Reviewer = (p) => (p.agent === "Strategist" && p.title.includes(`Reduce: ${FRAUD_RISK}`) ? "reject" : "approve");

export const insurance: Scenario = {
  id: "insurance",
  industry: "Insurance",
  name: "Harbour Mutual: 48-hour claims",
  description: "A person rejects the Strategist's first treatment; the rejection is recorded, the Auditor keeps the risk open, and the next draft (transfer) is approved.",
  start: "2027-04-05",
  weeks: 6,
  build: buildInsurance,
  reviewer: rejectFirstFraudDraft,
  events: weeks([
    {
      week: 0,
      edits: [
        edit("Commit the claims objective", promoteGoal(CLAIMS_OBJECTIVE, { owner: "Claims Director", properties: { period: "2027-Q2", appetite: 12, status: "committed" } }, {
          elements: [
            { name: "Simple claims settled within 48 hours", type: T.KeyResult, owner: "Claims Operations", properties: { unit: "%", baseline: 35, target: 70, source: "metrics:claims-sla" } },
          ],
          relationships: [{ from: "Simple claims settled within 48 hours", to: CLAIMS_OBJECTIVE, type: R.Measures }],
        })),
      ],
      readings: [{ name: "Simple claims settled within 48 hours", value: 36 }],
    },
    {
      week: 1,
      observations: [{ name: "Fraud referrals doubled after the new scoring model", quadrant: "threat", source: "incidents:claims-fraud", confidence: 0.9, concerns: ["Claims Fraud Scoring"], likelihood: 4, impact: 4, scenario: FRAUD_RISK }],
    },
    { week: 3, readings: [{ name: "Simple claims settled within 48 hours", value: 44 }] },
  ]),
};

// ---------------------------------------------------------------- telecom: one fact, two judgements
export const BILL_OBJECTIVE = "One bill per household";
export const COST_OBJECTIVE = "Cut billing run cost by 20%";
export const SLIP = "Convergent Charging cut-over slips a quarter";

export const telecom: Scenario = {
  id: "telecom",
  industry: "Telecommunications",
  name: "Meridian Telecom: billing consolidation",
  description: "One signal backs two uncertainties scored against two objectives. A person lowers the impact on cost; the architecture floor holds it at 4 until the exposure is re-pointed from the charging platform to the billing capability.",
  start: "2027-07-05",
  weeks: 4,
  build: buildTelecom,
  events: weeks(
  [
    {
      week: 0,
      edits: [
        edit("Commit two billing objectives", promoteGoal(BILL_OBJECTIVE, { owner: "Chief Customer Officer", properties: { period: "2027-Q3", status: "committed" } }, {
          elements: [
            { name: COST_OBJECTIVE, type: T.Objective, owner: "CFO", properties: { period: "2027-Q3", status: "committed" } },
            { name: "Households on one bill", type: T.KeyResult, properties: { unit: "%", baseline: 10, target: 60, source: "billing:households" } },
            { name: "Monthly billing run cost", type: T.KeyResult, properties: { unit: "k€", baseline: 900, target: 720, source: "cost:billing" } },
          ],
          relationships: [
            { from: "Households on one bill", to: BILL_OBJECTIVE, type: R.Measures },
            { from: "Monthly billing run cost", to: COST_OBJECTIVE, type: R.Measures },
          ],
        })),
      ],
    },
    {
      week: 1,
      observations: [{ name: "The charging vendor moved the cut-over date twice", quadrant: "threat", source: "workitems:jira-BILL", confidence: 0.9, concerns: ["Convergent Charging"], likelihood: 3, impact: 4, scenario: SLIP, objective: `${BILL_OBJECTIVE}; ${COST_OBJECTIVE}` }],
    },
    { week: 2, edits: [edit("Lower the impact on cost to 2", { elements: [{ name: `${SLIP} (${COST_OBJECTIVE})`, properties: { impact: 2, rationale: "A slip keeps two billing stacks one more quarter: about 3% of the cost target." } }] })] },
    {
      week: 3,
      edits: [
        edit("The cost lands on billing as a capability, not on the charging platform", {
          relationships: [{ from: `${SLIP} (${COST_OBJECTIVE})`, to: "Billing & Collections", type: R.ExposedThrough }],
          remove: { relationships: [{ from: `${SLIP} (${COST_OBJECTIVE})`, to: "Convergent Charging", type: R.ExposedThrough }] },
        }),
      ],
    },
  ], series("Households on one bill", { 0: 10, 2: 14, 4: 19 }), series("Monthly billing run cost", { 0: 900, 2: 880, 4: 850 })),
};

// ---------------------------------------------------------------- manufacturing: an indicator over a quarter
export const OEE_OBJECTIVE = "Raise OEE from 64% to 75%";
export const DOWNTIME_RISK = "Unplanned downtime on line 2 erodes OEE";

export const manufacturing: Scenario = {
  id: "manufacturing",
  industry: "Manufacturing",
  name: "Atlas Pumps: OEE",
  description: "An indicator goes green → amber → red → green; the Analyst re-scores once per breach; at quarter end the Strategist drafts next quarter.",
  start: "2027-01-04",
  weeks: 13,
  build: buildManufacturing,
  events: weeks(
    [
      {
        week: 0,
        edits: [
          edit("Commit the OEE objective (from the existing goal)", promoteGoal(OEE_OBJECTIVE, { owner: "COO", properties: { period: "2027-Q1", appetite: 12, status: "committed" } }, {
            elements: [
              { name: "Overall equipment effectiveness", type: T.KeyResult, owner: "Plant Manager", properties: { unit: "%", baseline: 64, target: 75, source: "historian:oee" } },
              { name: "Planned maintenance share", type: T.KeyResult, owner: "Maintenance", properties: { unit: "%", baseline: 55, target: 80, source: "cmms:work-orders" } },
            ],
            relationships: [
              { from: "Overall equipment effectiveness", to: OEE_OBJECTIVE, type: R.Measures },
              { from: "Planned maintenance share", to: OEE_OBJECTIVE, type: R.Measures },
            ],
          })),
        ],
      },
      {
        week: 1,
        observations: [
          { name: "Line 2 spindle vibration trending up", quadrant: "threat", source: "historian:vibration", halfLifeDays: 30, confidence: 0.9, concerns: ["SCADA / Historian"], likelihood: 3, impact: 4, scenario: DOWNTIME_RISK },
          { name: "Industrial IoT Platform predicts failures two weeks ahead", quadrant: "strength", source: "model:technicalFit", confidence: 0.9, concerns: ["Industrial IoT Platform"] },
        ],
      },
      {
        week: 2,
        edits: [
          edit("Watch unplanned stops on line 2", {
            elements: [{ name: "Unplanned stops on line 2 per week", type: T.RiskIndicator, owner: "Plant Manager", properties: { unit: "stops", green: 1, amber: 3, red: 5, source: "historian:stops" } }],
            relationships: [{ from: "Unplanned stops on line 2 per week", to: DOWNTIME_RISK, type: R.Watches }],
          }),
        ],
      },
    ],
    series("Unplanned stops on line 2 per week", { 2: 2, 3: 3, 4: 6, 5: 7, 6: 4, 7: 2, 8: 6, 9: 1 }),
    series("Overall equipment effectiveness", { 2: 65, 4: 64, 6: 66, 8: 68, 10: 70, 12: 72, 13: 72 }),
    series("Planned maintenance share", { 2: 57, 4: 60, 6: 64, 8: 69, 10: 74, 12: 81, 13: 81 }),
  ),
};

export const SCENARIOS: Scenario[] = [banking, retail, insurance, telecom, manufacturing];
export const scenarioById = (id: string) => SCENARIOS.find((s) => s.id === id);
export type { Workspace };
