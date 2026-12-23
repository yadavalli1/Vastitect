/** Regression tests for the CLI and MCP findings of the December 2026 repository review. */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { applyToFolder, run } from "./cli";
import { serveMcp } from "./mcp";

const cli = async (...argv: string[]) => {
  const out: string[] = [], err: string[] = [];
  const code = await run(argv, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: "/" });
  return { code, out: out.join("\n"), err: err.join("\n") };
};

it("apply reports each broken rule once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vast-review-"));
  await writeFile(join(dir, "vastitecture.yaml"), "name: T\nrules:\n  - id: owned\n    severity: warning\n    match: { type: 'c4:SoftwareSystem' }\n    require: [owner]\n");
  const r = await applyToFolder(dir, "elements:\n  - { name: Shop, type: 'c4:SoftwareSystem' }\n", true);
  expect(r.report.split("\n").filter((l) => l.includes("owned")), r.report).toHaveLength(1);
});

it("orbit simulate accepts week 0 and refuses what is not a number of weeks", async () => {
  expect(JSON.parse((await cli("orbit", "simulate", "banking", "--weeks", "0", "--format", "json")).out)).toHaveLength(1);
  for (const bad of ["abc", "-1", "1.5"]) {
    const r = await cli("orbit", "simulate", "banking", "--weeks", bad);
    expect(r.code, bad).toBe(2);
    expect(r.err).toMatch(/--weeks/);
  }
});

it("the MCP server answers a message that is not a request and carries on", async () => {
  const stdin = new PassThrough(), stdout = new PassThrough();
  const lines: string[] = [];
  stdout.on("data", (d) => lines.push(...String(d).trim().split("\n")));
  stdin.end(["null", "42", '"x"', "[]", '{"jsonrpc":"2.0","id":7,"method":"ping"}'].join("\n") + "\n");
  await serveMcp(tmpdir(), { stdin, stdout, log: () => {} });
  const got = lines.map((l) => JSON.parse(l));
  expect(got.map((m) => [m.id, m.error?.code])).toEqual([[null, -32600], [null, -32600], [null, -32600], [null, -32600], [7, undefined]]);
});
