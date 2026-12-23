import { app, model, navBack, navForward, openViewTab, redo, registry, saveNow, set, setTheme, tidyWorkspaceFiles, toast, toggleCode, toggleHistory, toggleInspector, toggleMinimap, toggleProblems, toggleSidebar, toggleSnapGrid, undo } from "./state";
import { alignSelection, addAnnotation, copySelection, cutSelection, deleteSelection, duplicateSelection, exportPng, exportSvg, pasteSelection, runLayout, selectedAnnotations } from "./ops";
import { collectDiagnostics } from "./diagnostics";
import { t } from "./i18n";
import { pages } from "./pages/registry";
import { isTauri } from "./platform";
import { checkForUpdate } from "./updates";

export interface AppCommand {
  id: string;
  label: string;
  keys?: string;
  run(): void | Promise<void>;
}

const extra: (() => AppCommand[])[] = [];
/** Feature modules contribute their own commands (importers, exporters, pages). */
export const contributeCommands = (fn: () => AppCommand[]) => void extra.push(fn);

/** Every action in the app, for the command palette and keyboard shortcuts. */
export function commands(): AppCommand[] {
  const s = app.getState();
  const v = s.activeView;
  const list: AppCommand[] = [
    { id: "undo", label: t("Undo"), keys: "Mod+Z", run: undo },
    { id: "redo", label: t("Redo"), keys: "Mod+Shift+Z", run: redo },
    { id: "history", label: t("Toggle edit history"), run: toggleHistory },
    { id: "save", label: t("Save now"), keys: "Mod+S", run: async () => void (await saveNow()) },
    { id: "versions", label: t("Compare saved versions…"), run: () => set({ versionsOpen: true }) },
    { id: "search", label: t("Search everything"), keys: "Mod+P", run: () => set({ searchOpen: true }) },
    { id: "shortcuts", label: t("Keyboard shortcuts"), keys: "?", run: () => set({ shortcutsOpen: !app.getState().shortcutsOpen }) },
    { id: "back", label: t("Back to previous view"), keys: "Alt+Left", run: navBack },
    { id: "forward", label: t("Forward to next view"), keys: "Alt+Right", run: navForward },
    { id: "about", label: t("About Vastitecture"), run: () => void window.dispatchEvent(new CustomEvent("vastitecture:about")) },
    { id: "new-workspace", label: t("New or open workspace…"), run: () => set({ newOpen: true }) },
    { id: "tidy-files", label: t("Tidy workspace file names"), run: () => tidyWorkspaceFiles() },
    {
      id: "diagnostics",
      label: t("Copy diagnostics"),
      async run() {
        const text = await collectDiagnostics({
          elements: Object.keys(model.state.elements).length,
          relationships: Object.keys(model.state.relationships).length,
          views: Object.keys(model.state.views).length,
        });
        await navigator.clipboard.writeText(text);
        toast(t("Copied diagnostics"), "ok");
      },
    },
    { id: "theme", label: s.theme === "dark" ? t("Switch to light theme") : t("Switch to dark theme"), run: () => setTheme(s.theme === "dark" ? "light" : "dark") },
    { id: "toggle-sidebar", label: t("Toggle sidebar"), keys: "Mod+\\", run: () => toggleSidebar() },
    { id: "toggle-inspector", label: t("Toggle inspector"), keys: "Mod+Shift+\\", run: () => toggleInspector() },
    { id: "toggle-minimap", label: t("Toggle minimap"), run: () => toggleMinimap() },
    { id: "toggle-snap", label: t("Toggle snap grid"), run: () => toggleSnapGrid() },
    { id: "code", label: t("Toggle diagram as code"), keys: "Mod+E", run: toggleCode },
    { id: "problems", label: t("Toggle problems panel"), keys: "Mod+J", run: toggleProblems },
    { id: "present", label: t("Toggle presentation mode"), keys: "Mod+Shift+P", run: () => set({ presenting: !s.presenting }) },
    { id: "focus", label: t("Toggle focus mode"), run: () => set({ focus: !s.focus }) },
    { id: "impact-used", label: t("Impact highlight: what depends on the selection"), run: () => set({ impact: s.impact === "usedBy" ? null : "usedBy" }) },
    { id: "impact-deps", label: t("Impact highlight: what the selection depends on"), run: () => set({ impact: s.impact === "dependsOn" ? null : "dependsOn" }) },
    { id: "fit", label: t("Zoom to fit"), keys: "Mod+0", run: () => void window.dispatchEvent(new CustomEvent("vastitecture:fit")) },
    { id: "copy", label: t("Copy selection"), keys: "Mod+C", run: () => void copySelection(selectedAnnotations()) },
    { id: "cut", label: t("Cut selection"), keys: "Mod+X", run: () => cutSelection(selectedAnnotations()) },
    { id: "paste", label: t("Paste"), keys: "Mod+V", run: () => pasteSelection() },
    { id: "duplicate", label: t("Duplicate selection"), keys: "Mod+D", run: () => duplicateSelection(selectedAnnotations()) },
    { id: "delete", label: t("Delete selection"), run: () => deleteSelection() },
    { id: "delete-model", label: t("Delete selection from the model"), run: () => deleteSelection(true) },
    ...(["left", "right", "top", "bottom", "hcenter", "vcenter", "hspace", "vspace"] as const).map((m) => ({
      id: "align-" + m,
      label: { left: t("Align left"), right: t("Align right"), top: t("Align top"), bottom: t("Align bottom"), hcenter: t("Align centres horizontally"), vcenter: t("Align centres vertically"), hspace: t("Distribute horizontally"), vspace: t("Distribute vertically") }[m],
      run: () => alignSelection(m),
    })),
    { id: "go-diagram", label: t("Go to diagrams"), run: () => set({ page: "diagram" }) },
    ...pages.map((p) => ({ id: "go-" + p.id, label: t("Go to {page}", { page: p.label() }), run: () => set({ page: p.id }) })),
    ...Object.values(model.state.views).map((view) => ({ id: "view-" + view.id, label: t("Open view: {name}", { name: view.name }), run: () => openViewTab(view.id) })),
  ];
  if (v) {
    list.push(
      ...[...registry.layouts.values()].map((l) => ({ id: "layout-" + l.id, label: t("Auto-layout: {name}", { name: l.label }), run: () => runLayout(v, l.id) })),
      { id: "export-svg", label: t("Export view as SVG"), run: () => exportSvg(v) },
      { id: "export-png", label: t("Export view as PNG"), run: () => exportPng(v) },
      { id: "note", label: t("Add note"), run: () => addAnnotation(v, "note", { x: 40, y: 40 }) },
      { id: "group-ann", label: t("Add annotation group"), run: () => addAnnotation(v, "group", { x: 40, y: 40 }) },
    );
  }
  for (const th of registry.themes.values())
    list.push({
      id: "theme-" + th.id,
      label: t("Theme: {name}", { name: th.label }),
      run: () => {
        setTheme(th.dark ? "dark" : "light");
        for (const [k, v] of Object.entries(th.vars)) if (safeThemeVar(k, v)) document.documentElement.style.setProperty(k, v);
      },
    });
  if (isTauri)
    list.push({
      id: "updates",
      label: t("Check for updates"),
      async run() {
        try {
          const update = await checkForUpdate();
          if (!update) return toast(t("You have the latest version"), "ok");
          toast(t("Downloading version {version}…", { version: update.version }), "info");
          await update.downloadAndInstall();
          toast(t("Version {version} is installed. Restart Vastitecture to use it.", { version: update.version }), "ok");
        } catch (e) {
          toast(t("Could not check for updates: {error}", { error: e instanceof Error ? e.message : String(e) }), "danger");
        }
      },
    });
  for (const fn of extra) list.push(...fn());
  return list;
}

