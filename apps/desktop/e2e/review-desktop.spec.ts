import { expect, test, type Page } from "@playwright/test";
import { appState, files, go, newView, newWorkspace, node, openView, state } from "./helpers";

// Medium and low findings of the December 2026 review, in the desktop app's interface.

const palette = (page: Page) => page.locator('[data-palette="generic:Box"]');
const run = <T>(page: Page, fn: (v: any, arg: any) => T, arg?: unknown): Promise<T> => page.evaluate(([src, a]) => new Function("v", "a", `return (${src})(v, a)`)((window as any).__vastitecture, a), [fn.toString(), arg] as const) as Promise<T>;
const undoLabels = (page: Page) => run(page, (v) => v.model.history.undo.map((e: any) => e.label)) as Promise<string[]>;

type Spec = { id: string; x: number; y: number; w?: number; h?: number; parent?: string };
/** A workspace with a view "Main" holding these boxes (named like their ids), in the order given. */
async function boxes(page: Page, ws: string, specs: Spec[]) {
  await page.goto("/");
  await newWorkspace(page, ws);
  await newView(page, "Generic", "Main");
  await run(
    page,
    (v, specs) => {
      const view = v.app.getState().activeView;
      v.model.dispatch(
        specs.flatMap((s: any) => [
          { type: "addElement", element: { id: s.id, type: "generic:Box", name: s.id, tags: [], properties: {}, links: [], ...(s.parent ? { parent: s.parent } : {}) } },
          { type: "putNode", view, node: { element: s.id, x: s.x, y: s.y, w: s.w ?? 120, h: s.h ?? 60, ...(s.parent ? { parent: s.parent } : {}) } },
        ]),
        { label: "Setup" },
      );
    },
    specs,
  );
  await expect(page.locator(".react-flow__node")).toHaveCount(specs.length);
}
const select = (page: Page, ids: string[]) => run(page, (v, ids) => v.app.setState({ selection: { elements: ids, relationships: [] } }), ids);
const nodes = (page: Page, view = "Main") => run(page, (v, name) => Object.fromEntries((Object.values(v.model.state.views) as any[]).find((x) => x.name === name).nodes.map((n: any) => [v.model.state.elements[n.element].name, n])), view) as Promise<Record<string, any>>;
const command = async (page: Page, name: string) => {
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").or(page.getByRole("dialog").getByRole("textbox")).first().fill(name);
  await page.getByRole("option", { name }).first().click();
};

/** The native side, played by the page. Folders and plugins can be changed through `window.native`. */
async function asDesktop(page: Page, setup: { files?: Record<string, Record<string, string>>; recent?: string[]; launch?: string } = {}) {
  await page.addInitScript((setup) => {
    const native: any = { folders: setup.files ?? { "/work/a": { "vastitecture.yaml": "format: 1\nname: A\n" } }, plugins: [], readDelay: 0, calls: [], wrote: [], cli: undefined };
    (window as any).native = native;
    if (setup.recent) localStorage.setItem("vastitecture/recent", JSON.stringify(setup.recent));
    const commands: Record<string, (a: any) => unknown> = {
      launch_path: () => setup.launch ?? "/work/a",
      ws_read_all: async ({ root }) => {
        await new Promise((r) => setTimeout(r, native.readDelay));
        if (!native.folders[root]) throw `Folder not found: ${root}`;
        return { ...native.folders[root] };
      },
      ws_apply_changes: ({ root, writes, removes }) => {
        native.wrote.push(root);
        Object.assign(native.folders[root], writes);
        for (const p of removes) delete native.folders[root][p];
        return [...Object.keys(writes), ...removes];
      },
      plugins_list: () => native.plugins.map((p: any) => ({ dir: p.dir, manifest: p.manifest, source: "workspace" })),
      plugin_read: ({ dir }) => {
        const p = native.plugins.find((x: any) => x.dir === dir);
        if (!p) throw "gone";
        return p.code;
      },
      cloud_cli: () => native.cli,
    };
    let callback = 0;
    (window as any).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      transformCallback: () => ++callback,
      unregisterCallback: () => {},
      invoke: async (cmd: string, args: any) => (native.calls.push(cmd), (await commands[cmd]?.(args)) ?? null),
    };
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  }, setup);
}

