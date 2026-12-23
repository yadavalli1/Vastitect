import { useMemo, useState } from "react";
import { LIFECYCLE_PHASES, type Element } from "@vastitecture/core";
import { registry, select, set, useModel } from "../state";
import { phaseLabel } from "../panels/Properties";
import { t } from "../i18n";
import { GanttChart } from "lucide-react";
import { EmptyState, PageHeader } from "../ui";

/** Distinct hues plus a pattern per phase, so phases differ in more than colour. */
const PHASE_STYLE: Record<string, { bg: string; pattern?: string }> = {
  plan: { bg: "#e2e8f0", pattern: "repeating-linear-gradient(45deg,transparent 0 4px,rgba(0,0,0,.18) 4px 6px)" },
  phaseIn: { bg: "#93c5fd", pattern: "repeating-linear-gradient(90deg,transparent 0 6px,rgba(0,0,0,.15) 6px 8px)" },
  active: { bg: "#2563eb" },
  phaseOut: { bg: "#f59e0b", pattern: "repeating-linear-gradient(-45deg,transparent 0 4px,rgba(0,0,0,.2) 4px 6px)" },
  endOfLife: { bg: "#7f1d1d" },
};
const DAY = 86400000;

/** Timeline of every element with lifecycle dates, one bar segment per phase. */
export function RoadmapPage() {
  const elements = useModel((ws) => ws.elements);
  const [owner, setOwner] = useState("");
  const [type, setType] = useState("");
  const rows = useMemo(
    () =>
      Object.values(elements)
        .filter((e) => e.lifecycle?.dates && Object.keys(e.lifecycle.dates).length)
        .filter((e) => (!owner || e.owner === owner) && (!type || e.type === type))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [elements, owner, type],
  );
  const owners = [...new Set(Object.values(elements).map((e) => e.owner).filter(Boolean))].sort() as string[];
  const types = [...new Set(Object.values(elements).filter((e) => e.lifecycle?.dates).map((e) => e.type))].sort();
  const now = Date.now();
  const dates = rows.flatMap((e) => Object.values(e.lifecycle!.dates!).map((d) => Date.parse(d))).filter(Number.isFinite);
  const start = new Date(new Date(Math.min(now, ...dates)).getFullYear(), 0, 1).getTime();
  const end = new Date(new Date(Math.max(now + 365 * DAY, ...dates)).getFullYear() + 1, 0, 1).getTime();
  const pct = (ms: number) => ((ms - start) / (end - start)) * 100;
  const first = new Date(start).getFullYear();
  const years = Array.from({ length: new Date(end).getFullYear() - first }, (_, i) => first + i);
  const segments = (e: Element) => {
    const d = e.lifecycle!.dates!;
    const known = LIFECYCLE_PHASES.filter((p) => d[p]).map((p) => ({ p, at: Date.parse(d[p]!) })).filter((k) => Number.isFinite(k.at)).sort((a, b) => a.at - b.at);
    return known.map((k, i) => ({ phase: k.p, from: k.at, to: k.p === "endOfLife" ? Math.min(end, k.at + 180 * DAY) : known[i + 1]?.at ?? end }));
  };
  return (
    <div className="page wide" data-testid="roadmap-page">
      <PageHeader icon={GanttChart} title={t("Lifecycle roadmap")} description={t("When each element is planned, phased in, active, phased out and retired, from the lifecycle dates in the model.")} />
      <div className="flex items-center gap-2" style={{ marginBottom: 16, flexWrap: "wrap" }}>
        <select className="input" style={{ width: "auto" }} aria-label={t("Owner")} value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">{t("All owners")}</option>
          {owners.map((o) => <option key={o}>{o}</option>)}
        </select>
        <select className="input" style={{ width: "auto" }} aria-label={t("Element type")} value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">{t("All types")}</option>
          {types.map((ty) => <option key={ty} value={ty}>{registry.elementType(ty)?.name ?? ty}</option>)}
        </select>
        <span className="flex items-center gap-3 faint" aria-label={t("Legend")} style={{ marginLeft: "auto", fontSize: 12 }}>
          {LIFECYCLE_PHASES.map((p) => (
            <span key={p} className="flex items-center gap-1"><span style={{ width: 22, height: 12, background: PHASE_STYLE[p].pattern ? `${PHASE_STYLE[p].pattern}, ${PHASE_STYLE[p].bg}` : PHASE_STYLE[p].bg, border: "1px solid var(--border-strong)", borderRadius: 3 }} />{phaseLabel(p)}</span>
          ))}
        </span>
      </div>
      {!rows.length && (owner || type) && types.length > 0 && (
        <EmptyState
          icon={GanttChart}
          title={t("No elements match these filters")}
          action={<button className="btn" onClick={() => { setOwner(""); setType(""); }}>{t("Clear filters")}</button>}
        >
          {t("Other elements have lifecycle dates, but none with this owner and type.")}
        </EmptyState>
      )}
      {!rows.length && !((owner || type) && types.length > 0) && <EmptyState icon={GanttChart} title={t("Nothing on the roadmap yet")}>{t("No element has lifecycle dates yet. Add them in an element's properties or the fact sheets.")}</EmptyState>}
      {!!rows.length && (
        <div className="card card-pad" style={{ display: "grid", gridTemplateColumns: "220px 1fr", rowGap: 6 }} role="table" aria-label={t("Lifecycle roadmap")}>
          <div />
          <div style={{ position: "relative", height: 18, borderBottom: "1px solid var(--border)" }}>
            {years.map((y) => <span key={y} style={{ position: "absolute", left: `${pct(new Date(y, 0, 1).getTime())}%`, fontSize: 11 }} className="muted">{y}</span>)}
          </div>
          {rows.map((e) => (
            <div key={e.id} role="row" style={{ display: "contents" }}>
              <button role="rowheader" className="btn ghost sm" style={{ justifyContent: "flex-start", overflow: "hidden", fontWeight: 400 }} onClick={() => (select([e.id]), set({ page: "inventory" }))}>{e.name}</button>
              <div role="cell" style={{ position: "relative", height: 26, background: "var(--panel-2)", borderRadius: 6 }}>
                {years.map((y) => <span key={y} style={{ position: "absolute", left: `${pct(new Date(y, 0, 1).getTime())}%`, top: 0, bottom: 0, borderLeft: "1px dotted var(--border)" }} />)}
                {segments(e).map((s) => (
                  <span key={s.phase} data-phase={s.phase} title={`${phaseLabel(s.phase)}: ${new Date(s.from).toISOString().slice(0, 10)}`}
                    style={{ position: "absolute", left: `${pct(s.from)}%`, width: `${Math.max(0.5, pct(s.to) - pct(s.from))}%`, top: 3, bottom: 3, background: PHASE_STYLE[s.phase].pattern ? `${PHASE_STYLE[s.phase].pattern}, ${PHASE_STYLE[s.phase].bg}` : PHASE_STYLE[s.phase].bg, borderRadius: 3, fontSize: 10, color: s.phase === "active" || s.phase === "endOfLife" ? "#fff" : "#0f172a", overflow: "hidden", whiteSpace: "nowrap", paddingLeft: 3 }}>
                    {phaseLabel(s.phase)}
                  </span>
                ))}
                <span role="img" aria-label={t("Today")} style={{ position: "absolute", left: `${pct(now)}%`, top: -2, bottom: -2, borderLeft: "2px solid var(--danger)" }}><span style={{ position: "absolute", left: -4, top: -3, width: 6, height: 6, borderRadius: "50%", background: "var(--danger)" }} /></span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
