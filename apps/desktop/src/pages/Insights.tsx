import { useMemo, useState } from "react";
import {
  CLASSIFICATIONS,
  comparePlateaus,
  costRollup,
  dataExposure,
  diffWorkspaces,
  fromFiles,
  makeElement,
  makeRelationship,
  makeView,
  presenceAt,
  structure,
  viewsContaining,
  type Id,
  type ModelPatch,
  type PatchDiff,
  type Workspace,
} from "@vastitecture/core";
import { app, model, openViewTab, registry, select, set, useApp, useModel, openReview, today } from "../state";
import { canPickFolder, isTauri, pickWorkspaceFolder } from "../platform";
import type { Overlay } from "../canvas/context";
import { t } from "../i18n";
import { ChartPie, Eye } from "lucide-react";
import { Button, PageHeader, Tabs } from "../ui";

type Tab = "changes" | "plateaus" | "structure" | "data" | "costs";
const inAYear = () => new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);

/** Draw an analysis over the canvas, on the view that shows most of the marked elements. */
export function showOnCanvas(build: Overlay | ((ws: Workspace) => Overlay)) {
  const ws = model.state;
  const overlay = typeof build === "function" ? { ...build(ws), rebuild: build } : build;
  const ids = Object.keys(overlay.elements);
  const score = (vid: Id) => ws.views[vid].nodes.filter((n) => overlay.elements[n.element]).length;
  const current = app.getState().activeView;
  const best = Object.keys(ws.views).sort((a, b) => score(b) - score(a))[0];
  const target = current && score(current) ? current : best && score(best) ? best : viewsContaining(ws, ids[0] ?? "")[0]?.id;
  set({ overlay, page: "diagram" });
  if (target) openViewTab(target);
}

function Name({ id }: { id: Id }) {
  const el = useModel((ws) => ws.elements[id]);
  if (!el) return <span className="muted">{id}</span>;
  return (
    <a href="#" onClick={(e) => (e.preventDefault(), select([id]), showOnCanvas({ title: el.name, elements: { [id]: { tone: "info" } } }))}>
      {el.name}
    </a>
  );
}

function ChangesTab() {
  const root = useApp((s) => s.fsLabel);
  const [base, setBase] = useState<{ label: string; ws: Workspace }>();
  const [commits, setCommits] = useState<{ hash: string; subject: string; date: string }[]>();
  const [error, setError] = useState<string>();
  const ws = useModel((w) => w);
  const diff: PatchDiff | undefined = useMemo(() => (base ? diffWorkspaces(base.ws, ws) : undefined), [base, ws]);
  const git = isTauri && /^([/\\]|[A-Za-z]:)/.test(root);
  const load = async (label: string, files: Record<string, string> | undefined) => {
    if (!files) return; // nothing was picked, or the reason why not is already shown
    setError(undefined);
    if (!files["vastitecture.yaml"]) return setError(t("That folder is not a Vastitecture workspace (no vastitecture.yaml)."));
    setBase({ label, ws: fromFiles(files).workspace });
  };
  const fromGit = async (rev: string, label: string) => {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await load(label, await invoke<Record<string, string>>("git_files_at", { root, rev }));
    } catch (e) {
      setError(String(e));
    }
  };
  const overlay = (now: Workspace): Overlay => {
    const diff = diffWorkspaces(base!.ws, now);
    const elements: Overlay["elements"] = {};
    const relationships: NonNullable<Overlay["relationships"]> = {};
    for (const a of diff.added) if (a.kind === "element") elements[a.id] = { tone: "add", badge: t("new") };
    else if (a.kind === "relationship") relationships[a.id] = "add";
    for (const c of diff.changed) if (c.kind === "element") elements[c.id] = { tone: "change", badge: c.fields.map((f) => f.field).slice(0, 2).join(", ") };
    else if (c.kind === "relationship") relationships[c.id] = "change";
    return { title: t("Changes since {base}", { base: base!.label }), elements, relationships };
  };
  return (
    <div>
      <p className="muted">{t("Compare the model with an earlier version: the last commit, any recent commit, or another copy of the workspace. Added and changed elements are marked on the diagrams.")}</p>
      <div className="flex gap-2" style={{ flexWrap: "wrap" }}>
        {git && <button className="btn" onClick={() => void fromGit("HEAD", t("the last commit"))}>{t("Compare with the last commit")}</button>}
        {git && (
          <button className="btn" onClick={async () => {
            setError(undefined);
            try {
              const { invoke } = await import("@tauri-apps/api/core");
              setCommits(await invoke("git_log", { root }));
            } catch (e) {
              setError(String(e));
            }
          }}>{t("Pick a commit…")}</button>
        )}
        {canPickFolder() && <button className="btn" onClick={async () => {
          setError(undefined);
          await load(t("the chosen folder"), await pickWorkspaceFolder().catch((e) => void setError(e instanceof Error ? e.message : String(e))));
        }}>{t("Compare with a folder…")}</button>}
      </div>
      {commits && (
        <select className="input mt-2" aria-label={t("Commit")} onChange={(e) => e.target.value && void fromGit(e.target.value, e.target.value)} defaultValue="">
          <option value="">{t("Choose a commit")}</option>
          {commits.map((c) => <option key={c.hash} value={c.hash}>{c.date} {c.hash} {c.subject}</option>)}
        </select>
      )}
      {!git && !canPickFolder() && <p className="muted">{t("Open a workspace folder in the desktop app to compare with Git history.")}</p>}
      {error && <p className="sev-error" role="alert">{error}</p>}
      {diff && (
        <div data-testid="changes">
          <h3>{t("Since {base}", { base: base!.label })}: <span style={{ color: "var(--ok)" }}>+{diff.added.length}</span> · <span style={{ color: "var(--warn)" }}>~{diff.changed.length}</span> · <span style={{ color: "var(--danger)" }}>−{diff.removed.length}</span></h3>
          {!!(diff.added.length + diff.changed.length) && <button className="btn primary" onClick={() => showOnCanvas(overlay)}>{t("Show on the diagrams")}</button>}
          <ul className="prose-list" style={{ fontSize: 13 }}>
            {diff.added.map((a) => <li key={a.kind + a.id} style={{ color: "var(--ok)" }}>+ {a.kind}: {a.label}</li>)}
            {diff.changed.map((c) => <li key={c.kind + c.id} style={{ color: "var(--warn)" }}>~ {c.kind}: {c.label} ({c.fields.map((f) => f.field).join(", ")})</li>)}
            {diff.removed.map((r) => <li key={r.kind + r.id} style={{ color: "var(--danger)" }}>− {r.kind}: {r.label}</li>)}
          </ul>
          {!diff.added.length && !diff.changed.length && !diff.removed.length && <p>{t("No differences.")}</p>}
        </div>
      )}
    </div>
  );
}

