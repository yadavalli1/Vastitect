#!/usr/bin/env node
// End-to-end smoke test of the packaged desktop app through tauri-driver (WebDriver).
// Usage: node scripts/desktop-smoke.mjs <path to app binary> <empty folder>
// Needs tauri-driver running on 127.0.0.1:4444 (and a display, e.g. Xvfb, on Linux).
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [app, dir] = process.argv.slice(2);
const base = "http://127.0.0.1:4444";
const call = async (method, path, body) => (await (await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) })).json()).value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exitCode = 1;
};

async function launch(...args) {
  const s = await call("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: app, args } } } });
  if (!s?.sessionId) throw new Error("Could not start the app: " + JSON.stringify(s));
  const id = s.sessionId;
  const js = (script, ...args) => call("POST", `/session/${id}/execute/sync`, { script, args });
  const jsAsync = (script, ...args) => call("POST", `/session/${id}/execute/async`, { script, args });
  for (let i = 0; i < 60; i++) {
    const phase = await js("return window.__vastitecture && window.__vastitecture.app.getState().phase");
    if (phase === "ready") break;
    if (phase === "error") throw new Error("App failed to start: " + (await js("return window.__vastitecture.app.getState().bootError")));
    await sleep(500);
  }
  return { id, js, jsAsync, quit: () => call("DELETE", `/session/${id}`) };
}

const walk = (d, p = "") => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name), p + e.name + "/") : [p + e.name]));

// 1. Create a folder workspace from the sample: files must appear on disk.
// The folder is named on the command line, which allows the app to use it: any other folder needs the
// user's answer in a native dialog.
let a = await launch(dir);
await a.js("window.__vastitecture.openFolder(arguments[0], true)", dir);
await sleep(1500);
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
