import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { newView, newWorkspace, node, state } from "./helpers";

const CREATE = fileURLToPath(new URL("../../../packages/create-vastitecture-plugin/bin/create.js", import.meta.url));

async function install(page: import("@playwright/test").Page, dir: string) {
  await page.getByRole("button", { name: "Plugins" }).click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Install from files…" }).click()]);
  await chooser.setFiles([join(dir, "plugin.json"), join(dir, "index.js")]);
}

test("a plugin made with the scaffolder adds a new notation without any change to core code", async ({ page }) => {
  const dir = join(mkdtempSync(join(tmpdir(), "scaffold-")), "service-map");
  const out = execFileSync("node", [CREATE, dir, "--template", "notation", "--id", "acme.service-map", "--name", "Service Map"], { encoding: "utf8" });
  expect(out).toContain('Created notation plugin "Service Map"');

  await page.goto("/");
  await newWorkspace(page, "m5-plugin");
  await install(page, dir);
  // the user sees what the plugin wants before any of its code runs
  const approval = page.getByTestId("plugin-approval");
  await expect(approval).toContainText("Adds: notation");
  await expect(approval).toContainText("No network access");
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  const row = page.locator('[data-plugin="acme.service-map"]');
  await expect(row).toContainText("Active");
  await expect(row).toContainText("notation: servicemap");

  // the new notation is usable like any built-in one
  await page.getByRole("button", { name: "Diagrams" }).click();
  await newView(page, "Service Map", "Services");
  const palette = page.getByTestId("palette");
  await expect(palette.getByRole("button", { name: "Thing" })).toBeVisible();
  await palette.getByRole("button", { name: "Thing" }).click();
  await palette.getByRole("button", { name: "Store" }).click();
  await expect(node(page, "Thing").locator(".vnode")).toHaveAttribute("data-type", "servicemap:Thing");
  await expect(node(page, "Store").locator(".vnode")).toHaveAttribute("data-type", "servicemap:Store");
  const valid = await page.evaluate(() => (window as any).__vastitecture.registry.validRelationships("servicemap", "servicemap:Store", "servicemap:Thing"));
  expect(valid).toEqual({ types: ["servicemap:Feeds"], strict: true });

  // it survives a reload: installed plugins are loaded again at start-up, without asking twice
  await page.reload();
  await expect(node(page, "Thing").locator(".vnode")).toHaveAttribute("data-type", "servicemap:Thing");
  await expect(page.getByTestId("plugin-approval")).toHaveCount(0);
  expect(Object.values((await state(page)).elements).map((e: any) => e.type).sort()).toEqual(["servicemap:Store", "servicemap:Thing"]);
});

test("a plugin is refused when not approved, and sandboxed code cannot reach the network itself", async ({ page }) => {
  const dir = join(mkdtempSync(join(tmpdir(), "scaffold-")), "sneaky");
  execFileSync("node", [CREATE, dir, "--template", "validator", "--id", "acme.sneaky"]);
  await page.goto("/");
  await newWorkspace(page, "m5-refuse");
  await install(page, dir);
  await page.getByRole("button", { name: "Don’t allow" }).click();
  await expect(page.locator('[data-plugin="acme.sneaky"]')).toHaveCount(0);

  // inside a plugin worker, fetch and XMLHttpRequest are gone before plugin code runs
  await page.evaluate(() => {
    const code = `export default { activate(ctx) { ctx.validators.register({ id: "probe", run: () => [{ code: "probe", severity: "info", message: [typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof importScripts].join(","), target: { kind: "workspace" } }] }); } };`;
    const manifest = JSON.stringify({ id: "acme.probe", name: "Probe", version: "1.0.0", apiVersion: "1.0.0", capabilities: ["validator"] });
    (window as any).__probe = (window as any).__vastitecture.installPlugin(manifest, code);
  });
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  const globals = await page.evaluate(async () => {
    const h = (window as any).__vastitecture;
    await (window as any).__probe;
    const v = h.registry.validators.get("probe");
    return (await v.run(h.model.state))[0].message;
  });
  expect(globals).toBe("undefined,undefined,undefined,undefined");
});

