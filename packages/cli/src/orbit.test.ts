import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { toFiles } from "@vastitecture/core";
import { banking, simulate } from "@vastitecture/orbit";
import { createRegistry, run } from "./cli";

async function cli(...argv: string[]) {
  const out: string[] = [], err: string[] = [];
  const code = await run(argv, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: "/" });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("vastitecture orbit", () => {
  it("lists scenarios and simulates one week by week", async () => {
    expect((await cli("orbit", "scenarios")).out).toContain("banking");
    const r = await cli("orbit", "simulate", "banking", "--weeks", "7");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Week 6 (2027-02-15)  Open an account in under 10 minutes: 0.51 at risk");
    expect(r.out).toContain("Analyst    approve Re-score after red indicator");
    const json = JSON.parse((await cli("orbit", "simulate", "manufacturing", "--weeks", "4", "--format", "json")).out);
    expect(json).toHaveLength(5);
    expect((await cli("orbit", "simulate", "nope")).code).toBe(2);
  });

  it("prints a workspace's scorecard and register, and runs the Auditor in check", async () => {
    const ws = simulate(banking, await createRegistry(), { weeks: 6 }).workspace;
    const dir = await mkdtemp(join(tmpdir(), "vast-orbit-"));
    for (const [p, text] of Object.entries(toFiles(ws).files)) {
      await mkdir(dirname(join(dir, p)), { recursive: true });
      await writeFile(join(dir, p), text);
    }
    const r = await cli("orbit", dir, "--date", "2027-02-15");
    expect(r.out).toMatch(/Open an account in under 10 minutes\s+0\.51\s+at risk\s+0\.75\s+0\.68\s+0\.40/);
    expect(r.out).toMatch(/KYC vendor slowdown or outage stalls onboarding\s+4×4\s+-16\s+0\.5\s+-8/);
    expect(r.code).toBe(0);
    const json = JSON.parse((await cli("orbit", dir, "--date", "2027-02-15", "--format", "json")).out);
    expect(json.objectives[0]).toMatchObject({ confidence: 0.51, health: "at risk" });
    expect((await cli("orbit", dir, "--date", "soon")).code).toBe(2);
    // the Auditor runs in `check` too: an old signal is reported as stale
    const aged = structuredClone(ws);
    const old = Object.values(aged.elements).find((e) => e.type === "orbit:Signal")!;
    old.properties.observedAt = "2020-01-01";
    for (const [p, text] of Object.entries(toFiles(aged).files)) await writeFile(join(dir, p), text);
    const check = JSON.parse((await cli("check", dir, "--format", "json", "--fail-on", "never")).out);
    expect(check.problems.map((p: { code: string; element?: string }) => `${p.code} ${p.element}`)).toContain(`orbit:stale-signal ${old.name}`);
  });
});