test("a folder removed from the recent list stays removed", async ({ page }) => {
  await asDesktop(page, { recent: ["folder:/work/old", "folder:/work/gone"] });
  await page.goto("/");
  const recent = () => page.evaluate(() => JSON.parse(localStorage.getItem("vastitecture/recent")!));
  await page.getByRole("button", { name: /^Workspace:/ }).click();
  const dialog = page.getByRole("dialog", { name: "Workspace" });
  await dialog.locator("div:has(> [title='/work/old'])").getByRole("button", { name: "Remove from recent" }).click();
  expect(await recent()).toEqual(["folder:/work/a", "folder:/work/gone"]);
  // The same from the error that a missing folder gives.
  await dialog.getByTitle("/work/gone").click();
  await dialog.getByTestId("workspace-error").getByRole("button", { name: "Remove from recent" }).click();
  expect(await recent()).toEqual(["folder:/work/a"]);
});

/** A plugin's text format, offered in the code pane: it lists the names of the elements. */
const addLanguage = (page: Page) =>
  run(page, (v) => {
    v.registry.registerImporter({ id: "mine", label: "Mine", extensions: ["mine"], import: () => ({ elements: [], relationships: [], views: [] }) });
    v.registry.registerExporter({ id: "mine", label: "My language", extension: "mine", scope: "view", roundTripWith: "mine", export: (ws: any) => Object.values(ws.elements).map((e: any) => `mine ${e.name}`).join("\n") });
  });

test("an edit as code is applied when the editor loses focus, closes or changes language", async ({ page }) => {
  await boxes(page, "rd-code", [{ id: "Alpha", x: 0, y: 0 }]);
  await addLanguage(page);
  const names = async () => Object.values((await state(page)).elements).map((e: any) => e.name);
  const edit = (from: string, to: string) => run(page, (v, [from, to]) => v.code.set(v.code.get().replace(`name: ${from}`, `name: ${to}`)), [from, to]);
  const open = async () => {
    await page.getByRole("button", { name: "Code", exact: true }).click();
    await expect.poll(() => run(page, (v) => v.code?.get() ?? "")).toContain("name: ");
  };
  await open();
  await edit("Alpha", "Beta");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect.poll(names).toEqual(["Beta"]);
  expect(await run(page, (v) => v.code.get())).toContain("name: Beta");

  await edit("Beta", "Gamma");
  await page.getByTestId("code-pane").getByRole("button", { name: "Close" }).click();
  await expect.poll(names).toEqual(["Gamma"]);

  await open();
  await edit("Gamma", "Delta");
  const language = page.getByTestId("code-pane").getByLabel("Language");
  await language.selectOption({ label: "My language" });
  await expect.poll(names).toEqual(["Delta"]);
  await expect.poll(() => run(page, (v) => v.code.get())).toBe("mine Delta");
  await expect(page.getByTestId("code-error")).toHaveCount(0);

  // Text that cannot be read goes when the editor is left, and the user is told.
  await language.selectOption({ label: "YAML" });
  await expect.poll(() => run(page, (v) => v.code.get())).toContain("name: Delta");
  await run(page, (v) => v.code.set(v.code.get() + "\n  : [broken"));
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(page.locator(".toast")).toContainText("The last code edit was not applied");
  await expect.poll(() => run(page, (v) => v.code.get())).not.toContain("[broken");
});

test("a language added by a plugin appears in the open code pane", async ({ page }) => {
  await boxes(page, "rd-code-lang", [{ id: "Alpha", x: 0, y: 0 }]);
  await page.getByRole("button", { name: "Code", exact: true }).click();
  const options = page.getByTestId("code-pane").getByLabel("Language").locator("option");
  await expect(options.first()).toHaveText("YAML");
  await addLanguage(page);
  await expect(options.filter({ hasText: "My language" })).toHaveCount(1);
});

