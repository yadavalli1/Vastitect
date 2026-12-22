import { expect, test, type Page } from "@playwright/test";
import { appState, files, go, newView, newWorkspace, node, openView, state } from "./helpers";

// Edits, files and plugins that must survive (or must not outlive) conflicts, reloads and workspace switches.

const BOX = "model/elements/generic/box/";
const palette = (page: Page) => page.locator('[data-palette="generic:Box"]');

/** Rename elements here and change files on disk (as another program would) before the autosave runs. */
const editBothSides = (page: Page, ws: string, ours: Record<string, string>, theirs: Record<string, string>) =>
  page.evaluate(
    ([ws, ours, theirs]) => {
      const { model } = (window as any).__vastitecture;
      for (const [from, name] of Object.entries(ours)) {
        const e: any = Object.values(model.state.elements).find((x: any) => x.name === from);
        model.dispatch({ type: "updateElement", id: e.id, patch: { name } });
      }
      let key = "";
      for (const [path, text] of Object.entries(theirs)) {
        key = `vastitecture/ws/${ws}/${path}`;
        localStorage.setItem(key, text.startsWith("name: ") ? localStorage.getItem(key)!.replace(/^name: .*$/m, text) : text);
      }
      window.dispatchEvent(new StorageEvent("storage", { key }));
    },
    [ws, ours, theirs] as const,
  );

async function twoBoxes(page: Page, ws: string) {
  await page.goto("/");
  await newWorkspace(page, ws);
  await newView(page, "Generic", "Main");
  await palette(page).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  await page.evaluate(() => {
    const { model } = (window as any).__vastitecture;
    const [e] = Object.values(model.state.elements) as any[];
    model.dispatch([{ type: "updateElement", id: e.id, patch: { name: "One" } }, { type: "addElement", element: { ...e, id: "two", name: "Two" } }]);
  });
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
}

test("files in conflict stay as they are on disk until each is resolved", async ({ page }) => {
  const ws = "dl-conflicts";
  await twoBoxes(page, ws);
  const paths = Object.keys(await files(page, ws)).filter((p) => p.startsWith(BOX)).sort();
  const pathOf = async (name: string) => Object.entries(await files(page, ws)).find(([p, text]) => p.startsWith(BOX) && text.includes(`name: ${name}\n`))![0];
  const one = await pathOf("One"), two = await pathOf("Two");
  expect(paths).toHaveLength(2);
  await editBothSides(page, ws, { One: "One ours", Two: "Two ours" }, { [one]: "name: One theirs", [two]: "name: Two theirs" });
  const dialog = page.getByRole("dialog", { name: /Conflicting edit/ });
  await expect(dialog).toContainText("2 conflict(s) left");

  // Deferred, then something else is edited and saved: neither file is touched.
  await dialog.getByRole("button", { name: "Defer" }).click();
  await palette(page).click();
  await expect.poll(async () => Object.keys(await files(page, ws)).filter((p) => p.startsWith(BOX)).length).toBe(3);
  expect((await files(page, ws))[one]).toContain("name: One theirs");
  expect((await files(page, ws))[two]).toContain("name: Two theirs");

  // The workspace cannot be switched away from while a choice is open.
  await page.getByRole("button", { name: /^Workspace:/ }).click();
  await page.getByRole("dialog", { name: "Workspace" }).getByLabel("Name").fill("dl-elsewhere");
  await page.getByRole("button", { name: "Create in browser storage" }).click();
  await expect(page.getByTestId("workspace-error")).toContainText("Resolve the conflicts");
  await page.keyboard.press("Escape");

  // Keeping mine for one leaves the other alone; then theirs for the other.
  await page.getByTestId("deferred-conflict-banner").getByRole("button", { name: "Resolve conflicts" }).click();
  const first = (await appState(page)).conflicts[0].path;
  await dialog.getByRole("button", { name: "Keep mine" }).click();
  await expect(dialog).toContainText("1 conflict(s) left");
  await expect.poll(async () => (await files(page, ws))[first]).toContain("ours");
  const second = first === one ? two : one;
  expect((await files(page, ws))[second]).toContain("theirs");
  await dialog.getByRole("button", { name: "Take theirs" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  expect((await files(page, ws))[second]).toContain("theirs");
  expect(Object.values((await state(page)).elements).filter((e: any) => /theirs/.test(e.name))).toHaveLength(1);
});

test("taking a version that cannot be read keeps the file and reports it", async ({ page }) => {
  const ws = "dl-unreadable";
  await twoBoxes(page, ws);
  const one = Object.entries(await files(page, ws)).find(([, text]) => text.includes("name: One\n"))![0];
  const broken = "<<<<<<< HEAD\nname: One\n=======\nname: Uno\n>>>>>>> theirs\n";
  await editBothSides(page, ws, { One: "One ours" }, { [one]: broken });
  await page.getByRole("dialog", { name: /Conflicting edit/ }).getByRole("button", { name: "Take theirs" }).click();
  await expect.poll(async () => (await appState(page)).loadIssues.map((i: any) => i.path)).toEqual([one]);
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  expect((await files(page, ws))[one]).toBe(broken);
});

test("keys pressed while a canvas menu is open do nothing behind it", async ({ page }) => {
  await twoBoxes(page, "dl-menu");
  await node(page, "One").click();
  await node(page, "One").click({ button: "right" });
  await expect(page.getByTestId("context-menu")).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  for (const key of ["ArrowDown", "Tab", "Delete", "x"]) {
    await page.keyboard.press(key);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  }
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  expect((await appState(page)).selection.elements).toHaveLength(1);
  expect(Object.keys((await state(page)).elements)).toHaveLength(2);
  await expect(page.getByTestId("context-menu")).toBeVisible();
});

test("an answer from the assistant does not reach another workspace or a cleared chat", async ({ page }) => {
  let answer = () => {};
  await page.route("http://localhost:9913/v1/chat/completions", async (route) => {
    await new Promise<void>((r) => (answer = r));
    const content = JSON.stringify({ answer: "Added it.", changes: { elements: [{ name: "Leaked", type: "c4:SoftwareSystem" }] } });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ choices: [{ message: { content } }] }) }).catch(() => {});
  });
  await page.goto("/");
  await newWorkspace(page, "dl-chat-a", "sample");
  await go(page, "Settings");
  await page.getByLabel("Enable the assistant").check();
  await page.getByLabel("OpenAI-compatible base URL").fill("http://localhost:9913/v1");
  await go(page, "Diagrams");
  await openView(page, "Online Shop – containers");
  await page.getByRole("button", { name: "Assistant chat" }).click();
  const chat = page.getByTestId("chat");
  const ask = async () => {
    const asked = page.waitForRequest("**/v1/chat/completions");
    await chat.getByLabel("Message").fill("Add a system");
    await chat.getByRole("button", { name: "Send" }).click();
    await asked;
    await expect(chat).toContainText("Thinking…");
  };

  await ask();
  await chat.getByRole("button", { name: "Clear" }).click();
  answer();
  await expect(chat).not.toContainText("Thinking…");
  await page.waitForTimeout(300);
  await expect(chat.getByTestId("chat-user")).toHaveCount(0);
  await expect(chat.getByTestId("chat-assistant")).toHaveCount(0);

  await ask();
  await newWorkspace(page, "dl-chat-b");
  answer();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("review")).toHaveCount(0);
  expect((await appState(page)).review).toBeUndefined();
});

