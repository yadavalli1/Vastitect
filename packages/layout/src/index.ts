import type { LayoutEngine, LayoutGraph, LayoutResult } from "@vastitecture/core";

interface ElkNode {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: ElkNode[];
  edges?: { id: string; sources: string[]; targets: string[] }[];
  layoutOptions?: Record<string, string>;
}
export interface ElkLike {
  layout(graph: ElkNode): Promise<ElkNode>;
}

const ALGORITHMS: Record<string, { label: string; options: Record<string, string>; hierarchical: boolean }> = {
  layered: {
    label: "Layered",
    hierarchical: true,
    options: {
      "elk.algorithm": "layered",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.layered.spacing.nodeNodeBetweenLayers": "70",
      "elk.spacing.nodeNode": "45",
      "elk.layered.thoroughness": "3",
    },
  },
  force: { label: "Force", hierarchical: false, options: { "elk.algorithm": "force", "elk.spacing.nodeNode": "70", "elk.force.iterations": "200" } },
  // Without compaction ELK sizes every ring for the largest node, so one big container spreads the
  // whole view out until it is unreadable at fit (#48).
  radial: { label: "Radial", hierarchical: false, options: { "elk.algorithm": "radial", "elk.spacing.nodeNode": "50", "elk.radial.compactor": "WEDGE_COMPACTION" } },
  // Packs elements into rows, ignoring relationships: a quick tidy-up for catalogues and capability maps.
  box: { label: "Box", hierarchical: false, options: { "elk.algorithm": "box", "elk.spacing.nodeNode": "30", "elk.aspectRatio": "1.6" } },
};

const PADDING = "[top=46,left=24,bottom=24,right=24]";
const HUB = "\u0000hub:";
/** Not a possible element id, so an element called "root" is laid out like any other. */
const ROOT = "\u0000root";

/**
 * ELK's radial algorithm lays out one tree, grown along edge direction from a root with no incoming
 * edge. Anything it cannot reach (another component, an element with no edges, a node only pointed
 * at) is left stacked in the middle. So give it a tree it can lay out: an invisible hub at the centre,
 * linked to one node of each connected component, and a breadth-first spanning tree of each component
 * with edges pointing away from the hub. The hub is dropped from the result.
 */
function radialTree(owner: ElkNode) {
  const kids = owner.children!;
  const adj = new Map<string, string[]>(kids.map((k) => [k.id, []]));
  for (const e of owner.edges ?? []) {
    const [a, b] = [e.sources[0], e.targets[0]];
    if (!adj.has(a) || !adj.has(b)) continue;
    adj.get(a)!.push(b);
    adj.get(b)!.push(a);
  }
  const hub = HUB + owner.id;
  const tree: NonNullable<ElkNode["edges"]> = [];
  const seen = new Set<string>();
  // Start each component from its best-connected node, so hubs of the model sit nearest the centre.
  const order = [...kids].sort((a, b) => adj.get(b.id)!.length - adj.get(a.id)!.length);
  for (const start of order) {
    if (seen.has(start.id)) continue;
    seen.add(start.id);
    tree.push({ id: `${hub}>${start.id}`, sources: [hub], targets: [start.id] });
    for (let queue = [start.id]; queue.length; ) {
      const cur = queue.shift()!;
      for (const next of adj.get(cur)!) {
        if (seen.has(next)) continue;
        seen.add(next);
        tree.push({ id: `${cur}>${next}`, sources: [cur], targets: [next] });
        queue.push(next);
      }
    }
  }
  owner.children = [{ id: hub, width: 1, height: 1 }, ...kids];
  owner.edges = tree;
}

async function run(elk: ElkLike, graph: LayoutGraph, algorithm: string): Promise<LayoutResult> {
  const alg = ALGORITHMS[algorithm];
  const ids = new Set(graph.nodes.map((n) => n.id));
  const kids = new Map<string, ElkNode[]>();
  const parentOf = new Map<string, string>();
  const nodes = new Map<string, ElkNode>();
  for (const n of graph.nodes) nodes.set(n.id, { id: n.id, width: n.w, height: n.h });
  // Containers that contain each other cannot be nested: the one that closes the loop goes to the top level.
  const loops = (id: string, parent: string) => {
    for (let p: string | undefined = parent; p; p = parentOf.get(p)) if (p === id) return true;
    return false;
  };
  for (const n of graph.nodes) {
    const p = n.parent && ids.has(n.parent) && !loops(n.id, n.parent) ? n.parent : ROOT;
    parentOf.set(n.id, p);
    kids.set(p, [...(kids.get(p) ?? []), nodes.get(n.id)!]);
  }
  for (const [p, children] of kids) {
    const node = nodes.get(p);
    if (!node) continue;
    node.children = children;
    node.layoutOptions = { "elk.padding": PADDING, ...(alg.hierarchical ? {} : alg.options) };
    delete node.width;
    delete node.height;
  }
  const edges = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target) && e.source !== e.target);
  const root: ElkNode = {
    id: ROOT,
    layoutOptions: { ...alg.options, "elk.direction": graph.direction ?? "DOWN", "elk.padding": "[top=20,left=20,bottom=20,right=20]" },
    children: kids.get(ROOT) ?? [],
    edges: [],
  };
  if (alg.hierarchical) root.edges = edges.map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }));
  else {
    // Non-hierarchical algorithms lay out each container separately; edges are kept only within one container.
    for (const e of edges) {
      const p = parentOf.get(e.source)!;
      if (p !== parentOf.get(e.target)) continue;
      const owner = p === ROOT ? root : nodes.get(p)!;
      (owner.edges ??= []).push({ id: e.id, sources: [e.source], targets: [e.target] });
    }
  }
  if (algorithm === "radial")
    for (const owner of [root, ...nodes.values()]) {
      if (!owner.children?.length) continue;
      // A container whose children have no edges among them has no tree to grow: pack them instead
      // of spreading each one round an empty centre.
      if (owner !== root && !owner.edges?.length) owner.layoutOptions = { ...owner.layoutOptions, "elk.algorithm": "box", "elk.spacing.nodeNode": "30" };
      else radialTree(owner);
    }
  const out: LayoutResult = {};
  const collect = (n: ElkNode) => {
    for (const c of n.children ?? []) {
      if (c.id.startsWith(HUB)) continue;
      out[c.id] = { x: Math.round(c.x ?? 0), y: Math.round(c.y ?? 0), w: Math.round(c.width ?? 0), h: Math.round(c.height ?? 0) };
      collect(c);
    }
  };
  collect(await elk.layout(root));
  return out;
}

/** ELK-backed layout engines. The caller supplies the ELK instance (worker-backed in the app, bundled in tests). */
export function createElkEngines(elk: ElkLike): LayoutEngine[] {
  return Object.entries(ALGORITHMS).map(([id, a]) => ({
    id,
    label: a.label,
    async layout(graph) {
      if (!graph.nodes.length) return {};
      try {
        return await run(elk, graph, id);
      } catch (err) {
        if (id === "layered") throw err;
        return run(elk, graph, "layered");
      }
    },
  }));
}
