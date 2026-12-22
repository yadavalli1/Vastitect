import { isWorkspacePath, type FileMap, type ImportInput, type WorkspaceChanges, type WorkspaceFS } from "@vastitecture/core";
import { hostAllowed } from "@vastitecture/plugin-sdk";
import { recordDiagnostic } from "./diagnostics";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** Browser-only storage so the web build is usable with no folder access (and for UI tests). */
export class LocalStorageFS implements WorkspaceFS {
  label: string;
  private prefix: string;
  constructor(public name: string) {
    this.label = `browser:${name}`;
    this.prefix = `vastitecture/ws/${name}/`;
  }
  async readAll() {
    const out: FileMap = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith(this.prefix)) out[k.slice(this.prefix.length)] = localStorage.getItem(k)!;
    }
    return out;
  }
  async write(path: string, content: string) {
    localStorage.setItem(this.prefix + path, content);
  }
  async remove(path: string) {
    localStorage.removeItem(this.prefix + path);
  }
  watch(cb: () => void) {
    const h = (e: StorageEvent) => e.key?.startsWith(this.prefix) && cb();
    window.addEventListener("storage", h);
    return () => window.removeEventListener("storage", h);
  }
}

type DirHandle = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> };

/** A real folder in Chromium browsers through the File System Access API. */
export class DirectoryFS implements WorkspaceFS {
  label: string;
  constructor(private root: FileSystemDirectoryHandle) {
    this.label = root.name;
  }
  async readAll() {
    const out: FileMap = {};
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      for await (const [name, h] of (dir as DirHandle).entries()) {
        if (name.startsWith(".") || name === "node_modules") continue;
        const path = prefix + name;
        if (h.kind === "directory") {
          if (prefix || ["model", "views", "adrs", "comments"].includes(name)) await walk(h as FileSystemDirectoryHandle, path + "/");
        } else if (isWorkspacePath(path)) out[path] = await (await (h as FileSystemFileHandle).getFile()).text();
      }
    };
    await walk(this.root, "");
    return out;
  }
  private async dir(parts: string[], create: boolean) {
    let d = this.root;
    for (const p of parts) d = await d.getDirectoryHandle(p, { create });
    return d;
  }
  async write(path: string, content: string) {
    const parts = path.split("/");
    const file = await (await this.dir(parts.slice(0, -1), true)).getFileHandle(parts[parts.length - 1], { create: true });
    const w = await file.createWritable();
    await w.write(content);
    await w.close();
  }
  async remove(path: string) {
    const parts = path.split("/");
    try {
      await (await this.dir(parts.slice(0, -1), false)).removeEntry(parts[parts.length - 1]);
    } catch {
      /* already gone */
    }
  }
  watch(cb: () => void) {
    const h = () => document.visibilityState === "visible" && cb();
    window.addEventListener("focus", h);
    return () => window.removeEventListener("focus", h);
  }
}

/** The native side has one folder watcher: starting and stopping it take turns, in the order asked for. */
let watcherWork: Promise<unknown> = Promise.resolve();
const queueWatcher = (work: () => Promise<unknown>) => void (watcherWork = watcherWork.then(work).catch((e) => recordDiagnostic("warn", `File watcher unavailable: ${e instanceof Error ? e.message : String(e)}`)));

/** Desktop: thin Rust commands do batched reads, atomic writes and native file watching. */
export class TauriFS implements WorkspaceFS {
  label: string;
  constructor(public root: string) {
    this.label = root;
  }
  readAll() {
    return invoke<FileMap>("ws_read_all", { root: this.root });
  }
  write(path: string, content: string) {
    return invoke<void>("ws_write", { root: this.root, path, content });
  }
  remove(path: string) {
    return invoke<void>("ws_remove", { root: this.root, path });
  }
  applyChanges(changes: WorkspaceChanges) {
    return invoke<void>("ws_apply_changes", { root: this.root, writes: changes.writes, removes: changes.removes });
  }
  watch(cb: () => void) {
    let un: (() => void) | undefined;
    let stopped = false;
    queueWatcher(async () => {
      if (stopped) return;
      const { listen } = await import("@tauri-apps/api/event");
      await invoke("ws_watch", { root: this.root });
      const u = await listen("ws-changed", () => cb());
      if (stopped) u();
      else un = u;
    });
    return () => {
      stopped = true;
      un?.();
      queueWatcher(() => invoke("ws_unwatch"));
    };
  }
}

