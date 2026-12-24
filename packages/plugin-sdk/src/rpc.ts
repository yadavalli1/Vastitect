/**
 * Sandbox RPC. A plugin runs in a Web Worker ("guest") and talks to the app ("host") only through
 * structured-clone messages. Definitions cross the boundary as plain data; their functions stay in
 * the guest and are invoked by handle. The host checks every registration against the manifest's
 * declared capabilities and every network or secret request against its declared permissions.
 */
import type { Registry } from "@vastitecture/core";
import { PermissionError, checkApiVersion, fetchInit, hostAllowed, requestHost, type Capability, type HostServices, type PluginManifest } from "./index";

export interface Port {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

type GuestMessage =
  | { t: "register"; plugin: string; kind: string; handle: number; data: Record<string, unknown>; methods: string[] }
  | { t: "result"; id: number; ok: boolean; value?: unknown; error?: string }
  | { t: "host-call"; id: number; plugin: string; method: string; args: unknown[] }
  | { t: "ready"; plugin: string }
  | { t: "failed"; plugin: string; error: string };

type HostMessage = { t: "call"; id: number; handle: number; method: string; args: unknown[] } | { t: "host-result"; id: number; ok: boolean; value?: unknown; error?: string };

const KIND_TO_CAPABILITY: Record<string, Capability> = {
  notations: "notation",
  importers: "importer",
  exporters: "exporter",
  validators: "validator",
  connectors: "connector",
  layouts: "layout",
  themes: "theme",
  panels: "panel",
};

/**
 * Guest side. Deliberately self-contained (no imports, no outer references): the app serialises this
 * function with toString() to build the bootstrap of a third-party plugin's worker.
 */
export function guestMain(port: Port, plugins: { manifest: { id: string }; plugin: { activate(ctx: unknown): unknown } }[]): Promise<void> {
  const handles = new Map<number, Record<string, unknown>>();
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  let nextHandle = 1;
  let nextCall = 1;
  const hostCall = (plugin: string, method: string, args: unknown[]) =>
    new Promise((resolve, reject) => {
      const id = nextCall++;
      pending.set(id, { resolve, reject });
      port.postMessage({ t: "host-call", id, plugin, method, args });
    });
  port.onmessage = (event) => {
    const m = event.data as { t: string; id: number; handle: number; method: string; args: unknown[]; ok: boolean; value: unknown; error: string };
    if (m.t === "host-result") {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (p) m.ok ? p.resolve(m.value) : p.reject(new Error(m.error));
    } else if (m.t === "call") {
      Promise.resolve()
        .then(() => (handles.get(m.handle)![m.method] as (...a: unknown[]) => unknown)(...m.args))
        .then(
          (value) => port.postMessage({ t: "result", id: m.id, ok: true, value }),
          (err) => port.postMessage({ t: "result", id: m.id, ok: false, error: String(err && (err as Error).message ? (err as Error).message : err) }),
        );
    }
  };
  // What cannot be written as JSON (a loop, a BigInt) is logged as text: logging must never stop a plugin.
  const text = (a: unknown): string => {
    if (typeof a !== "object" || a === null) return String(a);
    try {
      if (a instanceof Error) return a.stack || String(a);
      return JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? String(v) : v)) ?? String(a);
    } catch {
      try {
        return String(a);
      } catch {
        return "(could not be shown)";
      }
    }
  };
  const run = async (entry: { manifest: { id: string }; plugin: { activate(ctx: unknown): unknown } }) => {
    const id = entry.manifest.id;
    const registrar = (kind: string) => ({
      register(def: Record<string, unknown>) {
        const handle = nextHandle++;
        const data: Record<string, unknown> = {};
        const methods: string[] = [];
        for (const key of Object.keys(def)) {
          if (typeof def[key] === "function") methods.push(key);
          else data[key] = def[key];
        }
        handles.set(handle, def);
        port.postMessage({ t: "register", plugin: id, kind, handle, data, methods });
      },
    });
    const ctx = {
      manifest: entry.manifest,
      notations: registrar("notations"),
      importers: registrar("importers"),
      exporters: registrar("exporters"),
      validators: registrar("validators"),
      connectors: registrar("connectors"),
      layouts: registrar("layouts"),
      themes: registrar("themes"),
      panels: registrar("panels"),
      net: { fetch: (url: string, init?: unknown) => hostCall(id, "net.fetch", [url, init]) },
      secrets: { get: (name: string) => hostCall(id, "secrets.get", [name]) },
      log: (...args: unknown[]) => void hostCall(id, "log", args.map(text)).catch(() => undefined),
    };
    try {
      await entry.plugin.activate(ctx);
      port.postMessage({ t: "ready", plugin: id });
    } catch (err) {
      port.postMessage({ t: "failed", plugin: id, error: String(err && (err as Error).message ? (err as Error).message : err) });
    }
  };
  return plugins.reduce((p, entry) => p.then(() => run(entry)), Promise.resolve());
}