test("comments stay with the element they were started on, and none is left hidden", async ({ page }) => {
  await boxes(page, "rd-comments", [{ id: "Alpha", x: 0, y: 0 }, { id: "Beta", x: 300, y: 0 }]);
  const box = page.getByTestId("comments");
  const all = async () => Object.values((await state(page)).comments ?? {}) as any[];
  const post = async (text: string) => (await box.getByLabel("New comment").fill(text), await box.getByRole("button", { name: "Comment", exact: true }).click());
  await select(page, ["Alpha"]);
  await post("first");
  await box.getByRole("button", { name: "Reply" }).click();
  await box.getByLabel("New comment").fill("half written");
  await select(page, ["Beta"]);
  await expect(box.getByLabel("New comment")).toHaveValue("");
  await expect(box).not.toContainText("Replying");
  await post("second");
  await expect(box).toContainText("second");
  expect((await all()).find((c) => c.text === "second").replyTo).toBeUndefined();

  // Deleting a comment takes its replies with it; a reply left over by an earlier version can be seen.
  await select(page, ["Alpha"]);
  await box.getByRole("button", { name: "Reply" }).click();
  await post("reply");
  await box.getByRole("button", { name: "Delete" }).click();
  await expect.poll(async () => (await all()).map((c) => c.text)).toEqual(["second"]);
  await run(page, (v) => v.model.dispatch({ type: "putComment", comment: { id: "zz", target: { kind: "element", id: "Alpha" }, author: "", date: "2026-01-01", text: "left over", replyTo: "nowhere" } }));
  await expect(box).toContainText("left over");
});

const manifest = (id: string, extra = {}) => JSON.stringify({ id, name: id, version: "1.0.0", apiVersion: "1.0.0", capabilities: ["validator"], ...extra });
const code = (id: string) => `export default { activate(ctx) { ctx.validators.register({ id: "${id}", run: () => [] }); } };`;
const validators = (page: Page) => run(page, (v) => [...v.registry.validators.keys()].filter((k: any) => k.startsWith("rd-"))) as Promise<string[]>;

test("a refused plugin is not remembered as installed", async ({ page }) => {
  await page.goto("/");
  const installed = () => page.evaluate(() => (JSON.parse(localStorage.getItem("vastitecture/plugins/installed") ?? "[]") as any[]).map((p) => p.code));
  const install = async (text: string, answer: string) => {
    const done = run(page, (v, [m, c]) => v.installPlugin(m, c).then(() => "ok", () => "refused"), [manifest("rd.p"), text]);
    await page.getByRole("button", { name: answer, exact: true }).click();
    return done;
  };
  expect(await install(code("rd-1"), "Don’t allow")).toBe("refused");
  expect(await installed()).toEqual([]);
  await install(code("rd-1"), "Allow");
  // Refusing a new version keeps the old one.
  await install(code("rd-2"), "Don’t allow");
  expect(await installed()).toEqual([code("rd-1")]);
  expect(await run(page, (v, m) => v.installPlugin(m, "x").then(() => "ok", () => "refused"), manifest("vastitecture.c4"))).toBe("refused");
  expect(await installed()).toHaveLength(1);
});

test("two versions of a plugin waiting for approval are two questions", async ({ page }) => {
  await page.goto("/");
  const both = run(page, (v, [m, a, b]) => Promise.all([a, b].map((c: string) => v.installPlugin(m, c).then(() => "ok", () => "refused"))), [manifest("rd.p"), code("rd-1"), code("rd-2")]);
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.getByRole("button", { name: "Don’t allow" }).click();
  expect(await both).toEqual(["ok", "refused"]);
  expect(await validators(page)).toEqual(["rd-1"]);
});

