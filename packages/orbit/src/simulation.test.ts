/**
 * Randomised simulations: generated quarters on every industry sample, with random signals, readings,
 * indicators and a reviewer who approves, rejects or defers at random. Seeded, so a failure names a
 * seed that reproduces it.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { fromFiles, toFiles, type Element, type Registry, type Workspace } from "@vastitecture/core";
import { QUADRANTS, R, T, ofType } from "@vastitecture/notation-orbit";
import { SAMPLES } from "@vastitecture/samples";
import type { ModelSpec } from "@vastitecture/spec";
import { simulate, weekDate, type Decision, type Scenario, type ScenarioWeek } from "./index";
import { invariants, replay, testRegistry } from "./testkit";

/** mulberry32: a small, fast, seeded PRNG. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T,>(xs: T[]) => xs[Math.floor(next() * xs.length)] };
}

const ARCH = new Set(["c4:SoftwareSystem", "archimate:Capability"]);

export function randomScenario(seed: number, approveShare = 0.75): Scenario {
  const r = rng(seed);
  const sample = SAMPLES[seed % SAMPLES.length];
  const base = sample.build();
  const arch = Object.values(base.elements).filter((e) => ARCH.has(e.type)).sort((a, b) => a.name.localeCompare(b.name));
  const nObjectives = r.int(1, 2);
  const events: ScenarioWeek[] = [];
  const objectives: string[] = [];
  const elements: ModelSpec["elements"] = [];
  const relationships: ModelSpec["relationships"] = [];
  const krs: { name: string; baseline: number; target: number }[] = [];
  for (let i = 0; i < nObjectives; i++) {
    const name = `Objective ${seed}-${i}`;
    objectives.push(name);
    elements.push({ name, type: T.Objective, owner: `Owner ${i}`, properties: { period: "2027-Q1", appetite: r.pick([8, 10, 12, 15]), status: "committed" } });
    for (const sys of [r.pick(arch), r.pick(arch)]) relationships.push({ from: sys.id, to: name, type: "archimate:Realization" });
    for (let k = 0; k < r.int(1, 3); k++) {
      const baseline = r.int(10, 60), up = r.next() < 0.7, target = up ? baseline + r.int(5, 40) : baseline - r.int(5, Math.max(5, baseline - 1));
      const kr = `KR ${seed}-${i}-${k}`;
      krs.push({ name: kr, baseline, target });
      elements.push({ name: kr, type: T.KeyResult, properties: { baseline, target, ...(r.next() < 0.85 ? { source: "metrics:x" } : {}) } });
      relationships.push({ from: kr, to: name, type: R.Measures });
    }
  }
  events.push({ week: 0, edits: [{ title: "Commit objectives", spec: { elements, relationships } }] });

  let signalNo = 0;
  for (let w = 1; w <= 13; w++) {
    const week: ScenarioWeek = { week: w, observations: [], readings: [] };
    for (let n = r.int(0, 2); n > 0; n--) {
      const q = r.pick([...QUADRANTS]);
      const about = r.pick(arch);
      week.observations!.push({
        name: `Signal ${seed}-${signalNo++} (${q})`,
        quadrant: q,
        source: r.pick(["traces:a", "cost:b", "news:c", "workshop:d", "incidents:e", "model:f"]),
        confidence: r.pick([0.3, 0.5, 0.7, 0.9]),
        concerns: [about.id],
        likelihood: r.int(1, 5),
        impact: r.int(1, 5),
        ...(r.next() < 0.3 ? { objective: r.pick(objectives) } : {}),
      });
    }
    // sometimes refresh an old signal
    if (signalNo && r.next() < 0.3) {
      const old = r.int(0, signalNo - 1);
      week.edits = [];
      week.observations!.push({ name: `__refresh ${old}`, quadrant: "threat", source: "traces:a", confidence: 0.9, concerns: [] });
    }
    for (const k of krs) if (r.next() < 0.6) week.readings!.push({ name: k.name, value: Math.round((k.baseline + (k.target - k.baseline) * (w / 13) * (0.4 + r.next())) * 10) / 10 });
    // a person adds an indicator to a random uncertainty now and then
    if (r.next() < 0.25) {
      const id = `KRI ${seed}-${w}`;
      const value = r.int(0, 10);
      week.edits = [
        ...(week.edits ?? []),
        {
          title: "Watch an uncertainty",
          spec: (ws: Workspace): ModelSpec => {
            const us = ofType(ws, T.Uncertainty);
            if (!us.length) return {};
            const u = us[Math.floor(value * 7919) % us.length];
            return { elements: [{ name: id, type: T.RiskIndicator, properties: { amber: 4, red: 7, current: value, source: "metrics:kri" } }], relationships: [{ from: id, to: u.id, type: R.Watches }] };
          },
        },
      ];
    }
    events.push(week);
  }
  // resolve refresh placeholders to real names (a refresh repeats an earlier observation)
  const all = events.flatMap((e) => e.observations ?? []);
  for (const e of events)
    e.observations = (e.observations ?? []).flatMap((o) => {
      if (!o.name.startsWith("__refresh ")) return [o];
      const orig = all.find((x) => x.name.startsWith(`Signal ${seed}-${o.name.slice(10)} `));
      return orig ? [{ ...orig, observedAt: undefined }] : [];
    });
  const decide = rng(seed * 31 + 7);
  return {
    id: `random-${seed}`,
    industry: sample.industry,
    name: `Random quarter ${seed} on ${sample.name}`,
    description: "Generated",
    start: "2027-01-04",
    weeks: 13,
    build: () => base,
    events,
    reviewer: () => {
      const x = decide.next();
      return (x < approveShare ? "approve" : x < approveShare + (1 - approveShare) / 2 ? "reject" : "defer") as Decision;
    },
  };
}

let reg: Registry;
beforeAll(async () => {
  reg = await testRegistry();
});

const SEEDS = Array.from({ length: 24 }, (_, i) => i + 1);

describe("randomised quarters on every industry sample", () => {
  it.each(SEEDS)("seed %i: invariants hold every week, and the patches replay to the final model", (seed) => {
    const sc = randomScenario(seed);
    const r = simulate(sc, reg);
    let ws = r.initial;
    for (const w of r.weeks) {
      ws = replay(ws, w.patches);
      expect(invariants(ws, weekDate(sc.start, w.week)), `seed ${seed} week ${w.week}`).toEqual([]);
      expect(w.decided.filter((d) => d.decision === "failed"), `seed ${seed} week ${w.week}`).toEqual([]);
      for (const d of w.decided) if (d.agent === "Analyst" || d.agent === "Strategist") expect(d.review).toBe("required");
      expect(w.problems.filter((p) => p.code === "orbit:invalid-link" || p.code === "orbit:score-out-of-range")).toEqual([]);
    }
    expect(ws).toEqual(r.workspace);
  });

  it.each(SEEDS.slice(0, 8))("seed %i: when every draft is approved, nothing stays beyond appetite without a treatment", (seed) => {
    const sc = { ...randomScenario(seed), reviewer: () => "approve" as const };
    const r = simulate(sc, reg);
    for (const w of r.weeks) {
      const open = w.problems.filter((p) => p.code === "orbit:above-appetite");
      // the only exception: every standard response was tried and the Strategist asked a person
      expect(open.length, `seed ${seed} week ${w.week}: ${open.map((p) => p.message).join("; ")}`).toBe(0);
    }
  });

  it.each([3, 11])("seed %i: is deterministic (same decisions and scores on a second run)", (seed) => {
    const summary = (s: ReturnType<typeof simulate>) => s.weeks.map((w) => ({ d: w.decided.map((d) => `${d.agent}|${d.decision}|${d.title}`), o: w.objectives, b: w.breaches }));
    expect(summary(simulate(randomScenario(seed), reg))).toEqual(summary(simulate(randomScenario(seed), reg)));
  });

  it("round-trips an ORBIT model through the workspace files", () => {
    const r = simulate(randomScenario(5), reg);
    const back = fromFiles(toFiles(r.workspace).files).workspace;
    const orbit = (ws: Workspace) => Object.values(ws.elements).filter((e: Element) => e.type.startsWith("orbit:")).sort((a, b) => a.id.localeCompare(b.id));
    expect(orbit(back)).toEqual(orbit(r.workspace));
    expect(Object.values(back.relationships).filter((x) => x.type.startsWith("orbit:")).length).toBe(Object.values(r.workspace.relationships).filter((x) => x.type.startsWith("orbit:")).length);
  });

  it("produces a busy, varied loop across the seeds (the generator is not trivially quiet)", () => {
    const counts = new Map<string, number>();
    for (const seed of SEEDS.slice(0, 12)) for (const w of simulate(randomScenario(seed), reg).weeks) for (const d of w.decided) counts.set(`${d.agent}:${d.decision}`, (counts.get(`${d.agent}:${d.decision}`) ?? 0) + 1);
    for (const k of ["Scout:approve", "Scout:reject", "Analyst:approve", "Strategist:approve", "Strategist:reject", "Tracker:auto"]) expect(counts.get(k) ?? 0, k).toBeGreaterThan(0);
  });
});