export interface HostedPlugin {
  manifest: PluginManifest;
  status: "loading" | "active" | "failed";
  error?: string;
  /** What the plugin registered, for the plugins page. */
  registered: { kind: string; id: string }[];
}

/**
 * How long the host waits for one plugin method call. Connectors and importers often page through
 * remote APIs or parse large files, so they get a longer default than quick calls like validators.
 */
export const DEFAULT_CALL_TIMEOUTS_MS: Record<Capability, number> = {
  notation: 30_000,
  importer: 300_000,
  exporter: 120_000,
  validator: 30_000,
  connector: 300_000,
  layout: 60_000,
  theme: 30_000,
  panel: 30_000,
};

/** A fixed timeout, or one chosen per call. Zero or less means no limit. */
export type CallTimeout = number | ((capability: Capability, method: string) => number);

function isGuestMessage(data: unknown): data is GuestMessage {
  if (!data || typeof data !== "object") return false;
  const m = data as Record<string, unknown>;
  if (m.t === "result") return typeof m.id === "number";
  if (typeof m.plugin !== "string") return false;
  switch (m.t) {
    case "ready":
      return true;
    case "failed":
      return typeof m.error === "string";
    case "register":
      return typeof m.kind === "string" && typeof m.handle === "number" && !!m.data && typeof m.data === "object" && Array.isArray(m.methods) && m.methods.every((x) => typeof x === "string");
    case "host-call":
      return typeof m.id === "number" && typeof m.method === "string" && Array.isArray(m.args);
    default:
      return false;
  }
}

/** Host side of one sandbox (one worker, one or more plugins). */
export class PluginHost {
  plugins = new Map<string, HostedPlugin>();
  /** Undo of each registration, by plugin. */
  private disposers = new Map<string, (() => void)[]>();
  private pending = new Map<number, { plugin: string; resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> | undefined }>();
  private nextCall = 1;
  /** Everyone waiting for a plugin to start (the plugins page and a developer reload can both wait for one). */
  private waiters = new Map<string, Set<{ resolve(): void; reject(e: Error): void }>>();
  private readonly onMessage = (event: { data: unknown }) => this.receive(event.data);
  onChange?: () => void;
  private callTimeout: CallTimeout;
  private disposed = false;

  constructor(private port: Port, private registry: Registry, manifests: PluginManifest[], private services: HostServices = {}, opts?: { callTimeoutMs?: CallTimeout }) {
    this.callTimeout = opts?.callTimeoutMs ?? ((cap) => DEFAULT_CALL_TIMEOUTS_MS[cap] ?? 30_000);
    for (const m of manifests) {
      checkApiVersion(m);
      this.plugins.set(m.id, { manifest: m, status: "loading", registered: [] });
    }
    port.onmessage = this.onMessage;
  }

  /** Resolves when the plugin has finished activating; rejects if activation threw. */
  ready(id: string, timeoutMs = 15000): Promise<void> {
    const p = this.plugins.get(id);
    if (!p) return Promise.reject(new Error(`Unknown plugin ${id}`));
    if (this.disposed) return Promise.reject(new Error("Plugin was unloaded"));
    if (p.status === "active") return Promise.resolve();
    if (p.status === "failed") return Promise.reject(new Error(p.error));
    return new Promise((resolve, reject) => {
      const waiting = this.waiters.get(id) ?? new Set();
      this.waiters.set(id, waiting);
      const timer = setTimeout(() => {
        waiting.delete(waiter);
        reject(new Error(`Plugin ${id} did not start within ${timeoutMs} ms`));
      }, timeoutMs);
      const waiter = { resolve: () => (clearTimeout(timer), resolve()), reject: (e: Error) => (clearTimeout(timer), reject(e)) };
      waiting.add(waiter);
    });
  }

