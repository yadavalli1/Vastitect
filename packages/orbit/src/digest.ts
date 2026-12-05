import type { Workspace } from "@vastitecture/core";
import { R, T, evaluate, ofType } from "@vastitecture/notation-orbit";

export interface DigestEntry {
  objective: string;
  owner?: string;
  confidence: { before?: number; after: number };
  health: string;
  redIndicators: string[];
  crossedAppetite: string[];
  lines: string[];
}

/** The weekly digest an objective owner sees: confidence moves, red indicators, uncertainties that crossed appetite. */
export function digest(before: Workspace, after: Workspace, now: Date): DigestEntry[] {
  const a = evaluate(before, now), b = evaluate(after, now);
  return ofType(after, T.Objective)
    .filter((o) => o.properties.status !== "draft")
    .map((o) => {
      const now_ = b.objectives.get(o.id)!;
      const was = a.objectives.get(o.id);
      const us = now_.uncertainties;
      const redIndicators = ofType(after, T.RiskIndicator)
        .filter((i) => b.indicators.get(i.id)?.band === "red" && Object.values(after.relationships).some((r) => r.type === R.Watches && r.source === i.id && us.includes(r.target)))
        .map((i) => i.name);
      const crossedAppetite = us.filter((id) => b.uncertainties.get(id)?.overAppetite && !a.uncertainties.get(id)?.overAppetite).map((id) => after.elements[id].name);
      const lines = [
        `${o.name}: confidence ${was ? `${was.confidence.toFixed(2)} → ` : ""}${now_.confidence.toFixed(2)} (${now_.health})`,
        ...redIndicators.map((n) => `Red indicator: ${n}`),
        ...crossedAppetite.map((n) => `Crossed appetite: ${n}`),
      ];
      return { objective: o.name, ...(o.owner ? { owner: o.owner } : {}), confidence: { ...(was ? { before: was.confidence } : {}), after: now_.confidence }, health: now_.health, redIndicators, crossedAppetite, lines };
    });
}
