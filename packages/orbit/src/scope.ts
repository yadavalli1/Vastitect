import type { Element, Id, Workspace } from "@vastitecture/core";
import { Links, R, T, ofType } from "@vastitecture/notation-orbit";

/** How far (in relationships and parent links) the analysis looks from an objective for what bears on it. */
export const SCOPE_DEPTH = 4;

/**
 * Distance from an objective to every architecture element within `depth` steps. Steps follow any
 * non-ORBIT relationship in either direction and parent/child links, so a container counts as part of
 * the system around it.
 */
export function neighbourhood(ws: Workspace, from: Id, depth = SCOPE_DEPTH): Map<Id, number> {
  const adj = new Map<Id, Id[]>();
  const link = (a: Id, b: Id) => (adj.set(a, [...(adj.get(a) ?? []), b]), adj.set(b, [...(adj.get(b) ?? []), a]));
  for (const r of Object.values(ws.relationships)) if (!r.type.startsWith("orbit:") && ws.elements[r.source] && ws.elements[r.target]) link(r.source, r.target);
  for (const e of Object.values(ws.elements)) if (e.parent && ws.elements[e.parent]) link(e.id, e.parent);
  const dist = new Map<Id, number>([[from, 0]]);
  let frontier = [from];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: Id[] = [];
    for (const id of frontier) for (const n of adj.get(id) ?? []) if (!dist.has(n) && !ws.elements[n]?.type.startsWith("orbit:")) (dist.set(n, d), next.push(n));
    frontier = next;
  }
  return dist;
}

/** What a signal is about: its orbit:Concerns targets. */
export const concerns = (links: Links, s: Element) => links.targets(s.id, R.Concerns);

/**
 * The objectives a signal bears on, nearest first. A signal can name them in its `objective`
 * property (names separated by ";"); otherwise it bears on the objectives whose neighbourhood holds
 * what it concerns, keeping only the nearest.
 */
export function objectivesFor(ws: Workspace, links: Links, s: Element, scopes: Map<Id, Map<Id, number>>): Element[] {
  const objectives = ofType(ws, T.Objective).filter((o) => o.properties.status !== "closed" && o.properties.status !== "draft");
  const pinned = String(s.properties.objective ?? "").split(";").map((x) => x.trim()).filter(Boolean);
  if (pinned.length) return objectives.filter((o) => pinned.includes(o.name) || pinned.includes(o.id));
  const about = concerns(links, s).map((e) => e.id);
  const scored = objectives
    .map((o) => {
      const sc = scopes.get(o.id) ?? scopes.set(o.id, neighbourhood(ws, o.id)).get(o.id)!;
      return { o, d: Math.min(...about.map((id) => sc.get(id) ?? Infinity)) };
    })
    .filter((x) => x.d < Infinity);
  const best = Math.min(...scored.map((x) => x.d));
  return scored.filter((x) => x.d === best).map((x) => x.o);
}
