import { expect, test, type Page } from "@playwright/test";
import { appState, connectNodes, go, newView, newWorkspace, node, openView, state } from "./helpers";

// Bug reports filed against 0.8.0 (#57–#81) that a browser can reproduce.

const addBoxes = async (page: Page, n: number) => {
  for (let i = 0; i < n; i++) await page.locator('[data-palette="generic:Box"]').click();
  await expect(page.locator(".react-flow__node")).toHaveCount(n);
};

test("focus mode hides the chrome around the canvas and brings it back (#60)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-focus", "sample");
  await openView(page, "Online Shop – containers");
  const views = page.getByRole("navigation", { name: "Views" });
  await expect(views).toBeVisible();
  await expect(page.getByTestId("status-bar")).toBeVisible();
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await expect(views).toBeHidden();
  await expect(page.getByTestId("status-bar")).toBeHidden();
  await expect(page.getByTestId("properties")).toBeHidden();
  await expect(page.getByTestId("canvas")).toBeVisible();
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await expect(views).toBeVisible();
  await expect(page.getByTestId("status-bar")).toBeVisible();
});

test("middle-click closes a view tab (#61)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-tabs", "sample");
  await openView(page, "Online Shop – containers");
  await openView(page, "Online Shop – context");
  const tabs = page.locator("[data-view-tab]");
  const before = await tabs.count();
  await tabs.first().click({ button: "middle" });
  await expect(tabs).toHaveCount(before - 1);
});

test("global search groups results by type (#62)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-search", "sample");
  await page.keyboard.press("Control+p");
  await page.getByRole("dialog", { name: "Search" }).getByLabel("Search").fill("shop");
  const results = page.getByTestId("search-results");
  await expect(results.locator(".h", { hasText: "Views" })).toBeVisible();
  await expect(results.locator(".h", { hasText: "Elements" })).toBeVisible();
  // Headings come in type order, each once.
  const headings = await results.locator(".h").allTextContents();
  expect(headings).toEqual([...new Set(headings)]);
  expect(headings.indexOf("Views")).toBeLessThan(headings.indexOf("Elements"));
});

test("Escape closes the canvas menu first and keeps the selection (#63)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-escape");
  await newView(page, "Generic", "Sketch");
  await addBoxes(page, 1);
  await node(page, "Box").click();
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.click(canvas.x + canvas.width - 120, canvas.y + 60, { button: "right" });
  await expect(page.getByTestId("context-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("context-menu")).toBeHidden();
  expect((await appState(page)).selection.elements).toHaveLength(1);
});

test("a marquee selection reaches the inspector and the status bar (#64)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-marquee");
  await newView(page, "Generic", "Sketch");
  await addBoxes(page, 2);
  // Start from nothing selected, with the viewport settled, so the marquee is the only selection.
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as any).__vastitecture.app.setState({ selection: { elements: [], relationships: [] } }));
  await expect.poll(async () => (await appState(page)).selection.elements.length).toBe(0);
  const measure = async () => Promise.all((await page.locator(".react-flow__node").all()).map(async (n) => (await n.boundingBox())!));
  let last = "";
  await expect.poll(async () => { const now = JSON.stringify(await measure()); const settled = now === last; last = now; return settled; }, { intervals: [250] }).toBe(true);
  const boxes = await measure();
  const x0 = Math.min(...boxes.map((b) => b.x)) - 20, y0 = Math.min(...boxes.map((b) => b.y)) - 20;
  const x1 = Math.max(...boxes.map((b) => b.x + b.width)) + 20, y1 = Math.max(...boxes.map((b) => b.y + b.height)) + 20;
  await page.keyboard.down("Shift");
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x0 + 5, y0 + 5);
  await page.mouse.move(x1, y1);
  await page.waitForTimeout(100);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.locator(".react-flow__node.selected")).toHaveCount(2);
  await expect.poll(async () => (await appState(page)).selection.elements.length).toBe(2);
  await expect(page.getByTestId("status-bar")).toContainText("2 selected");
});

test("collapsing a container shrinks it back to its own size (#67)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-collapse", "sample");
  await openView(page, "Online Shop – containers");
  const ws = await state(page);
  const view: any = Object.values(ws.views).find((v: any) => v.name === "Online Shop – containers");
  const parent = view.nodes.find((n: any) => view.nodes.some((c: any) => c.parent === n.element));
  test.skip(!parent, "no container with children in this view");
  const size = async () => {
    const s = await state(page);
    const n = s.views[view.id].nodes.find((x: any) => x.element === parent.element);
    return [n.w, n.h, !!n.collapsed];
  };
  const [w, h] = await size();
  const container = page.locator(`.react-flow__node[data-id="${parent.element}"]`);
  await container.getByRole("button", { name: "Collapse" }).first().dispatchEvent("click");
  const [cw, ch, collapsed] = await size();
  expect(collapsed).toBe(true);
  expect(cw * ch).toBeLessThan(w * h);
  await container.getByRole("button", { name: "Expand" }).first().dispatchEvent("click");
  const [ew, eh] = await size();
  expect(ew * eh).toBeGreaterThan(cw * ch);
  // Expanded again, it holds all its children.
  const kids = (await state(page)).views[view.id].nodes.filter((n: any) => n.parent === parent.element);
  for (const k of kids) {
    expect(k.x + k.w).toBeLessThanOrEqual(ew);
    expect(k.y + k.h).toBeLessThanOrEqual(eh);
  }
});

