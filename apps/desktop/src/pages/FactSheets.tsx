import { useMemo, useState } from "react";
import { LIFECYCLE_PHASES, searchElements, type Element, type Id, type PropertyDef, type Table, type Workspace } from "@vastitecture/core";
import { dispatch, model, registry, select, set, toast, useApp, useModel, useRegistryVersion } from "../state";
import { phaseLabel } from "../panels/Properties";
import { TableExport } from "./Reports";
import { showOnCanvas } from "./Insights";
import { t } from "../i18n";
import { Eye, Table2, X } from "lucide-react";
import { Button, IconButton, PageHeader, safeHref } from "../ui";
import { Modal } from "../panels/Dialogs";

const BUILTIN = ["name", "type", "owner", "lifecycle", "tags"] as const;

function Cell({ value, onCommit, def, label }: { value: string; onCommit(v: string): void; def?: PropertyDef; label: string }) {
  const [v, setV] = useState(value);
  const [cur, setCur] = useState(value);
  if (cur !== value) (setCur(value), setV(value));
  if (def?.type === "enum")
    return (
      <select aria-label={label} value={value} onChange={(e) => onCommit(e.target.value)}>
        <option value="">—</option>
        {def.options?.map((o) => <option key={o}>{o}</option>)}
      </select>
    );
  return <input aria-label={label} value={v} type={def?.type === "number" ? "number" : "text"} onChange={(e) => setV(e.target.value)} onBlur={(e) => (def?.type === "number" && (e.target.validity.badInput || !Number.isFinite(Number(v))) ? setV(value) : v !== value && onCommit(v))} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />;
}

