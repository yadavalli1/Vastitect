import { create } from "zustand";
import { useSyncExternalStore } from "react";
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
import { activateBuiltins, installInBrowser, loadInstalledPlugins, registry, switchWorkspacePlugins } from "./plugins";
import { initDevMode } from "./pluginHostUi";
import { recordDiagnostic } from "./diagnostics";
import { t } from "./i18n";
import { buildSample } from "./sample";
import { beginSession, endSession, listVersions, loadVersion, recordVersion, type VersionMeta } from "./versions";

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
  /** Called once the user applies the change (so a chat can show it as applied), with its undo entry. */
  onApplied?: (entry: object | undefined) => void;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export type ThemePref = "light" | "dark" | "system";
export type ToastTone = "info" | "ok" | "warn" | "danger";
export interface ToastNotice {
  message: string;
  tone?: ToastTone;
}

const darkMedia = typeof matchMedia !== "undefined" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
const resolveTheme = (pref: ThemePref): "light" | "dark" => (pref === "system" ? (darkMedia?.matches ? "dark" : "light") : pref);
function readThemePref(): ThemePref {
  const raw = localStorage.getItem("vastitecture/theme");
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}
const initialThemePref = readThemePref();

interface AppState {
  phase: "loading" | "ready" | "error";
  bootError?: string;
  fsLabel: string;
  page: Page;
  activeView?: Id;
  openTabs: Id[];
  navHistory: Id[];
  navIndex: number;
  viewports: Record<Id, Viewport>;
  selection: { elements: Id[]; relationships: Id[] };
  theme: "light" | "dark";
  themePref: ThemePref;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  showMinimap: boolean;
  snapGrid: boolean;
  zoom: number;
  shortcutsOpen: boolean;
  codeOpen: boolean;
  problemsOpen: boolean;
  chatOpen: boolean;
  historyOpen: boolean;
  impact: null | "dependsOn" | "usedBy";
  focus: boolean;
  /** An analysis drawn over the canvas until cleared. */
  overlay?: import("./canvas/context").Overlay;
  presenting: boolean;
  commandOpen: boolean;
  newOpen: boolean;
  renaming?: Id;
  saveState: "saved" | "dirty" | "saving" | "error";
  saveError?: string;
  closeConfirmOpen?: boolean;
  review?: Review;
  conflicts: ExternalChange["conflicts"];
  conflictsDeferred?: boolean;
  loadIssues: { path: string; message: string }[];
  toast?: ToastNotice;
  devMode: boolean;
  /** Saved versions dialog: true to open it, or the id of a version to select. */
  versionsOpen?: boolean | number;
  /** Edits from a previous session that never reached the folder, offered for recovery. */
  resumeVersion?: VersionMeta;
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
  openTabs: [],
  navHistory: [],
  navIndex: -1,
  viewports: {},
  selection: { elements: [], relationships: [] },
  theme: resolveTheme(initialThemePref),
  themePref: initialThemePref,
  sidebarOpen: localStorage.getItem("vastitecture/sidebar") !== "0",
  inspectorOpen: localStorage.getItem("vastitecture/inspector") !== "0",
  showMinimap: localStorage.getItem("vastitecture/minimap") !== "0",
  snapGrid: localStorage.getItem("vastitecture/snap") !== "0",
  zoom: 1,
  shortcutsOpen: false,
  codeOpen: false,
  problemsOpen: false,
  chatOpen: false,
  historyOpen: false,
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

const resetListeners = new Set<() => void>();
/** Register a callback invoked whenever a workspace is opened or switched. */
export const onWorkspaceReset = (fn: () => void) => {
  resetListeners.add(fn);
  return () => void resetListeners.delete(fn);
};

/** Show proposed changes for review. Nothing reaches the model until the user presses Apply. */
export const openReview = (title: string, patch: ModelPatch, onApplied?: (entry: object | undefined) => void) => set({ review: { title, patch, layoutViews: patch.layout, onApplied } });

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
export function toast(message: string, tone: ToastTone = "info") {
  set({ toast: { message, tone } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => set({ toast: undefined }), 4000);
}

export function toggleSidebar(open?: boolean) {
  const next = open ?? !app.getState().sidebarOpen;
  localStorage.setItem("vastitecture/sidebar", next ? "1" : "0");
  set({ sidebarOpen: next });
}

export function toggleInspector(open?: boolean) {
  const next = open ?? !app.getState().inspectorOpen;
  localStorage.setItem("vastitecture/inspector", next ? "1" : "0");
  set({ inspectorOpen: next });
}

export function toggleMinimap(show?: boolean) {
  const next = show ?? !app.getState().showMinimap;
  localStorage.setItem("vastitecture/minimap", next ? "1" : "0");
  set({ showMinimap: next });
}

export function toggleSnapGrid(snap?: boolean) {
  const next = snap ?? !app.getState().snapGrid;
  localStorage.setItem("vastitecture/snap", next ? "1" : "0");
  set({ snapGrid: next });
}

/**
 * The panels beside and below the diagram show only on the diagram page, so opening one goes there. One
 * that is switched on but out of sight (another page, or the inspector shows something else) is opened, not
 * switched off.
 */
const inInspector = (s: AppState) => s.page === "diagram" && s.inspectorOpen;
export const historyShown = (s: AppState) => inInspector(s) && s.historyOpen && !s.chatOpen;
export const chatShown = (s: AppState) => inInspector(s) && s.chatOpen;
export const toggleHistory = () => set(historyShown(app.getState()) ? { historyOpen: false } : { historyOpen: true, chatOpen: false, inspectorOpen: true, page: "diagram" });
export const toggleChat = () => set(chatShown(app.getState()) ? { chatOpen: false } : { chatOpen: true, historyOpen: false, inspectorOpen: true, page: "diagram" });
export const toggleCode = () => set({ codeOpen: !(app.getState().page === "diagram" && app.getState().codeOpen), page: "diagram" });
export const toggleProblems = () => set({ problemsOpen: !(app.getState().page === "diagram" && app.getState().problemsOpen), page: "diagram" });

/** Open a view in the diagram page, tracking tabs and Back/Forward history. */
export function openViewTab(id: Id, opts?: { from?: Id; replaceHistory?: boolean }) {
  if (!model.state.views[id]) return;
  const s = app.getState();
  const openTabs = s.openTabs.includes(id) ? s.openTabs : [...s.openTabs, id];
  let navHistory = s.navHistory.slice(0, s.navIndex + 1);
  let navIndex = s.navIndex;
  if (opts?.replaceHistory && navIndex >= 0) {
    navHistory[navIndex] = id;
  } else if (navHistory[navHistory.length - 1] !== id) {
    navHistory = [...navHistory, id].slice(-100);
    navIndex = navHistory.length - 1;
  }
  const cameFrom = opts?.from ? { ...s.cameFrom, [id]: opts.from } : s.cameFrom;
  const zoom = s.viewports[id]?.zoom ?? 1;
  set({ activeView: id, page: "diagram", openTabs, navHistory, navIndex, cameFrom, zoom });
}

export function closeViewTab(id: Id) {
  const s = app.getState();
  const idx = s.openTabs.indexOf(id);
  if (idx < 0) return;
  const openTabs = s.openTabs.filter((x) => x !== id);
  let activeView = s.activeView;
  if (activeView === id) {
    activeView = openTabs[idx] ?? openTabs[idx - 1] ?? Object.keys(model.state.views).find((v) => v !== id);
    if (activeView && !openTabs.includes(activeView)) openTabs.push(activeView);
  }
  set({ openTabs, activeView, ...(activeView ? { zoom: s.viewports[activeView]?.zoom ?? 1 } : {}) });
}

export function navBack() {
  const s = app.getState();
  for (let i = s.navIndex - 1; i >= 0; i--) {
    const id = s.navHistory[i];
    if (model.state.views[id]) {
      const openTabs = s.openTabs.includes(id) ? s.openTabs : [...s.openTabs, id];
      set({ activeView: id, page: "diagram", navIndex: i, openTabs, zoom: s.viewports[id]?.zoom ?? 1 });
      select();
      return;
    }
  }
}

export function navForward() {
  const s = app.getState();
  for (let i = s.navIndex + 1; i < s.navHistory.length; i++) {
    const id = s.navHistory[i];
    if (model.state.views[id]) {
      const openTabs = s.openTabs.includes(id) ? s.openTabs : [...s.openTabs, id];
      set({ activeView: id, page: "diagram", navIndex: i, openTabs, zoom: s.viewports[id]?.zoom ?? 1 });
      select();
      return;
    }
  }
}

export function saveViewport(viewId: Id, viewport: Viewport) {
  const s = app.getState();
  const cur = s.viewports;
  const prev = cur[viewId];
  const sameVp = prev && Math.abs(prev.x - viewport.x) < 1 && Math.abs(prev.y - viewport.y) < 1 && Math.abs(prev.zoom - viewport.zoom) < 0.001;
  if (sameVp && (s.activeView !== viewId || Math.abs(s.zoom - viewport.zoom) < 0.001)) return;
  set({
    viewports: { ...cur, [viewId]: viewport },
    ...(s.activeView === viewId ? { zoom: viewport.zoom } : {}),
  });
}

/** All model edits go through here so undo can restore which view was showing. */
export function dispatch(commands: Command | Command[], label?: string, opts: DispatchOptions = {}) {
  const s = app.getState();
  model.dispatch(commands, { label, context: { view: s.activeView, page: s.page }, ...opts });
}

function restore(ctx: unknown) {
  const c = ctx as { view?: Id; page?: Page } | undefined;
  if (c?.view && model.state.views[c.view]) {
    openViewTab(c.view);
    if (c.page) set({ page: c.page });
    return;
  }
  const s = app.getState();
  const validTabs = s.openTabs.filter((id) => model.state.views[id]);
  if (s.activeView && !model.state.views[s.activeView]) {
    const next = validTabs[0] ?? Object.keys(model.state.views)[0];
    set({ activeView: next, openTabs: next && !validTabs.length ? [next] : validTabs });
  } else if (!s.activeView && s.page === "diagram" && Object.keys(model.state.views).length) {
    // e.g. redoing an import made in an empty workspace: show the view it brings back
    openViewTab(validTabs[0] ?? Object.keys(model.state.views)[0]);
  } else if (validTabs.length !== s.openTabs.length) {
    set({ openTabs: validTabs });
  }
}
type UndoContext = { view?: Id; page?: Page; selectionAfter?: AppState["selection"] };
/** Undo remembers what was selected after the change, so redo can bring the inspector back to it. */
export const undo = () => {
  const selection = app.getState().selection;
  const ctx = model.undo() as UndoContext | undefined;
  if (ctx && typeof ctx === "object") ctx.selectionAfter = selection;
  restore(ctx);
};
export const redo = () => {
  const ctx = model.redo() as UndoContext | undefined;
  restore(ctx);
  const after = ctx?.selectionAfter;
  if (after) {
    const ws = model.state;
    const elements = after.elements.filter((id) => ws.elements[id]);
    const relationships = after.relationships.filter((id) => ws.relationships[id]);
    if (elements.length || relationships.length) select(elements, relationships);
  }
};

let persister: Persister | undefined;
let unwatch: (() => void) | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** The last queued piece of work on the workspace folder. */
let folderWork: Promise<unknown> = Promise.resolve();
let editSeq = 0;
let savedSeq = 0;
let workspaceSession = 0;
/** Which workspace saved versions belong to: "folder:<path>" or "store:<name>". */
let versionKey: string | undefined;

export const currentVersionKey = () => versionKey;

export function currentWorkspaceSession() {
  return workspaceSession;
}

/**
 * Run work on the workspace folder after whatever is already queued. Saves, reloads and conflict
 * choices take turns, so a reload never reads files that a save is halfway through writing.
 */
function queueFolderWork<T>(work: () => Promise<T>): Promise<T> {
  const run = folderWork.then(work, work);
  folderWork = run.catch(() => undefined);
  return run;
}

export function saveNow(): Promise<boolean> {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const p = persister;
  if (!p) return Promise.resolve(true);
  const session = workspaceSession;
  set({ saveState: "saving", saveError: undefined });
  return queueFolderWork(async () => {
    if (session !== workspaceSession || p !== persister) return true;
    const snapshot = model.state;
    const snapshotSeq = editSeq;
    try {
      await p.save(snapshot);
      if (session !== workspaceSession || p !== persister) return true;
      savedSeq = Math.max(savedSeq, snapshotSeq);
      // Our side of an unresolved conflict is not in the folder, so it is kept as a saved version.
      const conflicted = app.getState().conflicts.length > 0;
      if (versionKey) void recordVersion(versionKey, snapshot, conflicted ? "unsaved" : "autosave");
      if (conflicted && editSeq === snapshotSeq) {
        set({ saveState: "dirty", saveError: undefined });
      } else if (editSeq === snapshotSeq) {
        set({ saveState: "saved", saveError: undefined });
      } else {
        set({ saveState: "dirty" });
        if (!saveTimer) saveTimer = setTimeout(() => void saveNow(), 500);
      }
      return true;
    } catch (e) {
      const msg = explainFsError(e);
      console.error(e);
      recordDiagnostic("error", `Save failed: ${msg}`);
      // Keep the edits on this computer even though the folder refused them, so they can be recovered.
      if (versionKey && session === workspaceSession) void recordVersion(versionKey, snapshot, "unsaved");
      if (session === workspaceSession && p === persister) {
        set({ saveState: "error", saveError: msg });
        toast(t("Could not save: {error}", { error: msg }), "danger");
      }
      return false;
    }
  });
}

// Nothing that no longer exists stays selected (undoing a creation or an import, a deletion, a reload from disk).
model.subscribe(() => {
  const cur = app.getState().selection;
  const elements = cur.elements.filter((id) => model.state.elements[id]);
  const relationships = cur.relationships.filter((id) => model.state.relationships[id]);
  if (elements.length !== cur.elements.length || relationships.length !== cur.relationships.length) set({ selection: { elements, relationships } });
});

// The canvas, its selection count and the inspector agree: when the diagram page shows a view (opened
// by discovery, an overlay, a link from another page…), only what that view places stays selected, so
// an edit in the inspector never lands on an element the canvas does not show (#84).
app.subscribe((s, prev) => {
  if (s.page !== "diagram" || !s.activeView || (s.activeView === prev.activeView && prev.page === "diagram")) return;
  const view = model.state.views[s.activeView];
  if (!view) return;
  const cur = s.selection;
  const placed = new Set(view.nodes.map((n) => n.element));
  const drawn = new Set(view.edges.map((e) => e.relationship));
  const elements = cur.elements.filter((id) => placed.has(id));
  const relationships = cur.relationships.filter((id) => drawn.has(id));
  if (elements.length !== cur.elements.length || relationships.length !== cur.relationships.length) set({ selection: { elements, relationships } });
});

// An analysis drawn over the diagrams follows the model: recomputed after each change (an edit, undo,
// a reload), and cleared once nothing is left to mark.
model.subscribe((ws) => {
  const o = app.getState().overlay;
  if (!o?.rebuild) return;
  const next = o.rebuild(ws);
  set({ overlay: Object.keys(next.elements).length || Object.keys(next.relationships ?? {}).length ? { ...next, rebuild: o.rebuild } : undefined });
});

model.subscribe((_, change) => {
  if (change.origin === "external" || !persister) return;
  editSeq++;
  set({ saveState: "dirty", saveError: undefined });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), 500);
});

