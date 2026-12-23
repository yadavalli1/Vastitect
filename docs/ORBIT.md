# ORBIT: strategy, risk and OKRs in one model

ORBIT joins SWOT, risk management and OKRs into one model with one anchor: the objective. The name
spells its five parts: **O**bjectives, **R**isks and opportunities, **B**aseline signals (the SWOT),
**I**ndicators (key results and key risk indicators) and **T**reatments. It follows the ISO 31000
definition of risk, "the effect of uncertainty on objectives": a SWOT item is evidence, a risk or
opportunity is that evidence scored against one objective, a key result measures progress and a key
risk indicator warns that the path is getting harder.

Every ORBIT item is an ordinary element in the same model as the capabilities, applications and data,
so each risk shows **where it lands** (exposure) and agents keep it **current** (freshness).

## What is in the repository

| Feature | Where | What it does |
| --- | --- | --- |
| The `orbit` notation pack | `packages/notations/orbit` | Six element types, eight relationship types, three viewpoints, four reports, relationship validity. No change to the core schema. |
| Scoring | `packages/notations/orbit/src/scoring.ts`, `evaluate.ts` | Signal weight, exposure with an impact floor, key result pace, objective confidence, indicator bands. Tunable per workspace. |
| The Auditor | `packages/notations/orbit/src/audit.ts` | A validator in the problems panel and `vastitecture check`: stale signals, orphan uncertainties, objectives without key results, residual beyond appetite with no owner or treatment, out-of-range scores, wrong link ends. It never edits. |
| Side panel | `packages/notations/orbit/src/panel.ts` | Objective scorecards, the SWOT board (stale signals faded), the likelihood × impact grid and where downside lands. |
| Three new rule kinds | `packages/core/src/rules.ts` | `minIncoming`/`minOutgoing` (relationship counts), `when` (numeric conditions) and `maxAgeDays` (date age), usable in any workspace's `rules:`. |
| ArchiMate mapping | `packages/core/src/defaults.ts`, `packages/io/archimate` | Objective → Goal, KeyResult → Outcome, Signal/Uncertainty/RiskIndicator → Assessment, Treatment → CourseOfAction; relationships to Realization, Influence and Association, in views and in exchange-format exports. |
| The five agents and the loop | `packages/orbit` | Scout, Analyst, Strategist, Tracker and Auditor. Each writes only a model spec turned into a ModelPatch diff. |
| Simulator and scenarios | `packages/orbit/src/loop.ts`, `scenarios.ts` | Runs quarters week by week through the agents with a reviewer, on the industry samples. |
| Command line | `vastitecture orbit` | The scorecard of a workspace, and `orbit simulate <scenario>`. |
| Agent skill | `skills/vastitecture-modeling/examples/orbit-strategy.yaml` | An example spec agents can copy. |

## Element and relationship types

| Type | ArchiMate | Key properties |
| --- | --- | --- |
| `orbit:Objective` | Goal | `period` (2027-Q1) or `periodStart`/`periodEnd`, `appetite` (default 12), `status` (draft, committed, closed); computed `confidence`, `health` |
| `orbit:KeyResult` | Outcome | `baseline`, `target`, `current`, `unit`, `weight`, `source`, `asOf`; computed `progress`, `pace` |
| `orbit:Signal` | Assessment | `quadrant` (strength, weakness, opportunity, threat), `origin`, `evidence`, `source` (`kind:detail`), `confidence`, `halfLifeDays`, `observedAt`; Analyst hints `likelihoodHint`, `impactHint`, `scenario` |
| `orbit:Uncertainty` | Assessment | `direction` (downside, upside), `likelihood`, `impact`, `mitigation`, `rationale`, `status`; computed `inherent`, `residual` |
| `orbit:RiskIndicator` | Assessment | `current`, `amber`, `red` (where those bands start; red below amber means lower is worse), `green`, `source`, `asOf`; computed `band`, `redSince` |
| `orbit:Treatment` | CourseOfAction | `strategy` (avoid, reduce, transfer, accept; exploit, enhance, share; SO, ST, WO, WT), `mitigation`, `due`, `status` (proposed, approved, rejected, done) |

| Relationship | From → to | Meaning |
| --- | --- | --- |
| `orbit:Measures` | KeyResult → Objective | The key result shows the objective is met |
| `orbit:Affects` | Uncertainty → Objective | The uncertainty moves the objective |
| `orbit:EvidencedBy` | Uncertainty → Signal | The signals the score rests on |
| `orbit:ExposedThrough` | Uncertainty → any architecture element | Where it lands |
| `orbit:Concerns` | Signal → any architecture element | What the evidence is about |
| `orbit:Watches` | RiskIndicator → Uncertainty | The leading measure |
| `orbit:Treats` | Treatment → Uncertainty | The response |
| `orbit:Combines` | Treatment → Signal | The two quadrants a TOWS play pairs |

An existing `archimate:Goal` can be committed as an objective by changing its type (give its `id` in a
spec). It keeps its links and its place on ArchiMate motivation views, where it is still drawn as a Goal.

## Scoring

All numbers are stored to two decimals and every score an agent writes carries its inputs in a rationale.