/** Ask the user for a workspace folder. Undefined when cancelled or unsupported. */
export async function pickFolder(): Promise<WorkspaceFS | undefined> {
  if (isTauri) {
    const dir = await invoke<string | null>("pick_folder", { remember: true });
    return dir ? new TauriFS(dir) : undefined;
  }
  const picker = (window as unknown as { showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  if (!picker) return undefined;
  try {
    return new DirectoryFS(await picker({ mode: "readwrite" }));
  } catch {
    return undefined;
  }
}
export const canPickFolder = () => isTauri || "showDirectoryPicker" in window;

/** A file in a folder the user picked; `text` is undefined for files that are only listed by name. */
export interface PickedFile {
  path: string;
  text?: string;
}
const SKIP_DIRS = new Set(["node_modules", "vendor", "dist", "build", "target", "__pycache__", ".venv", "venv", ".vastitecture"]);

/** Browser: walk a directory handle the user granted, reading files `wanted` accepts. */
async function walkHandle(root: FileSystemDirectoryHandle, wanted: (path: string) => boolean, limit = 20_000): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
    for await (const [name, h] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      if (out.length >= limit || SKIP_DIRS.has(name)) continue;
      const path = prefix + name;
      if (h.kind === "directory") {
        if (!prefix.endsWith(".git/") && (!name.startsWith(".") || name === ".git" || name === ".github")) await walk(h as FileSystemDirectoryHandle, `${path}/`);
      } else if (!prefix.endsWith(".git/") || name === "config") {
        out.push({ path, text: wanted(path) ? await (await (h as FileSystemFileHandle).getFile()).text() : undefined });
      }
    }
  };
  await walk(root, `${root.name}/`);
  return out;
}

