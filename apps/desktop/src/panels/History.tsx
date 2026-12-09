import { History, Redo2, Undo2, X } from "lucide-react";
import { model, redo, set, undo, useModel } from "../state";
import { t } from "../i18n";
import { EmptyState, IconButton } from "../ui";

/** Inspect and step through the labeled undo/redo stack. */
export function HistoryPanel({ width = 280 }: { width?: number }) {
  useModel((ws) => ws);
  const { undo: undoEntries, redo: redoEntries } = model.history;

  const jumpUndo = (count: number) => {
    for (let i = 0; i < count; i++) undo();
  };
  const jumpRedo = (count: number) => {
    for (let i = 0; i < count; i++) redo();
  };

  const hasHistory = redoEntries.length > 0 || undoEntries.length > 0;

  return (
    <aside className="panel chrome border-l flex flex-col" style={{ width, minWidth: 220, flex: "none" }} aria-label={t("Edit history")} data-testid="history-panel">
      <div className="h flex items-center">
        <span className="flex items-center gap-2" style={{ flex: 1 }}>
          <History size={13} strokeWidth={1.8} aria-hidden /> {t("History")}
        </span>
        <IconButton size="sm" icon={X} label={t("Close")} onClick={() => set({ historyOpen: false })} />
      </div>
      <div className="scroll flex-1" style={{ paddingBottom: 10 }}>
        {!!redoEntries.length && (
          <>
            <div className="h">{t("Redo stack ({count})", { count: redoEntries.length })}</div>
            {redoEntries.map((e, i) => (
              <button
                key={`r-${i}`}
                type="button"
                className="row row-btn"
                onClick={() => jumpRedo(i + 1)}
              >
                <Redo2 size={13} strokeWidth={1.8} className="faint" aria-hidden />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.label}</span>
              </button>
            ))}
          </>
        )}
        {hasHistory && (
          <div className="flex items-center gap-2" style={{ padding: "6px 12px", fontSize: 11, color: "var(--accent-soft-text)", fontWeight: 600 }}>
            <span style={{ flex: 1, height: 1, background: "var(--border)" }} />
            <span>{t("Current state")}</span>
            <span style={{ flex: 1, height: 1, background: "var(--border)" }} />
          </div>
        )}
        {!!undoEntries.length && (
          <>
            <div className="h" style={{ paddingTop: 4 }}>{t("Undo stack ({count})", { count: undoEntries.length })}</div>
            {undoEntries.map((e, i) => (
              <button
                key={`u-${i}`}
                type="button"
                className="row row-btn"
                onClick={() => jumpUndo(i + 1)}
              >
                <Undo2 size={13} strokeWidth={1.8} className="faint" aria-hidden />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.label}</span>
              </button>
            ))}
          </>
        )}
        {!hasHistory && (
          <div style={{ padding: 12 }}>
            <EmptyState icon={History} title={t("No edits yet")}>
              {t("Edits made on diagrams and in the inspector appear here.")}
            </EmptyState>
          </div>
        )}
      </div>
    </aside>
  );
}
