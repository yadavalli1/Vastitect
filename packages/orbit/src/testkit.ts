/** A registry with every built-in notation, for tests. */
import { Registry } from "@vastitecture/core";
import { activate } from "@vastitecture/plugin-sdk";
import archimate from "@vastitecture/notation-archimate";
import c4 from "@vastitecture/notation-c4";
import ddd from "@vastitecture/notation-ddd";
import generic from "@vastitecture/notation-generic";
import inventory from "@vastitecture/notation-inventory";
import orbit from "@vastitecture/notation-orbit";
import togaf from "@vastitecture/notation-togaf";

let cached: Promise<Registry> | undefined;
export function testRegistry(): Promise<Registry> {
  return (cached ??= (async () => {
    const reg = new Registry();
    for (const p of [archimate, c4, ddd, togaf, generic, inventory, orbit]) await activate(p, reg, { log: () => {} });
    return reg;
  })());
}

import { ModelStore, type Registry as Reg, type Workspace } from "@vastitecture/core";
import { R, T, evaluate, ofType } from "@vastitecture/notation-orbit";

/** Things that must hold after every pass of the loop, whatever happened in it. Returns the broken ones. */
export function invariants(ws: Workspace, now: Date): string[] {
  const bad: string[] = [];
  const ev = evaluate(ws, now);
  const s = ev.settings;
  for (const o of ofType(ws, T.Objective)) {
    const x = ev.objectives.get(o.id)!;
    if (!(x.confidence >= 0 && x.confidence <= 1)) bad.push(`${o.name}: confidence ${x.confidence}`);
    const h = x.confidence >= s.onTrack ? "on track" : x.confidence >= s.atRisk ? "at risk" : "off track";
    if (h !== x.health) bad.push(`${o.name}: health ${x.health} for ${x.confidence}`);
    if (o.properties.status !== "draft" && (o.properties.confidence !== x.confidence || o.properties.health !== x.health)) bad.push(`${o.name}: stored confidence ${o.properties.confidence} ≠ computed ${x.confidence}`);
  }
  for (const u of ofType(ws, T.Uncertainty)) {
    const x = ev.uncertainties.get(u.id)!;
    for (const [k, v] of [["likelihood", x.likelihood], ["impact", x.impact]] as const) if (!Number.isInteger(v) || v < 1 || v > 5) bad.push(`${u.name}: ${k} ${v}`);
    if (x.impact < x.impactFloor) bad.push(`${u.name}: impact below floor`);
    if (Math.abs(x.inherent) > 25 || Math.abs(x.residual) > Math.abs(x.inherent) + 1e-9) bad.push(`${u.name}: |R| ${x.residual} > |E| ${x.inherent}`);
    if ((x.direction === "upside") !== x.inherent > 0) bad.push(`${u.name}: sign`);
    if (u.properties.residual !== x.residual || u.properties.inherent !== x.inherent) bad.push(`${u.name}: stored exposure ${u.properties.inherent}/${u.properties.residual} ≠ computed ${x.inherent}/${x.residual}`);
  }
  for (const k of ofType(ws, T.KeyResult)) {
    const x = ev.keyResults.get(k.id);
    if (x && !(x.pace >= 0 && x.pace <= 1)) bad.push(`${k.name}: pace ${x.pace}`);
  }
  for (const r of Object.values(ws.relationships)) if (r.type.startsWith("orbit:") && (!ws.elements[r.source] || !ws.elements[r.target])) bad.push(`dangling ${r.type}`);
  void R;
  return bad;
}

/** Apply the recorded patches to the starting workspace: the result must be the final workspace. */
export function replay(initial: Workspace, patches: import("@vastitecture/core").ModelPatch[]): Workspace {
  const store = new ModelStore(initial);
  for (const p of patches) store.dispatch({ type: "applyPatch", patch: p });
  return store.state;
}
export type { Reg };
