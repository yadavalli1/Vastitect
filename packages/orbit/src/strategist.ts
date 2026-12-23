/**
 * Strategist (Decide): drafts treatments for uncertainties that have none, one TOWS play per objective
 * pairing an internal signal with an external one, and the next period's objectives. Drafts only: a
 * person approves each one (approving applies it), and a rejection is recorded so it is not proposed again.
 */
import type { Element } from "@vastitecture/core";
import { Links, R, T, evaluate, isInternal, num, objectivePeriod, ofType, periodDates, type OrbitEvaluation, type TowsPlay } from "@vastitecture/notation-orbit";
import type { ModelSpec } from "@vastitecture/spec";
import { neighbourhood } from "./scope";
import { isoDate, propose, type AgentContext, type AgentResult, type Proposal } from "./proposal";

/** Default mitigation each strategy claims; a person adjusts it when approving. */
export const DEFAULT_MITIGATION: Record<string, number> = { avoid: 0.8, reduce: 0.5, transfer: 0.4, accept: 0, exploit: 0, enhance: 0, share: 0, SO: 0, ST: 0.25, WO: 0, WT: 0.25 };
const DOWNSIDE_ORDER = ["reduce", "transfer", "avoid"];
const UPSIDE_ORDER = ["exploit", "enhance", "share"];
const VERB: Record<string, string> = { reduce: "Reduce", transfer: "Transfer", avoid: "Avoid", accept: "Accept", exploit: "Exploit", enhance: "Enhance", share: "Share" };

function treatmentSpec(name: string, u: Element, strategy: string, status: string, description: string, extra: ModelSpec["relationships"] = []): ModelSpec {
  return {
    elements: [{ name, type: T.Treatment, ...(u.owner ? { owner: u.owner } : {}), description, properties: { strategy, mitigation: DEFAULT_MITIGATION[strategy] ?? 0, status } }],
    relationships: [{ from: name, to: u.id, type: R.Treats }, ...(extra ?? [])],
  };
}

function treat(ctx: AgentContext, ev: OrbitEvaluation, links: Links): AgentResult {
  const proposals: Proposal[] = [];
  const notes: string[] = [];
  const names = new Set(Object.values(ctx.ws.elements).map((e) => e.name));
  for (const u of ofType(ctx.ws, T.Uncertainty)) {
    if (u.properties.status === "closed") continue;
    const sc = ev.uncertainties.get(u.id)!;
    const all = links.sources(u.id, R.Treats);
    const live = all.filter((t) => t.properties.status !== "rejected");
    // A treatment is enough unless the residual is still beyond appetite: then another response is drafted.
    if (live.length && !(sc.direction === "downside" && sc.overAppetite)) continue;
    const tried = new Set(all.map((t) => String(t.properties.strategy)));
    const rejected = new Set(all.filter((t) => t.properties.status === "rejected").map((t) => String(t.properties.strategy)));
    let strategy: string | undefined;
    let why: string;
    if (sc.direction === "downside" && sc.overAppetite) {
      strategy = DOWNSIDE_ORDER.find((s) => !tried.has(s));
      why = `Residual ${sc.residual} is beyond appetite${live.length ? ` even with ${live.map((t) => `"${t.name}"`).join(", ")}` : ""}${rejected.size ? `; ${[...rejected].join(", ")} was rejected` : ""}`;
    } else if (sc.direction === "downside") {
      strategy = rejected.has("accept") ? DOWNSIDE_ORDER.find((s) => !rejected.has(s)) : "accept";
      why = `Residual ${sc.residual} is within appetite`;
    } else {
      strategy = Math.abs(sc.inherent) >= 8 ? UPSIDE_ORDER.find((s) => !rejected.has(s)) : rejected.has("accept") ? undefined : "accept";
      why = `Upside ${sc.inherent}${Math.abs(sc.inherent) >= 8 ? " is worth pursuing" : " is small"}`;
    }
    if (!strategy) {
      notes.push(`Strategist has no standard response left for "${u.name}": every draft was rejected, so a person needs to choose one`);
      continue;
    }
    let name = `${VERB[strategy]}: ${u.name}`;
    for (let i = 2; names.has(name); i++) name = `${VERB[strategy]} (${i}): ${u.name}`;
    names.add(name);
    const m = DEFAULT_MITIGATION[strategy];
    proposals.push(
      propose(ctx.ws, ctx.reg, {
        agent: "Strategist",
        title: `Draft treatment: ${name}`,
        review: "required",
        spec: treatmentSpec(name, u, strategy, "approved", `${VERB[strategy]} "${u.name}". Drafted by the Strategist; rename it to the concrete action and adjust the mitigation it claims.`),
        rationale: [why, m ? `Claims mitigation ${m} (residual ${Math.round(sc.inherent * (1 - m) * 100) / 100}); a person confirms the number` : "Claims no mitigation"],
        onReject: treatmentSpec(name, u, strategy, "rejected", `Rejected draft: ${VERB[strategy]} "${u.name}".`),
      }),
    );
  }
  return { proposals, notes };
}