function onExternalChange(): Promise<void> {
  const p = persister;
  const session = workspaceSession;
  return queueFolderWork(() => reloadExternal(p, session));
}

async function reloadExternal(p: Persister | undefined, session: number) {
  if (!p || session !== workspaceSession || p !== persister) return;
  try {
    const change = await p.checkExternal(() => model.state);
    if (!change || session !== workspaceSession || p !== persister) return;
    model.dispatch({ type: "replace", workspace: change.workspace }, { silent: true });
    // Deferred conflicts stay deferred until there is something new to decide.
    const { conflicts: known, conflictsDeferred } = app.getState();
    const news = change.conflicts.some((c) => !known.some((k) => k.path === c.path && k.theirs === c.theirs));
    set({ conflicts: change.conflicts, conflictsDeferred: !news && conflictsDeferred && change.conflicts.length > 0, loadIssues: change.issues });
    if (!change.conflicts.length) toast(t("Reloaded changes from disk"), "info");
    const s = app.getState();
    const validTabs = s.openTabs.filter((id) => model.state.views[id]);
    const v = s.activeView;
    if (v && !model.state.views[v]) {
      const next = validTabs[0] ?? Object.keys(model.state.views)[0];
      set({ activeView: next, openTabs: next && !validTabs.length ? [next] : validTabs });
    } else if (validTabs.length !== s.openTabs.length) {
      set({ openTabs: validTabs });
    }
  } catch (e) {
    recordDiagnostic("error", `External reload failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Resolve a conflict by keeping our version (re-save) or taking theirs. Other conflicts stay as they are. */
export async function resolveConflict(path: string, take: "ours" | "theirs") {
  const p = persister;
  const shown = app.getState().conflicts.find((x) => x.path === path);
  if (!shown || !p) return;
  const resolved = await queueFolderWork(async () => {
    const conflicts = app.getState().conflicts;
    const c = conflicts.find((x) => x.path === path);
    // Changed on disk again since it was shown: the dialog now shows the new version to choose from.
    if (p !== persister || !c || c.theirs !== shown.theirs) return false;
    const remaining = conflicts.filter((x) => x !== c);
    if (take === "theirs") {
      const { workspace, issues } = p.withFile(model.state, path, c.theirs);
      model.dispatch({ type: "replace", workspace }, { silent: true });
      set({ loadIssues: [...app.getState().loadIssues.filter((i) => i.path !== path), ...issues] });
      if (issues.length) toast(t("{path} could not be read. It was left as it is on disk.", { path }), "warn");
    } else p.keepOurs(path);
    set({ conflicts: remaining, ...(remaining.length ? {} : { conflictsDeferred: false }) });
    return true;
  });
  if (resolved) await saveNow();
}

export async function tidyWorkspaceFiles() {
  const p = persister;
  if (!p) return;
  const { moved } = await queueFolderWork(() => p.tidyPaths(model.state));
  toast(moved.length ? t("Tidied {count} file name(s)", { count: moved.length }) : t("All file names are already tidy"), "ok");
}

/**
 * Keep a version of the workspace as opened, and if the previous session in it ended without closing
 * normally and left edits that never reached the folder, offer them for comparison and recovery.
 */
async function startVersionSession(key: string, ws: Workspace, session: number) {
  const unclean = beginSession(key);
  if (unclean) {
    const versions = await listVersions(key);
    const fromThen = versions.filter((v) => v.session === unclean.session);
    const lost = fromThen[0]?.reason === "unsaved" ? fromThen[0] : undefined;
    if (lost && session === workspaceSession) set({ resumeVersion: lost });
  }
  await recordVersion(key, ws, "session-start");
}

/** Replace the model with a saved version, as one undoable step. The current state is kept as a version first. */
export async function restoreVersion(id: number) {
  const key = versionKey;
  const found = await loadVersion(id);
  if (!found || !key || key !== versionKey) return;
  await recordVersion(key, model.state, "before-restore");
  dispatch({ type: "replace", workspace: found.workspace }, t("Restore saved version"));
  const s = app.getState();
  const validTabs = s.openTabs.filter((v) => model.state.views[v]);
  if (!s.activeView || !model.state.views[s.activeView]) {
    const next = validTabs[0] ?? Object.keys(model.state.views)[0];
    set({ activeView: next, openTabs: next && !validTabs.length ? [next] : validTabs });
  } else if (validTabs.length !== s.openTabs.length) set({ openTabs: validTabs });
  set({ resumeVersion: undefined, versionsOpen: undefined });
  toast(t("Restored the saved version. Undo brings back what you had."), "ok");
}

/** Everything saved? Tries once more, waiting at most a few seconds, before an exit. */
async function flushedForExit(): Promise<boolean> {
  if (editSeq <= savedSeq && app.getState().saveState === "saved") return true;
  const ok = await Promise.race([saveNow(), new Promise<boolean>((r) => setTimeout(() => r(false), 5000))]);
  return ok && editSeq <= savedSeq && app.getState().saveState === "saved";
}

/** Mark the session as ended cleanly and keep a final version. */
async function closeSession() {
  if (!versionKey) return;
  await Promise.race([recordVersion(versionKey, model.state, "session-end"), new Promise((r) => setTimeout(r, 1500))]);
  endSession(versionKey);
}

/** Quit without saving further. Unsaved edits are still kept as a saved version on this computer. */
export async function quitNow(opts: { discarding?: boolean } = {}) {
  // Our side of an unresolved conflict was not written to the folder either.
  if (versionKey && (opts.discarding || app.getState().conflicts.length)) await recordVersion(versionKey, model.state, "unsaved", { force: true });
  await closeSession();
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("app_quit");
  } else set({ closeConfirmOpen: false });
}

/** Quit (menu, Cmd+Q, Dock): save first; if that fails, keep the app open and ask. */
export async function requestQuit() {
  if (await flushedForExit()) return quitNow();
  set({ closeConfirmOpen: true });
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("app_quit_cancelled").catch(() => undefined);
  }
}

export async function openWorkspace(fs: WorkspaceFS, initial?: Workspace) {
  performance.mark("vastitecture:open-start");
  // Finish (or flush) the current workspace's save first, so a pending autosave can never write the
  // old model into the folder being opened, and never switch away silently if saving failed.
  const unsaved = () => !!persister && (app.getState().conflicts.length > 0 || editSeq > savedSeq || app.getState().saveState !== "saved");
  const saveCurrent = async () => {
    if (app.getState().conflicts.length) throw new Error(t("Some files changed on disk while you were editing them. Resolve the conflicts before switching workspace."));
    if (!(await saveNow())) throw new Error(t("Could not save the current workspace before switching. Fix or retry the save first."));
  };
  if (unsaved()) await saveCurrent();
  else await folderWork;

  // Stage load + initial write on a local Persister BEFORE mutating module state so a failed open
  // leaves the previous workspace intact.
  const nextPersister = new Persister(fs);
  const { workspace, issues } = await nextPersister.load();
  const ws = initial ?? workspace;
  if (initial) {
    try {
      await nextPersister.save(ws);
    } catch (e) {
      throw new Error(t("Could not write the workspace to {place}: {error}", { place: fs.label, error: explainFsError(e) }));
    }
  }

  // Reading a large or slow folder takes time, in which the current workspace can still be edited.
  // Nothing may wait between this check and the switch below.
  while (unsaved()) await saveCurrent();

  clearTimeout(saveTimer);
  saveTimer = undefined;
  unwatch?.();
  if (versionKey) endSession(versionKey);
  workspaceSession++;
  persister = nextPersister;
  versionKey = fs instanceof TauriFS ? `folder:${fs.root}` : fs instanceof LocalStorageFS ? `store:${fs.name}` : `other:${fs.label}`;
  void startVersionSession(versionKey, ws, workspaceSession);
  editSeq = 0;
  savedSeq = 0;
  model.reset(ws);
  for (const fn of resetListeners) fn();
  // Plugins shipped in the folder that is being closed must not see the one being opened.
  switchWorkspacePlugins(fs instanceof TauriFS ? fs.root : undefined);
  unwatch = fs.watch?.(() => void onExternalChange());
  if (fs instanceof LocalStorageFS) lastWorkspace.set(fs.name);
  else if (fs instanceof TauriFS) lastWorkspace.set(`folder:${fs.root}`);
  const firstView = Object.values(ws.views).sort((a, b) => a.name.localeCompare(b.name))[0]?.id;
  set({
    phase: "ready",
    fsLabel: fs.label,
    activeView: firstView,
    openTabs: firstView ? [firstView] : [],
    navHistory: firstView ? [firstView] : [],
    navIndex: firstView ? 0 : -1,
    viewports: {},
    zoom: 1,
    selection: { elements: [], relationships: [] },
    page: "diagram",
    saveState: "saved",
    saveError: undefined,
    closeConfirmOpen: false,
    overlay: undefined,
    cameFrom: {},
    loadIssues: issues,
    conflicts: [],
    conflictsDeferred: false,
    resumeVersion: undefined,
    versionsOpen: undefined,
    // Proposals and open items belong to the workspace they were made in.
    review: undefined,
    renaming: undefined,
    openAdr: undefined,
  });
  performance.mark("vastitecture:open-end");
  performance.measure("vastitecture:open", "vastitecture:open-start", "vastitecture:open-end");
}

export function blankWorkspace(name: string): Workspace {
  return { ...emptyWorkspace(name, [...registry.packs.keys()]), mappings: DEFAULT_MAPPINGS };
}

/** Never lose the last edits: flush pending autosave on reload/close, prompting if a save fails on exit. */
function flushOnExit() {
  window.addEventListener("beforeunload", (e) => {
    const { saveState, conflicts } = app.getState();
    if (editSeq > savedSeq || saveState !== "saved") {
      void saveNow();
      // Browser storage saves finish before the page goes. Writing to a folder does not, and a save that
      // failed or a conflict will not resolve itself: the browser asks before the edits are lost. (The
      // desktop app has its own question, in onCloseRequested.)
      if (!isTauri && (!(persister?.fs instanceof LocalStorageFS) || saveState === "error" || conflicts.length)) {
        e.preventDefault();
        e.returnValue = true;
      }
    }
    // Mark the session as ended normally if all is saved.
    else if (versionKey) endSession(versionKey);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && (editSeq > savedSeq || app.getState().saveState === "dirty")) void saveNow();
  });
  if (isTauri) {
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow().onCloseRequested(async (event) => {
        if (await flushedForExit()) return void (await closeSession());
        event.preventDefault();
        set({ closeConfirmOpen: true });
      }),
    );
    // Quit from the menu, Cmd+Q or the Dock: the native side waits for this to save, then quits.
    void import("@tauri-apps/api/event").then(({ listen }) => listen("app-quit-requested", () => void requestQuit()));
  }
}

let themeMediaBound = false;

export async function boot() {
  flushOnExit();
  if (!themeMediaBound) {
    themeMediaBound = true;
    darkMedia?.addEventListener?.("change", () => {
      if (app.getState().themePref !== "system") return;
      const effective = resolveTheme("system");
      document.documentElement.dataset.theme = effective;
      set({ theme: effective });
    });
  }
  await activateBuiltins();
  await (await import("./hostExporters")).activateHostExporters();
  document.documentElement.dataset.theme = app.getState().theme;
  let folderPath: string | undefined;
  if (isTauri) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      folderPath = (await invoke<string | null>("launch_path")) ?? undefined;
    } catch {
      /* ignore */
    }
  }
  const last = lastWorkspace.get();
  const initialFolder = folderPath ?? (last?.startsWith("folder:") ? last.slice(7) : undefined);
  // Reopen the CLI-provided or last-used folder workspace; if it has gone, fall back to app storage.
  if (initialFolder && isTauri) {
    try {
      await openWorkspace(new TauriFS(initialFolder));
      initDevMode();
      return;
    } catch (e) {
      console.error(e);
      setTimeout(() => toast(t("Could not reopen {path}: {error}", { path: initialFolder, error: explainFsError(e) }), "warn"), 500);
    }
  }
  const name = last && !last.startsWith("folder:") ? last : "sample";
  const fs = new LocalStorageFS(name);
  const existing = Object.keys(await fs.readAll()).length > 0;
  // Zero-config start: first launch opens the sample workspace.
  await openWorkspace(fs, existing ? undefined : buildSample());
  if (!isTauri) void loadInstalledPlugins();
  initDevMode();
}

export function setTheme(pref: ThemePref) {
  localStorage.setItem("vastitecture/theme", pref);
  const theme = resolveTheme(pref);
  const root = document.documentElement;
  // The colours of a plugin's theme are set on the page itself and would win over any other theme.
  for (const name of [...root.style]) if (name.startsWith("--")) root.style.removeProperty(name);
  root.dataset.theme = theme;
  set({ themePref: pref, theme });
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
  fullTextSearch,
};

/** The workspace file an entity is stored in, as last loaded or saved (`adr:<id>` for a decision). */
export const storedPath = (key: string): string | undefined => persister?.pathOf(key);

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
