import { useSyncExternalStore } from "react";
import { create } from "zustand";
import {
  DEFAULT_MAPPINGS,
  ModelStore,
  Persister,
  emptyWorkspace,
  type Command,
  type DispatchOptions,
  type ExternalChange,
  type Id,
  type ModelPatch,
  type Workspace,
  type WorkspaceFS,
} from "@vastitecture/core";
import { LocalStorageFS, TauriFS, explainFsError, isTauri, lastWorkspace } from "./platform";
import { activateBuiltins, installInBrowser, loadInstalledPlugins, registry } from "./plugins";
import { t } from "./i18n";
import { buildSample } from "./sample";

export { registry };
export const model = new ModelStore(emptyWorkspace());

export type Page = "diagram" | "agents" | "inventory" | "capabilities" | "roadmap" | "impact" | "rules" | "insights" | "reports" | "adrs" | "repository" | "mappings" | "discover" | "plugins" | "assistant" | "settings";

export interface Review {
  title: string;
  patch: ModelPatch;
  /** Open this view after applying. */
  openView?: Id;
  layoutViews?: Id[];
  /** Settings changed with the patch (a model spec can rename the workspace or change its rules). */
  settings?: { name?: string; rules?: unknown[] };
}

interface AppState {
  phase: "loading" | "ready" | "error";
  bootError?: string;
  fsLabel: string;
  page: Page;
  activeView?: Id;
  selection: { elements: Id[]; relationships: Id[] };
  theme: "light" | "dark";
  codeOpen: boolean;
  problemsOpen: boolean;
  chatOpen: boolean;
  impact: null | "dependsOn" | "usedBy";
  focus: boolean;
  /** An analysis drawn over the canvas until cleared. */
  overlay?: import("./canvas/context").Overlay;
  presenting: boolean;
  commandOpen: boolean;
  newOpen: boolean;
  renaming?: Id;
  saveState: "saved" | "dirty" | "saving" | "error";
  review?: Review;
  conflicts: ExternalChange["conflicts"];
  loadIssues: { path: string; message: string }[];
  toast?: string;
  devMode: boolean;
  /** Which view each drilled-into view was opened from, for breadcrumbs. */
  cameFrom: Record<Id, Id>;
  /** Bumped when post-import layout finishes (lets tests and UI wait for it). */
  layoutDone?: number;
  searchOpen?: boolean;
  /** ADR open on the decisions page. */
  openAdr?: string;
}

export const useApp = create<AppState>(() => ({
  phase: "loading",
  fsLabel: "",
  page: "diagram",
  selection: { elements: [], relationships: [] },
  theme: (localStorage.getItem("vastitecture/theme") as "light" | "dark") ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
  codeOpen: false,
  problemsOpen: false,
  chatOpen: false,
  impact: null,
  focus: false,
  presenting: false,
  commandOpen: false,
  newOpen: false,
  saveState: "saved",
  conflicts: [],
  loadIssues: [],
  devMode: localStorage.getItem("vastitecture/dev") === "1",
  cameFrom: {},
}));
export const app = useApp;
export const set = (p: Partial<AppState>) => useApp.setState(p);

/** Show proposed changes for review. Nothing reaches the model until the user presses Apply. */
export const openReview = (title: string, patch: ModelPatch) => set({ review: { title, patch, layoutViews: patch.layout } });

/** Today's date as YYYY-MM-DD (the format lifecycle dates, ADRs and comments use). */
export const today = () => new Date().toISOString().slice(0, 10);

/** Subscribe a component to a slice of the model. The selector must return a stable reference. */
export function useModel<T>(selector: (ws: Workspace) => T): T {
  return useSyncExternalStore(model.subscribe, () => selector(model.state));
}
export function useRegistryVersion() {
  return useSyncExternalStore(registry.subscribe, () => registry.version);
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(message: string) {
  set({ toast: message });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => set({ toast: undefined }), 4000);
}

/** All model edits go through here so undo can restore which view was showing. */
export function dispatch(commands: Command | Command[], label?: string, opts: DispatchOptions = {}) {
  const s = app.getState();
  model.dispatch(commands, { label, context: { view: s.activeView, page: s.page }, ...opts });
}

function restore(ctx: unknown) {
  const c = ctx as { view?: Id; page?: Page } | undefined;
  if (c?.view && model.state.views[c.view]) set({ activeView: c.view, page: c.page ?? "diagram" });
  else if (app.getState().activeView && !model.state.views[app.getState().activeView!]) set({ activeView: Object.keys(model.state.views)[0] });
}
export const undo = () => restore(model.undo());
export const redo = () => restore(model.redo());

let persister: Persister | undefined;
let unwatch: (() => void) | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving = Promise.resolve();

export function saveNow(): Promise<void> {
  clearTimeout(saveTimer);
  const p = persister;
  if (!p) return Promise.resolve();
  set({ saveState: "saving" });
  saving = saving
    .then(() => p.save(model.state).catch((e) => Promise.reject(new Error(explainFsError(e)))))
    .then(() => set({ saveState: "saved" }))
    .catch((e) => {
      console.error(e);
      set({ saveState: "error" });
      toast(t("Could not save: {error}", { error: String(e) }));
    });
  return saving;
}

model.subscribe((_, change) => {
  if (change.origin === "external" || !persister) return;
  set({ saveState: "dirty" });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 500);
});

async function onExternalChange() {
  if (!persister) return;
  await saving;
  const change = await persister.checkExternal(model.state);
  if (!change) return;
  model.dispatch({ type: "replace", workspace: change.workspace }, { silent: true });
  set({ conflicts: change.conflicts, loadIssues: change.issues });
  if (!change.conflicts.length) toast(t("Reloaded changes from disk"));
  const v = app.getState().activeView;
  if (v && !model.state.views[v]) set({ activeView: Object.keys(model.state.views)[0] });
}

