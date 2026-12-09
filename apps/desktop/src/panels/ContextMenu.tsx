import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MenuEntry, MenuItem } from "../ui";

/** Right-click context menu positioned inside the viewport with keyboard navigation. */
export function ContextMenu({ x, y, items, label, onClose }: { x: number; y: number; items: MenuEntry[]; label: string; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const actionItems = items.filter((it): it is MenuItem => typeof it === "object" && "label" in it && !it.disabled);
  const [focusIdx, setFocusIdx] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
    setPos({ left, top });
    el.focus();
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown" && actionItems.length) {
        e.preventDefault();
        setFocusIdx((i) => (i + 1) % actionItems.length);
      } else if (e.key === "ArrowUp" && actionItems.length) {
        e.preventDefault();
        setFocusIdx((i) => (i - 1 + actionItems.length) % actionItems.length);
      } else if (e.key === "Enter" && actionItems[focusIdx]) {
        e.preventDefault();
        const item = actionItems[focusIdx];
        onClose();
        void item.onSelect?.();
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose, actionItems, focusIdx]);

  let actionCounter = 0;
  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      aria-label={label}
      className="menu"
      data-testid="context-menu"
      style={{ position: "fixed", left: pos.left, top: pos.top, zIndex: 85, minWidth: 210 }}
    >
      {items.map((it, i) => {
        if (it === "separator") return <div key={i} className="menu-sep" role="separator" />;
        if ("heading" in it) return <div key={i} className="menu-label">{it.heading}</div>;
        const Icon = it.icon;
        const myAction = !it.disabled ? actionCounter++ : -1;
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            disabled={it.disabled}
            data-highlighted={myAction === focusIdx ? "" : undefined}
            className={it.danger ? "menu-item danger" : "menu-item"}
            style={{ width: "100%", border: 0, textAlign: "left" }}
            onMouseEnter={() => myAction >= 0 && setFocusIdx(myAction)}
            onClick={() => {
              onClose();
              void it.onSelect?.();
            }}
          >
            {Icon && <Icon size={15} strokeWidth={1.8} aria-hidden />}
            <span>{it.label}</span>
            {it.shortcut && <span className="shortcut">{it.shortcut}</span>}
          </button>
        );
      })}
    </div>
  );
}
