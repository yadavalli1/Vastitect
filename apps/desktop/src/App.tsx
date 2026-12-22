import { Fragment, Suspense, lazy, useEffect, useState } from "react";
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround, AlignStartHorizontal, AlignStartVertical,
  AlignVerticalSpaceAround, ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight, CircleAlert, CircleHelp, ClipboardPaste, CodeXml, Command, Download,
  FileCode2, FileJson, FileSpreadsheet, FileText, FileUp, Focus, History, ImageDown, Info, Keyboard, Magnet, Map as MapIcon, Maximize, MessageSquare, Moon, Network, OctagonAlert, PanelLeft, PanelRight, Presentation, Redo2, RefreshCw, Search, Shapes, Sun, TriangleAlert, Undo2, Upload, X, type LucideIcon,
} from "lucide-react";
import { Button, EmptyState, IconButton, MOD, Menu, PageHeader, ResizeHandle, Tooltip, TooltipProvider } from "./ui";
import type { Id } from "@vastitecture/core";
import { app, closeViewTab, model, navBack, navForward, openViewTab, redo, registry, saveNow, select, set, setTheme, toast, toggleInspector, toggleMinimap, toggleSidebar, toggleSnapGrid, undo, useApp, useModel, useRegistryVersion } from "./state";
import { exportPng, exportSvg, registerLayouts, runLayout, alignSelection } from "./ops";
import { handleShortcut } from "./commands";
import { Canvas } from "./canvas/Canvas";
import { Sidebar } from "./panels/Sidebar";
import { Properties } from "./panels/Properties";
import { Problems, useProblems } from "./panels/Problems";
import { CommandPalette } from "./panels/CommandPalette";
import { SearchDialog } from "./panels/Search";
import { HistoryPanel } from "./panels/History";
import { AboutDialog, CloseConfirmDialog, ConflictDialog, Modal, ReviewDialog, WorkspaceDialog } from "./panels/Dialogs";
import { ShortcutsDialog } from "./panels/ShortcutsDialog";
import { VersionsDialog } from "./panels/Versions";
import { BrandMark } from "./BrandMark";
import { pages } from "./pages/registry";
import "./pages";
import { PluginApproval } from "./pluginHostUi";
import { ErrorBoundary } from "./ErrorBoundary";
import { collectDiagnostics } from "./diagnostics";
import { isTauri } from "./platform";
import { extensions } from "./extensions";
import { t } from "./i18n";
import { importFiles, importInputs, runExporter } from "./io";

const LazyCode = lazy(() => import("./panels/CodePane"));
const ChatPanel = lazy(async () => ({ default: (await import("./panels/Chat")).ChatPanel }));
extensions.codePane = ({ viewId, width }) => (
  <Suspense fallback={<div className="panel border-l" style={{ width: width ?? 420, padding: 12 }}>{t("Loading editor…")}</div>}>
    <LazyCode key={viewId} viewId={viewId} width={width} />
  </Suspense>
);

interface LayoutPrefs {
  sidebar: number;
  right: number;
  code: number;
  problems: number;
}
const DEFAULT_LAYOUT: LayoutPrefs = { sidebar: 264, right: 290, code: 420, problems: 190 };
function loadLayout(): LayoutPrefs {
  try {
    return { ...DEFAULT_LAYOUT, ...JSON.parse(localStorage.getItem("vastitecture/layout") ?? "{}") };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** Paste a Mermaid block, DSL or any other supported text to import it. */
function PasteImport({ onClose }: { onClose(): void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // The dialog stays open with the text when it cannot be read, so it can be corrected (#53, #77).
  // Leading blank lines are dropped: an XML declaration must be the very first thing (#78).
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    const errors = await importInputs([{ name: "pasted.txt", text: text.replace(/^\s+/, "") }], undefined, { quiet: true });
    setBusy(false);
    if (errors.length) setError(errors.join("\n"));
    else onClose();
  };
  return (
    <Modal
      title={t("Import from pasted text")}
      onClose={onClose}
      description={t("Paste Structurizr DSL, Mermaid, PlantUML, CML, YAML or JSON. The format is detected automatically.")}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" disabled={!text.trim() || busy} onClick={() => void submit()}>
            {t("Import")}
          </Button>
        </>
      }
    >
      <textarea
        className="input"
        aria-label={t("Text to import")}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "paste-error" : undefined}
        style={{ minHeight: 260, fontFamily: "var(--mono)" }}
        value={text}
        onChange={(e) => (setText(e.target.value), setError(undefined))}
        // Code, not prose: no smart dashes or quotes, which would break arrows like -->.
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        autoFocus
      />
      {error && (
        <div id="paste-error" role="alert" className="callout danger" data-testid="paste-error" style={{ whiteSpace: "pre-wrap", marginTop: 8 }}>
          {error}
        </div>
      )}
    </Modal>
  );
}