1. **Signal weight** `w = c · 2^(−age/h)`. Confidence `c` is 0 to 1; the half-life `h` comes from the
   source kind: 30 days for `traces`, `runtime`, `metrics`, `cost`, `incidents`; 90 for `model`, `news`,
   `market`, `analyst`; 180 for `regulator`, `workshop` and anything else. Below 0.25 a signal is stale.
2. **Exposure** `E = ±L × I`, residual `R = E × (1 − m)`. Impact is at least 4 when the uncertainty is
   exposed through a Mission critical element, 3 for Business critical. `m` combines the mitigation of
   approved or done treatments (`1 − Π(1 − mᵢ)`, at most 0.9), else the uncertainty's own `mitigation`.
3. **Appetite**: a downside residual beyond the objective's appetite needs an owner and a treatment.
4. **Pace** `p = (current − baseline)/(target − baseline)`, `pace = min(1, p/e)`, where `e` is the share
   of the period gone **when the value was read** (`asOf`), so a quiet week does not look like a slip.
5. **Confidence** `C = clamp(H − 0.5·D + 0.25·U, 0, 1)`: `H` the weighted mean pace of key results with
   values, `D` and `U` the summed downside and upside residual over 25, capped at 1. 0.7 and above is on
   track, 0.4 to 0.7 at risk, below 0.4 off track.
6. **Indicator bands**: amber asks for a weekly re-score; turning red proposes likelihood + 1, once per breach. Indicators of one risk that turn red together are one step.

Override any of these in `vastitecture.yaml`:

```yaml
pluginSettings:
  orbit:
    appetite: 10
    halfLifeDays: { news: 60 }
    criticalityFloor: { Tier 1: 5 }
    onTrack: 0.75
```

## The agents

Each agent proposes; nothing reaches the model unseen. A proposal is a model spec (the format of
`vastitecture apply` and the MCP server) and the ModelPatch it makes, applied through the model store's
`applyPatch` command, so it shows in the review diff and can be undone.

| Agent | Stage | Proposes | Applied without review |
| --- | --- | --- | --- |
| Scout | Sense | New signals from observations (connectors, traces, cost, incidents, news) and from model facts near committed objectives (weak fit, retiring mission-critical systems, strong current systems) | Refreshing evidence, date, confidence or source of an existing signal |
| Analyst | Assess | One uncertainty per weakness, threat or opportunity and objective it bears on (found through the architecture within four steps, or pinned with `objective`), scored with the reasoning; likelihood + 1 when a watching indicator turns red | Nothing |
| Strategist | Decide | A treatment for each uncertainty without one (reduce, transfer, avoid beyond appetite; accept within it; exploit for upside), another response when a re-score pushes residual beyond appetite, one TOWS play per objective, next period's objective in the last week | Nothing. A rejection is recorded as a rejected treatment, and the next response is drafted instead. A rejected next period is recorded on the objective (`nextPeriodRejected`); remove that property to be offered it again |
| Tracker | Monitor | Key result and indicator values, and every computed score | Values from a declared `source`, and the arithmetic |
| Auditor | All | Problems only | It never edits |

`runPass` runs one pass: people's edits, Sense, Monitor (values), Assess, Decide, Monitor (scores),
Audit, and a digest per objective owner (confidence move, red indicators, uncertainties that crossed
appetite).

## Simulations and scenarios

`simulate(scenario, registry)` runs a quarter week by week with a reviewer that approves, rejects or
defers each proposal. The scenarios run on the industry samples:

| Id | Sample | What it exercises |
| --- | --- | --- |
| `banking` | Northbridge Bank | The spec's walkthrough: confidence 0.51 at week 6 with the second KYC vendor (0.35 without), the error rate red in week 7, likelihood 5, D 0.76; next quarter drafted in week 11 |
| `retail` | Online Shop | Signals read from the model; a cost signal goes stale in week 9 and a refresh in week 10 needs no review; an incident signal stays stale and the Auditor says so |
| `insurance` | Harbour Mutual | A person rejects the first treatment; the rejection is kept, the Auditor holds the risk open, transfer is drafted and approved |
| `telecom` | Meridian Telecom | One signal scored against two objectives; the impact floor holds a lowered impact until the exposure is re-pointed |
| `manufacturing` | Atlas Pumps | An indicator green → amber → red → green → red; one re-score per breach; a stronger treatment when residual crosses appetite; only the unmet key result carried into next quarter |

```
vastitecture orbit scenarios
vastitecture orbit simulate banking
vastitecture orbit simulate manufacturing --weeks 8 --format json
vastitecture orbit ./my-workspace --date 2027-02-15
```

The tests (`packages/orbit/src/*.test.ts`) also run 24 generated quarters across all six samples with
random signals, readings, indicators and a random reviewer, and check after every week that scores stay
in range, stored scores equal computed ones, the impact floor holds, only Scout refreshes and Tracker
values skip review, nothing dangles, and replaying the applied patches gives exactly the final model.

## Not done yet

- Viewpoint renderers for a true SWOT board and heat map on the canvas (the side panel shows both).
- Agents in the app's AI chat, and an LLM-assisted Analyst and Strategist (today they are deterministic).
- Scout connectors for news, analyst feeds and regulator sites; importing risk registers from ServiceNow IRM or LeanIX.
- Linking treatments to work packages and Jira epics through the work-item connector.
