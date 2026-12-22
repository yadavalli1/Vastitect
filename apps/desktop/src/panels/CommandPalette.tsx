import { useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Command, Compass, Download, Palette, Pencil, Search as SearchIcon, SlidersHorizontal, Sparkles, type LucideIcon } from "lucide-react";
import { commands } from "../commands";
import { set } from "../state";
import { t } from "../i18n";

function commandIcon(id: string): LucideIcon {
  if (id.startsWith("go-") || id.startsWith("view-") || id === "back" || id === "forward") return Compass;
  if (id.startsWith("theme")) return Palette;
  if (id.startsWith("export-") || id === "diagnostics") return Download;
  if (id.startsWith("align-") || id === "undo" || id === "redo" || id === "copy" || id === "cut" || id === "paste" || id === "duplicate" || id.startsWith("delete") || id === "note" || id === "group-ann") return Pencil;
  if (id === "search") return SearchIcon;
  if (id.startsWith("layout-") || id.startsWith("impact-") || id === "focus") return Sparkles;
  if (id.startsWith("toggle-") || id === "code" || id === "problems" || id === "present" || id === "history") return SlidersHorizontal;
  return Command;
}

function formatKeys(keys: string): string {
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  if (isMac) return keys.replace("Mod+", "⌘").replace("Shift+", "⇧");
  return keys.replace("Mod+", "Ctrl+").replace("Shift+", "Shift+");
}

export function CommandPalette() {
  const all = useMemo(() => commands(), []);
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((c) => words.every((w) => c.label.toLowerCase().includes(w))).slice(0, 80);
  }, [q, all]);
  useEffect(() => setIndex(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, shown]);
  const close = () => set({ commandOpen: false });
  const run = (i: number) => {
    const c = shown[i];
    close();
    if (c) void c.run();
  };
  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="dialog"
          aria-describedby={undefined}
          aria-label={t("Command palette")}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            input.current?.focus();
          }}
        >
          <Dialog.Title className="sr-only">{t("Command palette")}</Dialog.Title>
          <input
            ref={input}
            className="input"
            style={{ border: 0, borderBottom: "1px solid var(--border)", borderRadius: 0, padding: 12, fontSize: 15 }}
            placeholder={t("Type a command…")}
            aria-label={t("Command")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (setIndex((i) => Math.min(i + 1, shown.length - 1)), e.preventDefault());
              else if (e.key === "ArrowUp") (setIndex((i) => Math.max(i - 1, 0)), e.preventDefault());
              // preventDefault: the Enter must not also reach a field the command opens (#78).
              else if (e.key === "Enter") (e.preventDefault(), run(index));
              else if (e.key === "Escape") close();
            }}
          />
          <div ref={listRef} className="scroll" role="listbox" aria-label={t("Commands")} style={{ maxHeight: 380, padding: "4px 0" }}>
            {shown.map((c, i) => {
              const Icon = commandIcon(c.id);
              return (
                <div key={c.id} role="option" aria-selected={i === index} className={`row${i === index ? " active" : ""}`} style={{ padding: "6px 12px" }} onClick={() => run(i)} onMouseEnter={() => setIndex(i)}>
                  <Icon size={14} strokeWidth={1.8} className="muted" aria-hidden />
                  <span>{c.label}</span>
                  {c.keys && <kbd className="kbd" style={{ marginLeft: "auto" }}>{formatKeys(c.keys)}</kbd>}
                </div>
              );
            })}
            {!shown.length && <div className="row muted" style={{ padding: 12 }}>{t("No matching commands")}</div>}
          </div>
          <div className="dialog-foot faint" style={{ justifyContent: "space-between", fontSize: 11.5, padding: "8px 14px" }}>
            <span>{t("↑↓ Navigate · ↵ Select · Esc Close")}</span>
            <span>{t("{count} commands", { count: shown.length })}</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
