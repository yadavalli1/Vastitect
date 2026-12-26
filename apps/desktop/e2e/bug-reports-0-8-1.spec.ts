import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { appState, applyReview, downloadText, exportMenu, newView, newWorkspace, node, openView, pasteImport, state } from "./helpers";

// Bug reports and retest comments filed against 0.8.1 that a browser can reproduce.

const FIX = fileURLToPath(new URL("../../../fixtures/discovery/", import.meta.url));

async function discover(page: Page, connector: string, files: string[]) {
  await page.getByRole("button", { name: "Discover", exact: true }).first().click();
  const p = page.getByTestId("discover-page");
  await p.getByRole("button", { name: connector }).click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), p.getByRole("button", { name: "Add files…" }).click()]);
  await chooser.setFiles(files.map((f) => FIX + f));
  await p.getByRole("button", { name: "Discover", exact: true }).click();
  await expect(page.getByTestId("review")).toBeVisible();
}

test("a view opened by discovery does not keep the previous view's selection (#84)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-84", "sample");
  await openView(page, "Online Shop – context");
  await node(page, "Customer").click();
  expect((await appState(page)).selection.elements).toHaveLength(1);
  await discover(page, "OpenAPI / AsyncAPI", ["asyncapi.yaml"]);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByTestId("breadcrumbs")).toContainText("(discovered)");
  await expect.poll(async () => (await appState(page)).selection.elements.length).toBe(0);
  await expect(page.getByTestId("status-bar")).not.toContainText("selected");
});

test("a Mermaid flowchart keeps its LR and RL direction (#86)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-86");
  for (const [dir, check] of [
    ["LR", (a: any, b: any) => b.x > a.x + a.w - 1 && Math.abs(a.y - b.y) < 40],
    ["RL", (a: any, b: any) => b.x + b.w < a.x + 1 && Math.abs(a.y - b.y) < 40],
  ] as const) {
    await pasteImport(page, `flowchart ${dir}\nA[QA Mermaid Start ${dir}]\nB[QA Mermaid End ${dir}]\nA -->|calls| B`);
    await applyReview(page);
    const ws = await state(page);
    const view: any = Object.values(ws.views).find((v: any) => v.nodes.some((n: any) => ws.elements[n.element].name === `QA Mermaid Start ${dir}`));
    const at = (name: string) => view.nodes.find((n: any) => ws.elements[n.element].name === name);
    expect(check(at(`QA Mermaid Start ${dir}`), at(`QA Mermaid End ${dir}`)), dir).toBe(true);
  }
});

test("opening a workspace that is gone says so where it is seen, and keeps the current one (#57, #58)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-gone");
  await newWorkspace(page, "bug-current", "sample");
  const before = Object.keys((await state(page)).elements).length;
  await page.getByRole("button", { name: /^Workspace:/ }).click();
  const dialog = page.getByRole("dialog", { name: "Workspace" });
  // The other workspace disappears while its entry is listed (a folder moved or deleted).
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith("vastitecture/ws/bug-gone/")) localStorage.removeItem(k);
  });
  await dialog.getByRole("button", { name: "bug-gone" }).click();
  const error = dialog.getByTestId("workspace-error");
  await expect(error).toContainText("is not a Vastitecture workspace");
  await expect(error).toBeInViewport();
  await expect(page.locator(".toast").filter({ hasText: "is not a Vastitecture workspace" })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(Object.keys((await state(page)).elements)).toHaveLength(before);
});

test("About names the build (#54)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-54");
  await page.getByRole("button", { name: "Help" }).click();
  await page.getByRole("menuitem", { name: "About Vastitecture" }).click();
  const build = page.getByRole("dialog", { name: "About Vastitecture" }).getByTestId("about-build");
  await expect(build).toHaveText(/commit [0-9a-f]{12}|build not identified/);
});

test("Tab after a search moves focus instead of adding an element; on the canvas it adds one (#55)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-55", "sample");
  await openView(page, "Online Shop – context");
  const before = Object.keys((await state(page)).elements).length;
  await page.keyboard.press("Control+p");
  await page.getByRole("dialog", { name: "Search" }).getByLabel("Search").fill("Customer");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Search" })).toBeHidden();
  await page.keyboard.press("Tab");
  await page.waitForTimeout(300);
  expect(Object.keys((await state(page)).elements)).toHaveLength(before);
  await expect(page.getByLabel("Element name")).toHaveCount(0);
  // With the canvas focused, Tab is the documented shortcut.
  await node(page, "Customer").click();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Element name")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Help" }).click();
  await page.getByRole("menuitem", { name: /Keyboard shortcuts/ }).click();
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toContainText("Add a connected element (canvas focused)");
});

test("a Structurizr export says what it leaves out (#56)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-56");
  await newView(page, "Generic", "Whiteboard");
  await page.locator('[data-palette="generic:Box"]').click();
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  await downloadText(page, () => exportMenu(page, "Structurizr workspace JSON"));
  await expect(page.locator(".toast").filter({ hasText: "leaves out" })).toContainText("1 element(s): Box");
  await expect(page.locator(".toast").filter({ hasText: "leaves out" })).toContainText("1 view(s): Whiteboard");
});