  /** The timeout for one call, read when the call starts so a changed setting applies to the next call. */
  private timeoutFor(capability: Capability, method: string): number {
    const t = typeof this.callTimeout === "function" ? this.callTimeout(capability, method) : this.callTimeout;
    return Number.isFinite(t) && t > 0 ? t : 0;
  }

  private call(plugin: string, capability: Capability, handle: number, method: string, args: unknown[]): Promise<unknown> {
    // A definition kept from before an unload (or a built-in restart) must fail at once: its worker is
    // gone, so a posted call would wait out the whole timeout with nothing to answer it.
    if (this.disposed) return Promise.reject(new Error(`Plugin ${capability} "${method}" is no longer loaded`));
    if (this.plugins.get(plugin)?.status === "failed") return Promise.reject(new Error(`Plugin ${plugin} has failed: ${this.plugins.get(plugin)?.error}`));
    return new Promise((resolve, reject) => {
      const id = this.nextCall++;
      const ms = this.timeoutFor(capability, method);
      const timer = ms
        ? setTimeout(() => {
            if (!this.pending.delete(id)) return;
            reject(new Error(`Plugin ${capability} call "${method}" timed out after ${Math.round(ms / 1000)} s. You can raise the limit in Settings.`));
          }, ms)
        : undefined;
      this.pending.set(id, { plugin, resolve, reject, timer });
      this.port.postMessage({ t: "call", id, handle, method, args } satisfies HostMessage);
    });
  }

  /** Stop one plugin: what it registered is removed, and its calls and requests are refused from now on. */
  fail(id: string, error: string) {
    const p = this.plugins.get(id);
    if (!p || this.disposed || p.status === "failed") return;
    p.status = "failed";
    p.error = error;
    this.release(id, new Error(error));
    for (const w of this.waiters.get(p.manifest.id) ?? []) w.reject(new Error(error));
    this.waiters.delete(p.manifest.id);
    this.onChange?.();
  }

  /** Undo a plugin's registrations and settle the calls still waiting for it. */
  private release(id: string, reason: Error) {
    for (const undo of this.disposers.get(id)?.splice(0) ?? []) undo();
    const p = this.plugins.get(id);
    if (p) p.registered = [];
    for (const [call, w] of [...this.pending]) {
      if (w.plugin !== id) continue;
      this.pending.delete(call);
      clearTimeout(w.timer);
      w.reject(reason);
    }
  }

