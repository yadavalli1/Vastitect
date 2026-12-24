import { describe, expect, it } from "vitest";
import { emptyWorkspace, makeElement } from "./model";
import { checkRules, parseRules } from "./rules";

const run = (pattern: string, name: string) => {
  const ws = emptyWorkspace("w");
  const e = makeElement("c4:SoftwareSystem", name);
  ws.elements[e.id] = e;
  ws.rules = [{ id: "r", match: { name: pattern }, require: ["owner"] }];
  return { checked: checkRules(ws)[0]?.checked, problems: parseRules(ws.rules).problems };
};

describe("name patterns in rules", () => {
  it("cannot hang on a pattern that backtracks", () => {
    // 27 letters already take a backtracking engine about a second, and each one more doubles it.
    for (const pattern of ["^(a+)+$", "^(a|a)*$", "(a*)*b"]) {
      const start = performance.now();
      expect(run(pattern, "a".repeat(27) + "!").checked, pattern).toBe(0);
      expect(performance.now() - start, pattern).toBeLessThan(500);
    }
  });

  it("cannot hang on a long name either", () => {
    const start = performance.now();
    run("(a?){900}\\b(a?){900}$", "aé".repeat(50_000) + "!");
    run("a{1000}".repeat(71), "a".repeat(100_000));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("match as they did before", () => {
    for (const [pattern, name] of [["^shop$", "Shop"], ["\\bapi\\b", "The API"], ["café", "CAFÉ"], ["^(order|bill)ing-v\\d+", "Billing-v2"], ["\\u0041b", "ab"], ["(?<team>x)-\\w+", "X-ray"], ["[^]", "\n"], ["a\\/b", "a/b"]]) expect(run(pattern, name), pattern).toMatchObject({ checked: 1, problems: [] });
    expect(run("^shop$", "Shop API").checked).toBe(0);
  });

  it("are reported when they cannot be used, not skipped in silence", () => {
    for (const pattern of ["(", "(?!legacy)a", "(a)\\1", "a".repeat(501), "a{1000}".repeat(3)]) {
      const { checked, problems } = run(pattern, "a");
      expect(checked, pattern).toBeUndefined();
      expect(problems[0], pattern).toMatchObject({ code: "rule-invalid", severity: "error" });
      expect(problems[0].message).toContain("match.name");
    }
  });
});
