import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import { appState, go, newView, newWorkspace, openView } from "./helpers";

test.use({ bypassCSP: true });

const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

async function scanAxe(page: Page, where: string) {
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(async () =>
    (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] }, resultTypes: ["violations"] }),
  );
  return (result.violations as any[]).map((v) => ({
    where,
    id: v.id,
    impact: v.impact,
    count: v.nodes.length,
    sample: v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")),
  }));
}

test("web favicons, BrandMark in title bar and About dialog, and crisp vector diagram icons", async ({ page }) => {
  const svgRes = await page.request.get("/favicon.svg");
  expect(svgRes.status()).toBe(200);
  const svgBody = await svgRes.text();
  expect(svgBody).toContain("<svg");
  expect(svgBody).toContain("viewBox");

  for (const pngPath of ["/favicon-32x32.png", "/apple-touch-icon.png"]) {
    const res = await page.request.get(pngPath);
    expect(res.status()).toBe(200);
    const buf = await res.body();
    expect(buf.length).toBeGreaterThan(100);
    expect(buf.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  }

  await page.goto("/");
  await expect(page.getByTestId("brand-mark").first()).toBeVisible();
  await newWorkspace(page, "ui-icons");

  await page.getByRole("button", { name: "Help" }).click();
  await page.getByRole("menuitem", { name: "About Vastitecture" }).click();
  const about = page.getByRole("dialog", { name: "About Vastitecture" });
  await expect(about).toBeVisible();
  await expect(about.getByTestId("brand-mark")).toBeVisible();
  await expect(about.getByTestId("trademarks")).toHaveText("ArchiMate® and TOGAF® are registered trademarks of The Open Group.");
  await page.keyboard.press("Escape");
  await expect(about).toBeHidden();

  await newView(page, "ArchiMate 4", "Vector Icons", "Business Process Cooperation");
  const palette = page.getByTestId("palette");
  await expect(palette.locator("[data-palette] svg").first()).toBeVisible();

  await palette.getByRole("button", { name: "Business Actor" }).click();
  await palette.getByRole("button", { name: "Application Component" }).click();
  await expect(page.locator(".vnode-icon svg")).toHaveCount(2);
  expect(await page.locator(".vnode-icon svg path").count()).toBeGreaterThanOrEqual(2);

  await page.getByTestId("canvas").click({ position: { x: 20, y: 20 } });
  await newView(page, "Generic", "Generic Icons");
  await palette.getByRole("button", { name: "Image" }).click();
  await expect(page.locator(".vnode-icon svg path").first()).toBeVisible();

  const iconTexts = await page.locator(".vnode-icon").allTextContents();
  for (const txt of iconTexts) {
    for (const banned of ["❗", "🏭", "🖼", "🗎", "웃"]) {
      expect(txt).not.toContain(banned);
    }
  }
});

test("status bar controls, collapsible panes, zoom menu, and keyboard shortcuts dialog", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "ui-status", "sample");
  await openView(page, "Online Shop – containers");

  const statusBar = page.getByTestId("status-bar");
  await expect(statusBar).toBeVisible();

  const zoomMenu = page.getByTestId("zoom-menu");
  await zoomMenu.click();
  await page.getByRole("menuitem", { name: "150%" }).click();
  await expect(zoomMenu).toContainText("150%");

  await zoomMenu.click();
  await page.getByRole("menuitem", { name: "Zoom to fit" }).click();

  const minimap = page.locator(".react-flow__minimap");
  await expect(minimap).toBeVisible();
  await statusBar.getByRole("button", { name: "Toggle minimap" }).click();
  await expect(minimap).toBeHidden();
  await statusBar.getByRole("button", { name: "Toggle minimap" }).click();
  await expect(minimap).toBeVisible();

  const snapBtn = statusBar.getByRole("button", { name: "Toggle snap grid" });
  const initialSnap = await snapBtn.getAttribute("aria-pressed");
  await snapBtn.click();
  await expect(snapBtn).toHaveAttribute("aria-pressed", initialSnap === "true" ? "false" : "true");

  const viewsNav = page.getByRole("navigation", { name: "Views" });
  await expect(viewsNav).toBeVisible();
  await statusBar.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(viewsNav).toBeHidden();
  await statusBar.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(viewsNav).toBeVisible();

  const initialInspector = (await appState(page)).inspectorOpen;
  await statusBar.getByRole("button", { name: "Toggle inspector" }).click();
  await expect.poll(async () => (await appState(page)).inspectorOpen).toBe(!initialInspector);
  await statusBar.getByRole("button", { name: "Toggle inspector" }).click();
  await expect.poll(async () => (await appState(page)).inspectorOpen).toBe(initialInspector);

  await page.getByTestId("canvas").click({ position: { x: 20, y: 20 } });
  await page.keyboard.press("?");
  const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(shortcuts).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(shortcuts).toBeHidden();
});

