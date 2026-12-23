import { expect, test } from "@playwright/test";
import { go } from "./helpers";

test("the assistant finds the endpoint's models and uses the one picked", async ({ page }) => {
  let requests = 0;
  await page.route("http://localhost:9915/v1/models", (route) => {
    requests++;
    return route.fulfill({ json: { data: [{ id: "qwen3:8b" }, { id: "gemma3" }] } });
  });
  await page.route("http://localhost:9916/v1/models", (route) => route.fulfill({ status: 404, body: "not here" }));
  await page.goto("/");
  await go(page, "Settings");
  const url = page.getByLabel("OpenAI-compatible base URL");
  const field = page.locator("#ai-model");
  await url.fill("http://localhost:9915/v1");
  // Nothing is asked of the endpoint until the user says so.
  expect(requests).toBe(0);

  await page.getByRole("button", { name: "Find models" }).click();
  await expect(page.getByTestId("ai-models-status")).toHaveText("Models found: 2");
  await expect(field.locator("option")).toHaveText(["llama3.1 (not in the endpoint's list)", "gemma3", "qwen3:8b"]);
  await field.selectOption("qwen3:8b");
  await go(page, "Assistant");
  await expect(page.getByTestId("assistant-page")).toContainText("model qwen3:8b");

  // A name can still be typed, and another endpoint starts without a list.
  await go(page, "Settings");
  await expect(field).toHaveValue("qwen3:8b");
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(field.locator("option")).toHaveText(["gemma3", "qwen3:8b"]);
  await page.getByRole("button", { name: "Type a name" }).click();
  await field.fill("my-model");
  await page.getByRole("button", { name: "Choose from the list" }).click();
  await expect(field).toHaveValue("my-model");
  await url.fill("http://localhost:9916/v1");
  await expect(field).toHaveJSProperty("tagName", "INPUT");
  await page.getByRole("button", { name: "Find models" }).click();
  await expect(page.getByTestId("ai-models-status")).toContainText("HTTP 404");
  await expect(field).toHaveValue("my-model");
});

test("changing the endpoint drops the answer of the previous one", async ({ page }) => {
  let answer = () => {};
  await page.route("http://localhost:9917/v1/models", async (route) => {
    await new Promise<void>((r) => (answer = r));
    await route.fulfill({ json: { data: [{ id: "old" }] } }).catch(() => {});
  });
  await page.goto("/");
  await go(page, "Settings");
  const url = page.getByLabel("OpenAI-compatible base URL");
  await url.fill("http://localhost:9917/v1");
  const asked = page.waitForRequest("http://localhost:9917/v1/models");
  await page.getByRole("button", { name: "Find models" }).click();
  await asked;
  await url.fill("http://localhost:9918/v1");
  answer();
  await expect(page.getByRole("button", { name: "Find models" })).toBeEnabled();
  await expect(page.locator("#ai-model")).toHaveJSProperty("tagName", "INPUT");
  await expect(page.getByTestId("ai-models-status")).toHaveCount(0);
});
