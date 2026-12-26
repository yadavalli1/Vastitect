import { useEffect, useMemo, useRef, useState } from "react";
import { describeFieldChange, diffPatch, type Command } from "@vastitecture/core";
import { app, blankWorkspace, model, openViewTab, openWorkspace, quitNow, resolveConflict, saveNow, set, toast, useApp } from "../state";
import { LocalStorageFS, TauriFS, canPickFolder, explainFsError, isTauri, lastWorkspace, pickFolder, revealFolder } from "../platform";
import type { WorkspaceFS } from "@vastitecture/core";
import { SAMPLES } from "../sample";
import { runLayout } from "../ops";
import { collectDiagnostics } from "../diagnostics";
import { BrandMark } from "../BrandMark";
import { t } from "../i18n";
import { buildId, versionLine } from "../version";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Copy, Folder, FolderOpen, FolderPlus, HardDrive, Keyboard, X } from "lucide-react";
import { Button, IconButton } from "../ui";

/** A modal dialog: focus is trapped inside, Escape and the close button dismiss it. */
export function Modal({ title, onClose, children, wide, footer, description }: { title: string; onClose(): void; children: React.ReactNode; wide?: boolean; footer?: React.ReactNode; description?: React.ReactNode }) {
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className={`dialog${wide ? " wide" : ""}`}
          aria-describedby={undefined}
          // Start in the first field (or the dialog itself), not on the close button, so its tooltip does not pop up.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const root = e.currentTarget as HTMLElement;
            (root.querySelector<HTMLElement>(".dialog-body [autofocus], .dialog-body input, .dialog-body textarea, .dialog-body select") ?? root).focus();
          }}
          tabIndex={-1}
        >
          <div className="dialog-head">
            <Dialog.Title asChild><h2>{title}</h2></Dialog.Title>
            <Dialog.Close asChild><IconButton size="sm" icon={X} label={t("Close")} /></Dialog.Close>
          </div>
          <div className="dialog-body" tabIndex={0}>
            {description && <p className="muted" style={{ marginTop: 0 }}>{description}</p>}
            {children}
          </div>
          {footer && <div className="dialog-foot">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** New / open workspace. No account, no server: a workspace is just a folder (or browser storage in the web build). */
export function WorkspaceDialog() {
  const [name, setName] = useState("my-architecture");
  const [template, setTemplate] = useState("blank");
  const [error, setError] = useState<string>();
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);
  const [failedRecent, setFailedRecent] = useState<string>();
  const [forgotten, setForgotten] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const fsLabel = useApp((s) => s.fsLabel);
  const close = () => set({ newOpen: false });
  const sample = SAMPLES.find((x) => x.id === template);
  const make = () => (sample ? { ...sample.build(), name } : blankWorkspace(name));
  const existing = useMemo(() => {
    const names = new Set<string>();
    for (let i = 0; i < localStorage.length; i++) {
      const m = /^vastitecture\/ws\/([^/]+)\//.exec(localStorage.key(i)!);
      if (m) names.add(m[1]);
    }
    return [...names];
  }, []);
  const recentFolders = isTauri
    ? lastWorkspace
        .recent()
        .filter((r) => r.startsWith("folder:"))
        .map((r) => r.slice(7))
        .filter((p) => !forgotten.includes(p))
    : [];
  const inFolder = isTauri && !fsLabel.startsWith("browser:");
  // Every action reports its failure here instead of failing silently.
  const run = (fn: () => Promise<void>, recentPath?: string) => async () => {
    setError(undefined);
    setFailedRecent(undefined);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      console.error(e);
      setError(explainFsError(e));
      // Also as a notice, so it is still seen if the dialog is closed right away.
      toast(explainFsError(e), "danger");
      if (recentPath) setFailedRecent(recentPath);
    } finally {
      setBusy(false);
    }
  };
  const openOrCreate = async (fs: WorkspaceFS, create: boolean) => {
    const has = Object.keys(await fs.readAll()).length > 0;
    // Opening never turns an arbitrary folder into a workspace: that only happens on "Create in a folder…".
    if (!create && !has) throw new Error(t("{place} is not a Vastitecture workspace: it has no vastitecture.yaml, model or views. Use “Create in a folder…” to start a workspace there.", { place: fs.label }));
    if (create && has) toast(t("That folder already holds a workspace, so it was opened instead"), "info");
    await openWorkspace(fs, create && !has ? make() : undefined);
    if (create && !has && fs instanceof TauriFS) toast(t("Workspace created in {path}", { path: fs.root }), "ok");
    close();
  };
  return (
    <Modal title={t("Workspace")} onClose={close} wide>
      {/* At the top, where it is seen at once: below the two cards it was off screen (#57, #58). */}
      {error && (
        <div role="alert" className="callout danger" data-testid="workspace-error" ref={errorRef} tabIndex={-1} style={{ whiteSpace: "pre-wrap", marginBottom: 16 }}>
          <div style={{ flex: 1 }}>{error}</div>
          {failedRecent && (
            <Button
              size="sm"
              onClick={() => {
                lastWorkspace.forget(`folder:${failedRecent}`);
                setForgotten((f) => [...f, failedRecent]);
                setFailedRecent(undefined);
                setError(undefined);
              }}
            >
              {t("Remove from recent")}
            </Button>
          )}
        </div>
      )}
      <div className="callout" data-testid="workspace-location" style={{ marginBottom: 16 }}>
        {inFolder ? <FolderOpen size={16} strokeWidth={1.8} className="muted" style={{ flex: "none", marginTop: 1 }} aria-hidden /> : <HardDrive size={16} strokeWidth={1.8} className="muted" style={{ flex: "none", marginTop: 1 }} aria-hidden />}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 500 }}>{t("Current workspace")}</div>
          {inFolder ? <code style={{ overflowWrap: "anywhere" }}>{fsLabel}</code> : <span className="muted">{t("Kept inside the app, not in a folder on disk. Use “Create in a folder…” to get files you can open and commit to Git.")}</span>}
        </div>
        {inFolder && <Button size="sm" icon={FolderOpen} onClick={run(() => revealFolder(fsLabel))}>{navigator.platform.includes("Mac") ? t("Show in Finder") : t("Show folder")}</Button>}
      </div>
      <div className="grid-2" style={{ gridTemplateColumns: "1fr 1fr", alignItems: "start" }}>
        <section className="card card-pad">
          <h3 style={{ marginTop: 0 }}>{t("New workspace")}</h3>
          <label className="label" htmlFor="ws-name">{t("Name")}</label>
          <input id="ws-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
          <label className="label" htmlFor="ws-template">{t("Template")}</label>
          <select id="ws-template" className="input" value={template} onChange={(e) => setTemplate(e.target.value)}>
            <option value="blank">{t("Blank")}</option>
            <optgroup label={t("Industry samples")}>
              {SAMPLES.map((x) => <option key={x.id} value={x.id}>{`${x.industry}: ${x.name}`}</option>)}
            </optgroup>
          </select>
          {sample && <p className="hint" data-testid="sample-description">{sample.description} {t("Every sample is shown in C4, ArchiMate, DDD and TOGAF, with portfolio data, decisions and rules. All names are fictional.")}</p>}
          <div className="flex gap-2 mt-4" style={{ flexWrap: "wrap" }}>
            {canPickFolder() && (
              <Button variant="primary" icon={FolderPlus} disabled={busy} onClick={run(async () => {
                const fs = await pickFolder();
                if (fs) await openOrCreate(fs, true);
              })}>{t("Create in a folder…")}</Button>
            )}
            <Button disabled={busy} onClick={run(async () => openOrCreate(new LocalStorageFS(name.trim().replace(/[^\w.-]+/g, "-") || "workspace"), true))}>
              {isTauri ? t("Keep inside the app (no folder)") : t("Create in browser storage")}
            </Button>
          </div>
          {!canPickFolder() && <p className="hint">{t("This browser cannot open folders. Use the desktop app or a Chromium browser to work with a Git folder.")}</p>}
        </section>
        <section className="card card-pad">
          <h3 style={{ marginTop: 0 }}>{t("Open workspace")}</h3>
          {canPickFolder() && (
            <Button icon={FolderOpen} disabled={busy} onClick={run(async () => {
              const fs = await pickFolder();
              if (fs) await openOrCreate(fs, false);
            })}>{t("Open folder…")}</Button>
          )}
          {!!(recentFolders.length + existing.length) && <div className="label">{t("Recent")}</div>}
          <div style={{ margin: "0 -6px" }}>
            {recentFolders.map((p) => (
              <div key={p} className="flex items-center">
                <button type="button" className="row row-btn" style={{ flex: 1, minWidth: 0 }} title={p} disabled={busy} onClick={run(async () => openOrCreate(new TauriFS(p), false), p)}>
                  <Folder size={14} strokeWidth={1.8} className="faint" aria-hidden /> <span>{p.split(/[\\/]/).pop()}</span>
                  <span className="faint" style={{ marginLeft: "auto", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 160 }}>{p}</span>
                </button>
                <IconButton
                  size="sm"
                  icon={X}
                  label={t("Remove from recent")}
                  onClick={() => {
                    lastWorkspace.forget(`folder:${p}`);
                    setForgotten((f) => [...f, p]);
                  }}
                />
              </div>
            ))}
            {existing.map((n) => (
              <button key={n} type="button" className="row row-btn" disabled={busy} onClick={run(async () => openOrCreate(new LocalStorageFS(n), false))}>
                <HardDrive size={14} strokeWidth={1.8} className="faint" aria-hidden /> <span>{n}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </Modal>
  );
}

/** Every imported, discovered or AI-generated change arrives here as a diff. Nothing is applied silently. */
export function ReviewDialog() {
  const review = useApp((s) => s.review)!;
  const diff = useMemo(() => diffPatch(model.state, review.patch), [review]);
  const close = () => set({ review: undefined });
  const empty = !diff.added.length && !diff.changed.length && !diff.removed.length && !review.settings;
  return (
    <Modal
      title={review.title}
      onClose={close}
      wide
      footer={
        <>
          <span className="faint" style={{ marginRight: "auto", fontSize: 12 }}>{t("Nothing changes until you apply. Undo reverts the whole change.")}</span>
          <Button onClick={close}>{t("Discard")}</Button>
          <Button variant="primary" icon={Check} disabled={empty} onClick={async () => {
            const cmds: Command[] = [{ type: "applyPatch", patch: review.patch }];
            if (review.settings) cmds.push({ type: "setSettings", patch: review.settings });
            model.dispatch(cmds, { label: review.title, context: { view: app.getState().activeView } });
            const entry = model.lastUndoEntry;
            close();
            review.onApplied?.(entry);
            const open = review.openView ?? review.patch.views?.[0]?.id;
            if (open && model.state.views[open]) openViewTab(open);
            for (const v of review.layoutViews ?? []) await runLayout(v, undefined, { silent: true, appendToLastUndo: true });
            set({ layoutDone: (app.getState().layoutDone ?? 0) + 1 });
            toast(t("Applied. Undo reverts the whole change."), "ok");
          }}>{t("Apply")}</Button>
        </>
      }
    >
      <div data-testid="review">
        <div className="flex items-center gap-2" style={{ marginBottom: 12 }}>
          <span className="badge ok">+{diff.added.length} {t("added")}</span>
          <span className="badge warn">~{diff.changed.length} {t("changed")}</span>
          <span className="badge danger">−{diff.removed.length} {t("removed")}</span>
        </div>
        {!!review.patch.warnings?.length && (
          <div role="alert" className="callout warn" data-testid="review-warnings" style={{ display: "block", marginBottom: 12 }}>
            <strong>{t("Some of the source could not be read, so this is not a complete copy of it")}</strong>
            <ul className="prose-list" style={{ maxHeight: 180, overflow: "auto" }}>{review.patch.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
          </div>
        )}
        {!!review.patch.report?.length && (
          <details open className="callout" style={{ display: "block", marginBottom: 12 }}>
            <summary style={{ cursor: "pointer", fontWeight: 500 }}>{t("Report ({count})", { count: review.patch.report.length })}</summary>
            <ul className="prose-list" style={{ maxHeight: 180, overflow: "auto" }}>{review.patch.report.map((r, i) => <li key={i}>{r}</li>)}</ul>
          </details>
        )}
        {empty && <p className="muted">{t("Nothing would change.")}</p>}
        {review.patch.adrs?.map((a) => (
          <details key={a.id} open className="card card-pad" style={{ marginBottom: 12 }} data-testid="review-adr">
            <summary style={{ cursor: "pointer" }}><strong>{a.id} {a.title}</strong> <span className="badge">{a.status}</span></summary>
            <pre style={{ whiteSpace: "pre-wrap", maxHeight: 240, overflow: "auto" }}>{a.body}</pre>
          </details>
        ))}
        <div className="card scroll diff-list" style={{ maxHeight: 360 }}>
          {diff.added.map((a) => <div key={a.kind + a.id} className="diff-row add"><span className="diff-sign">+</span> {a.kind}: {a.label}</div>)}
          {diff.changed.map((c) => (
            <div key={c.kind + c.id} className="diff-row change">
              <span className="diff-sign">~</span> {c.kind}: {c.label}
              {c.fields.map((f) => <div key={f.field} className="muted" style={{ paddingLeft: 22, fontSize: 11.5 }}>{f.field}: {describeFieldChange(model.state, review.patch, f.field, f.before, f.after)}</div>)}
            </div>
          ))}
          {diff.removed.map((a) => <div key={a.kind + a.id} className="diff-row remove"><span className="diff-sign">−</span> {a.kind}: {a.label}</div>)}
        </div>
      </div>
    </Modal>
  );
}

function lineDiffs(baseText: string | undefined, targetText: string | undefined) {
  if (targetText === undefined) return [{ kind: "remove" as const, text: t("(deleted)") }];
  const baseLines = new Set((baseText ?? "").split(/\r?\n/));
  return targetText.split(/\r?\n/).map((line) => ({ kind: baseText !== undefined && !baseLines.has(line) ? ("add" as const) : ("same" as const), text: line }));
}

/** Merge view for files edited both here and on disk. Closing defers instead of overwriting. */
export function ConflictDialog() {
  const conflicts = useApp((s) => s.conflicts);
  const deferred = useApp((s) => s.conflictsDeferred);
  const c = conflicts[0];
  if (!c || deferred) return null;
  const oursLines = lineDiffs(c.base, c.ours);
  const theirsLines = lineDiffs(c.base, c.theirs);
  const pane = (title: string, text: string | undefined, rows?: { kind: "same" | "add" | "remove"; text: string }[]) => (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div className="label">{title}</div>
      {rows ? (
        <pre className="scroll card" style={{ margin: 0, padding: 8, maxHeight: 300, fontSize: 11 }}>
          {rows.map((r, i) => (
            <div key={i} className={r.kind === "add" ? "diff-row add" : r.kind === "remove" ? "diff-row remove" : ""} style={{ padding: "0 4px" }}>
              {r.kind === "add" ? "+ " : r.kind === "remove" ? "− " : "  "}
              {r.text}
            </div>
          ))}
        </pre>
      ) : (
        <pre className="scroll card" style={{ margin: 0, padding: 10, maxHeight: 300, fontSize: 11 }}>{text ?? t("(deleted)")}</pre>
      )}
    </div>
  );
  return (
    <Modal
      title={t("Conflicting edit: {path}", { path: c.path })}
      onClose={() => set({ conflictsDeferred: true })}
      wide
      footer={
        <>
          <span className="muted" style={{ marginRight: "auto" }}>{t("{count} conflict(s) left", { count: conflicts.length })}</span>
          <Button onClick={() => set({ conflictsDeferred: true })}>{t("Defer")}</Button>
          <Button onClick={() => void resolveConflict(c.path, "theirs")}>{t("Take theirs")}</Button>
          <Button variant="primary" onClick={() => void resolveConflict(c.path, "ours")}>{t("Keep mine")}</Button>
        </>
      }
    >
      <p>{t("This file changed on disk while you had unsaved edits to it. Choose which version to keep, or defer for now.")}</p>
      <div className="flex gap-2">
        {pane(t("Base (last loaded)"), c.base)}
        {pane(t("Yours (in the app)"), c.ours, oursLines)}
        {pane(t("Theirs (on disk)"), c.theirs, theirsLines)}
      </div>
    </Modal>
  );
}

/** Confirmation shown on desktop window close if the final flush failed or timed out. */
export function CloseConfirmDialog() {
  const open = useApp((s) => s.closeConfirmOpen);
  const saveError = useApp((s) => s.saveError);
  const conflicts = useApp((s) => s.conflicts.length);
  const [busy, setBusy] = useState(false);
  if (!open) return null;
  // Quitting (not just destroying the window) so the session is marked as ended; discarded edits are
  // still kept as a saved version on this computer and can be restored after a restart.
  const destroyWindow = (discarding: boolean) => quitNow({ discarding });
  return (
    <Modal
      title={t("Unsaved changes could not be saved")}
      onClose={() => set({ closeConfirmOpen: false })}
      footer={
        <>
          <Button onClick={() => set({ closeConfirmOpen: false })} disabled={busy}>{t("Cancel")}</Button>
          <Button onClick={() => void destroyWindow(true)} disabled={busy}>{t("Discard & close")}</Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const ok = await saveNow();
              setBusy(false);
              if (ok) await destroyWindow(false);
            }}
          >
            {t("Retry & close")}
          </Button>
        </>
      }
    >
      <p>
        {conflicts && !saveError
          ? t("{count} file(s) changed on disk while you were editing them, and you have not chosen which version to keep. The files stay as they are on disk.", { count: conflicts })
          : t("Saving your latest edits to disk failed or timed out before closing.")}
      </p>
      <p className="muted">{t("If you discard them, they are still kept as a saved version on this computer, so you can compare and restore them next time.")}</p>
      {saveError && <pre className="callout danger" style={{ whiteSpace: "pre-wrap" }}>{saveError}</pre>}
    </Modal>
  );
}

