/** The ORBIT side panel: objective scorecards, the SWOT board, the exposure grid and capability exposure, as static HTML. */
import type { Workspace } from "@vastitecture/plugin-sdk";
import { evaluate, ofType, type OrbitEvaluation } from "./evaluate";
import { QUADRANTS, R, T } from "./vocab";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const HEALTH_COLOUR: Record<string, string> = { "on track": "#15803d", "at risk": "#b45309", "off track": "#b91c1c" };

export function renderPanel(ws: Workspace, now: Date = new Date(), ev: OrbitEvaluation = evaluate(ws, now)): string {
  const name = (id: string) => esc(ws.elements[id]?.name);
  const parts: string[] = [
    `<style>body{font:13px system-ui,sans-serif;margin:8px;color:#111}h2{font-size:14px;margin:16px 0 6px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:3px 5px;text-align:left;vertical-align:top}th{background:#f5f5f5}.q{display:grid;grid-template-columns:1fr 1fr;gap:4px}.q div{border:1px solid #ddd;padding:4px;min-height:40px}.stale{opacity:.45}.g td{width:20%;height:34px;text-align:center;font-size:11px}small{color:#555}</style>`,
  ];
  const objectives = ofType(ws, T.Objective);
  if (!objectives.length) return parts[0] + `<p>No ORBIT objectives yet. Add an <b>orbit:Objective</b> with key results to start the loop.</p>`;

  parts.push("<h2>Objectives</h2><table><tr><th>Objective</th><th>Confidence</th><th>Pace H</th><th>D</th><th>U</th></tr>");
  for (const o of objectives) {
    const s = ev.objectives.get(o.id)!;
    parts.push(`<tr><td>${name(o.id)}<br><small>${esc(o.properties.period ?? "")} · appetite ${s.appetite}</small></td><td style="color:${HEALTH_COLOUR[s.health]}"><b>${s.confidence.toFixed(2)}</b> ${s.health}</td><td>${s.pace.toFixed(2)}</td><td>${s.D.toFixed(2)}</td><td>${s.U.toFixed(2)}</td></tr>`);
  }
  parts.push("</table>");

  parts.push("<h2>SWOT board</h2><div class=q>");
  const PLURAL: Record<string, string> = { strength: "Strengths", weakness: "Weaknesses", opportunity: "Opportunities", threat: "Threats" };
  for (const q of QUADRANTS) {
    const items = ofType(ws, T.Signal).filter((s) => s.properties.quadrant === q);
    parts.push(`<div><b>${PLURAL[q]}</b>${items.map((s) => { const sc = ev.signals.get(s.id)!; return `<div class="${sc.stale ? "stale" : ""}">${name(s.id)} <small>w ${sc.weight.toFixed(2)}</small></div>`; }).join("")}</div>`);
  }
  parts.push("</div>");

  parts.push("<h2>Exposure</h2><small>Placed by likelihood (rows, 5 at the top) and impact (columns, 1 to 5); residual in brackets.</small><table class=g>");
  for (let L = 5; L >= 1; L--) {
    parts.push(`<tr><th style="width:4%">L${L}</th>`);
    for (let I = 1; I <= 5; I++) {
      const here = [...ev.uncertainties.values()].filter((u) => u.likelihood === L && u.impact === I);
      const shade = L * I >= 15 ? "#fecaca" : L * I >= 8 ? "#fef3c7" : "#ecfdf5";
      parts.push(`<td style="background:${shade}" title="L${L} × I${I}">${here.map((u) => `${u.direction === "upside" ? "+" : "−"}${name(u.id)} <small>(${u.residual})</small>`).join("<br>")}</td>`);
    }
    parts.push("</tr>");
  }
  parts.push(`<tr><th></th>${[1, 2, 3, 4, 5].map((i) => `<th style="text-align:center">I${i}</th>`).join("")}</tr></table>`);

  const byElement = new Map<string, number>();
  for (const u of ev.uncertainties.values()) if (u.direction === "downside") for (const id of u.exposedThrough) byElement.set(id, (byElement.get(id) ?? 0) + Math.abs(u.residual));
  if (byElement.size) {
    parts.push("<h2>Where downside lands</h2><table><tr><th>Element</th><th>Summed residual</th></tr>");
    for (const [id, v] of [...byElement].sort((a, b) => b[1] - a[1])) parts.push(`<tr><td>${name(id)} <small>${esc(ws.elements[id]?.type)}</small></td><td>${v}</td></tr>`);
    parts.push("</table>");
  }
  const red = ofType(ws, T.RiskIndicator).filter((i) => ev.indicators.get(i.id)?.band === "red");
  if (red.length) parts.push(`<h2>Red indicators</h2><ul>${red.map((i) => `<li>${name(i.id)}: ${esc(i.properties.current)} ${esc(i.properties.unit ?? "")}, watching ${Object.values(ws.relationships).filter((r) => r.type === R.Watches && r.source === i.id).map((r) => name(r.target)).join(", ")}</li>`).join("")}</ul>`);
  return parts.join("");
}