test("desktop: Reload reads the plugin from disk", async ({ page }) => {
  await asDesktop(page);
  await page.addInitScript(([m, c]) => ((window as any).native.plugins = [{ dir: "/work/a/.vastitecture/plugins/p", manifest: m, code: c }]), [manifest("rd.p"), code("rd-1")]);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect.poll(() => validators(page)).toEqual(["rd-1"]);
  await go(page, "Plugins");
  const setCode = (c: string) => page.evaluate((c) => ((window as any).native.plugins[0].code = c), c);
  const reload = page.locator('tr[data-plugin="rd.p"]').getByRole("button", { name: "Reload" });
  await setCode(code("rd-2"));
  await reload.click();
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect.poll(() => validators(page)).toEqual(["rd-2"]);

  await page.evaluate(() => ((window as any).native.plugins = []));
  await reload.click();
  await expect(page.locator(".toast")).toContainText("no longer installed");
  expect(errors).toEqual([]);
});

test("desktop: developer mode asks once about a plugin and looks one at a time", async ({ page }) => {
  test.slow();
  await asDesktop(page);
  await page.addInitScript(() => localStorage.setItem("vastitecture/dev", "1"));
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Workspace:/ })).toBeVisible();
  await page.evaluate(([m, c]) => ((window as any).native.plugins = [{ dir: "/work/a/.vastitecture/plugins/p", manifest: m, code: c }]), [manifest("rd.p"), code("rd-1")]);
  await expect(page.getByTestId("plugin-approval")).toBeVisible();
  const lists = () => page.evaluate(() => (window as any).native.calls.filter((c: string) => c === "plugins_list").length);
  const before = await lists();
  await page.waitForTimeout(4500);
  expect(await lists()).toBe(before);
  await page.getByRole("button", { name: "Don’t allow" }).click();
  await page.waitForTimeout(4500);
  await expect(page.getByTestId("plugin-approval")).toHaveCount(0);
  expect(await lists()).toBeGreaterThan(before);
});

test("desktop: edits made while another folder is being read are saved", async ({ page }) => {
  await asDesktop(page, { files: { "/work/a": { "vastitecture.yaml": "format: 1\nname: A\n" }, "/work/b": { "vastitecture.yaml": "format: 1\nname: B\n" } } });
  await page.goto("/");
  await newView(page, "Generic", "Main");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  await page.evaluate(() => {
    (window as any).native.readDelay = 400;
    (window as any).opening = (window as any).__vastitecture.openFolder("/work/b");
  });
  await page.waitForTimeout(200);
  await palette(page).click();
  await page.evaluate(() => (window as any).opening);
  expect((await state(page)).name).toBe("B");
  const saved = await page.evaluate(() => (window as any).native.folders);
  expect(Object.keys(saved["/work/a"]).filter((p) => p.startsWith("model/elements/"))).toHaveLength(1);
  expect(Object.keys(saved["/work/b"])).toEqual(["vastitecture.yaml"]);
});

test("of two layouts started for a view the later one stays, and one whose step was undone is dropped", async ({ page }) => {
  await boxes(page, "rd-layout", [{ id: "Alpha", x: 0, y: 0 }, { id: "Beta", x: 5, y: 5 }]);
  await run(page, (v) => {
    // Two layouts that finish in the opposite order.
    const put = (id: string, x: number, ms: number) => v.registry.registerLayout({ id, label: id, layout: async (g: any) => (await new Promise((r) => setTimeout(r, ms)), Object.fromEntries(g.nodes.map((n: any) => [n.id, { x, y: 0 }]))) });
    put("rd-slow", 1111, 600);
    put("rd-fast", 2222, 50);
  });
  await command(page, "Auto-layout: rd-slow");
  await command(page, "Auto-layout: rd-fast");
  await expect.poll(async () => (await nodes(page)).Alpha.x).toBe(2222);
  await page.waitForTimeout(800);
  expect((await nodes(page)).Alpha.x).toBe(2222);
});

