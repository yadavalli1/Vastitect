/** Type ids and property vocabularies of the ORBIT pack, shared by the pack, the scoring and the agents. */
export const T = {
  Objective: "orbit:Objective",
  KeyResult: "orbit:KeyResult",
  Signal: "orbit:Signal",
  Uncertainty: "orbit:Uncertainty",
  RiskIndicator: "orbit:RiskIndicator",
  Treatment: "orbit:Treatment",
} as const;

export const R = {
  Measures: "orbit:Measures",
  Affects: "orbit:Affects",
  EvidencedBy: "orbit:EvidencedBy",
  ExposedThrough: "orbit:ExposedThrough",
  Concerns: "orbit:Concerns",
  Watches: "orbit:Watches",
  Treats: "orbit:Treats",
  Combines: "orbit:Combines",
} as const;

export const QUADRANTS = ["strength", "weakness", "opportunity", "threat"] as const;
export type Quadrant = (typeof QUADRANTS)[number];
export const ORIGINS = ["internal", "external"] as const;
export const DIRECTIONS = ["downside", "upside"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const OBJECTIVE_STATUS = ["draft", "committed", "closed"] as const;
export const UNCERTAINTY_STATUS = ["open", "treated", "accepted", "closed"] as const;
export const TREATMENT_STATUS = ["proposed", "approved", "rejected", "done"] as const;
export const HEALTH = ["on track", "at risk", "off track"] as const;
export type Health = (typeof HEALTH)[number];
export const BANDS = ["green", "amber", "red"] as const;
export type Band = (typeof BANDS)[number];
/** Responses to downside, to upside, and the four TOWS plays. */
export const DOWNSIDE_STRATEGIES = ["avoid", "reduce", "transfer", "accept"] as const;
export const UPSIDE_STRATEGIES = ["exploit", "enhance", "share", "accept"] as const;
export const TOWS_PLAYS = ["SO", "ST", "WO", "WT"] as const;
export type TowsPlay = (typeof TOWS_PLAYS)[number];
export const STRATEGIES = [...new Set<string>([...DOWNSIDE_STRATEGIES, ...UPSIDE_STRATEGIES, ...TOWS_PLAYS])];

/** Which side of the SWOT a quadrant sits on, and which way it pushes an objective. */
export const isInternal = (q: string) => q === "strength" || q === "weakness";
export const directionOf = (q: string): Direction => (q === "weakness" || q === "threat" ? "downside" : "upside");

/** The ArchiMate element each ORBIT type maps to (cross-notation mapping and exchange-format export). */
export const ARCHIMATE_ELEMENT: Record<string, string> = {
  [T.Objective]: "archimate:Goal",
  [T.KeyResult]: "archimate:Outcome",
  [T.Signal]: "archimate:Assessment",
  [T.Uncertainty]: "archimate:Assessment",
  [T.RiskIndicator]: "archimate:Assessment",
  [T.Treatment]: "archimate:CourseOfAction",
};
export const ARCHIMATE_RELATIONSHIP: Record<string, string> = {
  [R.Measures]: "archimate:Realization",
  [R.Affects]: "archimate:Influence",
  [R.EvidencedBy]: "archimate:Association",
  [R.ExposedThrough]: "archimate:Association",
  [R.Concerns]: "archimate:Association",
  [R.Watches]: "archimate:Association",
  [R.Treats]: "archimate:Influence",
  [R.Combines]: "archimate:Association",
};
