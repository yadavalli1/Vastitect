import { expect, test } from "@playwright/test";
import { downloadText, go, newWorkspace, node, openView, state } from "./helpers";

test("a model spec is checked, reviewed as a diff and applied, and the model is shown as a spec", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "agents-" + Math.random().toString(36).slice(2, 8));
  await go(page, "AI agents");
  const p = page.getByTestId("agents-page");
  const spec = p.getByLabel("Model spec");

  // a mistake is explained, with the valid choice, and nothing changes
  await spec.fill("elements:\n  - { name: Shop, type: c4:SoftwareSytem }\n");
  await p.getByRole("button", { name: "Review changes" }).click();
  await expect(page.getByTestId("spec-result")).toContainText("Did you mean: c4:SoftwareSystem");
  expect(Object.keys((await state(page)).elements)).toHaveLength(0);

  // the example goes through the review dialog
  await p.getByRole("button", { name: "Insert example" }).click();
  await p.getByRole("button", { name: "Check" }).click();
  await expect(page.getByTestId("spec-result")).toContainText("Valid: 6 element(s) added");
  await p.getByRole("button", { name: "Review changes" }).click();
  await expect(page.getByTestId("review")).toContainText("+");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  const ws = await state(page);
  expect(Object.values(ws.elements).map((e: any) => e.name)).toEqual(expect.arrayContaining(["Online Shop", "Web App", "Orders DB", "Payment Provider"]));

  await openView(page, "Online Shop – containers");
  await expect(node(page, "Orders DB")).toBeVisible();

  // undo reverts the whole spec
  await page.getByRole("button", { name: "Undo" }).click();
  expect(Object.keys((await state(page)).elements)).toHaveLength(0);
  await page.getByRole("button", { name: "Redo" }).click();

  await go(page, "AI agents");
  await expect(page.getByTestId("model-spec")).toContainText("name: Online Shop");
  await expect(page.getByTestId("model-spec")).toContainText("viewpoint: c4:container");
});

test("the skill can be downloaded, and MCP settings are ready to copy", async ({ page }) => {
  await page.goto("/");
  await go(page, "AI agents");
  const p = page.getByTestId("agents-page");
  const zip = await downloadText(page, () => p.getByRole("button", { name: "Download the skill (.zip)" }).click());
  expect(zip.name).toBe("vastitecture-modeling.zip");
  expect(zip.bytes.subarray(0, 2).toString()).toBe("PK");
  expect(zip.bytes.includes(Buffer.from("vastitecture-modeling/SKILL.md"))).toBe(true);
  await p.getByRole("tab", { name: "MCP server" }).click();
  await expect(page.getByTestId("mcp-config")).toContainText('"mcp"');
});
