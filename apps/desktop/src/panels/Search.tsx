import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Box, Eye, NotebookPen } from "lucide-react";
import { viewsContaining } from "@vastitecture/core";
import { fullTextSearch, model, openViewTab, registry, select, set } from "../state";
import { t } from "../i18n";

interface Hit {
  key: string;
  kind: "element" | "view" | "adr";
  id: string;
  label: string;
  detail: string;
}

const KIND_ORDER = { view: 0, element: 1, adr: 2 } as const;
const KIND_HEADING = { view: () => t("Views"), element: () => t("Elements"), adr: () => t("Decisions") } as const;

const KIND_ICON = {
  element: Box,
  view: Eye,
  adr: NotebookPen,
} as const;

/** Search everything: elements (name, description, tags, owner, properties), views and decisions. */
export function SearchDialog() {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const [fts, setFts] = useState<Hit[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const local = useMemo<Hit[]>(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const ws = model.state;
    if (!words.length) {
      return Object.values(ws.views)
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 8)
        .map((v) => ({ key: "v" + v.id, kind: "view" as const, id: v.id, label: v.name, detail: t("View · {notation}", { notation: registry.packs.get(v.notation)?.name ?? v.notation }) }));
    }
    const match = (text: string) => words.every((w) => text.includes(w));
    const out: Hit[] = [];
    for (const e of Object.values(ws.elements)) {
      const text = `${e.name} ${e.description ?? ""} ${e.owner ?? ""} ${e.tags.join(" ")} ${Object.values(e.properties).join(" ")}`.toLowerCase();
      if (match(text)) out.push({ key: "e" + e.id, kind: "element", id: e.id, label: e.name, detail: registry.elementType(e.type)?.name ?? e.type });
    }
    for (const v of Object.values(ws.views)) if (match(`${v.name} ${v.description ?? ""}`.toLowerCase())) out.push({ key: "v" + v.id, kind: "view", id: v.id, label: v.name, detail: t("View · {notation}", { notation: registry.packs.get(v.notation)?.name ?? v.notation }) });
    for (const a of Object.values(ws.adrs)) if (match(`${a.id} ${a.title} ${a.body}`.toLowerCase())) out.push({ key: "a" + a.id, kind: "adr", id: a.id, label: `${a.id} ${a.title}`, detail: t("Decision · {status}", { status: a.status }) });
    // Names that start with the query first.
    return out.sort((x, y) => Number(!x.label.toLowerCase().startsWith(words[0])) - Number(!y.label.toLowerCase().startsWith(words[0])) || x.label.localeCompare(y.label)).slice(0, 100);
  }, [q]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() =>
      void fullTextSearch(q).then((hits) => {
        if (!live) return;
        const ws = model.state;
        setFts(hits.filter((h) => (h.kind === "element" ? ws.elements[h.id] : h.kind === "view" ? ws.views[h.id] : ws.adrs[h.id])).map((h) => ({ key: "f" + h.kind + h.id, kind: h.kind, id: h.id, label: h.kind === "element" ? ws.elements[h.id].name : h.kind === "view" ? ws.views[h.id].name : ws.adrs[h.id].title, detail: h.snippet.replace(/\s+/g, " ") })));
      }), 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  // Grouped by type (views, elements, decisions), keeping the ranking inside each group.
  const hits = useMemo(
    () => [...local, ...fts.filter((f) => !local.some((l) => l.kind === f.kind && l.id === f.id))].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]),
    [local, fts],
  );
  useEffect(() => setIndex(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, hits]);
  const close = () => set({ searchOpen: false });
  const open = (h?: Hit) => {
    if (!h) return;
    close();
    if (h.kind === "view") return openViewTab(h.id);
    if (h.kind === "adr") return set({ page: "adrs", openAdr: h.id });
    const v = viewsContaining(model.state, h.id)[0];
    select([h.id]);
    if (v) openViewTab(v.id);
    else set({ page: "inventory" });
  };
  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="dialog"
          aria-describedby={undefined}
          aria-label={t("Search")}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            input.current?.focus();
          }}
        >
          <Dialog.Title className="sr-only">{t("Search")}</Dialog.Title>
          <input
            ref={input}
            className="input"
            style={{ border: 0, borderBottom: "1px solid var(--border)", borderRadius: 0, padding: 12, fontSize: 15 }}
            placeholder={t("Search elements, views and decisions…")}
            aria-label={t("Search")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (setIndex((i) => Math.min(i + 1, Math.max(0, hits.length - 1))), e.preventDefault());
              else if (e.key === "ArrowUp") (setIndex((i) => Math.max(i - 1, 0)), e.preventDefault());
              else if (e.key === "Enter") open(hits[index]);
              else if (e.key === "Escape") close();
            }}
          />
          <div ref={listRef} className="scroll" role="listbox" aria-label={t("Results")} data-testid="search-results" style={{ maxHeight: 380, padding: "4px 0" }}>
            {!q.trim() && hits.length > 0 && <div className="h" style={{ paddingTop: 6 }}>{t("Views in this workspace")}</div>}
            {hits.map((h, i) => {
              const Icon = KIND_ICON[h.kind];
              const heading = q.trim() && h.kind !== hits[i - 1]?.kind;
              return (
                <Fragment key={h.key}>
                {heading && <div className="h" role="presentation" style={{ paddingTop: 6 }}>{KIND_HEADING[h.kind]()}</div>}
                <div role="option" aria-selected={i === index} className={`row${i === index ? " active" : ""}`} style={{ padding: "6px 12px" }} onClick={() => open(h)} onMouseEnter={() => setIndex(i)}>
                  <Icon size={14} strokeWidth={1.8} className="muted" aria-hidden />
                  <span>{h.label}</span>
                  <span className="muted" style={{ marginLeft: "auto", fontSize: 11, maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.detail}</span>
                </div>
                </Fragment>
              );
            })}
            {q && !hits.length && <div className="row muted" style={{ padding: 12 }}>{t("Nothing found")}</div>}
          </div>
          <div className="dialog-foot faint" style={{ justifyContent: "space-between", fontSize: 11.5, padding: "8px 14px" }}>
            <span>{t("↑↓ Navigate · ↵ Open · Esc Close")}</span>
            {q.trim() ? <span>{t("{count} results", { count: hits.length })}</span> : <span>{t("Type to filter elements, views, or ADRs")}</span>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
