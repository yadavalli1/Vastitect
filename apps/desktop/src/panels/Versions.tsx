import { useEffect, useMemo, useState } from "react";
import { diffWorkspaces, type Workspace } from "@vastitecture/core";
import { History, RotateCcw } from "lucide-react";
import { currentVersionKey, restoreVersion, set, useApp, useModel } from "../state";
import { listVersions, loadVersion, type VersionMeta, type VersionReason } from "../versions";
import { Modal } from "./Dialogs";
import { Button } from "../ui";
import { t } from "../i18n";

const show = (v: unknown) => (v === undefined ? "∅" : typeof v === "string" ? v : JSON.stringify(v));

export function reasonLabel(r: VersionReason) {
  return {
    "session-start": t("Opened"),
    autosave: t("Autosaved"),
    unsaved: t("Not saved to the folder"),
    "before-restore": t("Before a restore"),
    "session-end": t("Closed"),
  }[r];
}

const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Saved versions of this workspace, kept on this computer: compare any of them with the model and restore it. */
export function VersionsDialog() {
  const open = useApp((s) => s.versionsOpen);
  const ws = useModel((w) => w);
  const [versions, setVersions] = useState<VersionMeta[]>();
  const [selected, setSelected] = useState<number>();
  const [loaded, setLoaded] = useState<{ id: number; workspace: Workspace }>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const key = currentVersionKey();
    if (!key) return setVersions([]);
    let cancelled = false;
    void listVersions(key).then((list) => {
      if (cancelled) return;
      setVersions(list);
      setSelected(typeof open === "number" ? open : list[0]?.id);
    });
    return () => void (cancelled = true);
  }, [open]);

  useEffect(() => {
    if (selected === undefined) return setLoaded(undefined);
    let cancelled = false;
    void loadVersion(selected).then((v) => !cancelled && setLoaded(v ? { id: selected, workspace: v.workspace } : undefined));
    return () => void (cancelled = true);
  }, [selected]);

  // What restoring the selected version would change in the current model.
  const diff = useMemo(() => (loaded ? diffWorkspaces(ws, loaded.workspace) : undefined), [ws, loaded]);
  if (!open) return null;
  const close = () => set({ versionsOpen: undefined });
  const none = diff && !diff.added.length && !diff.changed.length && !diff.removed.length;
  const sel = versions?.find((v) => v.id === selected);

  return (
    <Modal
      title={t("Saved versions")}
      onClose={close}
      wide
      description={t("Vastitecture keeps versions of this workspace on this computer as you work, when you open and close it, and whenever a save to the folder fails. Compare one with the model as it is now, and restore it if you need to. Restoring can be undone.")}
      footer={
        <>
          <Button onClick={close}>{t("Close")}</Button>
          <Button
            variant="primary"
            icon={RotateCcw}
            disabled={!loaded || busy || loaded.id !== selected}
            onClick={async () => {
              if (selected === undefined) return;
              setBusy(true);
              try {
                await restoreVersion(selected);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("Restore this version")}
          </Button>
        </>
      }
    >
      <div className="flex gap-3" data-testid="versions" style={{ minHeight: 320 }}>
        <div className="card scroll" style={{ width: 260, flex: "none", maxHeight: 420 }} role="listbox" aria-label={t("Saved versions")}>
          {versions === undefined && <p className="muted card-pad">{t("Loading…")}</p>}
          {versions?.length === 0 && <p className="muted card-pad">{t("No saved versions yet.")}</p>}
          {versions?.map((v) => (
            <button
              key={v.id}
              type="button"
              role="option"
              aria-selected={v.id === selected}
              className={`list-row${v.id === selected ? " selected" : ""}`}
              style={{ display: "block", width: "100%", textAlign: "left", padding: "8px 10px", border: 0, borderBottom: "1px solid var(--border)", background: v.id === selected ? "var(--panel-2)" : "transparent", cursor: "pointer" }}
              onClick={() => setSelected(v.id)}
            >
              <div style={{ fontWeight: 500 }}>{when(v.at)}</div>
              <div className={v.reason === "unsaved" ? "sev-warning" : "muted"} style={{ fontSize: 11.5 }}>
                {reasonLabel(v.reason)} · {t("{elements} elements, {views} views", { elements: v.counts.elements, views: v.counts.views })}
              </div>
            </button>
          ))}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          {sel && (
            <p className="muted" style={{ marginTop: 0 }}>
              <History size={13} strokeWidth={1.8} aria-hidden /> {t("Restoring the version from {when} would change:", { when: when(sel.at) })}
            </p>
          )}
          {diff && (
            <>
              <div className="flex items-center gap-2" style={{ marginBottom: 10 }}>
                <span className="badge ok">+{diff.added.length} {t("added")}</span>
                <span className="badge warn">~{diff.changed.length} {t("changed")}</span>
                <span className="badge danger">−{diff.removed.length} {t("removed")}</span>
              </div>
              {none ? (
                <p className="muted">{t("No differences in elements, relationships or views. Settings, decisions or comments may still differ.")}</p>
              ) : (
                <div className="card scroll diff-list" style={{ maxHeight: 360 }} data-testid="version-diff">
                  {diff.added.map((a) => <div key={a.kind + a.id} className="diff-row add"><span className="diff-sign">+</span> {a.kind}: {a.label}</div>)}
                  {diff.changed.map((c) => (
                    <div key={c.kind + c.id} className="diff-row change">
                      <span className="diff-sign">~</span> {c.kind}: {c.label}
                      {c.fields.map((f) => <div key={f.field} className="muted" style={{ paddingLeft: 22, fontSize: 11.5 }}>{f.field}: {show(f.before)} → {show(f.after)}</div>)}
                    </div>
                  ))}
                  {diff.removed.map((a) => <div key={a.kind + a.id} className="diff-row remove"><span className="diff-sign">−</span> {a.kind}: {a.label}</div>)}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