test("copies land where they were seen, keep their contents and never name a missing container", async ({ page }) => {
  await boxes(page, "rd-paste", [{ id: "Outer", x: 400, y: 300, w: 400, h: 300 }, { id: "Inner", x: 40, y: 50, w: 200, h: 90, parent: "Outer" }]);
  await run(page, (v) => v.model.dispatch({ type: "addView", view: { ...(Object.values(v.model.state.views)[0] as any), id: "v2", name: "Second", nodes: [], edges: [], annotations: [] } }));
  const copyTo = async (ids: string[], view: string) => {
    await openView(page, "Main");
    await select(page, ids);
    await page.getByTestId("canvas").focus();
    await page.keyboard.press("Control+c");
    await openView(page, view);
    await page.getByTestId("canvas").focus();
    await page.keyboard.press("Control+v");
  };
  await copyTo(["Inner"], "Second");
  await expect.poll(async () => (await nodes(page, "Second")).Inner).toMatchObject({ x: 440, y: 350, w: 200, h: 90 });
  await run(page, (v) => v.model.undo());
  await copyTo(["Outer", "Inner"], "Second");
  await expect.poll(async () => (await nodes(page, "Second")).Outer).toMatchObject({ x: 400, y: 300, w: 400, h: 300 });
  expect((await nodes(page, "Second")).Inner).toMatchObject({ x: 40, y: 50, parent: "Outer" });

  await openView(page, "Main");
  await select(page, ["Inner"]);
  await page.getByTestId("canvas").focus();
  await page.keyboard.press("Control+c");
  await newWorkspace(page, "rd-paste-other");
  await newView(page, "Generic", "Other");
  await page.getByTestId("canvas").focus();
  await page.keyboard.press("Control+v");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  expect((Object.values((await state(page)).elements)[0] as any).parent).toBeUndefined();
});

test("copy, cut and duplicate from the keyboard include selected notes", async ({ page }) => {
  await boxes(page, "rd-notes", []);
  await command(page, "Add note");
  const notes = page.locator('.react-flow__node[data-id^="ann:"]');
  await expect(notes).toHaveCount(1);
  await notes.first().click();
  await page.keyboard.press("Control+d");
  await expect(notes).toHaveCount(2);
  await run(page, (v) => v.model.undo());
  await notes.first().click();
  await page.keyboard.press("Control+x");
  await expect(notes).toHaveCount(0);
  await page.keyboard.press("Control+v");
  await expect(notes).toHaveCount(1);
});

test("aligning and nudging count from the canvas, not from the container", async ({ page }) => {
  await boxes(page, "rd-align", [{ id: "Outer", x: 400, y: 300, w: 400, h: 300 }, { id: "Inner", x: 40, y: 50, parent: "Outer" }, { id: "Free", x: 100, y: 20 }]);
  await select(page, ["Inner", "Free"]);
  await command(page, "Align left");
  await expect.poll(async () => (await nodes(page)).Inner.x).toBe(-300); // 100 on the canvas
  expect((await nodes(page)).Free.x).toBe(100);
  await run(page, (v) => v.model.undo());
  await select(page, ["Outer", "Inner", "Free"]);
  await command(page, "Align left");
  await expect.poll(async () => (await nodes(page)).Outer.x).toBe(100);
  expect((await nodes(page)).Inner.x).toBe(0);
  await run(page, (v) => v.model.undo());

  await select(page, ["Outer", "Inner"]);
  await page.getByTestId("canvas").focus();
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => (await nodes(page)).Outer.x).toBe(410);
  expect((await nodes(page)).Inner.x).toBe(40);
});