registerLayouts();

/** Breadcrumbs: follow the view's subject up the containment chain to views that drill into its ancestors. */
function Breadcrumbs({ viewId }: { viewId: Id }) {
  const views = useModel((ws) => ws.views);
  const cameFrom = useApp((st) => st.cameFrom);
  const view = views[viewId];
  if (!view) return null;
  // Walk up: the view we drilled in from, else a view that shows this view's subject as a plain (unexpanded) node.
  const crumbs: { id: Id; name: string }[] = [];
  const seen = new Set<Id>([viewId]);
  for (let cur = view; cur.subject && crumbs.length < 8; ) {
    const from = cameFrom[cur.id] && views[cameFrom[cur.id]] ? views[cameFrom[cur.id]] : undefined;
    const subject = cur.subject;
    const up =
      from ??
      Object.values(views)
        .filter((v) => v.notation === cur.notation && !seen.has(v.id) && v.nodes.some((n) => n.element === subject) && !v.nodes.some((n) => n.parent === subject))
        .sort((a, b) => Number(!!a.subject) - Number(!!b.subject) || a.name.localeCompare(b.name))[0];
    if (!up || seen.has(up.id)) break;
    seen.add(up.id);
    crumbs.unshift({ id: up.id, name: up.name });
    cur = up;
  }
  return (
    <nav className="flex items-center gap-1" aria-label={t("Breadcrumbs")} data-testid="breadcrumbs" style={{ minWidth: 0, overflow: "hidden" }}>
      {crumbs.map((c) => (
        <span key={c.id} className="flex items-center gap-1">
          <button className="btn ghost sm" onClick={() => (openViewTab(c.id), select())}>{c.name}</button>
          <ChevronRight size={14} strokeWidth={1.8} className="faint" aria-hidden />
        </span>
      ))}
      <strong style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", paddingLeft: crumbs.length ? 2 : 0 }}>{view.name}</strong>
      <span className="badge" style={{ marginLeft: 6 }}>{registry.viewpoint(view.notation, view.viewpoint)?.name ?? registry.packs.get(view.notation)?.name ?? view.notation}</span>
    </nav>
  );
}

