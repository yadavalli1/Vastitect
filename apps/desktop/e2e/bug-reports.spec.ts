import { expect, test } from "@playwright/test";
import { appState, applyReview, connectNodes, go, importMenu, newView, newWorkspace, node, openView, pasteImport, state } from "./helpers";

test("palette clicks land on screen and clear of other nodes; undoing a new relationship clears its selection (#21, #26)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-place");
  await newView(page, "Generic", "Sketch");
  for (let i = 0; i < 4; i++) await page.locator('[data-palette="generic:Box"]').click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  const boxes = await Promise.all((await page.locator(".react-flow__node").all()).map(async (n) => (await n.boundingBox())!));
  for (const b of boxes) {
    expect(b.x).toBeGreaterThanOrEqual(canvas.x);
    expect(b.y).toBeGreaterThanOrEqual(canvas.y);
    expect(b.x + b.width).toBeLessThanOrEqual(canvas.x + canvas.width);
    expect(b.y + b.height).toBeLessThanOrEqual(canvas.y + canvas.height);
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height, `boxes ${i} and ${j} overlap`).toBe(false);
    }

  await connectNodes(page, "Box", "Box 2");
  await page.keyboard.press("Enter");
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  const rel = Object.keys((await state(page)).relationships)[0];
  await page.evaluate((id) => (window as any).__vastitecture.app.setState({ selection: { elements: [], relationships: [id] } }), rel);
  const header = page.getByTestId("properties").locator(".h").first();
  await expect(header).toHaveText("Relationship");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".react-flow__edge")).toHaveCount(0);
  await expect.poll(async () => (await appState(page)).selection.relationships).toEqual([]);
  await expect(page.getByText("1 selected")).toHaveCount(0);
  await expect(header).toHaveText("View");
});

test("a palette filter does not follow you into a smaller palette (#25)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-palette");
  await newView(page, "ArchiMate 4", "Processes", "Business Process Cooperation");
  await page.getByLabel("Filter palette").fill("Service");
  await page.getByRole("button", { name: "New view" }).click();
  await page.getByLabel("Notation", { exact: true }).selectOption({ label: "Domain-Driven Design" });
  await page.locator("#nv-viewpoint").selectOption({ label: "Context Map" });
  await page.getByLabel("Name", { exact: true }).fill("Contexts");
  await page.getByRole("button", { name: "Create view" }).click();
  const palette = page.getByTestId("palette");
  await expect(palette.getByText("No matching shapes")).toHaveCount(0);
  await expect(palette.locator('[data-palette="ddd:BoundedContext"]')).toBeVisible();
});

test("the roadmap tells filtered-out apart from no dates at all (#34)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-roadmap", "sample");
  await go(page, "Lifecycle roadmap");
  const owners: string[] = await page.getByLabel("Owner").locator("option").allTextContents();
  const dated = Object.values((await state(page)).elements as Record<string, any>).filter((e) => e.lifecycle?.dates && Object.keys(e.lifecycle.dates).length);
  const empty = owners.find((o) => o !== "All owners" && !dated.some((e) => e.owner === o));
  test.skip(!empty, "every owner in the sample has a dated element");
  await page.getByLabel("Owner").selectOption(empty!);
  await expect(page.getByText("No elements match these filters")).toBeVisible();
  await expect(page.getByText("Nothing on the roadmap yet")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByRole("table", { name: "Lifecycle roadmap" })).toBeVisible();
});

test("redoing an import into an empty workspace shows its view again, with nothing stale selected (#20)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-redo");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<model xmlns="http://www.opengroup.org/xsd/archimate/3.0/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" identifier="m">
  <name xml:lang="en">Org</name>
  <elements>
    <element identifier="a" xsi:type="BusinessActor"><name xml:lang="en">Clerk</name></element>
    <element identifier="r" xsi:type="BusinessRole"><name xml:lang="en">Handler</name></element>
  </elements>
  <relationships><relationship identifier="rel" source="a" target="r" xsi:type="Assignment" /></relationships>
  <views><diagrams><view identifier="v" xsi:type="Diagram" viewpoint="Organization"><name xml:lang="en">Organization</name>
    <node identifier="na" elementRef="a" xsi:type="Element" x="20" y="20" w="120" h="55"><style><fillColor r="223" g="123" b="123" /></style></node>
    <node identifier="nr" elementRef="r" xsi:type="Element" x="300" y="20" w="120" h="55" />
    <connection identifier="c" relationshipRef="rel" xsi:type="Relationship" source="na" target="nr" />
  </view></diagrams></views>
</model>`;
  await pasteImport(page, xml);
  await applyReview(page);
  const ws = await state(page);
  expect(Object.values(ws.views as Record<string, any>)[0]).toMatchObject({ viewpoint: "archimate:organization" });
  expect(Object.values(ws.views as Record<string, any>)[0].nodes.find((n: any) => n.element === "a").style).toEqual({ fill: "#df7b7b" });
  await openView(page, "Organization");
  await node(page, "Clerk").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(0);
  await expect.poll(async () => (await appState(page)).selection.elements).toEqual([]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => Object.keys((await state(page)).elements).length).toBe(2);
  await expect(page.getByText("No views yet")).toHaveCount(0);
  await expect(node(page, "Clerk")).toBeVisible();
});

test("a duplicate lands clear of its original and its neighbours (#44)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-duplicate");
  await newView(page, "Generic", "Sketch");
  for (let i = 0; i < 2; i++) await page.locator('[data-palette="generic:Box"]').click();
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
  await node(page, "Box").click();
  await page.keyboard.press("Control+d");
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  const boxes = await Promise.all((await page.locator(".react-flow__node").all()).map(async (n) => (await n.boundingBox())!));
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height, `boxes ${i} and ${j} overlap`).toBe(false);
    }
});

test("inline rename is readable in the dark theme, and Escape cancels it (#49)", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await newWorkspace(page, "bug-rename");
  // a Business Actor has a light fill, so its label ink is dark; the field must not inherit it
  await newView(page, "ArchiMate 4", "Actors", "Business Process Cooperation");
  await page.getByTestId("palette").getByRole("button", { name: "Business Actor" }).click();
  await node(page, "Business Actor").click();
  await page.keyboard.press("F2");
  const field = page.getByLabel("Element name");
  await expect(field).toBeFocused();
  const [fg, bg] = await field.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
  const lum = (c: string) => {
    const [r, g, b] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
  expect((hi + 0.05) / (lo + 0.05), `text ${fg} on ${bg}`).toBeGreaterThan(4.5);
  await field.fill("Renamed");
  await page.keyboard.press("Escape");
  await expect(field).toBeHidden();
  await expect(node(page, "Business Actor")).toBeVisible();
  expect(Object.values((await state(page)).elements).map((e: any) => e.name)).toEqual(["Business Actor"]);
});

test("pasted XML that is not well formed is refused with the parse error (#47)", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "bug-bad-xml");
  await importMenu(page, "Paste text…");
  await page.getByLabel("Text to import").fill('<model xmlns="http://www.opengroup.org/xsd/archimate/3.0/"><elements><element identifier="a"></elements></model>');
  await page.getByRole("dialog", { name: "Import from pasted text" }).getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText(/Not well-formed XML/)).toBeVisible();
  await expect(page.getByTestId("review")).toBeHidden();
});