test("shortcuts do nothing behind a dialog", async ({ page }) => {
  await boxes(page, "rd-dialog", [{ id: "Alpha", x: 0, y: 0 }]);
  await select(page, ["Alpha"]);
  await page.getByRole("button", { name: /^Workspace:/ }).click();
  const dialog = page.getByRole("dialog", { name: "Workspace" });
  await dialog.getByRole("button", { name: "Close" }).focus();
  const sidebar = (await appState(page)).sidebarOpen;
  for (const k of ["Control+z", "Control+d", "Control+x", "Control+\\", "Control+k", "Control+p", "Control+e", "?"]) await page.keyboard.press(k);
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  const s = await appState(page);
  expect([s.sidebarOpen, s.commandOpen, !!s.searchOpen, s.codeOpen, s.shortcutsOpen]).toEqual([sidebar, false, false, false, false]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // A dialog's own shortcut still closes it.
  await page.keyboard.press("Control+k");
  expect((await appState(page)).commandOpen).toBe(true);
  await page.keyboard.press("Control+k");
  expect((await appState(page)).commandOpen).toBe(false);
});

test("nothing is changed while presenting", async ({ page }) => {
  await boxes(page, "rd-present", [{ id: "Alpha", x: 0, y: 0 }, { id: "Beta", x: 300, y: 0 }]);
  await select(page, ["Alpha"]);
  await page.getByRole("button", { name: "Present", exact: true }).click();
  const before = await state(page);
  await page.getByTestId("canvas").focus();
  for (const k of ["Shift+ArrowRight", "Tab", "F2", "x", "Control+d", "Control+z", "Delete"]) {
    await page.getByTestId("canvas").focus();
    await page.keyboard.press(k);
  }
  const at = (await node(page, "Beta").boundingBox())!;
  await page.mouse.move(at.x + 20, at.y + 20);
  await page.mouse.down();
  await page.mouse.move(at.x + 120, at.y + 90, { steps: 5 });
  await page.mouse.up();
  await node(page, "Beta").dblclick();
  await node(page, "Beta").click({ button: "right" });
  await expect(page.getByTestId("context-menu")).toHaveCount(0);
  expect(await state(page)).toEqual(before);
  expect((await appState(page)).renaming).toBeUndefined();
  // Moving around still works, and Escape ends it.
  await select(page, ["Alpha"]);
  await page.getByTestId("canvas").focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await appState(page)).selection.elements).toEqual(["Beta"]);
  await page.keyboard.press("Escape");
  expect((await appState(page)).presenting).toBe(false);
});

test("choosing another theme removes a plugin theme's colours", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Workspace:/ })).toBeVisible();
  await run(page, (v) => v.registry.registerTheme({ id: "rd", label: "Loud", dark: false, vars: { "--bg": "#ff0000" } }));
  await command(page, "Theme: Loud");
  const bg = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--bg"));
  expect(await bg()).toBe("#ff0000");
  await page.getByRole("button", { name: "Toggle theme" }).click();
  expect(await bg()).toBe("");
});

test("a lifecycle date that is not a date leaves the roadmap working", async ({ page }) => {
  await boxes(page, "rd-roadmap", [{ id: "Alpha", x: 0, y: 0 }]);
  await run(page, (v) => v.model.dispatch({ type: "updateElement", id: "Alpha", patch: { lifecycle: { dates: { active: "2025-01-01", phaseOut: "next year" } } } }));
  await go(page, "Lifecycle roadmap");
  await expect(page.getByTestId("roadmap-page").locator("[data-phase]")).toHaveCount(1);
});

test("panel commands open the panel from any page", async ({ page }) => {
  await boxes(page, "rd-panels", [{ id: "Alpha", x: 0, y: 0 }]);
  await go(page, "Settings");
  await page.getByRole("button", { name: "Assistant chat" }).click();
  await expect(page.getByTestId("chat")).toBeVisible();
  // The history is switched on but behind the chat: the command shows it.
  await run(page, (v) => v.app.setState({ historyOpen: true }));
  await command(page, "Toggle edit history");
  await expect(page.getByTestId("chat")).toHaveCount(0);
  expect((await appState(page)).historyOpen).toBe(true);
  await go(page, "Settings");
  await page.keyboard.press("Control+e");
  await expect(page.getByTestId("code-pane")).toBeVisible();
  await go(page, "Settings");
  await page.keyboard.press("Control+j");
  expect(await appState(page)).toMatchObject({ page: "diagram", problemsOpen: true });
  await page.getByTestId("canvas").focus();
  await page.keyboard.press("Control+j");
  expect((await appState(page)).problemsOpen).toBe(false);
});

test("desktop: choosing another connector from the keyboard starts empty", async ({ page }) => {
  await asDesktop(page);
  await page.goto("/");
  await go(page, "Discover");
  const list = page.getByRole("navigation", { name: "Connectors" });
  const git = list.getByRole("button", { name: /GitHub/ });
  await git.click();
  const secret = page.locator('input[type="password"]').first();
  await secret.fill("token-1");
  await list.getByRole("button", { name: /ServiceNow/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: /ServiceNow/ }).first()).toBeVisible();
  for (const field of await page.getByTestId("discover-page").locator("input.input").all()) await expect(field).toHaveValue("");
  await git.click();
  await expect(secret).toHaveValue("");
});

