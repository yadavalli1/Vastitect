import { expect, test } from "@playwright/test";
import { appState, applyReview, go, newView, newWorkspace, node, openView, pasteImport, state } from "./helpers";

test("annotation edit persists via stripped ann: id and autosaves", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "t1-ann");
  await newView(page, "C4 model", "Notes View");

  await page.getByTestId("canvas").click({ button: "right", position: { x: 260, y: 260 } });
  await expect(page.getByTestId("context-menu")).toBeVisible();
  await page.getByTestId("context-menu").getByRole("menuitem", { name: "Add note" }).click();

  const ann = page.locator(".react-flow__node-annotation").first();
  await expect(ann).toBeVisible();
  await ann.dblclick();

  const ta = ann.locator("textarea");
  await expect(ta).toBeVisible();
  await ta.fill("Updated note text");
  await page.getByTestId("canvas").click({ position: { x: 40, y: 40 } });

  await expect
    .poll(async () => (Object.values((await state(page)).views)[0] as { annotations?: { text?: string }[] } | undefined)?.annotations?.[0]?.text)
    .toBe("Updated note text");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
});

test("copy, paste, duplicate shortcuts and undo", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "t1-clip");
  await newView(page, "C4 model", "Clip View");

  await page.getByTestId("palette").getByRole("button", { name: "Person" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(1);

  await page.keyboard.press("Control+d");
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(2);
  await expect(page.locator(".react-flow__node")).toHaveCount(2);

  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(3);

  await page.keyboard.press("Control+z");
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(2);

  await page.keyboard.press("Control+z");
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(1);
});

test("right-click context menus on canvas nodes and sidebar views", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "t1-ctx");
  await newView(page, "C4 model", "MainView");

  await page.getByTestId("palette").getByRole("button", { name: "Person" }).click();
  await expect(node(page, "Person")).toBeVisible();

  await node(page, "Person").click({ button: "right" });
  const menu = page.getByTestId("context-menu");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(2);

  await page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: /^MainView/ }).click({ button: "right" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Duplicate view" }).click();

  await expect.poll(async () => Object.keys((await state(page)).views).length).toBe(2);
  await expect(page.getByTestId("view-tabs")).toContainText("MainView (copy)");
});

test("view tabs with Back/Forward navigation and close", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "t1-tabs");
  await newView(page, "C4 model", "Alpha View");
  await newView(page, "C4 model", "Beta View");

  const tabs = page.getByTestId("view-tabs");
  await expect(tabs).toContainText("Alpha View");
  await expect(tabs).toContainText("Beta View");

  await openView(page, "Alpha View");
  await openView(page, "Beta View");
  await expect.poll(async () => (await state(page)).views[(await appState(page)).activeView]?.name).toBe("Beta View");

  await tabs.getByRole("button", { name: "Back to previous view" }).click();
  await expect.poll(async () => (await state(page)).views[(await appState(page)).activeView]?.name).toBe("Alpha View");

  await tabs.getByRole("button", { name: "Forward to next view" }).click();
  await expect.poll(async () => (await state(page)).views[(await appState(page)).activeView]?.name).toBe("Beta View");

  await tabs.getByRole("button", { name: "Close tab Beta View" }).click();
  await expect(tabs).not.toContainText("Beta View");
  await expect.poll(async () => (await state(page)).views[(await appState(page)).activeView]?.name).toBe("Alpha View");
});

test("history drawer and ReviewDialog single-step undo", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "t1-history");
  await pasteImport(
    page,
    `workspace "Tiny" {
  model {
    u = person "User"
    s = softwareSystem "App"
    u -> s "Uses"
  }
  views {
    systemContext s "Context" {
      include *
      autoLayout
    }
  }
}`,
  );
  await applyReview(page);

  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(2);
  await page.getByRole("button", { name: "Edit history" }).click();
  const panel = page.getByTestId("history-panel");
  await expect(panel).toBeVisible();

  await panel.locator("button.row").first().click();
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(0);
  await expect.poll(async () => Object.keys((await state(page)).views).length).toBe(0);
});

test("conflict dialog Escape defers without clobbering and banner reopens it", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "t1-conflict");

  await page.evaluate(() => {
    (window as any).__vastitecture.app.setState({
      conflicts: [{ path: "model/c4/svc.yaml", base: "name: Base", ours: "name: Ours", theirs: "name: Theirs" }],
      conflictsDeferred: false,
    });
  });

  const dialog = page.getByRole("dialog", { name: /Conflicting edit/ });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  const banner = page.getByTestId("deferred-conflict-banner");
  await expect(banner).toBeVisible();
  await expect.poll(async () => (await appState(page)).conflicts.length).toBe(1);

  await banner.getByRole("button", { name: "Resolve conflicts" }).click();
  await expect(dialog).toBeVisible();
});

test("command palette and search shortcuts match TitleBar hints", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "t1-keys");

  await expect(page.getByRole("button", { name: "Search", exact: true })).toContainText(/P$/);

  await page.keyboard.press("Control+k");
  const cmdDialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(cmdDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cmdDialog).toBeHidden();

  await page.keyboard.press("Control+p");
  const searchDialog = page.getByRole("dialog", { name: "Search" });
  await expect(searchDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(searchDialog).toBeHidden();
});

test("settings AI Test connection and Copy diagnostics", async ({ page }) => {
  await page.goto("/");
  await page.route("**/v1/models", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: [{ id: "llama3.1" }] }) }),
  );
  await go(page, "Settings");

  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByTestId("ai-test-result")).toContainText(/Connected/);

  await page.getByRole("button", { name: "Copy diagnostics" }).click();
  await expect(page.getByTestId("diag-status")).toBeVisible();
});

test("saved versions: compare the version from when the workspace was opened, restore it, and undo", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "t1-versions");
  await newView(page, "C4 model", "Versions View");
  await page.getByTestId("palette").getByRole("button", { name: "Person" }).click();
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(1);
  await expect(page.getByTestId("save-state")).toHaveText("Saved");

  await page.evaluate(() => (window as any).__vastitecture.app.setState({ versionsOpen: true }));
  const dialog = page.getByTestId("versions");
  await expect(dialog.getByRole("option").first()).toBeVisible();
  // The newest version is either the session start or the first autosave; pick the opened one.
  await dialog.getByRole("option", { name: /Opened/ }).last().click();
  await expect(dialog.getByTestId("version-diff")).toContainText("Person");

  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(0);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(1);
});

test("plugin time limits are configurable and kept across restarts", async ({ page }) => {
  await page.goto("/");
  await go(page, "Settings");
  const long = page.getByLabel("Connectors, importers and exporters");
  await expect(long).toHaveValue("300");
  await long.fill("900");
  await page.reload();
  await go(page, "Settings");
  await expect(page.getByLabel("Connectors, importers and exporters")).toHaveValue("900");
  await page.getByRole("button", { name: "Reset to defaults" }).click();
  await expect(page.getByLabel("Connectors, importers and exporters")).toHaveValue("300");
});