/** Keys that change the model: they do nothing while presenting (C, copy, is not one of them). */
const EDIT_KEYS = ["z", "y", "x", "v", "d"];

/** Global keyboard shortcuts. Returns true when handled. */
export function handleShortcut(e: KeyboardEvent): boolean {
  const s = app.getState();
  const inField = (e.target as HTMLElement)?.closest?.("input, textarea, select, [contenteditable], .monaco-editor");
  // Behind an open dialog nothing may change or open. Its own shortcut still closes it.
  const dialog = !!document.querySelector("[role='dialog'], [role='alertdialog']");
  if (e.altKey && !e.ctrlKey && !e.metaKey && !inField && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    if (!dialog) (e.key === "ArrowLeft" ? navBack : navForward)();
    return true;
  }
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) {
    if (e.key === "Escape" && s.presenting && !dialog) return (set({ presenting: false }), true);
    if (!inField && !e.altKey && e.key === "?" && (!dialog || s.shortcutsOpen)) return (set({ shortcutsOpen: !s.shortcutsOpen }), true);
    return false;
  }
  const k = e.key.toLowerCase();
  if (k === "k") return (!dialog || s.commandOpen ? set({ commandOpen: !s.commandOpen }) : undefined, true);
  if (k === "s") return (void saveNow(), true);
  if (k === "p" && !e.shiftKey) return (!dialog || s.searchOpen ? set({ searchOpen: !s.searchOpen }) : undefined, true);
  if (inField) return false;
  // Copying selected text works anywhere.
  if (k === "c" && window.getSelection()?.toString()) return false;
  const combo = `Mod+${e.shiftKey ? "Shift+" : ""}${k.toUpperCase()}`;
  // Still handled, so that the browser does not act on the key instead (print, bookmark, close the tab).
  if (dialog) return k === "y" || commands().some((c) => c.keys === combo);
  if (s.presenting && EDIT_KEYS.includes(k)) return true;
  if (e.code === "Backslash" || e.key === "\\" || e.key === "|") {
    if (e.shiftKey) toggleInspector();
    else toggleSidebar();
    return true;
  }
  if (["c", "x", "v", "d"].includes(k) && (s.page !== "diagram" || !s.activeView)) return false;
  if (k === "y") return (redo(), true);
  const cmd = commands().find((c) => c.keys === combo);
  if (!cmd) return false;
  void cmd.run();
  return true;
}

/**
 * A plugin theme may set only CSS custom properties, to plain values: colours, lengths, numbers and font
 * names. Nothing that loads a resource (url(), image-set(), @import) or escapes the declaration.
 */
export function safeThemeVar(name: string, value: unknown): boolean {
  return /^--[a-zA-Z0-9-]{1,64}$/.test(name) && typeof value === "string" && value.length <= 200 && /^[\w\s#%.,()'"+-]*$/.test(value) && !/(url|image|image-set|cross-fade|element|paint|src)\s*\(/i.test(value);
}
