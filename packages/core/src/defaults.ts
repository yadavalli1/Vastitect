import type { Rule } from "./rules";
import type { MappingRule } from "./model";

/**
 * Default cross-notation mapping, copied into each new workspace so it is user-editable.
 * Pure data: the core never interprets these ids beyond matching strings.
 */
export const DEFAULT_MAPPINGS: MappingRule[] = [
  {
    concept: "business-system",
    label: "A business system",
    members: { archimate: ["archimate:ApplicationComponent"], c4: ["c4:SoftwareSystem"], ddd: ["ddd:BoundedContext", "ddd:ExternalSystem"], togaf: ["togaf:ArchitectureBuildingBlock"] },
  },
  {
    concept: "deployable-unit",
    label: "A deployable unit",
    members: { archimate: ["archimate:ApplicationComponent", "archimate:SystemSoftware"], c4: ["c4:Container", "c4:Component"], ddd: ["ddd:Module"], togaf: ["togaf:SolutionBuildingBlock"] },
  },
  {
    concept: "data-store",
    label: "A data store",
    members: { archimate: ["archimate:DataObject", "archimate:Artifact"], c4: ["c4:Container"], ddd: ["ddd:Aggregate"] },
  },
  {
    concept: "person-or-team",
    label: "A person or team",
    members: { archimate: ["archimate:BusinessActor", "archimate:Role"], c4: ["c4:Person"], ddd: ["ddd:Team"] },
  },
  {
    concept: "api",
    label: "An API",
    // C4 and DDD express an API as a relationship (technology, Open Host Service); as an element it maps only to ArchiMate.
    members: { archimate: ["archimate:ApplicationInterface"] },
  },
  {
    concept: "infrastructure",
    label: "Infrastructure",
    members: { archimate: ["archimate:Node", "archimate:Device"], c4: ["c4:DeploymentNode"] },
  },
  // ORBIT strategy items (objectives, signals, uncertainties, indicators, treatments) and their relationships, as ArchiMate motivation and strategy elements.
  { concept: "orbit-objective", label: "ORBIT Objective", members: { orbit: ["orbit:Objective"], archimate: ["archimate:Goal"] } },
  { concept: "orbit-keyresult", label: "ORBIT KeyResult", members: { orbit: ["orbit:KeyResult"], archimate: ["archimate:Outcome"] } },
  { concept: "orbit-signal", label: "ORBIT Signal", members: { orbit: ["orbit:Signal"], archimate: ["archimate:Assessment"] } },
  { concept: "orbit-uncertainty", label: "ORBIT Uncertainty", members: { orbit: ["orbit:Uncertainty"], archimate: ["archimate:Assessment"] } },
  { concept: "orbit-riskindicator", label: "ORBIT RiskIndicator", members: { orbit: ["orbit:RiskIndicator"], archimate: ["archimate:Assessment"] } },
  { concept: "orbit-treatment", label: "ORBIT Treatment", members: { orbit: ["orbit:Treatment"], archimate: ["archimate:CourseOfAction"] } },
  { concept: "orbit-measures", label: "ORBIT Measures relationship", members: { orbit: ["orbit:Measures"], archimate: ["archimate:Realization"] } },
  { concept: "orbit-affects", label: "ORBIT Affects relationship", members: { orbit: ["orbit:Affects"], archimate: ["archimate:Influence"] } },
  { concept: "orbit-evidencedby", label: "ORBIT EvidencedBy relationship", members: { orbit: ["orbit:EvidencedBy"], archimate: ["archimate:Association"] } },
  { concept: "orbit-exposedthrough", label: "ORBIT ExposedThrough relationship", members: { orbit: ["orbit:ExposedThrough"], archimate: ["archimate:Association"] } },
  { concept: "orbit-concerns", label: "ORBIT Concerns relationship", members: { orbit: ["orbit:Concerns"], archimate: ["archimate:Association"] } },
  { concept: "orbit-watches", label: "ORBIT Watches relationship", members: { orbit: ["orbit:Watches"], archimate: ["archimate:Association"] } },
  { concept: "orbit-treats", label: "ORBIT Treats relationship", members: { orbit: ["orbit:Treats"], archimate: ["archimate:Influence"] } },
  { concept: "orbit-combines", label: "ORBIT Combines relationship", members: { orbit: ["orbit:Combines"], archimate: ["archimate:Association"] } },
];

/** A starter set offered by the app when a workspace has no rules yet. */
export const STARTER_RULES: Rule[] = [
  { id: "systems-have-owners", description: "Every software system has an owner", severity: "error", match: { type: ["c4:SoftwareSystem", "archimate:ApplicationComponent"] }, require: ["owner"] },
  { id: "documented", description: "Systems and containers are described", severity: "warning", match: { type: ["c4:SoftwareSystem", "c4:Container"] }, require: ["description"] },
  { id: "no-new-dependencies-on-retiring", description: "Nothing active depends on something being retired", severity: "error", forbid: { from: { lifecycle: ["plan", "phaseIn", "active"] }, to: { lifecycle: ["phaseOut", "endOfLife"] } } },
  { id: "no-shared-databases", description: "Databases are only used from inside their own system", severity: "warning", forbid: { to: { property: { kind: "Database" } }, acrossBoundaries: true } },
  { id: "limit-fan-out", description: "Containers depend on at most 7 others", severity: "info", match: { type: "c4:Container" }, maxDependencies: 7 },
];