test("the layout menu offers Box (#68)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-box", "sample");
  await openView(page, "Online Shop – containers");
  await page.getByRole("button", { name: "Auto-layout" }).click();
  await expect(page.getByRole("menuitem", { name: "Box" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Box" }).click();
  await expect(page.getByRole("menuitem", { name: "Box" })).toBeHidden();
});

test("redo brings the inspector back to the restored relationship (#59) and edges have readable names (#75)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-redo");
  await newView(page, "Generic", "Sketch");
  await addBoxes(page, 2);
  await connectNodes(page, "Box", "Box 2");
  await page.keyboard.press("Enter");
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await expect(page.locator(".react-flow__edge")).toHaveAttribute("aria-label", /from Box to Box 2/);
  const rel = Object.keys((await state(page)).relationships)[0];
  await page.evaluate((id) => (window as any).__vastitecture.app.setState({ selection: { elements: [], relationships: [id] } }), rel);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".react-flow__edge")).toHaveCount(0);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await expect.poll(async () => (await appState(page)).selection.relationships).toEqual([rel]);
  await expect(page.getByTestId("properties").locator(".h").first()).toHaveText("Relationship");
});

test("paste import opened from the keyboard starts empty and keeps bad text editable (#77, #78)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-paste");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("pasted");
  await page.keyboard.press("Enter");
  const box = page.getByLabel("Text to import");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("");
  const bad = 'workspace {\nmodel {\na = person "unterminated\n';
  await box.fill(bad);
  await page.getByRole("dialog", { name: "Import from pasted text" }).getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByTestId("paste-error")).toContainText("closing quote");
  await expect(box).toHaveValue(bad);
  await expect(page.getByTestId("review")).toBeHidden();
});

test("a cost overlay follows undo, and fact sheets can be shown in diagrams (#79, #81)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-overlay", "sample");
  await page.evaluate(() => {
    const v = (window as any).__vastitecture;
    const e = Object.values(v.model.state.elements).find((x: any) => x.name === "Order API") as any;
    v.model.dispatch({ type: "updateElement", id: e.id, patch: { properties: { ...e.properties, monthlyCost: 120 } } });
  });
  await go(page, "Insights");
  const p = page.getByTestId("insights-page");
  await p.getByRole("tab", { name: "Costs" }).click();
  await p.getByRole("button", { name: "Show on the diagrams" }).click();
  await expect(page.getByTestId("overlay-banner")).toContainText("Monthly cost");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByTestId("overlay-banner")).toBeHidden();

  await go(page, "Fact sheets");
  await page.getByLabel("Filter fact sheets").fill("Order");
  await page.getByRole("button", { name: "Show in diagrams" }).click();
  await expect(page.getByTestId("overlay-banner")).toContainText("Fact sheets: Order");
  await expect(page.locator(".vnode.tone-info").first()).toBeVisible();

  // Checked rows are marked as checked, even once a later filter hides some of them.
  await go(page, "Fact sheets");
  const page2 = page.getByTestId("factsheets-page");
  await page2.getByLabel("Filter fact sheets").fill("Order");
  await page2.getByRole("checkbox", { name: "Select all" }).check();
  const checked = await page2.locator("tbody input[type=checkbox]:checked").count();
  expect(checked).toBeGreaterThan(1);
  await page2.getByLabel("Filter fact sheets").fill("Order API");
  await page2.getByRole("button", { name: "Show in diagrams" }).last().click();
  await expect(page.getByTestId("overlay-banner")).toContainText(`${checked} selected fact sheets`);
  expect(Object.keys((await appState(page)).overlay.elements)).toHaveLength(checked);
  // Deleting a checked element from the model takes it out of the count as well as the marks.
  await page.evaluate(() => {
    const v = (window as any).__vastitecture;
    v.model.dispatch({ type: "removeElement", id: Object.keys(v.app.getState().overlay.elements)[0] });
  });
  await expect(page.getByTestId("overlay-banner")).toContainText(`${checked - 1} selected fact sheets`);
  expect(Object.keys((await appState(page)).overlay.elements)).toHaveLength(checked - 1);
});

test("Delete removes an element from the view only; Shift+Delete removes it from the model (#66)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-delete");
  await newView(page, "Generic", "Sketch");
  await addBoxes(page, 2);
  await node(page, "Box 2").click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  expect(Object.keys((await state(page)).elements)).toHaveLength(2);
  await node(page, "Box").click();
  await page.keyboard.press("Shift+Delete");
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  expect(Object.keys((await state(page)).elements)).toHaveLength(1);
});
