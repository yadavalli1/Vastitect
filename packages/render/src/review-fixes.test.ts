/** Regression tests for the rendering findings of the December 2026 repository review. */
import { describe, expect, it } from "vitest";
import { Registry, emptyWorkspace, makeElement, makeRelationship, makeView } from "@vastitecture/core";
import { markdownToHtml, viewToSvg } from "./index";

describe("inline Markdown", () => {
  it("leaves code spans and link addresses as written", () => {
    expect(markdownToHtml("Use `a **b** *c* [d](https://e.f)`.")).toBe("<p>Use <code>a **b** *c* [d](https://e.f)</code>.</p>");
    expect(markdownToHtml("[docs](https://x.io/*a*/**b**) *yes*")).toBe('<p><a href="https://x.io/*a*/**b**" target="_blank" rel="noopener noreferrer">docs</a> <em>yes</em></p>');
    expect(markdownToHtml("*see [a](https://x.io/q*r) now*")).toContain('href="https://x.io/q*r"');
  });
  it("still formats around and inside them, and stays safe", () => {
    expect(markdownToHtml("**`a`** and [**b**](https://x.io)")).toBe('<p><strong><code>a</code></strong> and <a href="https://x.io" target="_blank" rel="noopener noreferrer"><strong>b</strong></a></p>');
    expect(markdownToHtml("[x](javascript:alert(1)) `<b>`")).toBe("<p>[x](javascript:alert(1)) <code>&lt;b&gt;</code></p>");
    expect(markdownToHtml('[x](https://a/`"onclick="`)')).not.toMatch(/href="[^"]*<code>/);
    expect(markdownToHtml("\u00000\u0000 `a`")).toBe("<p>0 <code>a</code></p>");
  });
});

describe("viewToSvg", () => {
  it("the drawing area includes bend points and parallel lines", () => {
    const a = makeElement("x:T", "A"), b = makeElement("x:T", "B");
    const rels = [0, 1, 2, 3, 4, 5].map((i) => makeRelationship("x:Uses", a.id, b.id, { id: `r${i}` }));
    const ws = { ...emptyWorkspace("w"), elements: { [a.id]: a, [b.id]: b }, relationships: Object.fromEntries(rels.map((r) => [r.id, r])) };
    const nodes = [{ element: a.id, x: 0, y: 0, w: 100, h: 20 }, { element: b.id, x: 300, y: 0, w: 100, h: 20 }];
    const box = (svg: string) => /viewBox="([^"]+)"/.exec(svg)![1].split(" ").map(Number);
    const bent = makeView("x", "V", { nodes, edges: [{ relationship: "r0", waypoints: [{ x: 200, y: 900 }] }] });
    const [, y, , h] = box(viewToSvg(ws, bent, new Registry()));
    expect(y + h).toBeGreaterThanOrEqual(900);
    const par = viewToSvg(ws, makeView("x", "V", { nodes, edges: rels.map((r) => ({ relationship: r.id })) }), new Registry());
    const ys = [...par.matchAll(/<path d="(M[^"]+)" fill="none"/g)].flatMap((m) => [...m[1].matchAll(/-?[\d.]+[ ,](-?[\d.]+)/g)].map((p) => Number(p[1])));
    const [, py, , ph] = box(par);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(py);
    expect(Math.max(...ys)).toBeLessThanOrEqual(py + ph);
  });
});
