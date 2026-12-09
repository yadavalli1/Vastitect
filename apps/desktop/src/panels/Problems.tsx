import { useEffect, useMemo, useState } from "react";
import { validate, viewsContaining, type Problem } from "@vastitecture/core";
import { dispatch, model, openViewTab, registry, select, set, useModel, useRegistryVersion } from "../state";
import { t } from "../i18n";
import { X } from "lucide-react";
import { IconButton, SeverityIcon } from "../ui";

export function useProblems(): Problem[] {
  const elements = useModel((ws) => ws.elements);
  const relationships = useModel((ws) => ws.relationships);
  const views = useModel((ws) => ws.views);
  const mappings = useModel((ws) => ws.mappings);
  const rules = useModel((ws) => ws.rules);
  const v = useRegistryVersion();
  const [fromPlugins, setFromPlugins] = useState<Problem[]>([]);
  // Validators contributed by plugins run in their sandbox, so they are asynchronous.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      const vals = [...registry.validators.values()];
      const settled = await Promise.allSettled(vals.map((val) => val.run(model.state)));
      const out: Problem[] = [];
      settled.forEach((res, i) => {
        if (res.status === "fulfilled") out.push(...res.value);
        else out.push({ code: "validator-failed", severity: "warning", message: `Validator ${vals[i].id} failed: ${res.reason instanceof Error ? res.reason.message : res.reason}`, target: { kind: "workspace" } });
      });
      if (!cancelled) setFromPlugins(out);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [elements, relationships, views, mappings, v]);
  return useMemo(() => {
    const order = { error: 0, warning: 1, info: 2 };
    return [...validate(model.state, registry), ...fromPlugins].sort((a, b) => order[a.severity] - order[b.severity]);
  }, [elements, relationships, views, mappings, rules, v, fromPlugins]);
}

/** Show a problem: open its view when it has one, and select what it is about. */
export function goToProblem(p: Problem) {
  if (p.view && model.state.views[p.view]) openViewTab(p.view);
  else if (p.target.kind === "view" && p.target.id) openViewTab(p.target.id);
  else if (p.target.kind === "element" && p.target.id) {
    const v = viewsContaining(model.state, p.target.id)[0];
    if (v) openViewTab(v.id);
    else set({ page: "inventory" });
  } else if (p.target.kind === "relationship" && p.target.id) {
    const v = Object.values(model.state.views).find((x) => x.edges.some((e) => e.relationship === p.target.id));
    if (v) openViewTab(v.id);
  }
  if (p.target.kind === "element" && p.target.id) select([p.target.id]);
  if (p.target.kind === "relationship" && p.target.id) select([], [p.target.id]);
}

export function Problems({ problems, height = 190 }: { problems: Problem[]; height?: number }) {
  const [sevFilter, setSevFilter] = useState<"all" | "error" | "warning" | "info">("all");
  const go = goToProblem;
  const counts = useMemo(
    () => ({
      error: problems.filter((p) => p.severity === "error").length,
      warning: problems.filter((p) => p.severity === "warning").length,
      info: problems.filter((p) => p.severity === "info").length,
    }),
    [problems],
  );
  const shown = sevFilter === "all" ? problems : problems.filter((p) => p.severity === sevFilter);

  return (
    <section className="panel chrome border-t flex flex-col" style={{ height, minHeight: 100 }} aria-label={t("Problems")} data-testid="problems">
      <div className="flex items-center gap-2" style={{ padding: "4px 10px", borderBottom: "1px solid var(--border)" }}>
        <span className="h" style={{ padding: 0 }}>{t("Problems")} ({problems.length})</span>
        <div className="btn-group" role="group" aria-label={t("Filter by severity")}>
          {(
            [
              ["all", t("All"), problems.length],
              ["error", t("Errors"), counts.error],
              ["warning", t("Warnings"), counts.warning],
              ["info", t("Info"), counts.info],
            ] as const
          ).map(([k, label, n]) => (
            <button key={k} type="button" className={`btn ghost sm${sevFilter === k ? " on" : ""}`} aria-pressed={sevFilter === k} onClick={() => setSevFilter(k)}>
              {label} ({n})
            </button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <IconButton size="sm" icon={X} label={t("Close")} onClick={() => set({ problemsOpen: false })} />
      </div>
      <div className="scroll flex-1">
        {shown.slice(0, 500).map((p, i) => (
          <div key={i} className="row" role="button" tabIndex={0} onClick={() => go(p)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), go(p))}>
            <span className={`sev-${p.severity}`} style={{ display: "inline-flex", flex: "none" }}><SeverityIcon level={p.severity} /></span>
            <span>{p.message}</span>
            <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
              {p.fixes?.map((f) => (
                <button key={f.label} className="btn sm" onClick={(e) => (e.stopPropagation(), dispatch(f.commands, f.label))}>{f.label}</button>
              ))}
            </span>
          </div>
        ))}
        {!shown.length && <div className="row muted">{t("No problems found")}</div>}
      </div>
    </section>
  );
}
