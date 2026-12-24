import { Registry } from "@vastitecture/core";
import { PluginHost, parseManifest, rewriteSdkImport, workerBootstrapSource, SANDBOX_CSP, SDK_SHIM_SOURCE, type HostedPlugin, type PluginManifest, type Port } from "@vastitecture/plugin-sdk";
import BuiltinWorker from "./builtin.worker?worker";
import { httpFetch, isTauri, secrets } from "./platform";
import { recordDiagnostic } from "./diagnostics";
import { callTimeoutMs } from "./pluginTimeouts";

export const registry = new Registry();
export const hostServices = { fetch: httpFetch, getSecret: secrets.get };

export interface LoadedPlugin {
  manifest: PluginManifest;
  origin: "builtin" | "user" | "workspace" | "browser";
  host: PluginHost;
  worker: Worker;
  /** The app's end of the channel to a third-party plugin. */
  port?: MessagePort;
  code?: string;
  dir?: string;
  blobUrls?: string[];
}
export const loaded = new Map<string, LoadedPlugin>();
const listeners = new Set<() => void>();
let version = 0;
export const pluginsVersion = () => version;
export const subscribePlugins = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const changed = () => {
  version++;
  for (const l of listeners) l();
};

const MAX_BUILTIN_RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
const builtinRestarts: number[] = [];

/** Built-ins run in one worker and register through the same plugin API as third-party plugins. */
export function activateBuiltins(): Promise<void> {
  const worker = new BuiltinWorker();
  let booted = false;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The built-in plugins did not start within 20 seconds (worker did not respond)")), 20000);
    worker.onerror = (e) => {
      const msg = `Built-in plugin worker failed: ${e.message || "could not load"}`;
      recordDiagnostic("error", msg);
      if (!booted) {
        clearTimeout(timer);
        reject(new Error(msg));
        return;
      }
      for (const [id, p] of loaded) {
        if (p.origin === "builtin") {
          p.host.dispose();
          loaded.delete(id);
        }
      }
      worker.terminate();
      changed();
      // Restart, but not forever: a plugin that fails on every start would otherwise loop.
      const now = Date.now();
      while (builtinRestarts.length && now - builtinRestarts[0] > RESTART_WINDOW_MS) builtinRestarts.shift();
      if (builtinRestarts.length >= MAX_BUILTIN_RESTARTS) {
        recordDiagnostic("error", `Built-in plugins stopped after ${MAX_BUILTIN_RESTARTS} restarts in ${RESTART_WINDOW_MS / 1000} s`);
        return;
      }
      builtinRestarts.push(now);
      void activateBuiltins().catch((err) => recordDiagnostic("error", `Built-in plugin recovery failed: ${String(err)}`));
    };
    worker.onmessage = (event: MessageEvent<{ t: string; manifests: PluginManifest[] }>) => {
      if (event.data.t !== "hello") return;
      const host = new PluginHost(worker as unknown as Port, registry, event.data.manifests, hostServices, { callTimeoutMs });
      host.onChange = changed;
      for (const m of event.data.manifests) loaded.set(m.id, { manifest: m, origin: "builtin", host, worker });
      Promise.all(event.data.manifests.map((m) => host.ready(m.id))).then(
        () => {
          booted = true;
          clearTimeout(timer);
          resolve();
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
      worker.postMessage({ t: "go" });
    };
  });
}

export interface PluginSource {
  manifestJson: string;
  code: string;
  origin: "user" | "workspace" | "browser";
  dir?: string;
  /** For a workspace plugin, the workspace folder it came with. */
  workspace?: string;
}

/** The open workspace folder (desktop). A plugin that came with another folder is not started. */
let openRoot: string | undefined;

/** Another workspace was opened: unload the plugins that came with the previous one and load this one's. */
export function switchWorkspacePlugins(root: string | undefined) {
  openRoot = root;
  declined.clear();
  for (const [id, p] of [...loaded]) if (p.origin === "workspace") unloadPlugin(id);
  if (isTauri) void loadInstalledPlugins(root, true).catch((e) => recordDiagnostic("warn", `Could not load plugins: ${e instanceof Error ? e.message : String(e)}`));
}