const PLAY_ORDER: [TowsPlay, string, string][] = [["SO", "strength", "opportunity"], ["ST", "strength", "threat"], ["WO", "weakness", "opportunity"], ["WT", "weakness", "threat"]];
const PLAY_TEXT: Record<TowsPlay, string> = { SO: "Use the strength to take the opportunity", ST: "Use the strength to blunt the threat", WO: "Use the opportunity to fix the weakness", WT: "Limit the damage where a weakness meets a threat" };

/** One TOWS play per objective, pairing the strongest internal and external signals bearing on it. */
function plays(ctx: AgentContext, ev: OrbitEvaluation, links: Links): AgentResult {
  const proposals: Proposal[] = [];
  const names = new Set(Object.values(ctx.ws.elements).map((e) => e.name));
  for (const o of ofType(ctx.ws, T.Objective).filter((o) => o.properties.status === "committed")) {
    const us = ev.objectives.get(o.id)!.uncertainties.map((id) => ctx.ws.elements[id]);
    const hasPlay = us.some((u) => links.sources(u.id, R.Treats).some((t) => links.out(t.id, R.Combines).length));
    if (hasPlay) continue;
    const scope = neighbourhood(ctx.ws, o.id);
    const internal = ofType(ctx.ws, T.Signal).filter((s) => isInternal(String(s.properties.quadrant)) && !ev.signals.get(s.id)!.stale && links.targets(s.id, R.Concerns).some((e) => scope.has(e.id)));
    const external = us.flatMap((u) => links.targets(u.id, R.EvidencedBy).filter((s) => !isInternal(String(s.properties.quadrant)) && !ev.signals.get(s.id)!.stale).map((s) => ({ s, u })));
    const w = (id: string) => ev.signals.get(id)!.weight;
    // Pairs whose evidence is about the same or neighbouring elements make the most concrete plays.
    const near = (a: Element, b: Element) => {
      const bs = links.targets(b.id, R.Concerns).map((e) => e.id);
      return Math.min(...links.targets(a.id, R.Concerns).map((e) => Math.min(...bs.map((id) => neighbourhood(ctx.ws, e.id, 2).get(id) ?? 3))));
    };
    for (const [play, iq, eq] of PLAY_ORDER) {
      const pairs = internal
        .filter((s) => s.properties.quadrant === iq)
        .flatMap((a) => external.filter((x) => x.s.properties.quadrant === eq).map((b) => ({ a, b, d: near(a, b.s), wt: w(a.id) * w(b.s.id) })))
        .sort((x, y) => x.d - y.d || y.wt - x.wt || x.a.name.localeCompare(y.a.name) || x.b.s.name.localeCompare(y.b.s.name));
      if (!pairs.length) continue;
      const { a, b } = pairs[0];
      let name = `${play} play for "${o.name}"`;
      for (let i = 2; names.has(name); i++) name = `${play} play ${i} for "${o.name}"`;
      const description = `${PLAY_TEXT[play]}: "${a.name}" with "${b.s.name}".`;
      const extra = [{ from: name, to: a.id, type: R.Combines }, { from: name, to: b.s.id, type: R.Combines }];
      proposals.push(
        propose(ctx.ws, ctx.reg, {
          agent: "Strategist",
          title: `Draft ${play} play: ${a.name} + ${b.s.name}`,
          review: "required",
          spec: treatmentSpec(name, b.u, play, "approved", description, extra),
          rationale: [description, `Signal weights ${w(a.id)} and ${w(b.s.id)}; treats "${b.u.name}"`],
          onReject: treatmentSpec(name, b.u, play, "rejected", `Rejected play. ${description}`, extra),
        }),
      );
      break;
    }
  }
  return { proposals, notes: [] };
}

