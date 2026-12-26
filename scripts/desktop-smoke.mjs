#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";

/* Usage: node scripts/desktop-smoke.mjs <app binary> <empty folder>. Set VASTITECT_EMBEDDED_WEBDRIVER=1 for the test-only gui-test build; otherwise tauri-driver must be running on port 4444. */

const [app, dir] = process.argv.slice(2);
if (!app || !dir) throw new Error("Expected an app binary and empty folder");
const embedded = process.env.VASTITECT_EMBEDDED_WEBDRIVER === "1";
const port = embedded ? await new Promise((resolve, reject) => { const server = createServer(); server.once("error", reject); server.listen(0, "127.0.0.1", () => { const port = server.address().port; server.close(() => resolve(port)); }); }) : 4444;
const base = `http://127.0.0.1:${port}`;
const call = async (method, path, body) => { const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(method === "POST" && path === "/session" ? 120000 : 30000) }); const value = (await response.json()).value; if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`); return value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => { console.error("FAIL:", msg); process.exitCode = 1; };
let child;
process.on("exit", () => child?.kill());

async function closeChild() {
  const p = child;
  if (!p || p.exitCode !== null || p.signalCode !== null) return;
  const exited = new Promise((resolve) => p.once("exit", resolve));
  p.kill();
  await Promise.race([exited, sleep(5000)]);
  if (p.exitCode === null && p.signalCode === null) throw new Error("Test app did not exit");
  child = undefined;
}

async function launch(...args) {
  if (embedded) {
    child = spawn(app, args, { env: { ...process.env, TAURI_WEBDRIVER_PORT: String(port) }, stdio: "inherit" });
    child.unref();
    let spawnError;
    child.once("error", (error) => { spawnError = error; });
    let ready = false;
    for (let i = 0; i < 120; i++) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error("Test app exited before WebDriver was ready");
      try { if ((await call("GET", "/status")).ready) { ready = true; break; } } catch {}
      await sleep(500);
    }
    if (!ready) throw new Error("Embedded WebDriver did not become ready");
  }
  const capabilities = embedded ? {} : { "tauri:options": { application: app, args } };
  const s = await call("POST", "/session", { capabilities: { alwaysMatch: capabilities } });
  if (!s?.sessionId) throw new Error("Could not start the app: " + JSON.stringify(s));
  const id = s.sessionId;
  const js = (script, ...args) => call("POST", `/session/${id}/execute/sync`, { script, args });
  const jsAsync = (script, ...args) => call("POST", `/session/${id}/execute/async`, { script, args });
  let ready = false;
  for (let i = 0; i < 60; i++) {
    const phase = await js("return window.__vastitecture && window.__vastitecture.app.getState().phase");
    if (phase === "ready") { ready = true; break; }
    if (phase === "error") throw new Error("App failed to start: " + (await js("return window.__vastitecture.app.getState().bootError")));
    await sleep(500);
  }
  if (!ready) throw new Error("App did not become ready");
  const quit = async () => { try { await call("DELETE", `/session/${id}`); } finally { if (embedded) await closeChild(); } };
  return { id, js, jsAsync, quit };
}

const walk = (d, p = "") => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name), p + e.name + "/") : [p + e.name]));

// 1. Create a folder workspace from the sample: files must appear on disk.
// The folder is named on the command line, which allows the app to use it: any other folder needs the
// user's answer in a native dialog.
let a = await launch(dir);
await a.js("window.__vastitecture.openFolder(arguments[0], true)", dir);
await sleep(1500);
/* Select a rendered diagram node through WebDriver. */
const nodeSelector = '.react-flow__node:has([aria-label$=": Customer"])';
let nodeReady = false;
for (let i = 0; i < 80 && !nodeReady; i++) { nodeReady = await a.js("return !!document.querySelector(arguments[0])", nodeSelector); if (!nodeReady) await sleep(250); }
if (!nodeReady) throw new Error("Customer node did not render");
const node = await call("POST", `/session/${a.id}/element`, { using: "css selector", value: nodeSelector });
const nodeId = node["element-6066-11e4-a52e-4f735466cecf"];
if (!nodeId) throw new Error("Customer node was not found");
await call("POST", `/session/${a.id}/element/${nodeId}/click`, {});
let selected = 0;
for (let i = 0; i < 20 && !selected; i++) { selected = await a.js("return window.__vastitecture.app.getState().selection.elements.length"); if (!selected) await sleep(250); }
if (selected !== 1) fail("diagram node click did not select an element");
else console.log("diagram node click selected an element");

/* Exercise a real toolbar click and verify its panel is rendered. */
const button = await call("POST", `/session/${a.id}/element`, { using: "css selector", value: 'button[aria-label^="Problems"]' });
const buttonId = button["element-6066-11e4-a52e-4f735466cecf"];
if (!buttonId) throw new Error("Problems button was not found");
await call("POST", `/session/${a.id}/element/${buttonId}/click`, {});
let panelVisible = false;
for (let i = 0; i < 20; i++) {
  panelVisible = await a.js('const p = document.querySelector("[data-testid=problems]"); return !!p && p.getBoundingClientRect().height > 0;');
  if (panelVisible) break;
  await sleep(250);
}
if (!panelVisible) fail("Problems panel did not open from the toolbar");
else console.log("toolbar click opened Problems panel");

const files = walk(dir);
console.log(`created ${files.length} files in ${dir}`);
if (!files.includes("vastitecture.yaml")) fail("vastitecture.yaml was not written");
if (!files.some((f) => f.startsWith("model/elements/"))) fail("no element files were written");
if (!files.some((f) => f.startsWith("views/"))) fail("no view files were written");
if (!files.some((f) => f.startsWith("adrs/"))) fail("no decision files were written");

// 2. An edit in the app autosaves to the element's file.
await a.js(`const s = window.__vastitecture; const e = Object.values(s.model.state.elements).find((x) => x.name === "Online Shop");
  s.model.dispatch({ type: "updateElement", id: e.id, patch: { name: "Web Store" } });`);
await sleep(1500);
const shopFile = join(dir, "model/elements/c4/software-system/online-shop.yaml");
if (!existsSync(shopFile) || !readFileSync(shopFile, "utf8").includes("name: Web Store")) fail("the rename was not saved to " + shopFile);
else console.log("rename saved to disk");
const refused = await a.jsAsync("const cb = arguments[1]; window.__TAURI_INTERNALS__.invoke('ws_write', { root: arguments[0], path: 'vastitecture.yaml', content: 'x' }).then(() => cb(''), (e) => cb(String(e)))", dirname(dir));
if (!/has not been opened/.test(refused)) fail(`a write to a folder the user has not opened was not refused: ${refused}`);
else console.log("write to an unopened folder refused");
const label = await a.js("return window.__vastitecture.app.getState().fsLabel");
if (label !== dir) fail(`the app reports its workspace as ${label}, expected ${dir}`);

// 2b. An external edit on disk reloads into the running app via ws_watch.
if (existsSync(shopFile)) {
  const prev = readFileSync(shopFile, "utf8");
  let next = prev.replace("name: Web Store", "name: External Store");
  if (/^description:/m.test(next)) next = next.replace(/^description:.*$/m, "description: SmokeFtsToken42");
  else next = next.trimEnd() + "\ndescription: SmokeFtsToken42\n";
  writeFileSync(shopFile, next, "utf8");
  let reloaded = false;
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    reloaded = await a.js("return Object.values(window.__vastitecture.model.state.elements).some((e) => e.name === 'External Store')");
    if (reloaded) break;
  }
  if (!reloaded) fail("external edit on disk did not reload into the running app");
  else console.log("external edit reloaded into app");

  // 2c. SQLite FTS5 incremental search returns hits for the externally edited token.
  let ftsHits = [];
  for (let i = 0; i < 12; i++) {
    ftsHits = await a.jsAsync("const cb = arguments[1]; window.__vastitecture.fullTextSearch(arguments[0]).then(cb, () => cb([]))", "SmokeFtsToken42");
    if (Array.isArray(ftsHits) && ftsHits.some((h) => h.kind === "element")) break;
    await sleep(250);
  }
  if (!Array.isArray(ftsHits) || !ftsHits.some((h) => h.kind === "element")) fail("FTS5 search did not find externally edited element SmokeFtsToken42");
  else console.log("FTS5 search found externally edited element");
}
await a.quit();

// 3. Restarting the app reopens the same folder with persisted changes.
a = await launch();
const reopened = await a.js("return [window.__vastitecture.app.getState().fsLabel, Object.values(window.__vastitecture.model.state.elements).some((e) => e.name === 'External Store')]");
if (reopened[0] !== dir || !reopened[1]) fail(`after a restart the app opened ${reopened[0]} (external rename present: ${reopened[1]})`);
else console.log("restart reopened the folder workspace");
await a.quit();
if (!process.exitCode) console.log("desktop smoke test passed");