async function chooseDirectory(): Promise<string | FileSystemDirectoryHandle | undefined> {
  if (isTauri) {
    // Read once, so the native side allows the folder only until the app quits.
    return (await invoke<string | null>("pick_folder", { remember: false })) ?? undefined;
  }
  const picker = (window as unknown as { showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  return picker ? picker({ mode: "read" }).catch(() => undefined) : undefined;
}

/**
 * Let the user pick any folder (a repository, a set of manifests) and read it for discovery. Files
 * `wanted` accepts are read; the rest are listed by name only, so large repositories stay cheap.
 */
export async function pickFolderTree(wanted: (path: string) => boolean): Promise<PickedFile[] | undefined> {
  const dir = await chooseDirectory();
  if (!dir) return undefined;
  if (typeof dir !== "string") return walkHandle(dir, wanted);
  const files = await invoke<{ path: string; text: string | null }[]>("read_tree", { root: dir });
  return files.map((f) => ({ path: f.path, text: f.text !== null && wanted(f.path) ? f.text : undefined }));
}

/** Let the user pick another copy of a workspace and read its model files (for comparing versions). */
export async function pickWorkspaceFolder(): Promise<FileMap | undefined> {
  const dir = await chooseDirectory();
  if (!dir) return undefined;
  if (typeof dir === "string") return invoke<FileMap>("ws_read_all", { root: dir });
  const files = await walkHandle(dir, (p) => isWorkspacePath(p.slice(p.indexOf("/") + 1)));
  return Object.fromEntries(files.filter((f) => f.text !== undefined).map((f) => [f.path.slice(f.path.indexOf("/") + 1), f.text!]));
}

/** Split the native picker's answer: per file, name length, name, content length, content (lengths u32 little-endian). */
export function decodePickedFiles(buf: Uint8Array): ImportInput[] {
  const out: ImportInput[] = [];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const dec = new TextDecoder();
  for (let at = 0; at + 4 <= buf.length; ) {
    const nameLen = dv.getUint32(at, true);
    const name = dec.decode(buf.subarray(at + 4, at + 4 + nameLen));
    at += 4 + nameLen;
    const len = dv.getUint32(at, true);
    const bytes = buf.slice(at + 4, at + 4 + len);
    at += 4 + len;
    out.push({ name, bytes, text: dec.decode(bytes) });
  }
  return out;
}

/**
 * Ask the user for files to read. The desktop app uses the native open dialog: in its webview an
 * <input type="file"> could close on Open without ever reporting the selection (#41).
 */
export async function pickFiles(accept = "", multiple = true): Promise<ImportInput[]> {
  if (isTauri) {
    const extensions = accept.split(",").map((s) => s.trim().replace(/^\./, "")).filter(Boolean);
    const raw = await invoke<ArrayBuffer | number[]>("pick_files", { extensions, multiple });
    return decodePickedFiles(raw instanceof ArrayBuffer ? new Uint8Array(raw) : Uint8Array.from(raw));
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    // Kept in the document while the picker is open: a detached input can be collected before it reports the choice.
    input.hidden = true;
    document.body.appendChild(input);
    const done = () => input.remove();
    input.onchange = async () => {
      try {
        const out: ImportInput[] = [];
        for (const f of Array.from(input.files ?? [])) {
          const bytes = new Uint8Array(await f.arrayBuffer());
          out.push({ name: f.name, bytes, text: new TextDecoder().decode(bytes) });
        }
        resolve(out);
      } catch (e) {
        reject(e);
      } finally {
        done();
      }
    };
    input.oncancel = () => {
      done();
      resolve([]);
    };
    input.click();
  });
}

export async function saveFile(name: string, data: string | Uint8Array | Blob, mime = "application/octet-stream") {
  if (isTauri) {
    // The native side shows the save dialog and writes the file, so the page never chooses the path.
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
    const hex = [...new TextEncoder().encode(name)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke<boolean>("save_binary", bytes, { headers: { "x-file-name": hex } });
    return;
  }
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** Secrets live in the OS keychain on desktop. The web build keeps them for the session only. */
const sessionSecrets = new Map<string, string>();
export const secrets = {
  async get(name: string): Promise<string | undefined> {
    if (isTauri) return (await invoke<string | null>("secret_get", { name })) ?? undefined;
    return sessionSecrets.get(name);
  },
  async set(name: string, value: string) {
    if (isTauri) return invoke<void>("secret_set", { name, value });
    if (value) sessionSecrets.set(name, value);
    else sessionSecrets.delete(name);
  },
};

/** Network access for connectors, plugins and the AI assistant. Never called unless the user runs one. */
/** `allowHosts` (set by the plugin host) limits the request and its redirects to the plugin's approved hosts. */
export async function httpFetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; allowHosts?: string[]; signal?: AbortSignal }) {
  const { method, headers, body, allowHosts, signal } = init ?? {};
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (isTauri) {
    const req = invoke<{ status: number; headers: Record<string, string>; text: string }>("http_fetch", { url, method, headers, body, allowHosts });
    if (!signal) return req;
    return new Promise<{ status: number; headers: Record<string, string>; text: string }>((resolve, reject) => {
      const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      req.then(
        (v) => {
          signal.removeEventListener("abort", onAbort);
          resolve(v);
        },
        (e) => {
          signal.removeEventListener("abort", onAbort);
          reject(e);
        },
      );
    });
  }
  const host = new URL(url).hostname;
  if (allowHosts && !hostAllowed(allowHosts, host)) throw new Error(`This plugin is not allowed to contact ${host}`);
  // A page cannot see where a redirect leads until it has been followed, so a plugin with a list of
  // hosts gets none at all (the desktop app checks each one instead).
  const redirect = allowHosts && !allowHosts.includes("*") ? "error" : "follow";
  const r = await fetch(url, { method, headers, body, signal, redirect });
  return { status: r.status, headers: Object.fromEntries(r.headers.entries()), text: await r.text() };
}

/**
 * The workspace to reopen at start-up, and recently used ones. Folder workspaces (desktop) are stored as
 * "folder:<absolute path>"; workspaces kept in the app's own storage by name.
 */
export const lastWorkspace = {
  get: () => localStorage.getItem("vastitecture/last") ?? undefined,
  set: (v: string) => {
    localStorage.setItem("vastitecture/last", v);
    const recent = [v, ...lastWorkspace.recent().filter((x) => x !== v)].slice(0, 8);
    localStorage.setItem("vastitecture/recent", JSON.stringify(recent));
  },
  recent: (): string[] => {
    try {
      return JSON.parse(localStorage.getItem("vastitecture/recent") ?? "[]");
    } catch {
      return [];
    }
  },
  forget: (v: string) => localStorage.setItem("vastitecture/recent", JSON.stringify(lastWorkspace.recent().filter((x) => x !== v))),
};

/** Show a workspace folder in Finder, Explorer or the file manager (desktop only). */
export async function revealFolder(path: string) {
  await invoke("reveal_folder", { path });
}

/** Explain file-system errors in terms a person can act on. */
export function explainFsError(e: unknown): string {
  const msg = e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e);
  if (/not permitted|permission denied|access is denied|EACCES|EPERM/i.test(msg))
    return `${msg}. The app is not allowed to write there. On macOS, allow Vastitecture under System Settings → Privacy & Security → Files and Folders (or Full Disk Access), or choose a folder outside Documents, Desktop and Downloads.`;
  return msg;
}