  private receive(data: unknown) {
    // The sandbox may post anything: only messages of the expected shape are looked at.
    if (this.disposed || !isGuestMessage(data)) return;
    const m = data;
    if (m.t === "result") {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (p) {
        clearTimeout(p.timer);
        m.ok ? p.resolve(m.value) : p.reject(new Error(m.error));
      }
      return;
    }
    const plugin = this.plugins.get(m.plugin);
    if (!plugin) return;
    if (plugin.status === "failed") {
      if (m.t === "host-call") this.port.postMessage({ t: "host-result", id: m.id, ok: false, error: `Plugin ${m.plugin} has failed` } satisfies HostMessage);
      return;
    }
    if (m.t === "ready") {
      plugin.status = "active";
      for (const w of this.waiters.get(m.plugin) ?? []) w.resolve();
      this.waiters.delete(m.plugin);
      this.onChange?.();
    } else if (m.t === "failed") this.fail(m.plugin, m.error);
    else if (m.t === "register") {
      const cap = KIND_TO_CAPABILITY[m.kind];
      if (!cap || !plugin.manifest.capabilities.includes(cap)) return this.fail(m.plugin, `Plugin ${m.plugin} registered a ${cap ?? m.kind} without declaring that capability`);
      const def: Record<string, unknown> = { ...m.data };
      for (const method of m.methods) def[method] = (...args: unknown[]) => this.call(m.plugin, cap, m.handle, method, args);
      const reg = this.registry;
      // A plugin may not take over an id that a built-in or another plugin already registered.
      const existing = { notations: reg.packs, importers: reg.importers, exporters: reg.exporters, validators: reg.validators, connectors: reg.connectors, layouts: reg.layouts, themes: reg.themes, panels: reg.panels }[m.kind] as Map<string, unknown> | undefined;
      if (typeof def.id !== "string" || !def.id) return this.fail(m.plugin, `Plugin ${m.plugin} registered a ${cap} without an id`);
      if (existing?.has(def.id)) return this.fail(m.plugin, `Plugin ${m.plugin} tried to replace the ${cap} "${def.id}", which is already registered`);
      const add = { notations: reg.registerPack, importers: reg.registerImporter, exporters: reg.registerExporter, validators: reg.registerValidator, connectors: reg.registerConnector, layouts: reg.registerLayout, themes: reg.registerTheme, panels: reg.registerPanel }[m.kind] as (d: never) => () => void;
      this.disposers.set(m.plugin, [...(this.disposers.get(m.plugin) ?? []), add(def as never)]);
      plugin.registered.push({ kind: cap, id: String(def.id) });
    } else if (m.t === "host-call") {
      this.hostCall(plugin.manifest, m.method, m.args).then(
        (value) => this.disposed || this.port.postMessage({ t: "host-result", id: m.id, ok: true, value } satisfies HostMessage),
        (err) => this.disposed || this.port.postMessage({ t: "host-result", id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies HostMessage),
      );
    }
  }

  private async hostCall(manifest: PluginManifest, method: string, args: unknown[]): Promise<unknown> {
    if (method === "log") return void (this.services.log ?? console.log)(`[${manifest.id}]`, ...args);
    if (method === "net.fetch") {
      const [url, rawInit] = args as [unknown, unknown];
      if (typeof url !== "string") throw new TypeError("net.fetch expects a URL string");
      const host = requestHost(manifest, url);
      const allowed = manifest.permissions?.network ?? [];
      if (!hostAllowed(allowed, host)) throw new PermissionError(`Plugin ${manifest.id} is not allowed to contact ${host}`);
      if (!this.services.fetch) throw new Error("Network access is not available");
      // Rebuild the request options from known fields only, so nothing in them can change where the
      // request goes, and pass the allow-list down so redirects are held to it as well.
      return this.services.fetch(url, { ...fetchInit(rawInit), allowHosts: [...allowed] });
    }
    if (method === "secrets.get") {
      const [name] = args as [string];
      if (!(manifest.permissions?.secrets ?? []).includes(name)) throw new PermissionError(`Plugin ${manifest.id} is not allowed to read secret ${name}`);
      return this.services.getSecret?.(name);
    }
    throw new Error(`Unknown host method ${method}`);
  }

  /** Remove everything the sandbox registered. The caller terminates the worker. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.port.onmessage === this.onMessage) this.port.onmessage = null;
    const reason = new Error("Plugin was unloaded");
    for (const id of this.plugins.keys()) this.release(id, reason);
    for (const waiting of this.waiters.values()) for (const w of waiting) w.reject(reason);
    this.waiters.clear();
  }
}

/** Globals removed from a third-party plugin's worker before its code runs, so it can only reach the outside through ctx. */
export const BLOCKED_GLOBALS = ["fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource", "importScripts", "indexedDB", "caches", "storageBuckets", "webkitRequestFileSystem", "webkitRequestFileSystemSync", "webkitResolveLocalFileSystemURL", "webkitResolveLocalFileSystemSyncURL", "BroadcastChannel", "Worker", "SharedWorker", "WebTransport", "RTCPeerConnection", "Notification"];

/** The same for parts of `navigator`: files kept for the app's own origin, its locks and its service worker. */
export const BLOCKED_NAVIGATOR = ["storage", "storageBuckets", "locks", "serviceWorker", "usb", "serial", "hid"];

const MANIFEST_KEYS = ["id", "name", "version", "apiVersion", "capabilities"];
const CAPABILITIES: Capability[] = ["notation", "importer", "exporter", "validator", "connector", "layout", "theme", "panel"];

/** Validate a plugin.json. Throws with a message a plugin author can act on. */
export function parseManifest(json: string): PluginManifest {
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  let m: unknown;
  try {
    m = JSON.parse(json);
  } catch (e) {
    throw new Error(`plugin.json is not valid JSON: ${e instanceof Error ? e.message : e}`);
  }
  if (!isObject(m)) throw new Error("plugin.json must be a JSON object");
  for (const k of MANIFEST_KEYS) if (m[k] === undefined) throw new Error(`plugin.json is missing "${k}"`);
  // The app shows these before anyone has approved the plugin, and an object cannot be shown.
  for (const k of ["id", "name", "version", "apiVersion", "description", "entry"]) if (m[k] !== undefined && typeof m[k] !== "string") throw new Error(`plugin.json "${k}" must be text`);
  for (const k of ["name", "version"]) if (!(m[k] as string).trim()) throw new Error(`plugin.json "${k}" must not be empty`);
  if (typeof m.id !== "string" || !/^[a-z0-9][a-z0-9._-]*$/.test(m.id)) throw new Error(`plugin.json "id" must be lowercase letters, digits, dots, dashes or underscores`);
  if (!Array.isArray(m.capabilities) || m.capabilities.some((c) => !CAPABILITIES.includes(c as Capability))) throw new Error(`plugin.json "capabilities" must be a list of: ${CAPABILITIES.join(", ")}`);
  const perms = m.permissions ?? {};
  if (!isObject(perms)) throw new Error(`plugin.json "permissions" must be an object`);
  for (const k of ["fs", "network", "secrets"]) if (perms[k] !== undefined && (!Array.isArray(perms[k]) || (perms[k] as unknown[]).some((x) => typeof x !== "string"))) throw new Error(`plugin.json "permissions.${k}" must be a list of strings`);
  const manifest = m as unknown as PluginManifest;
  checkApiVersion(manifest);
  return manifest;
}

/**
 * What `import … from "@vastitecture/plugin-sdk"` resolves to inside a third-party plugin's sandbox:
 * the small runtime half of the SDK, as source text. The host rewrites the import to a blob of this.
 */
export const SDK_SHIM_SOURCE = `export const API_VERSION = "1.0.0";
export const definePlugin = (plugin) => plugin;
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export function newId() {
  let t = Date.now(), out = "";
  for (let i = 0; i < 10; i++) { out = ALPHABET[t % 32] + out; t = Math.floor(t / 32); }
  const r = new Uint8Array(16);
  crypto.getRandomValues(r);
  for (const b of r) out += ALPHABET[b % 32];
  return out;
}
export const slugify = (s) => s.normalize("NFKD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "unnamed";
export const packOf = (type) => type.slice(0, Math.max(0, type.indexOf(":")));
export const localName = (type) => type.slice(type.indexOf(":") + 1);
export const makeElement = (type, name, extra = {}) => ({ id: newId(), type, name, tags: [], properties: {}, links: [], ...extra });
export const makeRelationship = (type, source, target, extra = {}) => ({ id: newId(), type, source, target, properties: {}, ...extra });
export const makeView = (notation, name, extra = {}) => ({ id: newId(), notation, name, properties: {}, nodes: [], edges: [], annotations: [], ...extra });
`;

/**
 * The policy a third-party plugin's worker must run under. Removing `fetch` and the rest is not enough:
 * `import(url, { with: { type: "json" } })` is syntax, so it cannot be removed, and it sends a request.
 * A worker started from a blob takes the policy of the page that starts it, so the app starts plugins
 * from a page of their own that has this one.
 */
export const SANDBOX_CSP = "default-src 'none'; script-src blob:; worker-src blob:";

/**
 * Source of the worker bootstrap for one third-party plugin. `pluginUrl` is a blob URL of its entry
 * module. The app's first message carries the port that everything else goes through.
 */
export function workerBootstrapSource(manifest: PluginManifest, pluginUrl: string): string {
  return `const guestMain = ${guestMain.toString()};
// Lock the sandbox down before any plugin code runs: the only way out is through ctx.
for (const [from, names] of [[self.navigator, ${JSON.stringify(BLOCKED_NAVIGATOR)}], [self, ${JSON.stringify(BLOCKED_GLOBALS)}]]) {
  for (const name of names) {
    // Not on Object.prototype: a fixed "storage" there would break every plain object in the plugin.
    for (let o = from; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      try { Object.defineProperty(o, name, { value: undefined, writable: false, configurable: false }); } catch {}
    }
  }
}
const manifest = ${JSON.stringify(manifest)};
self.onmessage = ({ ports: [port] }) => {
self.onmessage = null;
import(${JSON.stringify(pluginUrl)})
  .then((m) => {
    if (!m.default || typeof m.default.activate !== "function") throw new Error("The plugin's entry module must default-export an object with an activate(ctx) function");
    return guestMain(port, [{ manifest, plugin: m.default }]);
  })
  .catch((e) => port.postMessage({ t: "failed", plugin: manifest.id, error: String((e && e.message) || e) }));
};
`;
}

/** Point a plugin's SDK import at the shim module. */
export const rewriteSdkImport = (code: string, shimUrl: string) => code.replace(/(from\s*|import\s*\(\s*)(["'])@vastitecture\/plugin-sdk\2/g, (_m, lead, quote) => `${lead}${quote}${shimUrl}${quote}`);
