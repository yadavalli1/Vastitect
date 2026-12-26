import { expect, test, type Page } from "@playwright/test";
import { appState, applyReview, downloadText, exportMenu, newWorkspace, node, pasteImport, state } from "./helpers";

// Bug reports filed against 0.9.1.

const label = (page: Page, text: string) => page.locator(".vedge-label", { hasText: text });

/** What is drawn on top at the middle of a relationship label. */
const topAt = (page: Page, text: string) =>
  label(page, text).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
  });

for (const scheme of ["dark", "light"] as const)
  test(`a relationship line does not strike through its label, ${scheme} theme (#99)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    await newWorkspace(page, `bug-99-${scheme}`);
    await pasteImport(page, "flowchart RL\nA[QA Mermaid Start]\nB[QA Mermaid End]\nA -->|calls| B");
    await applyReview(page);
    await expect(label(page, "calls")).toBeVisible();
    await expect.poll(() => topAt(page, "calls")).toBe(true);

    // The label still acts as part of its relationship: a click selects it and a double-click bends it.
    await label(page, "calls").click();
    await expect.poll(async () => (await appState(page)).selection.relationships?.length).toBe(1);
    expect(await topAt(page, "calls")).toBe(true);
    await label(page, "calls").dblclick();
    await expect.poll(async () => (Object.values((await state(page)).views)[0] as any).edges[0].waypoints?.length).toBe(1);
  });

test("a label wider than the gap covers neither node, on the canvas or in an export (#98)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-98");
  await pasteImport(page, "flowchart LR\nA[Left actor]\nB[Right actor]\nA -->|serves test workflow| B");
  await applyReview(page);
  await page.evaluate(() => {
    const { model } = (window as any).__vastitecture;
    const v: any = Object.values(model.state.views)[0];
    const at = (name: string) => v.nodes.find((n: any) => model.state.elements[n.element].name === name);
    const a = at("Left actor");
    model.dispatch({ type: "updateNodes", view: v.id, nodes: [{ ...at("Right actor"), x: a.x + a.w + 40, y: a.y }] });
  });
  const overlaps = (p: any, r: any) => p.x < r.x + r.width && p.x + p.width > r.x && p.y < r.y + r.height && p.y + p.height > r.y;
  await expect
    .poll(async () => {
      const boxes = await Promise.all([label(page, "serves test workflow"), node(page, "Left actor"), node(page, "Right actor")].map((l) => l.boundingBox()));
      return boxes[2]!.x - boxes[1]!.x - boxes[1]!.width < boxes[0]!.width && !overlaps(boxes[0], boxes[1]) && !overlaps(boxes[0], boxes[2]);
    })
    .toBe(true);

  const svg = (await downloadText(page, () => exportMenu(page, "SVG image"))).text;
  const m = /<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="16"/.exec(svg)!;
  const box = { x: +m[1], y: +m[2], width: +m[3], height: 16 };
  const view: any = Object.values((await state(page)).views)[0];
  for (const n of view.nodes) expect(overlaps(box, { x: n.x, y: n.y, width: n.w, height: n.h })).toBe(false);
});

test("a Mermaid declaration that is never closed is called out before Apply (#100)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-100");
  await pasteImport(page, "flowchart LR\nQA[Unclosed\nQA --> QB");
  const warnings = page.getByTestId("review-warnings");
  await expect(warnings).toBeInViewport();
  await expect(warnings).toContainText("QA[Unclosed");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await pasteImport(page, "flowchart LR\nQA[Unclosed]\nQA --> QB");
  await expect(warnings).toHaveCount(0);
});
