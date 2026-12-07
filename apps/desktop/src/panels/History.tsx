import { History, Redo2, Undo2, X } from "lucide-react";
import { model, redo, set, undo, useModel } from "../state";
import { t } from "../i18n";
import { IconButton } from "../ui";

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

  return (
    <aside className="panel chrome border-l flex flex-col" style={{ width, minWidth: 220, flex: "none" }} aria-label={t("Edit history")} data-testid="history-panel">
      <div className="h flex items-center">
        <span className="flex items-center gap-2" style={{ flex: 1 }}>
          <History size={13} aria-hidden /> {t("History")}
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
                className="row"
                style={{ width: "calc(100% - 12px)", border: 0, background: "transparent", textAlign: "left" }}
                onClick={() => jumpRedo(i + 1)}
              >
                <Redo2 size={13} className="faint" aria-hidden />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.label}</span>
              </button>
            ))}
          </>
        )}
        <div className="h">{t("Undo stack ({count})", { count: undoEntries.length })}</div>
        {undoEntries.map((e, i) => (
          <button
            key={`u-${i}`}
            type="button"
            className="row"
            style={{ width: "calc(100% - 12px)", border: 0, background: "transparent", textAlign: "left" }}
            onClick={() => jumpUndo(i + 1)}
          >
            <Undo2 size={13} className="faint" aria-hidden />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.label}</span>
          </button>
        ))}
        {!undoEntries.length && !redoEntries.length && <div className="row muted">{t("No edits yet in this session")}</div>}
      </div>
    </aside>
  );
}