/** The inventory: every element as a fact sheet row, editable in place, filterable and bulk-editable. */
export function FactSheetsPage() {
  useRegistryVersion();
  const elements = useModel((ws) => ws.elements);
  const savedFilters = useModel((ws) => ws.savedFilters);
  const selection = useApp((s) => s.selection.elements);
  const [q, setQ] = useState("");
  const [types, setTypes] = useState<string[]>([]);
  const [ticked, setChecked] = useState<Set<Id>>(new Set());
  // An element that was deleted (here, by undo, or on disk) is no longer selected.
  const checked = useMemo(() => new Set([...ticked].filter((id) => elements[id])), [ticked, elements]);
  const [bulk, setBulk] = useState<{ field: string; value: string }>({ field: "owner", value: "" });
  const [saveOpen, setSaveOpen] = useState(false);
  const [filterName, setFilterName] = useState("");

  const portfolio = useMemo(() => [...registry.packs.values()].flatMap((p) => p.globalProperties ?? []).filter((d) => d.group === "Portfolio"), [registry.version]);
  const usedTypes = useMemo(() => [...new Set(Object.values(elements).map((e) => e.type))].sort((a, b) => (registry.elementType(a)?.name ?? a).localeCompare(registry.elementType(b)?.name ?? b)), [elements]);
  const rows = useMemo(
    () => searchElements(model.state, q).filter((e) => !types.length || types.includes(e.type)).sort((a, b) => a.name.localeCompare(b.name)),
    [elements, q, types],
  );
  const up = (e: Element, patch: Partial<Element>) => dispatch({ type: "updateElement", id: e.id, patch }, t("Edit fact sheet"));
  const setProp = (e: Element, key: string, raw: string, def?: PropertyDef) => {
    const properties = { ...e.properties };
    if (raw === "") delete properties[key];
    else properties[key] = def?.type === "number" ? Number(raw) : raw;
    up(e, { properties });
  };
  const table: Table = {
    title: t("Fact sheets"),
    columns: [t("Name"), t("Type"), t("Owner"), t("Lifecycle"), ...portfolio.map((d) => d.label), t("Tags")],
    rows: rows.map((e) => [e.name, registry.elementType(e.type)?.name ?? e.type, e.owner ?? "", e.lifecycle?.phase ?? "", ...portfolio.map((d) => (e.properties[d.key] as string | number) ?? ""), e.tags.join(", ")]),
    rowIds: rows.map((e) => e.id),
  };
  const all = rows.length > 0 && rows.every((e) => checked.has(e.id));
  const bulkDef = portfolio.find((d) => d.key === bulk.field);
  const applyBulk = () => {
    if (bulkDef?.type === "number" && !Number.isFinite(Number(bulk.value))) return toast(t("{field} must be a number", { field: bulkDef.label }), "warn");
    const targets = rows.filter((e) => checked.has(e.id));
    const cmds = targets.map((e) => {
      const f = bulk.field;
      if (f === "owner") return { type: "updateElement" as const, id: e.id, patch: { owner: bulk.value || undefined } };
      if (f === "lifecycle") return { type: "updateElement" as const, id: e.id, patch: { lifecycle: { ...e.lifecycle, phase: (bulk.value || undefined) as never } } };
      if (f === "addTag") return { type: "updateElement" as const, id: e.id, patch: { tags: [...new Set([...e.tags, bulk.value.trim()])].filter(Boolean) } };
      const def = portfolio.find((d) => d.key === f);
      const properties = { ...e.properties };
      if (!bulk.value) delete properties[f];
      else properties[f] = def?.type === "number" ? Number(bulk.value) : bulk.value;
      return { type: "updateElement" as const, id: e.id, patch: { properties } };
    });
    dispatch(cmds, t("Bulk edit {count} elements", { count: cmds.length }));
  };
  // Mark the filtered (or checked) elements on the diagrams; the marks follow later edits. Checked rows
  // are marked as checked, whether or not the current filter still shows them, so the title's count
  // and the marks agree.
  const showInDiagrams = (only?: Set<Id>) => {
    const [query, ty] = [q, types];
    const title = t("Fact sheets: {filter}", { filter: [query, ...ty.map((x) => registry.elementType(x)?.name ?? x)].filter(Boolean).join(", ") || t("all") });
    const picked = only && [...only];
    showOnCanvas((now: Workspace) => {
      const ids = picked ? picked.filter((id) => now.elements[id]) : searchElements(now, query).filter((e) => !ty.length || ty.includes(e.type)).map((e) => e.id);
      // The count follows the model: deleting a checked element takes it out of the title too.
      return { title: picked ? t("{count} selected fact sheets", { count: ids.length }) : title, elements: Object.fromEntries(ids.map((id) => [id, { tone: "info" as const }])) };
    });
  };
  return (
    <div className="page wide" data-testid="factsheets-page">
      <PageHeader icon={Table2} title={t("Fact sheets")} description={t("Every element in the model, with ownership, lifecycle and portfolio ratings. Edit cells in place, or select rows to change many at once.")} actions={<TableExport table={table} base="fact-sheets" />} />
      <div className="flex items-center gap-2" style={{ flexWrap: "wrap", marginBottom: 12 }}>
        <div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
          <input className="input" style={{ width: 300, paddingRight: q ? 28 : undefined }} aria-label={t("Filter fact sheets")} placeholder={t("Filter… (type:, tag:, owner:, phase:, no:owner)")} value={q} onChange={(e) => setQ(e.target.value)} />
          {q && <span style={{ position: "absolute", right: 4 }}><IconButton size="sm" icon={X} label={t("Clear")} onClick={() => setQ("")} /></span>}
        </div>
        <select className="input" style={{ width: "auto" }} aria-label={t("Element type")} value={types[0] ?? ""} onChange={(e) => setTypes(e.target.value ? [e.target.value] : [])}>
          <option value="">{t("All types")}</option>
          {usedTypes.map((ty) => <option key={ty} value={ty}>{registry.elementType(ty)?.name ?? ty}</option>)}
        </select>
        <select className="input" style={{ width: "auto" }} aria-label={t("Saved filters")} value="" onChange={(e) => {
          const f = savedFilters.find((x) => x.name === e.target.value);
          if (f) (setQ(f.query), setTypes(f.types));
        }}>
          <option value="">{t("Saved filters…")}</option>
          {savedFilters.map((f) => <option key={f.name}>{f.name}</option>)}
        </select>
        <button className="btn" disabled={!q && !types.length} onClick={() => {
          setFilterName(q || types.join(", "));
          setSaveOpen(true);
        }}>{t("Save filter")}</button>
        <Button icon={Eye} disabled={!rows.length} onClick={() => showInDiagrams()}>{t("Show in diagrams")}</Button>
        <span className="faint" style={{ marginLeft: "auto" }}>{t("{count} elements", { count: rows.length })}</span>
      </div>
      {checked.size > 0 && (
        <div className="callout flex items-center gap-2" style={{ marginBottom: 12, alignItems: "center", background: "var(--accent-soft)", borderColor: "transparent" }} role="group" aria-label={t("Bulk edit")}>
          <strong>{t("{count} selected", { count: checked.size })}</strong>
          <span>{t("Set")}</span>
          <select className="input" style={{ width: "auto" }} aria-label={t("Bulk field")} value={bulk.field} onChange={(e) => setBulk({ field: e.target.value, value: "" })}>
            <option value="owner">{t("Owner")}</option>
            <option value="lifecycle">{t("Lifecycle")}</option>
            <option value="addTag">{t("Add tag")}</option>
            {portfolio.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
          </select>
          {bulk.field === "lifecycle" ? (
            <select className="input" style={{ width: "auto" }} aria-label={t("Bulk value")} value={bulk.value} onChange={(e) => setBulk({ ...bulk, value: e.target.value })}>
              <option value="">—</option>
              {LIFECYCLE_PHASES.map((p) => <option key={p} value={p}>{phaseLabel(p)}</option>)}
            </select>
          ) : bulkDef?.type === "enum" ? (
            <select className="input" style={{ width: "auto" }} aria-label={t("Bulk value")} value={bulk.value} onChange={(e) => setBulk({ ...bulk, value: e.target.value })}>
              <option value="">—</option>
              {bulkDef.options?.map((o) => <option key={o}>{o}</option>)}
            </select>
          ) : (
            <input aria-label={t("Bulk value")} className="input" style={{ width: 200 }} value={bulk.value} onChange={(e) => setBulk({ ...bulk, value: e.target.value })} />
          )}
          <button className="btn primary" onClick={applyBulk}>{t("Apply to selected")}</button>
          <Button icon={Eye} onClick={() => showInDiagrams(new Set(checked))}>{t("Show in diagrams")}</Button>
          <button className="btn" onClick={() => setChecked(new Set())}>{t("Clear selection")}</button>
        </div>
      )}
      <div className="card scroll" style={{ maxHeight: "calc(100vh - 250px)" }}>
        <table className="data-table" data-testid="factsheets">
          <thead>
            <tr>
              <th><input type="checkbox" aria-label={t("Select all")} checked={all} onChange={() => setChecked(all ? new Set() : new Set(rows.map((e) => e.id)))} /></th>
              {table.columns.map((c) => <th key={c}>{c}</th>)}
              <th>{t("Links")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id} data-element={e.id} className={selection.includes(e.id) ? "selected" : undefined}>
                <td><input type="checkbox" aria-label={t("Select {name}", { name: e.name })} checked={checked.has(e.id)} onChange={() => setChecked((s) => { const n = new Set(s); n.has(e.id) ? n.delete(e.id) : n.add(e.id); return n; })} /></td>
                <td style={{ minWidth: 180 }}><Cell label={t("Name of {name}", { name: e.name })} value={e.name} onCommit={(v) => v.trim() && up(e, { name: v.trim() })} /></td>
                <td className="muted" style={{ whiteSpace: "nowrap" }}>
                  <button className="btn ghost sm" style={{ padding: "0 6px", marginLeft: -6, color: "var(--muted)", fontWeight: 400 }} title={t("Show in diagrams")} onClick={() => (select([e.id]), set({ page: "diagram" }))}>{registry.elementType(e.type)?.name ?? e.type}</button>
                </td>
                <td style={{ minWidth: 150 }}><Cell label={t("Owner of {name}", { name: e.name })} value={e.owner ?? ""} onCommit={(v) => up(e, { owner: v || undefined })} /></td>
                <td style={{ minWidth: 130 }}>
                  <select aria-label={t("Lifecycle of {name}", { name: e.name })} title={e.lifecycle?.phase ? phaseLabel(e.lifecycle.phase) : undefined} value={e.lifecycle?.phase ?? ""} onChange={(ev) => up(e, { lifecycle: { ...e.lifecycle, phase: (ev.target.value || undefined) as never } })}>
                    <option value="">—</option>
                    {LIFECYCLE_PHASES.map((p) => <option key={p} value={p}>{phaseLabel(p)}</option>)}
                  </select>
                </td>
                {portfolio.map((d) => (
                  <td key={d.key} style={{ minWidth: d.type === "number" ? 110 : 150 }}><Cell label={t("{field} of {name}", { field: d.label, name: e.name })} def={d} value={String(e.properties[d.key] ?? "")} onCommit={(v) => setProp(e, d.key, v, d)} /></td>
                ))}
                <td><Cell label={t("Tags of {name}", { name: e.name })} value={e.tags.join(", ")} onCommit={(v) => up(e, { tags: v.split(",").map((x) => x.trim()).filter(Boolean) })} /></td>
                <td>{e.links.map((l, i) => <a key={i} href={safeHref(l.href)} target="_blank" rel="noreferrer" className="badge accent" style={{ marginRight: 4 }}>{l.kind}</a>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {saveOpen && (
        <Modal
          title={t("Save filter")}
          onClose={() => setSaveOpen(false)}
          footer={
            <>
              <Button onClick={() => setSaveOpen(false)}>{t("Cancel")}</Button>
              <Button
                variant="primary"
                disabled={!filterName.trim()}
                onClick={() => {
                  const name = filterName.trim();
                  if (!name) return;
                  dispatch(
                    { type: "setSettings", patch: { savedFilters: [...savedFilters.filter((f) => f.name !== name), { name, query: q, types }] } },
                    t("Save filter"),
                  );
                  setSaveOpen(false);
                }}
              >
                {t("Save")}
              </Button>
            </>
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = filterName.trim();
              if (!name) return;
              dispatch(
                { type: "setSettings", patch: { savedFilters: [...savedFilters.filter((f) => f.name !== name), { name, query: q, types }] } },
                t("Save filter"),
              );
              setSaveOpen(false);
            }}
          >
            <label className="label" htmlFor="save-filter-name">{t("Name this filter")}</label>
            <input
              id="save-filter-name"
              className="input"
              autoFocus
              value={filterName}
              onChange={(e) => setFilterName(e.target.value)}
            />
          </form>
        </Modal>
      )}
    </div>
  );
}
void BUILTIN;