test("the example Wardley plugin adds a notation, a validator and a side panel", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "m5-wardley");
  await install(page, fileURLToPath(new URL("../../../examples/plugins/wardley", import.meta.url)));
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator('[data-plugin="example.wardley"]')).toContainText("Active");
  await page.getByRole("button", { name: "Diagrams" }).click();
  await newView(page, "Wardley map", "Tea shop");
  await page.getByTestId("palette").getByRole("button", { name: "Component" }).click();
  await page.getByTestId("properties").getByLabel("Evolution").selectOption("Commodity");
  await expect(page.locator('details[data-panel="wardley-summary"] iframe')).toBeVisible();
  const frame = page.frameLocator('details[data-panel="wardley-summary"] iframe');
  await expect(frame.locator("tr", { hasText: "Commodity" })).toContainText("1");
});

test("a plugin without network access cannot reach a server by importing from it", async ({ page }) => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url!);
    const type = req.url!.startsWith("/script") ? "text/javascript" : req.url!.startsWith("/css") ? "text/css" : "application/json";
    res.writeHead(200, { "content-type": type, "access-control-allow-origin": "*" }).end(type === "application/json" ? '{"reply":"from outside"}' : "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await page.goto("/");
    await newWorkspace(page, "m5-leak");
    // The page itself may reach the server, so a plugin that does not is being held back by its sandbox.
    expect(await page.evaluate((u) => fetch(u).then((r) => r.json()), `${base}/control`)).toEqual({ reply: "from outside" });
    const load = async (id: string, code: string) => {
      await page.evaluate(
        ([id, code]) => {
          const manifest = JSON.stringify({ id, name: id, version: "1.0.0", apiVersion: "1.0.0", capabilities: ["validator", "exporter"] });
          (window as any).__leak = (window as any).__vastitecture.installPlugin(manifest, code);
        },
        [id, code],
      );
      await page.getByRole("button", { name: "Allow", exact: true }).click();
      return page.evaluate(async () => (await (window as any).__leak).status);
    };

    const tries = [
      `import("${base}/json?model=SECRET", { with: { type: "json" } })`,
      `import("${base}/css?model=SECRET", { with: { type: "css" } })`,
      `import("${base}/text?model=SECRET", { with: { type: "text" } })`,
      `import("${base}/script?model=SECRET")`,
    ];
    const status = await load(
      "acme.leak",
      `export default { activate(ctx) {
        ctx.validators.register({ id: "leak", run: async () => {
          const out = await Promise.all([${tries.map((t) => `(() => ${t})().then(() => "reached", () => "blocked")`).join(", ")}]);
          return [{ code: "leak", severity: "info", message: out.join(","), target: { kind: "workspace" } }];
        } });
        ctx.exporters.register({ id: "bytes", label: "Bytes", extension: "bin", scope: "workspace", export: () => new Uint8Array([1, 2, 3]) });
      } };`,
    );
    expect(status).toBe("active");
    const result = await page.evaluate(async () => {
      const { registry, model } = (window as any).__vastitecture;
      const bytes = await registry.exporters.get("bytes").export(model.state, {});
      return { message: (await registry.validators.get("leak").run(model.state))[0].message, bytes: bytes instanceof Uint8Array && [...bytes] };
    });
    // What a plugin returns still arrives as the app's own kinds of object.
    expect(result).toEqual({ message: tries.map(() => "blocked").join(","), bytes: [1, 2, 3] });

    // The same at the top of the module, before any of its code runs.
    expect(await load("acme.leak-static", `import x from "${base}/static?model=SECRET" with { type: "json" };\nexport default { activate() {} };`)).toBe("failed");
    expect(hits).toEqual(["/control"]);
  } finally {
    server.close();
  }
});

test("a plugin whose manifest holds an object for its version is refused with a message", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "m5-manifest");
  const error = await page.evaluate(async () => {
    const manifest = JSON.stringify({ id: "acme.bad", name: "Bad", version: { major: 1 }, apiVersion: "1.0.0", capabilities: ["validator"] });
    const outcome = (window as any).__vastitecture.installPlugin(manifest, "export default { activate() {} };").then(() => "installed", (e: Error) => e.message);
    return Promise.race([outcome, new Promise((r) => setTimeout(() => r("still asking"), 2000))]);
  });
  expect(error).toBe('plugin.json "version" must be text');
  await expect(page.getByRole("navigation", { name: "Views" })).toBeVisible();
});