function PlateausTab() {
  const ws = useModel((w) => w);
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(inAYear());
  const d = useMemo(() => comparePlateaus(ws, from, to, registry), [ws, from, to]);
  const dated = Object.values(ws.elements).filter((e) => e.lifecycle?.dates && Object.keys(e.lifecycle.dates).length).length;
  const overlay = (now: Workspace): Overlay => {
    const d = comparePlateaus(now, from, to, registry);
    return {
    title: t("Migration {from} → {to}", { from, to }),
    elements: Object.fromEntries([
      ...d.introduced.map((id) => [id, { tone: "add" as const, badge: t("new by {date}", { date: to }) }]),
      ...d.retired.map((id) => [id, { tone: "remove" as const, badge: t("gone by {date}", { date: to }) }]),
      ...d.changed.map((c) => [c.id, { tone: "change" as const, badge: c.to }]),
      ...d.broken.map((b) => [b.dependent, { tone: "warn" as const, badge: t("at risk") }]),
    ]),
    relationships: Object.fromEntries(d.broken.map((b) => [b.relationship, "warn" as const])),
    };
  };
  const migrationView = () => {
    const asIs = makeElement("archimate:Plateau", t("As-is {date}", { date: from }));
    const toBe = makeElement("archimate:Plateau", t("To-be {date}", { date: to }));
    const members = (date: string) => Object.values(ws.elements).filter((e) => e.lifecycle?.dates && !["planned", "retired", "unknown"].includes(presenceAt(e, date)));
    const rels = [
      ...members(from).map((e) => makeRelationship("archimate:Aggregation", asIs.id, e.id)),
      ...members(to).map((e) => makeRelationship("archimate:Aggregation", toBe.id, e.id)),
      makeRelationship("archimate:Triggering", asIs.id, toBe.id, { label: t("migrates to") }),
    ];
    const v = makeView("archimate", t("Migration {from} → {to}", { from, to }));
    const ids = new Set([asIs.id, toBe.id, ...rels.map((r) => r.target)]);
    v.nodes = [...ids].map((id) => ({ element: id, x: 0, y: 0, w: id === asIs.id || id === toBe.id ? 220 : 160, h: id === asIs.id || id === toBe.id ? 100 : 70 }));
    v.edges = rels.map((r) => ({ relationship: r.id }));
    const patch: ModelPatch = { elements: [asIs, toBe], relationships: rels, views: [v], layout: [v.id], report: [t("Plateaus for {from} and {to}, aggregating the {count} element(s) that have lifecycle dates.", { from, to, count: ids.size - 2 })] };
    openReview(t("Create migration view"), patch);
  };
  return (
    <div>
      <p className="muted">{t("Plateaus come from lifecycle dates (plan, phase in, active, phase out, end of life) on each element. {count} element(s) have dates.", { count: dated })}</p>
      <div className="flex gap-2 items-center">
        <label>{t("As-is")} <input className="input" type="date" aria-label={t("As-is date")} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>{t("To-be")} <input className="input" type="date" aria-label={t("To-be date")} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <Button icon={Eye} onClick={() => showOnCanvas(overlay)}>{t("Show on the diagrams")}</Button>
        <button className="btn" disabled={!dated} onClick={migrationView}>{t("Create migration view…")}</button>
      </div>
      <div className="grid-2" style={{ marginTop: 16 }} data-testid="plateaus">
        <section className="card card-pad"><h4 style={{ marginTop: 0 }}>{t("Introduced ({count})", { count: d.introduced.length })}</h4><ul className="prose-list">{d.introduced.map((id) => <li key={id}><Name id={id} /></li>)}</ul></section>
        <section className="card card-pad"><h4 style={{ marginTop: 0 }}>{t("Retired ({count})", { count: d.retired.length })}</h4><ul className="prose-list">{d.retired.map((id) => <li key={id}><Name id={id} /></li>)}</ul></section>
        <section className="card card-pad"><h4 style={{ marginTop: 0 }}>{t("Changing phase ({count})", { count: d.changed.length })}</h4><ul className="prose-list">{d.changed.map((c) => <li key={c.id}><Name id={c.id} />: {c.from} → {c.to}</li>)}</ul></section>
        <section className="card card-pad">
          <h4 style={{ marginTop: 0 }} className={d.broken.length ? "sev-error" : undefined}>{t("Dependencies the migration breaks ({count})", { count: d.broken.length })}</h4>
          <ul className="prose-list">{d.broken.map((b) => <li key={b.relationship}><Name id={b.dependent} /> → <Name id={b.dependency} /></li>)}</ul>
        </section>
      </div>
    </div>
  );
}

