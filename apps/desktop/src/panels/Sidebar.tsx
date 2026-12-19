import { useMemo, useState } from "react";
import { presentationType, searchElements } from "@vastitecture/core";
import { shapeGeom } from "@vastitecture/render";
import { closeViewTab, dispatch, model, openViewTab, registry, select, useApp, useModel, useRegistryVersion } from "../state";
import { createElementInView, createView, duplicateView, placeElement, sizeOf, visibleFreeSpot } from "../ops";
import { DND_ELEMENT, DND_TYPE } from "../canvas/Canvas";
import { focusCanvas } from "../canvas/nodes";
import { t } from "../i18n";
import { Copy, FolderOpen, GripVertical, LayoutTemplate, Plus, Search, Trash2, X } from "lucide-react";
import { IconButton } from "../ui";
import { ContextMenu } from "./ContextMenu";

function NewView({ onDone }: { onDone(): void }) {
  const packs = [...registry.packs.values()].filter((p) => p.viewpoints.length);
  const [notation, setNotation] = useState(packs[0]?.id ?? "");
  const pack = registry.packs.get(notation);
  const [viewpoint, setViewpoint] = useState(pack?.viewpoints[0]?.id ?? "");
  const [name, setName] = useState("");
  const vps = pack?.viewpoints ?? [];
  const vp = vps.find((v) => v.id === viewpoint) ?? vps[0];
  return (
    <form
      className="card card-pad"
      style={{ margin: "0 8px 8px", padding: "4px 12px 12px" }}
      onSubmit={(e) => {
        e.preventDefault();
        createView(notation, vp?.id, name.trim() || vp?.name || t("New view"));
        onDone();
      }}
    >
      <label className="label" htmlFor="nv-notation">{t("Notation")}</label>
      <select id="nv-notation" className="input" value={notation} onChange={(e) => (setNotation(e.target.value), setViewpoint(registry.packs.get(e.target.value)?.viewpoints[0]?.id ?? ""))}>
        {packs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <label className="label" htmlFor="nv-viewpoint">{t("Viewpoint")}</label>
      <select id="nv-viewpoint" className="input" value={vp?.id ?? ""} onChange={(e) => setViewpoint(e.target.value)}>
        {vps.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
      </select>
      <label className="label" htmlFor="nv-name">{t("Name")}</label>
      <input id="nv-name" className="input" value={name} placeholder={vp?.name} onChange={(e) => setName(e.target.value)} autoFocus />
      <div className="flex gap-2 mt-3">
        <button className="btn primary" type="submit">{t("Create view")}</button>
        <button className="btn" type="button" onClick={onDone}>{t("Cancel")}</button>
      </div>
    </form>
  );
}

export function Sidebar({ width = 264 }: { width?: number }) {
  useRegistryVersion();
  const views = useModel((ws) => ws.views);
  const elements = useModel((ws) => ws.elements);
  const activeView = useApp((s) => s.activeView);
  const page = useApp((s) => s.page);
  const selectedEls = useApp((s) => s.selection.elements);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const [paletteFilter, setPaletteFilter] = useState({ key: "", q: "" });
  const [tab, setTab] = useState<"palette" | "model">("palette");
  const [viewMenu, setViewMenu] = useState<{ x: number; y: number; viewId: string; name: string } | null>(null);
  const view = activeView ? views[activeView] : undefined;

  const grouped = useMemo(() => {
    const g = new Map<string, typeof views[string][]>();
    for (const v of Object.values(views).sort((a, b) => a.name.localeCompare(b.name))) g.set(v.notation, [...(g.get(v.notation) ?? []), v]);
    return [...g.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [views]);

  const palette = view ? registry.paletteFor(view.notation, view.viewpoint) : [];
  // The palette filter belongs to the palette it was typed in: another notation or viewpoint starts unfiltered,
  // so a filter that is no longer visible can never hide every shape.
  const paletteKey = view ? `${view.notation}|${view.viewpoint ?? ""}` : "";
  const pq = paletteFilter.key === paletteKey ? paletteFilter.q : "";
  const setPq = (q: string) => setPaletteFilter({ key: paletteKey, q });
  const filteredPalette = useMemo(() => {
    const needle = pq.trim().toLowerCase();
    return needle ? palette.filter((p) => p.name.toLowerCase().includes(needle) || (p.category ?? "").toLowerCase().includes(needle)) : palette;
  }, [palette, pq]);
  const categories = [...new Set(filteredPalette.map((p) => p.category ?? ""))];
  const found = useMemo(() => searchElements({ elements } as never, q).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 300), [elements, q]);
  const inView = new Set(view?.nodes.map((n) => n.element));

  const addAtCentre = (type: string) => {
    if (!view) return;
    const [w, h] = sizeOf(type);
    createElementInView(view.id, type, visibleFreeSpot(view.id, w, h));
    focusCanvas();
  };

  return (
    <aside className="side chrome flex flex-col border-r" style={{ width, minWidth: 180, flex: "none" }} aria-label={t("Views and palette")}>
      <div className="flex items-center" style={{ padding: "6px 8px 0 0" }}>
        <div className="h" style={{ flex: 1 }}>{t("Views")}</div>
        <IconButton size="sm" icon={Plus} label={t("New view")} pressed={adding} onClick={() => setAdding(!adding)} />
      </div>
      {adding && <NewView onDone={() => setAdding(false)} />}
      <nav className="scroll" style={{ maxHeight: "42%", minHeight: 60, paddingBottom: 6 }} aria-label={t("Views")}>
        {grouped.map(([notation, list]) => (
          <div key={notation}>
            <div className="faint" style={{ padding: "8px 16px 3px", fontSize: 11.5, fontWeight: 500 }}>{registry.packs.get(notation)?.name ?? notation}</div>
            {list.map((v) => (
              <div
                key={v.id}
                role="button"
                tabIndex={0}
                className={`row${v.id === activeView && page === "diagram" ? " active" : ""}`}
                onClick={() => (openViewTab(v.id), select())}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openViewTab(v.id);
                    select();
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setViewMenu({ x: e.clientX, y: e.clientY, viewId: v.id, name: v.name });
                }}
              >
                <LayoutTemplate size={14} strokeWidth={1.8} className="faint" style={{ flex: "none" }} aria-hidden />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.name}</span>
                <span className="faint" style={{ marginLeft: "auto", fontSize: 11, fontVariantNumeric: "tabular-nums" }}>{v.nodes.length}</span>
              </div>
            ))}
          </div>
        ))}
        {!grouped.length && <div className="row muted">{t("No views yet")}</div>}
      </nav>
      <div style={{ padding: "8px 10px", borderTop: "1px solid var(--border)" }}>
        <div className="tabs" role="tablist" style={{ display: "flex" }}>
          <button role="tab" aria-selected={tab === "palette"} style={{ flex: 1 }} onClick={() => setTab("palette")}>{t("Palette")}</button>
          <button role="tab" aria-selected={tab === "model"} style={{ flex: 1 }} onClick={() => setTab("model")}>{t("Model")}</button>
        </div>
      </div>
      {tab === "palette" ? (
        <div className="flex flex-col flex-1" style={{ minHeight: 0 }} data-testid="palette">
          {(palette.length > 6 || !!pq) && (
            <div style={{ padding: "0 10px 6px", position: "relative" }}>
              <Search size={13} strokeWidth={1.8} className="faint" style={{ position: "absolute", left: 19, top: 8 }} aria-hidden />
              <input
                className="input"
                style={{ paddingLeft: 28, paddingRight: pq ? 26 : 9 }}
                aria-label={t("Filter palette")}
                placeholder={t("Filter shapes…")}
                value={pq}
                onChange={(e) => setPq(e.target.value)}
              />
              {pq && (
                <button
                  type="button"
                  aria-label={t("Clear")}
                  className="btn ghost icon sm"
                  style={{ position: "absolute", right: 13, top: 2 }}
                  onClick={() => setPq("")}
                >
                  <X size={12} strokeWidth={1.8} aria-hidden />
                </button>
              )}
            </div>
          )}
          <div className="scroll flex-1" style={{ paddingBottom: 8 }}>
            {!view && <div className="row muted">{t("Open a view to see its palette")}</div>}
            {categories.map((c) => (
              <div key={c}>
                {c && <div className="h" style={{ paddingTop: 10 }}>{c}</div>}
                {filteredPalette.filter((p) => (p.category ?? "") === c).map((p) => {
                  const g = shapeGeom(p.shape, 20, 14);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className="row palette-item"
                      draggable
                      title={t("Drag onto the canvas, or click to add")}
                      data-palette={p.id}
                      onDragStart={(e) => e.dataTransfer.setData(DND_TYPE, p.id)}
                      onClick={() => addAtCentre(p.id)}
                    >
                      <svg width="20" height="14" viewBox="-1 -1 22 16" style={{ flex: "none" }} aria-hidden>
                        {g.parts.map((part, i) =>
                          part.role === "shade" ? (
                            <path key={i} d={part.d} fill="#000" fillOpacity={0.18} />
                          ) : (
                            <path
                              key={i}
                              d={part.d}
                              fill={part.role === "detail" || g.dashed ? "transparent" : p.fill ?? "var(--node-fill)"}
                              stroke="var(--node-stroke)"
                              strokeWidth={1.2}
                              strokeDasharray={g.dashed ? "3 2" : undefined}
                            />
                          ),
                        )}
                      </svg>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                      <GripVertical size={13} strokeWidth={1.8} className="faint grip" aria-hidden />
                    </button>
                  );
                })}
              </div>
            ))}
            {view && pq && !filteredPalette.length && <div className="row muted">{t("No matching shapes")}</div>}
          </div>
        </div>
      ) : (
        <div className="flex flex-col flex-1" style={{ minHeight: 0 }}>
          <div style={{ padding: "2px 10px 8px", position: "relative" }}>
            <Search size={14} strokeWidth={1.8} className="faint" style={{ position: "absolute", left: 20, top: 8 }} aria-hidden />
            <input className="input" style={{ paddingLeft: 30, paddingRight: q ? 26 : 9 }} aria-label={t("Search the model")} placeholder={t("Search… (type:, tag:, owner:)")} value={q} onChange={(e) => setQ(e.target.value)} />
            {q && (
              <button
                type="button"
                aria-label={t("Clear")}
                className="btn ghost icon sm"
                style={{ position: "absolute", right: 13, top: 4 }}
                onClick={() => setQ("")}
              >
                <X size={12} strokeWidth={1.8} aria-hidden />
              </button>
            )}
          </div>
          <div className="scroll flex-1">
            {found.map((e) => (
              <div
                key={e.id}
                className={`row${selectedEls.includes(e.id) ? " active" : ""}`}
                draggable
                title={t("Drag into a view to show this element there")}
                onDragStart={(ev) => ev.dataTransfer.setData(DND_ELEMENT, e.id)}
                onClick={() => select([e.id])}
                onDoubleClick={() => {
                  if (!view) return;
                  const type = presentationType(model.state, e, view.notation, registry);
                  const [w, h] = type ? sizeOf(type) : [150, 80];
                  placeElement(view.id, e.id, visibleFreeSpot(view.id, w, h));
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", opacity: inView.has(e.id) ? 1 : 0.7 }}>{e.name}</span>
                <span className="faint" style={{ marginLeft: "auto", fontSize: 11, whiteSpace: "nowrap" }}>{registry.elementType(e.type)?.name ?? e.type}</span>
              </div>
            ))}
            {!found.length && <div className="row muted">{t("No elements")}</div>}
          </div>
        </div>
      )}
      {viewMenu && (
        <ContextMenu
          x={viewMenu.x}
          y={viewMenu.y}
          label={t("View actions")}
          onClose={() => setViewMenu(null)}
          items={[
            { label: t("Open"), icon: FolderOpen, onSelect: () => (openViewTab(viewMenu.viewId), select()) },
            { label: t("Duplicate view"), icon: Copy, onSelect: () => void duplicateView(viewMenu.viewId) },
            "separator",
            {
              label: t("Delete view"),
              icon: Trash2,
              danger: true,
              onSelect: () => {
                dispatch({ type: "removeView", id: viewMenu.viewId }, t("Delete view"));
                closeViewTab(viewMenu.viewId);
              },
            },
          ]}
        />
      )}
    </aside>
  );
}