const APPROVED = "vastitecture/plugins/approved";
const INSTALLED = "vastitecture/plugins/installed";
/**
 * Approval covers one exact plugin: its id, capabilities and permissions, where it came from, and a hash
 * of its code. A plugin asking for more, a changed plugin, or a same-named plugin shipped in a workspace
 * must be approved again.
 */
export async function approvalKey(m: PluginManifest, origin: string, code: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  const hash = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  const sortKeys = (v: unknown): unknown => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sortKeys(x)])) : v);
  return `${m.id}|${[...m.capabilities].sort().join(",")}|${JSON.stringify(sortKeys(m.permissions ?? {}))}|${origin}|${hash}`;
}
const approved = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(APPROVED) ?? "[]");
  } catch {
    return [];
  }
};
const remember = (key: string) => localStorage.setItem(APPROVED, JSON.stringify([...new Set([...approved(), key])]));

/** `key` names exactly what is approved (see `approvalKey`): another version of the plugin is another question. */
export type Approver = (manifest: PluginManifest, origin: string, key: string) => Promise<boolean>;
let approver: Approver = async () => false;
export const setApprover = (a: Approver) => void (approver = a);
/** What the user said no to: not asked again until they rescan, or open a workspace. */
const declined = new Set<string>();

export function unloadPlugin(id: string) {
  const p = loaded.get(id);
  if (!p || p.origin === "builtin") return;
  p.host.dispose();
  p.worker.terminate();
  p.port?.close();
  for (const url of p.blobUrls ?? []) URL.revokeObjectURL(url);
  loaded.delete(id);
  changed();
}

let sandboxFrame: Promise<HTMLIFrameElement> | undefined;
/** An empty, hidden page whose policy allows no network at all. Workers started from it inherit that policy. */
async function sandboxWindow(): Promise<Window & { Worker: typeof Worker }> {
  sandboxFrame ??= new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "Plugin sandbox";
    frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">`;
    frame.onload = () => resolve(frame);
    frame.onerror = () => reject(new Error("The plugin sandbox could not be started"));
    document.body.append(frame);
  });
  const win = (await sandboxFrame).contentWindow;
  // Never fall back to the app's own page: its policy is meant for the app, not for plugins.
  if (!win) throw new Error("The plugin sandbox is not available");
  return win as Window & { Worker: typeof Worker };
}

/** Load one third-party plugin into its own locked-down worker, after the user has approved its permissions. */
export async function loadPlugin(src: PluginSource): Promise<HostedPlugin> {
  const manifest = parseManifest(src.manifestJson);
  if (loaded.get(manifest.id)?.origin === "builtin") throw new Error(`"${manifest.id}" is the id of a built-in plugin`);
  const key = await approvalKey(manifest, src.origin, src.code);
  if (!approved().includes(key)) {
    if (!(await approver(manifest, src.origin, key))) {
      declined.add(key);
      throw new Error(`Plugin ${manifest.id} was not approved`);
    }
    remember(key);
  }
  const sandbox = await sandboxWindow();
  // Reading the folder and the approval take time, and the workspace may have been closed meanwhile.
  if (src.origin === "workspace" && src.workspace !== openRoot) throw new Error(`The workspace that ${manifest.id} belongs to was closed`);
  unloadPlugin(manifest.id);
  const blob = (text: string) => URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
  const shimUrl = blob(SDK_SHIM_SOURCE);
  const pluginUrl = blob(rewriteSdkImport(src.code, shimUrl));
  const bootUrl = blob(workerBootstrapSource(manifest, pluginUrl));
  const blobUrls = [shimUrl, pluginUrl, bootUrl];
  let worker: Worker;
  try {
    worker = new sandbox.Worker(bootUrl, { type: "module", name: `plugin:${manifest.id}` });
  } catch (e) {
    for (const url of blobUrls) URL.revokeObjectURL(url);
    throw e;
  }
  // A channel made here, not the worker's own: what arrives on that would be made of the sandbox page's
  // kinds of object, and an exporter's Uint8Array would not be one to the app.
  const { port1, port2 } = new MessageChannel();
  const host = new PluginHost(port1 as unknown as Port, registry, [manifest], hostServices, { callTimeoutMs });
  host.onChange = changed;
  worker.onerror = (e) => {
    const error = e.message || "The plugin's code could not be loaded";
    recordDiagnostic("error", `Plugin ${manifest.id}: ${error}`);
    host.fail(manifest.id, error);
  };
  worker.postMessage(null, [port2]);
  loaded.set(manifest.id, { manifest, origin: src.origin, host, worker, port: port1, code: src.code, dir: src.dir, blobUrls });
  changed();
  try {
    await host.ready(manifest.id);
  } catch {
    /* status and error are recorded on the hosted plugin */
  }
  changed();
  return host.plugins.get(manifest.id)!;
}