/** Resolve a conflict by keeping our version (re-save) or taking theirs. */
export async function resolveConflict(path: string, take: "ours" | "theirs") {
  const c = app.getState().conflicts.find((x) => x.path === path);
  if (!c || !persister) return;
  set({ conflicts: app.getState().conflicts.filter((x) => x.path !== path) });
  if (take === "theirs") model.dispatch({ type: "replace", workspace: persister.withFile(model.state, path, c.theirs) }, { silent: true });
  await saveNow();
}

export async function openWorkspace(fs: WorkspaceFS, initial?: Workspace) {
  performance.mark("vastitecture:open-start");
  // Finish (or flush) the current workspace's save first, so a pending autosave can never write the
  // old model into the folder being opened.
  if (persister && app.getState().saveState === "dirty") await saveNow();
  else await saving;
  clearTimeout(saveTimer);
  unwatch?.();
  persister = new Persister(fs);
  const { workspace, issues } = await persister.load();
  const ws = initial ?? workspace;
  model.reset(ws);
  if (initial) {
    try {
      await persister.save(ws);
    } catch (e) {
      throw new Error(t("Could not write the workspace to {place}: {error}", { place: fs.label, error: explainFsError(e) }));
    }
  }
  unwatch = fs.watch?.(() => void onExternalChange());
  if (fs instanceof LocalStorageFS) lastWorkspace.set(fs.name);
  else if (fs instanceof TauriFS) lastWorkspace.set(`folder:${fs.root}`);
  set({
    phase: "ready",
    fsLabel: fs.label,
    activeView: Object.values(ws.views).sort((a, b) => a.name.localeCompare(b.name))[0]?.id,
    selection: { elements: [], relationships: [] },
    page: "diagram",
    saveState: "saved",
    loadIssues: issues,
    conflicts: [],
  });
  performance.mark("vastitecture:open-end");
  performance.measure("vastitecture:open", "vastitecture:open-start", "vastitecture:open-end");
}

export function blankWorkspace(name: string): Workspace {
  return { ...emptyWorkspace(name, [...registry.packs.keys()]), mappings: DEFAULT_MAPPINGS };
}

/** Never lose the last edits: flush the pending autosave when the window closes or reloads. */
function flushOnExit() {
  window.addEventListener("beforeunload", () => {
    // Browser-storage writes complete within this task's microtasks, so this finishes before unload.
    if (app.getState().saveState !== "saved") void saveNow();
  });
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && app.getState().saveState === "dirty" && void saveNow());
  if (isTauri)
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      // Listening for close-requested makes Tauri hold the close until this handler returns; the API
      // then calls destroy(), which needs core:window:allow-destroy (see capabilities/default.json).
      // Cap the wait so a stuck save can never keep the window, and the process, alive.
      getCurrentWindow().onCloseRequested(async () => {
        await Promise.race([saveNow(), new Promise((r) => setTimeout(r, 3000))]);
      }),
    );
}

export async function boot() {
  flushOnExit();
  await activateBuiltins();
  await (await import("./hostExporters")).activateHostExporters();
  document.documentElement.dataset.theme = app.getState().theme;
  const last = lastWorkspace.get();
  // Reopen the folder workspace used last time; if it has gone, fall back to the app's own storage.
  if (last?.startsWith("folder:") && isTauri) {
    try {
      await openWorkspace(new TauriFS(last.slice(7)));
      void loadInstalledPlugins(last.slice(7));
      return;
    } catch (e) {
      console.error(e);
      setTimeout(() => toast(t("Could not reopen {path}: {error}", { path: last.slice(7), error: explainFsError(e) })), 500);
    }
  }
  const name = last && !last.startsWith("folder:") ? last : "sample";
  const fs = new LocalStorageFS(name);
  const existing = Object.keys(await fs.readAll()).length > 0;
  // Zero-config start: first launch opens the sample workspace.
  await openWorkspace(fs, existing ? undefined : buildSample());
  void loadInstalledPlugins();
}

export function setTheme(theme: "light" | "dark") {
  localStorage.setItem("vastitecture/theme", theme);
  document.documentElement.dataset.theme = theme;
  set({ theme });
}

export function select(elements: Id[] = [], relationships: Id[] = []) {
  const cur = app.getState().selection;
  if (cur.elements.join() === elements.join() && cur.relationships.join() === relationships.join()) return;
  set({ selection: { elements, relationships } });
}

/** Test hook: lets Playwright inspect the model without scraping the DOM. */
(window as unknown as Record<string, unknown>).__vastitecture = {
  model,
  app,
  registry,
  installPlugin: installInBrowser,
  // Desktop test hook: open or create a folder workspace without the native folder picker.
  openFolder: async (path: string, sample = false) => openWorkspace(new TauriFS(path), sample ? buildSample() : undefined),
};

/** Desktop: full-text hits from the SQLite FTS5 index over the workspace files, mapped back to entities. */
export async function fullTextSearch(query: string): Promise<{ kind: "element" | "view" | "adr"; id: string; snippet: string }[]> {
  if (!isTauri || !persister || !query.trim()) return [];
  const root = app.getState().fsLabel;
  const { invoke } = await import("@tauri-apps/api/core");
  const hits = await invoke<{ path: string; snippet: string }[]>("search", { root, query }).catch(() => []);
  return hits.flatMap((h) => {
    const e = persister!.entityAt(h.path);
    return e ? [{ ...e, snippet: h.snippet }] : [];
  });
}