function StructureTab() {
  const ws = useModel((w) => w);
  const s = useMemo(() => structure(ws, registry), [ws]);
  const overlay = (now: Workspace): Overlay => {
    const s = structure(now, registry);
    const cut = [...s.metrics].filter(([, m]) => m.cutVertex).map(([id]) => id);
    return {
    title: t("Structure: single points of failure and cycles"),
    elements: Object.fromEntries([
      ...s.cycles.flat().map((id) => [id, { tone: "change" as const, badge: t("cycle") }]),
      ...cut.map((id) => [id, { tone: "warn" as const, badge: t("connects {n}", { n: s.metrics.get(id)!.reach }) }]),
    ]),
    };
  };
  return (
    <div data-testid="structure">
      <p className="muted">{t("Dependencies only (containment is not counted). Reach is how many elements depend on an element, directly or indirectly. An element that connects otherwise separate parts is a single point of failure.")}</p>
      <Button icon={Eye} onClick={() => showOnCanvas(overlay)}>{t("Show on the diagrams")}</Button>
      <h4>{t("Hotspots")}</h4>
      <div className="card" style={{ overflow: "hidden" }}><table className="data-table">
        <thead><tr><th>{t("Element")}</th><th>{t("Reach")}</th><th>{t("Used by")}</th><th>{t("Depends on")}</th><th>{t("Instability")}</th><th>{t("Notes")}</th></tr></thead>
        <tbody>
          {s.hotspots.slice(0, 25).map((id) => {
            const m = s.metrics.get(id)!;
            return (
              <tr key={id}>
                <td><Name id={id} /></td><td>{m.reach}</td><td>{m.fanIn}</td><td>{m.fanOut}</td><td>{m.instability}</td>
                <td>{[m.cutVertex && t("single point of failure"), m.inCycle && t("in a cycle")].filter(Boolean).join(", ")}</td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      <h4>{t("Dependency cycles ({count})", { count: s.cycles.length })}</h4>
      <ul className="prose-list">{s.cycles.map((c, i) => <li key={i}>{c.map((id, j) => <span key={id}>{j ? " → " : ""}<Name id={id} /></span>)}</li>)}</ul>
    </div>
  );
}

function DataTab() {
  const ws = useModel((w) => w);
  const x = useMemo(() => dataExposure(ws), [ws]);
  const classified = Object.values(ws.elements).filter((e) => CLASSIFICATIONS.includes(String(e.properties.dataClassification ?? "").toLowerCase() as never));
  const overlay = (now: Workspace): Overlay => {
    const x = dataExposure(now);
    return {
    title: t("Where classified data goes"),
    elements: Object.fromEntries([
      ...[...x.handles].filter(([, h]) => h.level !== "public").map(([id, h]) => [id, { tone: "info" as const, badge: h.level }]),
      ...x.findings.map((f) => [f.element, { tone: "warn" as const, badge: f.external ? t("{level} → external", { level: f.level }) : t("{level} > cleared {cleared}", { level: f.level, cleared: f.cleared ?? "" }) }]),
    ]),
    };
  };
  return (
    <div data-testid="data">
      <p className="muted">{t("Set the property dataClassification (public, internal, confidential, restricted) on elements that hold data, and external: true on systems outside the organisation. Data is followed along relationships, except those with dataFlow: none.")}</p>
      <p>{t("{count} element(s) are classified.", { count: classified.length })} <Button icon={Eye} onClick={() => showOnCanvas(overlay)}>{t("Show on the diagrams")}</Button></p>
      <h4 className={x.findings.length ? "sev-error" : undefined}>{t("Findings ({count})", { count: x.findings.length })}</h4>
      <ul className="prose-list">
        {x.findings.map((f) => (
          <li key={f.element}>
            <Name id={f.element} /> {f.external ? t("is external and receives {level} data", { level: f.level }) : t("is cleared for {cleared} but receives {level} data", { cleared: f.cleared ?? "", level: f.level })}
            <div className="muted" style={{ fontSize: 12 }}>{f.path.map((id) => ws.elements[id]?.name).join(" › ")}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CostsTab() {
  const ws = useModel((w) => w);
  const costs = useMemo(() => costRollup(ws), [ws]);
  const rows = [...costs].filter(([, c]) => c.total > 0).sort((a, b) => b[1].total - a[1].total);
  const currency = new Set(rows.map(([id]) => String(ws.elements[id]?.properties.costCurrency ?? "")).filter(Boolean));
  const cur = currency.size === 1 ? [...currency][0] : "";
  const fmt = (n: number) => `${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}${cur ? ` ${cur}` : ""}`;
  const overlay = (now: Workspace): Overlay => {
    // Amounts and their currency are both read from the model as it is now.
    const rows = [...costRollup(now)].filter(([, c]) => c.total > 0).sort((a, b) => b[1].total - a[1].total);
    const max = rows[0]?.[1].total ?? 0;
    const currency = new Set(rows.map(([id]) => String(now.elements[id]?.properties.costCurrency ?? "")).filter(Boolean));
    const cur = currency.size === 1 ? [...currency][0] : "";
    const fmt = (n: number) => `${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}${cur ? ` ${cur}` : ""}`;
    return {
      title: t("Monthly cost (including contents)"),
      elements: Object.fromEntries(rows.map(([id, c]) => [id, { tone: (c.total >= max * 0.5 ? "warn" : "info") as "warn" | "info", badge: fmt(c.total) }])),
    };
  };
  return (
    <div data-testid="costs">
      <p className="muted">{t("Costs come from the monthlyCost property, set by the Cloud costs connector or by hand, and are added up through containment.")}</p>
      {!rows.length ? <p>{t("No element has a monthlyCost yet.")}</p> : (
        <>
          <Button icon={Eye} onClick={() => showOnCanvas(overlay)}>{t("Show on the diagrams")}</Button>
          <div className="card mt-3" style={{ overflow: "hidden" }}><table className="data-table">
            <thead><tr><th>{t("Element")}</th><th>{t("Own")}</th><th>{t("Including contents")}</th></tr></thead>
            <tbody>{rows.slice(0, 50).map(([id, c]) => <tr key={id}><td><Name id={id} /></td><td>{c.own ? fmt(c.own) : ""}</td><td>{fmt(c.total)}</td></tr>)}</tbody>
          </table></div>
        </>
      )}
    </div>
  );
}

/** Analyses over the whole model: what changed, how it will change, how it hangs together, where data goes, what it costs. */
export function InsightsPage() {
  const [tab, setTab] = useState<Tab>("changes");
  const tabs: [Tab, string][] = [["changes", t("What changed")], ["plateaus", t("As-is / to-be")], ["structure", t("Structure")], ["data", t("Data")], ["costs", t("Costs")]];
  return (
    <div className="page" data-testid="insights-page">
      <PageHeader icon={ChartPie} title={t("Insights")} description={t("How the model has changed, how it will change, how it hangs together, where data goes and what it costs. Any result can be drawn on the diagrams.")} />
      <div style={{ marginBottom: 20 }}><Tabs<Tab> label={t("Insights")} value={tab} onChange={setTab} tabs={tabs} /></div>
      {tab === "changes" && <ChangesTab />}
      {tab === "plateaus" && <PlateausTab />}
      {tab === "structure" && <StructureTab />}
      {tab === "data" && <DataTab />}
      {tab === "costs" && <CostsTab />}
    </div>
  );
}