export function AboutDialog({ onClose }: { onClose(): void }) {
  const copyVersion = () =>
    void navigator.clipboard
      .writeText(versionLine())
      .then(() => toast(t("Copied version"), "ok"))
      .catch(() => {});

  const copyDiag = () =>
    void collectDiagnostics({
      elements: Object.keys(model.state.elements).length,
      relationships: Object.keys(model.state.relationships).length,
      views: Object.keys(model.state.views).length,
    })
      .then((text) => navigator.clipboard.writeText(text))
      .then(() => toast(t("Copied diagnostics"), "ok"))
      .catch(() => {});

  return (
    <Modal
      title={t("About Vastitecture")}
      onClose={onClose}
      footer={
        <>
          <Button icon={Copy} onClick={copyVersion}>{t("Copy version")}</Button>
          <Button icon={Copy} onClick={copyDiag}>{t("Copy diagnostics")}</Button>
          <Button icon={Keyboard} onClick={() => (onClose(), set({ shortcutsOpen: true }))}>{t("Keyboard shortcuts")}</Button>
          <Button variant="primary" onClick={onClose} style={{ marginLeft: "auto" }}>{t("Close")}</Button>
        </>
      }
    >
      <div className="about-hero">
        <BrandMark size={56} />
        <div>
          <strong style={{ fontSize: 16 }}>{t("Vastitecture")}</strong>
          <div className="faint">{t("Version {version}", { version: __APP_VERSION__ })}</div>
          <div className="faint mono" style={{ fontSize: 11 }} data-testid="about-build">{buildId()}</div>
        </div>
      </div>
      <p>{t("An open-source, local-first workspace for modelling architecture in ArchiMate, C4, DDD and TOGAF. Model once, view many.")}</p>
      <p>{t("No account, no server, no telemetry. The app makes no network calls unless you run a discovery connector or enable the AI assistant.")}</p>
      <p data-testid="trademarks">{t("ArchiMate® and TOGAF® are registered trademarks of The Open Group.")}</p>
      <p className="muted">{t("C4 model by Simon Brown. Structurizr, Archi, Context Mapper, Mermaid, PlantUML and draw.io are the property of their respective owners; Vastitecture reads and writes their file formats and is not affiliated with them.")}</p>
    </Modal>
  );
}