const browserInstalled = (): PluginSource[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(INSTALLED) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/** Web build: remember a plugin in browser storage (the desktop app reads plugin folders instead). */
export async function installInBrowser(manifestJson: string, code: string) {
  const { id } = parseManifest(manifestJson);
  // Only a plugin that was accepted is remembered: a refused one would ask again at every start, and
  // would have replaced the version that was installed.
  const hosted = await loadPlugin({ manifestJson, code, origin: "browser" });
  // Read after the approval: another plugin may have been installed meanwhile.
  const others = browserInstalled().filter((p) => {
    try {
      return parseManifest(p.manifestJson).id !== id;
    } catch {
      return false;
    }
  });
  localStorage.setItem(INSTALLED, JSON.stringify([...others, { manifestJson, code, origin: "browser" }]));
  return hosted;
}

/** Load a plugin again from where it is installed, with any changes made there. */
export async function reloadPlugin(id: string) {
  const p = loaded.get(id);
  if (!p || p.origin === "builtin") return;
  const idOf = (s: PluginSource) => {
    try {
      return parseManifest(s.manifestJson).id;
    } catch {
      return undefined;
    }
  };
  const src = p.origin === "browser" ? browserInstalled().find((s) => idOf(s) === id) : (await tauriSources(openRoot)).find((s) => s.dir === p.dir);
  if (!src) throw new Error(`${id} is no longer installed`);
  const hosted = await loadPlugin(src);
  // Its id was changed on disk: the plugin under the old one is gone.
  if (idOf(src) !== id) unloadPlugin(id);
  return hosted;
}

export function uninstall(id: string) {
  unloadPlugin(id);
  localStorage.setItem(
    INSTALLED,
    JSON.stringify(
      browserInstalled().filter((p) => {
        try {
          return parseManifest(p.manifestJson).id !== id;
        } catch {
          return false;
        }
      }),
    ),
  );
}

async function tauriSources(workspace?: string): Promise<PluginSource[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  const folders = await invoke<{ dir: string; manifest: string; source: "user" | "workspace" }[]>("plugins_list", { workspace });
  const out: PluginSource[] = [];
  for (const f of folders) {
    try {
      const entry = (JSON.parse(f.manifest).entry as string | undefined) ?? "index.js";
      out.push({ manifestJson: f.manifest, code: await invoke<string>("plugin_read", { dir: f.dir, file: entry }), origin: f.source, dir: f.dir, workspace });
    } catch (e) {
      console.error(`Could not read plugin in ${f.dir}`, e);
    }
  }
  return out;
}

/** Find and load installed plugins: ~/.vastitecture/plugins and <workspace>/.vastitecture/plugins on desktop. */
export async function loadInstalledPlugins(workspaceRoot?: string, onlyChanged = false) {
  const sources = isTauri ? await tauriSources(workspaceRoot) : browserInstalled();
  const present = new Set<string>();
  for (const src of sources) {
    try {
      const parsed = parseManifest(src.manifestJson);
      present.add(parsed.id);
      const cur = loaded.get(parsed.id);
      if (onlyChanged && cur && cur.code === src.code && JSON.stringify(cur.manifest) === JSON.stringify(parsed)) continue;
      if (onlyChanged && declined.has(await approvalKey(parsed, src.origin, src.code))) continue;
      await loadPlugin(src);
    } catch (e) {
      console.error(e);
    }
  }
  if (isTauri && workspaceRoot === openRoot) {
    for (const [id, p] of loaded) if (p.origin !== "builtin" && p.origin !== "browser" && !present.has(id)) unloadPlugin(id);
  }
}