test("clicking a bend point does not add an undo step, dragging does", async ({ page }) => {
  await boxes(page, "rd-bend", [{ id: "Alpha", x: 0, y: 0 }, { id: "Beta", x: 400, y: 200 }]);
  await run(page, (v) => {
    const view = v.app.getState().activeView;
    v.model.dispatch(
      [
        { type: "addRelationship", relationship: { id: "R", type: "generic:Arrow", source: "Alpha", target: "Beta", tags: [], properties: {}, links: [] } },
        { type: "putEdge", view, edge: { relationship: "R", waypoints: [{ x: 250, y: 20 }] } },
      ],
      { label: "Bend" },
    );
  });
  const choose = () => run(page, (v) => v.app.setState({ selection: { elements: [], relationships: ["R"] } }));
  await choose();
  const point = page.getByTestId("edge-waypoint");
  // A new view is moved into place a moment after it opens, and its position is stored when that is done.
  await expect.poll(async () => { const s = await appState(page); return s.viewports[s.activeView]; }).toBeTruthy();
  const at = (await point.boundingBox())!;
  const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
  const grab = async () => {
    await page.mouse.move(x, y);
    expect(await page.evaluate(([x, y]) => (document.elementFromPoint(x, y) as HTMLElement | null)?.dataset.testid, [x, y])).toBe("edge-waypoint");
    await page.mouse.down();
  };
  const steps = await undoLabels(page);
  await grab();
  await page.mouse.move(x + 1, y);
  await page.mouse.up();
  expect(await undoLabels(page)).toEqual(steps);
  // Taken over by the system halfway: nothing moves, then or later.
  await grab();
  await page.mouse.move(x + 40, y, { steps: 3 });
  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 })));
  await page.mouse.up();
  expect(await undoLabels(page)).toEqual(steps);
  await choose();
  await expect(point).toBeVisible();
  await grab();
  await page.mouse.move(x + 40, y, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => undoLabels(page)).toEqual(["Move bend point", ...steps]);
});

test("panels are resized with the main button only", async ({ page }) => {
  await boxes(page, "rd-resize", []);
  const handle = page.getByRole("separator", { name: "Resize sidebar" });
  const width = async () => Number(await handle.getAttribute("aria-valuenow"));
  const at = (await handle.boundingBox())!;
  const before = await width();
  await page.mouse.move(at.x + at.width / 2, at.y + 200);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(at.x + 60, at.y + 200, { steps: 3 });
  await page.mouse.up({ button: "right" });
  expect(await width()).toBe(before);
  await page.mouse.move(at.x + at.width / 2, at.y + 200);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y + 200, { steps: 3 });
  expect(await width()).toBeGreaterThan(before);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 })));
  const stopped = await width();
  await page.mouse.move(at.x + 120, at.y + 200);
  await page.mouse.up();
  expect(await width()).toBe(stopped);
});

test("a folder that cannot be read for comparison says why", async ({ page }) => {
  await page.addInitScript(() => ((window as any).showDirectoryPicker = async () => ({ kind: "directory", name: "x", entries() { throw new Error("The folder is locked"); }, values() { throw new Error("The folder is locked"); } })));
  await boxes(page, "rd-insights", []);
  await go(page, "Insights");
  await page.getByRole("button", { name: "Compare with a folder…" }).click();
  await expect(page.getByRole("alert")).toContainText("The folder is locked");
});

test("cancelling the connection test is not shown as a failure", async ({ page }) => {
  await page.route("http://localhost:9914/**", () => new Promise(() => {}));
  await page.goto("/");
  await go(page, "Settings");
  await page.getByLabel("Enable the assistant").check();
  await page.getByLabel("OpenAI-compatible base URL").fill("http://localhost:9914/v1");
  await page.getByRole("button", { name: /Test connection/ }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("button", { name: /Test connection/ })).toBeEnabled();
  await expect(page.getByTestId("settings-page")).not.toContainText(/abort/i);
});

