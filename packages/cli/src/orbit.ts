import type { Registry, Workspace } from "@vastitecture/core";
import { audit, evaluate, ofType, T } from "@vastitecture/notation-orbit";
import { SCENARIOS, scenarioById, simulate } from "@vastitecture/orbit";

interface Io {
  out(s: string): void;
  err(s: string): void;
}
interface Deps {
  createRegistry(): Promise<Registry>;
  loadWorkspace(dir: string): Promise<{ ws: Workspace }>;
  resolveDir(dir?: string): string;
}

const pad = (s: string | number, n: number) => String(s).padEnd(n);

/** `vastitecture orbit`: the ORBIT scorecard of a workspace, a scenario simulation, or the list of scenarios. */
export async function orbitCmd(pos: string[], opt: Record<string, string | true>, io: Io, deps: Deps): Promise<number> {
  const json = opt.format === "json";
  if (pos[0] === "scenarios") {
    for (const s of SCENARIOS) io.out(`${pad(s.id, 15)} ${pad(`${s.industry}: ${s.name}`, 46)} ${s.description}`);
    return 0;
  }
  if (pos[0] === "simulate") {
    const sc = scenarioById(pos[1] ?? "");
    if (!sc) {
      io.err(`Unknown scenario "${pos[1] ?? ""}". Choose one of: ${SCENARIOS.map((s) => s.id).join(", ")}`);
      return 2;
    }
    if (opt.weeks !== undefined && !/^\d+$/.test(String(opt.weeks))) {
      io.err("--weeks must be a whole number, 0 or more");
      return 2;
    }
    const r = simulate(sc, await deps.createRegistry(), { weeks: opt.weeks === undefined ? undefined : Number(opt.weeks) });
    if (json) {
      io.out(JSON.stringify(r.weeks.map(({ patches, ...w }) => ({ ...w, patches: patches.length, problems: w.problems.map((p) => ({ code: p.code, severity: p.severity, message: p.message })) })), null, 2));
      return 0;
    }
    io.out(`${sc.name}: ${sc.description}`);
    for (const w of r.weeks) {
      const shown = w.decided.filter((d) => !(d.agent === "Tracker" && d.review === "auto"));
      io.out("");
      io.out(`Week ${w.week} (${w.date})  ${w.objectives.map((o) => `${o.name}: ${o.confidence.toFixed(2)} ${o.health}`).join(" | ")}`);
      for (const d of shown) io.out(`  ${pad(d.agent, 10)} ${pad(d.decision, 7)} ${d.title}`);
      for (const n of w.notes) io.out(`  note       ${n}`);
      for (const p of w.problems.filter((p) => p.code.startsWith("orbit:"))) io.out(`  ${pad(p.severity, 10)} ${p.message}`);
    }
    return 0;
  }
  const { ws } = await deps.loadWorkspace(deps.resolveDir(pos[0]));
  const now = typeof opt.date === "string" ? new Date(`${opt.date}T00:00:00Z`) : new Date();
  if (Number.isNaN(now.getTime())) {
    io.err(`--date must look like 2027-02-15`);
    return 2;
  }
  const ev = evaluate(ws, now);
  const problems = audit(ws, now, ev);
  const objectives = ofType(ws, T.Objective).map((o) => ({ name: o.name, owner: o.owner, period: o.properties.period, status: o.properties.status, ...ev.objectives.get(o.id)! }));
  const register = ofType(ws, T.Uncertainty)
    .map((u) => ({ name: u.name, owner: u.owner, ...ev.uncertainties.get(u.id)! }))
    .sort((a, b) => a.residual - b.residual);
  if (json) {
    io.out(JSON.stringify({ date: now.toISOString().slice(0, 10), objectives, register, problems: problems.map((p) => ({ code: p.code, severity: p.severity, message: p.message })) }, null, 2));
    return problems.some((p) => p.severity === "error") ? 1 : 0;
  }
  if (!objectives.length) {
    io.out("No ORBIT objectives in this workspace. Add an orbit:Objective with key results (see docs/ORBIT.md).");
    return 0;
  }
  io.out(`ORBIT on ${now.toISOString().slice(0, 10)}`);
  io.out("");
  io.out(`${pad("Objective", 44)} ${pad("Confidence", 11)} ${pad("Health", 10)} ${pad("Pace H", 7)} ${pad("D", 5)} U`);
  for (const o of objectives) io.out(`${pad(o.name, 44)} ${pad(o.confidence.toFixed(2), 11)} ${pad(o.health, 10)} ${pad(o.pace.toFixed(2), 7)} ${pad(o.D.toFixed(2), 5)} ${o.U.toFixed(2)}`);
  if (register.length) {
    io.out("");
    io.out(`${pad("Risk or opportunity", 52)} ${pad("L×I", 5)} ${pad("E", 5)} ${pad("m", 5)} R`);
    for (const u of register) io.out(`${pad(u.name, 52)} ${pad(`${u.likelihood}×${u.impact}`, 5)} ${pad(u.inherent, 5)} ${pad(u.mitigation, 5)} ${u.residual}${u.overAppetite ? "  beyond appetite" : ""}`);
  }
  if (problems.length) {
    io.out("");
    for (const p of problems) io.out(`${pad(p.severity, 8)} ${p.message}`);
  }
  return problems.some((p) => p.severity === "error") ? 1 : 0;
}