test("open items of one workspace are not carried into the next", async ({ page }) => {
  await page.goto("/");
  await newWorkspace(page, "dl-items-a", "sample");
  await page.evaluate(() => (window as any).__vastitecture.app.setState({ renaming: "x", openAdr: "0001" }));
  await newWorkspace(page, "dl-items-b");
  const s = await appState(page);
  expect([s.renaming, s.openAdr]).toEqual([undefined, undefined]);
});

test("closing the tab with edits not yet written to a folder asks first", async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).showDirectoryPicker = () => navigator.storage.getDirectory();
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^Workspace:/ }).click();
  const dialog = page.getByRole("dialog", { name: "Workspace" });
  await dialog.getByLabel("Name").fill("Folder");
  await dialog.getByRole("button", { name: /Create in (a )?folder/ }).click();
  await expect(dialog).toBeHidden();
  await newView(page, "Generic", "Main");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  const asked: string[] = [];
  page.on("dialog", (d) => (asked.push(d.type()), void d.dismiss()));
  await palette(page).click();
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked).toEqual(["beforeunload"]);
  // Staying lets the save finish.
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => page.isClosed()).toBe(true);
  expect(asked).toHaveLength(1);
});

test("desktop: switching folders swaps workspace plugins and keeps the new folder watched", async ({ page }) => {
  // The native side, played by the page: two workspace folders, each with a plugin of its own.
  await page.addInitScript(() => {
    const manifest = (id: string) => JSON.stringify({ id, name: id, version: "1.0.0", apiVersion: "1.0.0", capabilities: ["validator"] });
    const log: string[] = [];
    (window as any).__native = { log, watching: undefined as string | undefined };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const commands: Record<string, (a: any) => unknown> = {
      launch_path: () => "/work/a",
      ws_read_all: ({ root }) => ({ "vastitecture.yaml": `format: 1\nname: ${root}\n` }),
      ws_apply_changes: () => [],
      ws_watch: async ({ root }) => ((window as any).__native.watching = root),
      // Slow, so a watch that does not wait for it would be undone.
      ws_unwatch: async () => (await wait(300), ((window as any).__native.watching = undefined)),
      plugins_list: ({ workspace }) => (workspace ? [{ dir: `${workspace}/.vastitecture/plugins/p`, manifest: manifest(`plugin${workspace.replaceAll("/", "-")}`), source: "workspace" }] : []),
      plugin_read: ({ dir }) => `export default { activate(ctx) { ctx.validators.register({ id: ${JSON.stringify(dir)}, run: () => [] }); } };`,
    };
    let callback = 0;
    (window as any).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      transformCallback: () => ++callback,
      unregisterCallback: () => {},
      invoke: async (cmd: string, args: any) => (log.push(cmd), commands[cmd]?.(args) ?? null),
    };
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  });
  const validators = () => page.evaluate(() => [...(window as any).__vastitecture.registry.validators.keys()].filter((k: string) => k.startsWith("/work/")));
  await page.goto("/");
  await expect(page.getByTestId("plugin-approval")).toContainText("plugin-work-a");
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect.poll(validators).toEqual(["/work/a/.vastitecture/plugins/p"]);

  await page.evaluate(() => (window as any).__vastitecture.openFolder("/work/b"));
  expect(await validators()).toEqual([]);
  await expect(page.getByTestId("plugin-approval")).toContainText("plugin-work-b");

  // Approving a plugin after its folder was closed does not start it.
  await page.evaluate(() => (window as any).__vastitecture.openFolder("/work/a"));
  await expect.poll(validators).toEqual(["/work/a/.vastitecture/plugins/p"]);
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.waitForTimeout(700);
  expect(await validators()).toEqual(["/work/a/.vastitecture/plugins/p"]);
  expect(await page.evaluate(() => (window as any).__native.watching)).toBe("/work/a");
});
