import { Keyboard } from "lucide-react";
import { t } from "../i18n";
import { MOD } from "../ui";
import { Modal } from "./Dialogs";

interface ShortcutItem {
  label: string;
  keys: string[];
}

export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  const groups: { title: string; items: ShortcutItem[] }[] = [
    {
      title: t("Navigation"),
      items: [
        { label: t("Command palette"), keys: [`${MOD}K`] },
        { label: t("Search everything"), keys: [`${MOD}P`] },
        { label: t("Back to previous view"), keys: ["Alt+←"] },
        { label: t("Forward to next view"), keys: ["Alt+→"] },
        { label: t("Keyboard shortcuts"), keys: ["?"] },
        { label: t("Exit presentation"), keys: ["Esc"] },
      ],
    },
    {
      title: t("Canvas & Editing"),
      items: [
        { label: t("Save now"), keys: [`${MOD}S`] },
        { label: t("Undo"), keys: [`${MOD}Z`] },
        { label: t("Redo"), keys: [`${MOD}⇧Z`] },
        { label: t("Copy selection"), keys: [`${MOD}C`] },
        { label: t("Cut selection"), keys: [`${MOD}X`] },
        { label: t("Paste"), keys: [`${MOD}V`] },
        { label: t("Duplicate selection"), keys: [`${MOD}D`] },
        { label: t("Rename"), keys: ["F2"] },
        { label: t("Add a connected element (canvas focused)"), keys: ["Tab"] },
        { label: t("Delete from view"), keys: ["Del"] },
        { label: t("Delete from model"), keys: ["⇧Del"] },
      ],
    },
    {
      title: t("Panels & View"),
      items: [
        { label: t("Zoom to fit"), keys: [`${MOD}0`] },
        { label: t("Toggle sidebar"), keys: [`${MOD}\\`] },
        { label: t("Toggle inspector"), keys: [`${MOD}⇧\\`] },
        { label: t("Toggle diagram as code"), keys: [`${MOD}E`] },
        { label: t("Toggle problems panel"), keys: [`${MOD}J`] },
        { label: t("Toggle presentation mode"), keys: [`${MOD}⇧P`] },
      ],
    },
  ];

  return (
    <Modal
      title={t("Keyboard shortcuts")}
      onClose={onClose}
      description={
        <span className="flex items-center gap-2">
          <Keyboard size={14} strokeWidth={1.8} aria-hidden />
          {t("Single-key and canvas shortcuts work whenever focus is outside a text field.")}
        </span>
      }
    >
      <div className="shortcuts-grid">
        {groups.map((g) => (
          <section key={g.title}>
            <h3 style={{ marginTop: 0, marginBottom: 8 }}>{g.title}</h3>
            <div>
              {g.items.map((it) => (
                <div key={it.label} className="shortcut-row">
                  <span>{it.label}</span>
                  <span className="flex items-center gap-1">
                    {it.keys.map((k) => <kbd key={k} className="kbd">{k}</kbd>)}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