/** Open view tabs + Back/Forward navigation strip. */
function ViewTabs() {
  const views = useModel((ws) => ws.views);
  const openTabs = useApp((s) => s.openTabs);
  const activeView = useApp((s) => s.activeView);
  const navHistory = useApp((s) => s.navHistory);
  const navIndex = useApp((s) => s.navIndex);
  const tabs = openTabs.filter((id) => views[id]);
  if (!tabs.length) return null;
  const canBack = navHistory.slice(0, navIndex).some((id) => views[id]);
  const canForward = navHistory.slice(navIndex + 1).some((id) => views[id]);
  return (
    <div className="view-tabs chrome" role="region" aria-label={t("Open tabs")} data-testid="view-tabs">
      <IconButton size="sm" icon={ArrowLeft} label={t("Back to previous view")} shortcut="Alt+←" disabled={!canBack} onClick={navBack} />
      <IconButton size="sm" icon={ArrowRight} label={t("Forward to next view")} shortcut="Alt+→" disabled={!canForward} onClick={navForward} />
      <span className="toolbar-sep" />
      <div className="view-tabs-list">
        {tabs.map((id) => {
          const v = views[id];
          const active = id === activeView;
          return (
            <div
              key={id}
              className="view-tab"
              data-active={active || undefined}
              data-view-tab={id}
              // Middle-click closes a tab, as in browsers. mouseup rather than auxclick: WebKit's
              // auxclick support varies, and mousedown's default would start autoscroll.
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onMouseUp={(e) => {
                if (e.button !== 1) return;
                e.preventDefault();
                closeViewTab(id);
              }}
            >
              <button type="button" className="view-tab-btn" aria-current={active ? "page" : undefined} onClick={() => (openViewTab(id), select())}>
                <span className="view-tab-title">{v.name}</span>
              </button>
              <button type="button" className="view-tab-close" aria-label={t("Close tab {name}", { name: v.name })} onClick={() => closeViewTab(id)}>
                <X size={12} strokeWidth={1.8} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const ALIGN: [string, string, LucideIcon][] = [
  ["left", "Align left", AlignStartVertical],
  ["hcenter", "Align centres horizontally", AlignCenterVertical],
  ["right", "Align right", AlignEndVertical],
  ["top", "Align top", AlignStartHorizontal],
  ["vcenter", "Align centres vertically", AlignCenterHorizontal],
  ["bottom", "Align bottom", AlignEndHorizontal],
  ["hspace", "Distribute horizontally", AlignHorizontalSpaceAround],
  ["vspace", "Distribute vertically", AlignVerticalSpaceAround],
];

function ImportMenu() {
  return (
    <Menu
      label={t("Import")}
      trigger={<Button variant="ghost" icon={Upload}>{t("Import")}</Button>}
      items={[
        { label: t("Import files…"), icon: FileUp, onSelect: () => void importFiles() },
        { label: t("Paste text…"), icon: ClipboardPaste, onSelect: () => window.dispatchEvent(new CustomEvent("vastitecture:paste-import")) },
      ]}
    />
  );
}

function exporterIcon(id: string, label: string): LucideIcon {
  const key = `${id} ${label}`.toLowerCase();
  if (key.includes("pdf") || key.includes("markdown") || key.includes("html") || key.includes("report")) return FileText;
  if (key.includes("csv") || key.includes("excel") || key.includes("xlsx") || key.includes("catalog")) return FileSpreadsheet;
  if (key.includes("json")) return FileJson;
  if (key.includes("dsl") || key.includes("mermaid") || key.includes("plantuml") || key.includes("structurizr")) return FileCode2;
  return Download;
}

function ExportMenu() {
  useRegistryVersion();
  const v = useApp((s) => s.activeView);
  const onDiagram = useApp((s) => s.page === "diagram");
  const exporters = [...registry.exporters.values()];
  const item = (x: (typeof exporters)[number]) => ({
    label: x.label,
    icon: exporterIcon(x.id, x.label),
    disabled: x.scope === "view" && !(onDiagram && v),
    onSelect: () => void runExporter(x),
  });
  return (
    <Menu
      label={t("Export")}
      align="end"
      trigger={<Button variant="ghost" icon={Download} aria-label={t("Export")}>{t("Export")}</Button>}
      items={[
        { heading: t("This view") },
        { label: t("SVG image"), icon: FileCode2, disabled: !(onDiagram && v), onSelect: () => v && void exportSvg(v) },
        { label: t("PNG image"), icon: ImageDown, disabled: !(onDiagram && v), onSelect: () => v && void exportPng(v) },
        ...exporters.filter((x) => x.scope === "view").map(item),
        "separator",
        { heading: t("Whole workspace") },
        ...exporters.filter((x) => x.scope === "workspace").map(item),
      ]}
    />
  );
}

function TitleBar({ problemCount, infoCount }: { problemCount: number; infoCount: number }) {
  const s = useApp();
  const name = useModel((ws) => ws.name);
  useModel((ws) => ws); // refresh undo/redo availability
  const saveLabel = { saved: t("Saved"), dirty: t("Unsaved changes"), saving: t("Saving…"), error: t("Save failed") }[s.saveState];
  const where = s.fsLabel.startsWith("browser:") ? t("Kept inside the app") : s.fsLabel;
  return (
    <header className="titlebar chrome" role="toolbar" aria-label={t("Main toolbar")}>
      <span className="brand" aria-hidden><BrandMark size={22} /></span>
      <Tooltip label={where}>
        <button type="button" className="btn ghost ws-switch" onClick={() => set({ newOpen: true })} aria-label={t("Workspace: {name}", { name })}>
          <span className="name"><strong>{name}</strong></span>
          <ChevronDown size={14} strokeWidth={1.8} className="faint" aria-hidden />
        </button>
      </Tooltip>
      <span className="save-status">
        <span className={`save-dot ${s.saveState}`} aria-hidden />
        <span data-testid="save-state">{saveLabel}</span>
      </span>
      <div className="btn-group">
        <IconButton icon={Undo2} label={t("Undo")} shortcut={`${MOD}Z`} onClick={undo} disabled={!model.canUndo} />
        <IconButton icon={Redo2} label={t("Redo")} shortcut={`${MOD}⇧Z`} onClick={redo} disabled={!model.canRedo} />
        <IconButton
          icon={History}
          label={t("Edit history")}
          pressed={s.historyOpen && !s.chatOpen && s.inspectorOpen}
          onClick={() => {
            const next = !(s.historyOpen && s.inspectorOpen);
            set({ historyOpen: next, ...(next ? { chatOpen: false, inspectorOpen: true, page: "diagram" } : {}) });
          }}
        />
      </div>
      <span style={{ flex: 1 }} />
      <button type="button" className="searchbar" onClick={() => set({ searchOpen: true })} aria-label={t("Search")}>
        <Search size={14} strokeWidth={1.8} aria-hidden />
        <span>{t("Search the model…")}</span>
        <span className="kbd">{MOD}P</span>
      </button>
      <span style={{ flex: 1 }} />
      <ImportMenu />
      <ExportMenu />
      <span className="toolbar-sep" />
      <IconButton
        icon={CircleAlert}
        // The badge counts errors and warnings; the label gives the same total as the Problems panel.
        label={infoCount ? t("Problems ({count}): {issues} errors and warnings, {info} info", { count: problemCount + infoCount, issues: problemCount, info: infoCount }) : t("Problems ({count})", { count: problemCount })}
        pressed={s.problemsOpen}
        onClick={() => set({ problemsOpen: !s.problemsOpen, page: "diagram" })}
        badge={problemCount ? <span className="count danger" style={{ position: "absolute", top: -3, right: -5, transform: "scale(.85)" }}>{problemCount}</span> : undefined}
      />
      <IconButton
        icon={MessageSquare}
        label={t("Assistant chat")}
        pressed={s.chatOpen && s.inspectorOpen}
        onClick={() => {
          const next = !(s.chatOpen && s.inspectorOpen);
          set({ chatOpen: next, ...(next ? { historyOpen: false, inspectorOpen: true } : {}) });
        }}
      />
      <IconButton icon={s.theme === "dark" ? Sun : Moon} label={t("Toggle theme")} onClick={() => setTheme(s.theme === "dark" ? "light" : "dark")} />
      <Menu
        label={t("Help")}
        align="end"
        trigger={<IconButton icon={CircleHelp} label={t("Help")} />}
        items={[
          { label: t("Command palette"), icon: Command, shortcut: `${MOD}K`, onSelect: () => set({ commandOpen: true }) },
          { label: t("Search"), icon: Search, shortcut: `${MOD}P`, onSelect: () => set({ searchOpen: true }) },
          { label: t("Keyboard shortcuts"), icon: Keyboard, shortcut: "?", onSelect: () => set({ shortcutsOpen: true }) },
          "separator",
          { label: t("About Vastitecture"), icon: Info, onSelect: () => window.dispatchEvent(new CustomEvent("vastitecture:about")) },
        ]}
      />
    </header>
  );
}

/** Tools for the open diagram: layout, alignment, impact highlighting, code and presentation. */
function DiagramBar({ viewId }: { viewId: Id }) {
  const s = useApp();
  useRegistryVersion();
  return (
    <div className="subbar chrome" role="toolbar" aria-label={t("Diagram tools")}>
      <Breadcrumbs viewId={viewId} />
      <Menu
        label={t("Auto-layout")}
        align="end"
        trigger={<Button variant="ghost" size="sm" icon={Network} aria-label={t("Auto-layout")}>{t("Layout")}</Button>}
        items={[...registry.layouts.values()].map((l) => ({ label: l.label, onSelect: () => void runLayout(viewId, l.id) }))}
      />
      <Menu
        label={t("Align")}
        align="end"
        trigger={<Button variant="ghost" size="sm" icon={AlignStartVertical} aria-label={t("Align")}>{t("Align")}</Button>}
        items={ALIGN.flatMap(([id, label, icon], i) => [...(i === 6 ? ["separator" as const] : []), { label: t(label), icon, onSelect: () => alignSelection(id as never) }])}
      />
      <IconButton size="sm" icon={Maximize} label={t("Fit")} shortcut={`${MOD}0`} onClick={() => window.dispatchEvent(new CustomEvent("vastitecture:fit"))} />
      <span className="toolbar-sep" />
      <IconButton size="sm" icon={ArrowUpRight} label={t("Used by")} pressed={s.impact === "usedBy"} onClick={() => set({ impact: s.impact === "usedBy" ? null : "usedBy" })} />
      <IconButton size="sm" icon={ArrowDownRight} label={t("Depends on")} pressed={s.impact === "dependsOn"} onClick={() => set({ impact: s.impact === "dependsOn" ? null : "dependsOn" })} />
      <IconButton size="sm" icon={Focus} label={t("Focus")} pressed={s.focus} onClick={() => set({ focus: !s.focus })} />
      <span className="toolbar-sep" />
      <IconButton size="sm" icon={CodeXml} label={t("Code")} pressed={s.codeOpen} onClick={() => set({ codeOpen: !s.codeOpen })} />
      <IconButton size="sm" icon={Presentation} label={t("Present")} onClick={() => set({ presenting: true })} />
      {extensions.toolbar.map((T, i) => <T key={i} />)}
    </div>
  );
}

function StatusBar() {
  const s = useApp();
  const ws = useModel((w) => w);
  const elemCount = Object.keys(ws.elements).length;
  const relCount = Object.keys(ws.relationships).length;
  const view = s.activeView ? ws.views[s.activeView] : undefined;
  const selectedCount = s.selection.elements.length + s.selection.relationships.length;

  return (
    <footer className="status-bar chrome" data-testid="status-bar">
      <IconButton
        size="sm"
        className="status-btn"
        icon={PanelLeft}
        label={t("Toggle sidebar")}
        shortcut={`${MOD}\\`}
        pressed={s.sidebarOpen}
        tooltipSide="top"
        onClick={() => toggleSidebar()}
      />
      <span className="status-sep" />
      {view && (
        <span className="faint" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {registry.packs.get(view.notation)?.name ?? view.notation}
        </span>
      )}
      {view && <span className="status-sep" />}
      <span>{t("{elements} elements · {relationships} relationships", { elements: elemCount, relationships: relCount })}</span>
      {selectedCount > 0 && <span className="badge accent">{t("{count} selected", { count: selectedCount })}</span>}
      <span style={{ flex: 1 }} />
      <IconButton
        size="sm"
        className="status-btn"
        icon={Magnet}
        label={t("Toggle snap grid")}
        pressed={s.snapGrid}
        tooltipSide="top"
        onClick={() => toggleSnapGrid()}
      />
      <IconButton
        size="sm"
        className="status-btn"
        icon={MapIcon}
        label={t("Toggle minimap")}
        pressed={s.showMinimap}
        tooltipSide="top"
        onClick={() => toggleMinimap()}
      />
      <span className="status-sep" />
      <Menu
        label={t("Zoom")}
        align="end"
        trigger={
          <button type="button" className="btn ghost sm status-btn" data-testid="zoom-menu" aria-label={t("Zoom level")}>
            <span>{`${Math.round(s.zoom * 100)}%`}</span>
            <ChevronDown size={12} strokeWidth={1.8} aria-hidden />
          </button>
        }
        items={[
          ...[0.5, 0.75, 1, 1.5].map((z) => ({
            label: `${Math.round(z * 100)}%`,
            onSelect: () => window.dispatchEvent(new CustomEvent("vastitecture:zoom", { detail: z })),
          })),
          "separator",
          { label: t("Zoom to fit"), icon: Maximize, shortcut: `${MOD}0`, onSelect: () => window.dispatchEvent(new CustomEvent("vastitecture:fit")) },
        ]}
      />
      <IconButton
        size="sm"
        className="status-btn"
        icon={PanelRight}
        label={t("Toggle inspector")}
        shortcut={`${MOD}⇧\\`}
        pressed={s.inspectorOpen}
        tooltipSide="top"
        onClick={() => toggleInspector()}
      />
    </footer>
  );
}

function Rail() {
  const page = useApp((s) => s.page);
  const item = (id: string, Icon: LucideIcon, label: string) => (
    <Tooltip key={id} label={label} side="right">
      <button type="button" className={`btn ghost${page === id ? " on" : ""}`} aria-label={label} aria-current={page === id} onClick={() => set({ page: id as never })}>
        <Icon size={18} strokeWidth={1.7} aria-hidden />
      </button>
    </Tooltip>
  );
  const groups = ["model", "analyse", "connect"] as const;
  return (
    <nav className="rail chrome" aria-label={t("Sections")}>
      {item("diagram", Shapes, t("Diagrams"))}
      {groups.map((g, i) => (
        <Fragment key={g}>
          {pages.filter((p) => p.group === g).map((p) => item(p.id, p.icon, p.label()))}
          {i < groups.length - 1 && <span className="rail-sep" />}
        </Fragment>
      ))}
      <span style={{ flex: 1 }} />
      {pages.filter((p) => p.group === "app").map((p) => item(p.id, p.icon, p.label()))}
    </nav>
  );
}

export function App() {
  const s = useApp();
  useRegistryVersion();
  const problems = useProblems();
  const [pasting, setPasting] = useState(false);
  const [about, setAbout] = useState(false);
  const [layout, setLayout] = useState<LayoutPrefs>(loadLayout);

  const updateLayout = (patch: Partial<LayoutPrefs>) => {
    setLayout((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem("vastitecture/layout", JSON.stringify(next));
      return next;
    });
  };

  useEffect(() => {
    const open = () => setPasting(true);
    const openAbout = () => setAbout(true);
    window.addEventListener("vastitecture:paste-import", open);
    window.addEventListener("vastitecture:about", openAbout);
    return () => (window.removeEventListener("vastitecture:paste-import", open), window.removeEventListener("vastitecture:about", openAbout));
  }, []);

  useEffect(() => {
    const h = (e: KeyboardEvent) => handleShortcut(e) && e.preventDefault();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  useEffect(() => {
    if (!isTauri) return;
    let un: (() => void) | undefined;
    let stopped = false;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<string>("menu-action", (ev) => {
        const id = ev.payload;
        const st = app.getState();
        if (id === "menu:new-workspace") set({ newOpen: true });
        else if (id === "menu:save") void saveNow();
        else if (id === "menu:versions") set({ versionsOpen: true });
        else if (id === "menu:import") void importFiles();
        else if (id === "menu:paste-import") setPasting(true);
        else if (id === "menu:page:diagram") set({ page: "diagram" });
        else if (id === "menu:page:settings") set({ page: "settings" });
        else if (id === "menu:command-palette") set({ commandOpen: true });
        else if (id === "menu:search") set({ searchOpen: true });
        else if (id === "menu:code") set({ codeOpen: !st.codeOpen });
        else if (id === "menu:problems") set({ problemsOpen: !st.problemsOpen, page: "diagram" });
        else if (id === "menu:theme") setTheme(st.theme === "dark" ? "light" : "dark");
        else if (id === "menu:present") set({ presenting: !st.presenting });
        else if (id === "menu:about") setAbout(true);
        else if (id === "menu:diagnostics") {
          void collectDiagnostics({
            elements: Object.keys(model.state.elements).length,
            relationships: Object.keys(model.state.relationships).length,
            views: Object.keys(model.state.views).length,
          }).then((text) =>
            navigator.clipboard
              .writeText(text)
              .then(() => toast(t("Copied diagnostics"), "ok"))
              .catch(() => {}),
          );
        }
      }).then((u) => {
        if (stopped) u();
        else un = u;
      }),
    );
    return () => {
      stopped = true;
      un?.();
    };
  }, []);

  if (s.phase === "error")
    return (
      <div className="page" role="alert">
        <PageHeader icon={TriangleAlert} title={t("Vastitecture could not start")} description={t("Nothing was changed. The details below help when reporting the problem.")} />
        <pre className="card card-pad" style={{ whiteSpace: "pre-wrap" }}>{s.bootError}</pre>
      </div>
    );
  if (s.phase === "loading")
    return (
      <div className="splash" role="status" aria-label={t("Loading…")}>
        <div className="splash-inner">
          <BrandMark size={44} />
          <span>{t("Loading workspace…")}</span>
        </div>
      </div>
    );

  const page = pages.find((p) => p.id === s.page);
  const real = problems.filter((p) => p.severity !== "info").length;
  const CodePane = extensions.codePane;
  // Focus mode keeps the tabs and diagram toolbar (so it can be switched off) and hides the rest of the chrome.
  const bare = s.presenting || s.focus;

  return (
    <TooltipProvider>
      <div
        className={`flex flex-col h-full${s.presenting ? " present" : ""}`}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={async (e) => {
          if (!e.dataTransfer.files?.length) return;
          e.preventDefault();
          const inputs = await Promise.all(
            Array.from(e.dataTransfer.files).map(async (f) => {
              const bytes = new Uint8Array(await f.arrayBuffer());
              return { name: f.name, bytes, text: new TextDecoder().decode(bytes) };
            }),
          );
          void importInputs(inputs);
        }}
      >
        <TitleBar problemCount={real} infoCount={problems.length - real} />
        <div className="flex flex-1" style={{ minHeight: 0 }}>
          {!s.focus && <Rail />}
          {page ? (
            <main className="flex-1 scroll" style={{ minWidth: 0 }} key={page.id}>
              <ErrorBoundary scope={page.label()} resetKey={page.id} onSave={saveNow}>
                {page.render()}
              </ErrorBoundary>
            </main>
          ) : (
            <>
              {s.sidebarOpen && !s.focus && (
                <>
                  <Sidebar width={layout.sidebar} />
                  {!s.presenting && (
                    <ResizeHandle
                      orientation="vertical"
                      label={t("Resize sidebar")}
                      value={layout.sidebar}
                      min={180}
                      max={460}
                      onChange={(sidebar) => updateLayout({ sidebar })}
                    />
                  )}
                </>
              )}
              <main className="flex flex-col flex-1" style={{ minWidth: 0 }}>
                {!s.presenting && <ViewTabs />}
                {s.activeView && !s.presenting && <DiagramBar viewId={s.activeView} />}
                <div className="flex flex-1" style={{ minHeight: 0 }}>
                  <div className="flex-1" style={{ minWidth: 0, position: "relative" }}>
                    {s.activeView ? (
                      <ErrorBoundary scope={t("Diagram canvas")} resetKey={s.activeView} onSave={saveNow}>
                        {extensions.viewRenderer(s.activeView) ?? <Canvas viewId={s.activeView} />}
                      </ErrorBoundary>
                    ) : (
                      <NoActiveView />
                    )}
                  </div>
                  {s.codeOpen && s.activeView && CodePane && !bare && (
                    <>
                      <ResizeHandle
                        orientation="vertical"
                        reverse
                        label={t("Resize code editor")}
                        value={layout.code}
                        min={260}
                        max={720}
                        onChange={(code) => updateLayout({ code })}
                      />
                      <ErrorBoundary scope={t("Code editor")} resetKey={s.activeView} onSave={saveNow}>
                        <CodePane viewId={s.activeView} width={layout.code} />
                      </ErrorBoundary>
                    </>
                  )}
                </div>
                {s.problemsOpen && !bare && (
                  <>
                    <ResizeHandle
                      orientation="horizontal"
                      reverse
                      label={t("Resize problems panel")}
                      value={layout.problems}
                      min={100}
                      max={420}
                      onChange={(problemsHeight) => updateLayout({ problems: problemsHeight })}
                    />
                    <Problems problems={problems} height={layout.problems} />
                  </>
                )}
              </main>
              {s.inspectorOpen && !bare && (
                <>
                  <ResizeHandle
                    orientation="vertical"
                    reverse
                    label={t("Resize inspector")}
                    value={layout.right}
                    min={240}
                    max={520}
                    onChange={(right) => updateLayout({ right })}
                  />
                  <ErrorBoundary scope={t("Inspector")} resetKey={`${s.chatOpen}-${s.historyOpen}-${s.activeView}`} onSave={saveNow}>
                    {s.chatOpen ? (
                      <Suspense fallback={<aside className="side border-l" style={{ width: layout.right }} />}>
                        <ChatPanel width={layout.right} />
                      </Suspense>
                    ) : s.historyOpen ? (
                      <HistoryPanel width={layout.right} />
                    ) : (
                      <Properties width={layout.right} />
                    )}
                  </ErrorBoundary>
                </>
              )}
            </>
          )}
        </div>
        {!page && !bare && <StatusBar />}
        {s.presenting && <Button icon={X} style={{ position: "fixed", top: 12, right: 12, zIndex: 30 }} onClick={() => set({ presenting: false })}>{t("Exit presentation")}</Button>}
        {s.commandOpen && <CommandPalette />}
        {s.searchOpen && <SearchDialog />}
        {s.shortcutsOpen && <ShortcutsDialog onClose={() => set({ shortcutsOpen: false })} />}
        {s.newOpen && <WorkspaceDialog />}
        {s.review && <ReviewDialog />}
        {pasting && <PasteImport onClose={() => setPasting(false)} />}
        {about && <AboutDialog onClose={() => setAbout(false)} />}
        <ConflictDialog />
        <CloseConfirmDialog />
        <VersionsDialog />
        <PluginApproval />
        {(s.saveState === "error" || (s.conflicts.length > 0 && s.conflictsDeferred) || !!s.loadIssues.length || !!s.resumeVersion) && (
          <div className="banner-stack">
            {s.resumeVersion && (
              <div className="callout warn" role="alert" data-testid="resume-banner">
                <TriangleAlert size={16} strokeWidth={1.8} className="sev-warning" style={{ flex: "none", marginTop: 1 }} aria-hidden />
                <div style={{ flex: 1 }}>
                  <strong>{t("Recovered edits from your last session")}</strong>
                  <div className="muted" style={{ margin: "2px 0 8px" }}>
                    {t("Vastitecture did not close normally, and edits from {when} never reached the workspace folder. They were kept on this computer.", {
                      when: new Date(s.resumeVersion.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
                    })}
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="primary" onClick={() => set({ versionsOpen: s.resumeVersion!.id })}>{t("Compare and restore")}</Button>
                    <Button size="sm" onClick={() => set({ resumeVersion: undefined })}>{t("Dismiss")}</Button>
                  </div>
                </div>
              </div>
            )}
            {s.saveState === "error" && (
              <div className="callout danger" role="alert" data-testid="save-error-banner">
                <TriangleAlert size={16} strokeWidth={1.8} className="sev-error" style={{ flex: "none", marginTop: 1 }} aria-hidden />
                <div style={{ flex: 1 }}>
                  <strong>{t("Could not save workspace")}</strong>
                  {s.saveError && <div className="muted" style={{ margin: "2px 0 8px" }}>{s.saveError}</div>}
                  <Button size="sm" icon={RefreshCw} onClick={() => void saveNow()}>{t("Retry save")}</Button>
                </div>
              </div>
            )}
            {s.conflicts.length > 0 && s.conflictsDeferred && (
              <div className="callout" role="status" data-testid="deferred-conflict-banner">
                <TriangleAlert size={16} strokeWidth={1.8} className="sev-warning" style={{ flex: "none", marginTop: 1 }} aria-hidden />
                <div style={{ flex: 1 }}>
                  <strong>{t("{count} unresolved file conflict(s)", { count: s.conflicts.length })}</strong>
                  <div className="muted" style={{ margin: "2px 0 8px" }}>{t("Files changed on disk while you had edits.")}</div>
                  <Button size="sm" variant="primary" onClick={() => set({ conflictsDeferred: false })}>{t("Resolve conflicts")}</Button>
                </div>
              </div>
            )}
            {!!s.loadIssues.length && (
              <div className="callout danger" role="alert">
                <TriangleAlert size={16} strokeWidth={1.8} className="sev-error" style={{ flex: "none", marginTop: 1 }} aria-hidden />
                <div>
                  <strong>{t("{count} file(s) could not be read", { count: s.loadIssues.length })}</strong>
                  <div className="muted" style={{ margin: "2px 0 8px" }}>{t("They are left untouched on disk until they can be read again.")}</div>
                  {s.loadIssues.slice(0, 4).map((i) => <div key={i.path} className="mono" style={{ fontSize: 11 }}>{i.path}: {i.message.slice(0, 160)}</div>)}
                  <Button size="sm" style={{ marginTop: 8 }} onClick={() => set({ loadIssues: [] })}>{t("Dismiss")}</Button>
                </div>
              </div>
            )}
          </div>
        )}
        {s.toast && (
          <div role="status" className={`toast${s.toast.tone ? ` ${s.toast.tone}` : ""}`}>
            {s.toast.tone === "ok" && <CheckCircle2 size={15} strokeWidth={2} className="sev-ok" style={{ flex: "none" }} aria-hidden />}
            {s.toast.tone === "warn" && <TriangleAlert size={15} strokeWidth={2} className="sev-warning" style={{ flex: "none" }} aria-hidden />}
            {s.toast.tone === "danger" && <OctagonAlert size={15} strokeWidth={2} className="sev-error" style={{ flex: "none" }} aria-hidden />}
            {(!s.toast.tone || s.toast.tone === "info") && <Info size={15} strokeWidth={2} style={{ opacity: 0.85, flex: "none" }} aria-hidden />}
            <span>{s.toast.message}</span>
            <button type="button" className="toast-close" aria-label={t("Dismiss")} onClick={() => set({ toast: undefined })}>
              <X size={13} strokeWidth={1.8} aria-hidden />
            </button>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

/** Shown when no view is open: says whether there are views to open or none at all. */
function NoActiveView() {
  const first = useModel((ws) => Object.values(ws.views).sort((a, b) => a.name.localeCompare(b.name))[0]);
  if (!first) return <div className="page"><EmptyState icon={Shapes} title={t("No views yet")}>{t("Create a view from the panel on the left to start drawing.")}</EmptyState></div>;
  return (
    <div className="page">
      <EmptyState icon={Shapes} title={t("No view is open")} action={<button className="btn primary" onClick={() => openViewTab(first.id)}>{t("Open {name}", { name: first.name })}</button>}>
        {t("Pick a view from the panel on the left.")}
      </EmptyState>
    </div>
  );
}