function nextPeriodLabel(period: string | undefined): string | undefined {
  const m = /^(\d{4})-(Q[1-4]|H[12])$/.exec(period ?? "");
  if (!m) return undefined;
  const y = Number(m[1]), n = Number(m[2][1]), q = m[2][0] === "Q" ? 4 : 2;
  return n === q ? `${y + 1}-${m[2][0]}1` : `${y}-${m[2][0]}${n + 1}`;
}

/** In the last week of a committed objective's period, draft the next period's objective with the key results not yet met. */
function nextPeriod(ctx: AgentContext, links: Links): AgentResult {
  const proposals: Proposal[] = [];
  const names = new Set(Object.values(ctx.ws.elements).map((e) => e.name));
  for (const o of ofType(ctx.ws, T.Objective).filter((o) => o.properties.status === "committed")) {
    const { start, end } = objectivePeriod(o);
    if (!start || !end) continue;
    const endT = Date.parse(`${end}T00:00:00Z`);
    const len = endT - Date.parse(`${start}T00:00:00Z`);
    if (!(len > 0)) continue; // not dates, or the end is before the start: there is no period to follow
    if (ctx.now.getTime() < endT - 7 * 86_400_000) continue;
    if (ofType(ctx.ws, T.Objective).some((x) => x.properties.follows === o.id)) continue;
    const label = nextPeriodLabel(String(o.properties.period ?? ""));
    const dates = label ? periodDates(label)! : { start: end, end: isoDate(new Date(endT + len)) };
    const next = label ?? dates.start;
    const name = `${o.name} (${next})`;
    if (names.has(name) || o.properties.nextPeriodRejected === next) continue;
    const open = links.sources(o.id, R.Measures).filter((k) => {
      const b = num(k.properties.baseline), t = num(k.properties.target), c = num(k.properties.current);
      return b !== undefined && t !== undefined && (c === undefined || (t >= b ? c < t : c > t));
    });
    const spec: ModelSpec = {
      elements: [
        { name, type: T.Objective, ...(o.owner ? { owner: o.owner } : {}), description: o.description, properties: { ...(label ? { period: label } : { periodStart: dates.start, periodEnd: dates.end }), appetite: num(o.properties.appetite) ?? ev0(ctx).settings.appetite, status: "draft", follows: o.id } },
        ...open.map((k) => ({ name: `${k.name} (${next})`, type: T.KeyResult, ...(k.owner ? { owner: k.owner } : {}), properties: { ...k.properties, baseline: num(k.properties.current) ?? num(k.properties.baseline)!, current: null, asOf: null, progress: null, pace: null } })),
      ],
      relationships: open.map((k) => ({ from: `${k.name} (${next})`, to: name, type: R.Measures })),
    };
    proposals.push(propose(ctx.ws, ctx.reg, { agent: "Strategist", title: `Draft next period: ${name}`, review: "required", spec, rationale: [`"${o.name}" ends ${end}`, open.length ? `Carries over ${open.length} key result(s) not yet met, from where they stand now` : "Every key result was met; add new ones before committing"], onReject: { elements: [{ id: o.id, name: o.name, properties: { nextPeriodRejected: next } }] } }));
  }
  return { proposals, notes: [] };
}
const ev0 = (ctx: AgentContext) => evaluate(ctx.ws, ctx.now);

export function strategize(ctx: AgentContext, opts: { plays?: boolean; nextPeriod?: boolean } = {}): AgentResult {
  const ev = evaluate(ctx.ws, ctx.now);
  const links = new Links(ctx.ws);
  const parts = [treat(ctx, ev, links), ...(opts.plays !== false ? [plays(ctx, ev, links)] : []), ...(opts.nextPeriod !== false ? [nextPeriod(ctx, links)] : [])];
  return { proposals: parts.flatMap((p) => p.proposals), notes: parts.flatMap((p) => p.notes) };
}