test("theme selector modes (Light / Dark / System) and quick toggle", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "ui-theme", "sample");
  await go(page, "Settings");

  const darkRadio = page.getByRole("radio", { name: "Dark" });
  const lightRadio = page.getByRole("radio", { name: "Light" });
  const systemRadio = page.getByRole("radio", { name: "System" });

  await darkRadio.click();
  await expect(darkRadio).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");

  await lightRadio.click();
  await expect(lightRadio).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");

  await systemRadio.click();
  await expect(systemRadio).toHaveAttribute("aria-checked", "true");

  const before = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(before === "dark" ? "light" : "dark");
});

test("FactSheets Save filter opens Radix dialog without window.prompt", async ({ page }) => {
  let nativeDialogFired = false;
  page.on("dialog", async (dialog) => {
    nativeDialogFired = true;
    await dialog.dismiss();
  });

  await page.goto("/");
  await newWorkspace(page, "ui-filter", "sample");
  await go(page, "Fact sheets");

  await page.getByLabel("Filter fact sheets").fill("api");
  await page.getByRole("button", { name: "Save filter" }).click();

  const dialog = page.getByRole("dialog", { name: "Save filter" });
  await expect(dialog).toBeVisible();
  expect(nativeDialogFired).toBe(false);

  await dialog.getByLabel("Name this filter").fill("API Elements");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByLabel("Saved filters").locator("option", { hasText: "API Elements" })).toHaveCount(1);
});

test("narrow 900x600 viewport fits chrome without horizontal overflow and dialogs pass WCAG 2.1 AA", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  // Scan dialogs at rest: mid fade-in, their text is partly transparent and fails contrast checks at random.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await newWorkspace(page, "ui-responsive", "sample");
  await openView(page, "Online Shop – containers");

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  for (const loc of [
    page.getByTestId("status-bar"),
    page.getByRole("navigation", { name: "Sections" }),
    page.getByRole("button", { name: "Toggle theme" }),
  ]) {
    const box = await loc.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(900);
    expect(box!.y + box!.height).toBeLessThanOrEqual(600);
  }

  for (const theme of ["light", "dark"] as const) {
    const current = await page.evaluate(() => document.documentElement.dataset.theme);
    if (current !== theme) await page.getByRole("button", { name: "Toggle theme" }).click();
    const violations = [];
    violations.push(...(await scanAxe(page, `${theme}-canvas`)));

    await page.getByTestId("canvas").click({ position: { x: 20, y: 20 } });
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    violations.push(...(await scanAxe(page, `${theme}-shortcuts`)));
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Help" }).click();
    await page.getByRole("menuitem", { name: "About Vastitecture" }).click();
    await expect(page.getByRole("dialog", { name: "About Vastitecture" })).toBeVisible();
    violations.push(...(await scanAxe(page, `${theme}-about`)));
    await page.keyboard.press("Escape");

    expect(violations).toEqual([]);
  }
});