test("fact sheets forget deleted rows and refuse values that are not numbers", async ({ page }) => {
  await boxes(page, "rd-sheets", [{ id: "Alpha", x: 0, y: 0 }, { id: "Beta", x: 300, y: 0 }]);
  await go(page, "Fact sheets");
  await page.getByLabel("Select Alpha").check();
  await page.getByLabel("Select Beta").check();
  const bulk = page.getByRole("group", { name: "Bulk edit" });
  await expect(bulk).toContainText("2 selected");
  await run(page, (v) => v.model.dispatch({ type: "removeElement", id: "Beta" }));
  await expect(bulk).toContainText("1 selected");
  await bulk.getByLabel("Bulk field").selectOption("annualCost");
  await bulk.getByLabel("Bulk value").fill("about 10");
  await bulk.getByRole("button", { name: "Apply to selected" }).click();
  await expect(page.locator(".toast")).toContainText("must be a number");
  expect((await state(page)).elements.Alpha.properties.annualCost).toBeUndefined();
  await bulk.getByLabel("Bulk value").fill("10");
  await bulk.getByRole("button", { name: "Apply to selected" }).click();
  expect((await state(page)).elements.Alpha.properties.annualCost).toBe(10);
});

test("Markdown documentation keeps every view when names look alike", async ({ page }) => {
  await boxes(page, "rd-docs", [{ id: "Alpha", x: 0, y: 0 }]);
  await run(page, (v) => v.model.dispatch({ type: "addView", view: { ...(Object.values(v.model.state.views)[0] as any), id: "v2", name: "Main!" } }));
  const out = await run(page, async (v) => Object.keys(await v.registry.exporters.get("markdown").export(v.model.state, {})));
  expect(out.filter((p) => p.endsWith(".svg")).sort()).toEqual(["views/main-2.svg", "views/main.svg"]);
});

test("capabilities that contain each other are shown instead of freezing the page", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "rd-cycle");
  await newView(page, "ArchiMate 4", "Main");
  await run(page, (v) => {
    const cap = (id: string) => ({ id, type: "archimate:Capability", name: id, tags: [], properties: {}, links: [] });
    v.model.dispatch(["One", "Two", "Three"].map((id) => ({ type: "addElement", element: cap(id) })));
  });
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  // Edited by hand: One in Two in One, with Three inside One.
  await page.evaluate((all) => {
    const id = (n: string) => Object.entries(all).find(([, t]) => t.includes(`name: ${n}\n`))![0];
    const put = (n: string, parent: string) => localStorage.setItem(`vastitecture/ws/rd-cycle/${id(n)}`, all[id(n)] + `parent: ${parent}\n`);
    put("One", "Two");
    put("Two", "One");
    put("Three", "One");
  }, await files(page, "rd-cycle"));
  await page.reload();
  await expect(page.getByRole("button", { name: /^Workspace:/ })).toBeVisible();
  expect((await state(page)).elements.One.parent).toBe("Two");
  await go(page, "Capability map");
  await expect(page.locator("[data-capability]")).toHaveCount(3);
});

test("a new element's name field never stays open without the focus", async ({ page }) => {
  await boxes(page, "rd-rename", [{ id: "Alpha", x: 0, y: 0 }]);
  const rename = () => run(page, (v) => v.app.setState({ renaming: "Alpha" }));
  const field = page.getByLabel("Element name");
  // Blurred at once by the page (the node was measured again): the field takes the focus back.
  await rename();
  await page.evaluate(async () => {
    while (document.activeElement?.getAttribute("aria-label") !== "Element name") await new Promise((r) => setTimeout(r, 5));
    (document.activeElement as HTMLElement).blur();
  });
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  // The user moved on to something else: the rename ends.
  await rename();
  await page.evaluate(async () => {
    while (document.activeElement?.getAttribute("aria-label") !== "Element name") await new Promise((r) => setTimeout(r, 5));
    document.querySelector<HTMLElement>(".searchbar")!.focus();
  });
  await expect(field).toHaveCount(0);
});

