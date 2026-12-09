import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ShapeKind } from "@vastitecture/core";
import { shapeGeom } from "@vastitecture/render";
import { t } from "../i18n";

export interface ChooserItem {
  id: string;
  label: string;
  hint?: string;
  shape?: ShapeKind;
  fill?: string;
  run(): void;
}

/** Floating quick-add / relationship picker positioned within viewport bounds with keyboard support. */
export function Chooser({ x, y, title, search: initialSearch, items, onClose }: { x: number; y: number; title: string; search?: string; items: ChooserItem[]; onClose(): void }) {
  const [q, setQ] = useState(initialSearch ?? "");
  const [idx, setIdx] = useState(0);
  const [pos, setPos] = useState({
    left: Math.max(8, Math.min(x, (typeof window !== "undefined" ? window.innerWidth : 1000) - 290)),
    top: Math.max(8, Math.min(y, (typeof window !== "undefined" ? window.innerHeight : 700) - 320)),
  });
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return items.slice(0, 80);
    return items.filter((it) => words.every((w) => `${it.label} ${it.hint ?? ""}`.toLowerCase().includes(w))).slice(0, 80);
  }, [items, q]);

  useEffect(() => setIdx(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [idx, shown]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
    (inputRef.current ?? listRef.current)?.focus();
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const pick = (i: number) => {
    const it = shown[i];
    onClose();
    if (it) it.run();
  };

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={title}
      data-testid="chooser"
      style={{
        position: "fixed",
        left: pos.left,
        top: pos.top,
        width: 280,
        zIndex: 82,
        background: "var(--panel)",
        border: "1px solid var(--border-strong)",
        borderRadius: "var(--radius-lg)",
        boxShadow: "var(--shadow-lg)",
        overflow: "hidden",
      }}
    >
      <div className="h" style={{ paddingBottom: 4 }}>{title}</div>
      {(items.length > 6 || initialSearch !== undefined) && (
        <div style={{ padding: "4px 8px 6px" }}>
          <input
            ref={inputRef}
            className="input"
            aria-label={title}
            placeholder={t("Filter…")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "ArrowDown") (setIdx((n) => Math.min(n + 1, Math.max(0, shown.length - 1))), e.preventDefault());
              else if (e.key === "ArrowUp") (setIdx((n) => Math.max(n - 1, 0)), e.preventDefault());
              else if (e.key === "Enter") (pick(idx), e.preventDefault());
              else if (e.key === "Escape") (onClose(), e.preventDefault());
            }}
          />
        </div>
      )}
      <div
        ref={listRef}
        role="listbox"
        aria-label={title}
        className="scroll"
        style={{ maxHeight: 240, padding: "2px 0 6px", outline: "none" }}
        tabIndex={items.length <= 6 && initialSearch === undefined ? 0 : undefined}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "ArrowDown") (setIdx((n) => Math.min(n + 1, Math.max(0, shown.length - 1))), e.preventDefault());
          else if (e.key === "ArrowUp") (setIdx((n) => Math.max(n - 1, 0)), e.preventDefault());
          else if (e.key === "Enter") (pick(idx), e.preventDefault());
          else if (e.key === "Escape") (onClose(), e.preventDefault());
        }}
      >
        {shown.map((it, i) => {
          const g = it.shape ? shapeGeom(it.shape, 18, 12) : undefined;
          return (
            <button
              key={it.id}
              type="button"
              role="option"
              aria-selected={i === idx}
              className={`row row-btn${i === idx ? " active" : ""}`}
              style={{ padding: "5px 10px" }}
              onMouseEnter={() => setIdx(i)}
              onClick={() => pick(i)}
            >
              {g && (
                <svg width="18" height="12" viewBox="-1 -1 20 14" style={{ flex: "none" }} aria-hidden>
                  {g.parts.map((p, k) =>
                    p.role === "shade" ? null : (
                      <path
                        key={k}
                        d={p.d}
                        fill={p.role === "detail" || g.dashed ? "transparent" : it.fill ?? "var(--node-fill)"}
                        stroke="var(--node-stroke)"
                        strokeWidth={1.2}
                        strokeDasharray={g.dashed ? "3 2" : undefined}
                      />
                    ),
                  )}
                </svg>
              )}
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.label}</span>
              {it.hint && <span className="faint" style={{ marginLeft: "auto", fontSize: 11, whiteSpace: "nowrap" }}>{it.hint}</span>}
            </button>
          );
        })}
        {!shown.length && <div className="row muted" style={{ padding: "8px 12px" }}>{t("Nothing matches")}</div>}
      </div>
    </div>
  );
}
