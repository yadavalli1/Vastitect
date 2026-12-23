import type { Id, View, ViewNode, Workspace } from "@vastitecture/plugin-sdk";

/**
 * A view's nodes by the node they are drawn in, for formats that write nested blocks. A node whose
 * parent is not in the view, or that is drawn inside itself (from a hand-edited or merged file),
 * stands at the top, so every node is written exactly once.
 */
export function nodesByParent(ws: Workspace, view: View): Map<Id | undefined, ViewNode[]> {
  const byId = new Map(view.nodes.filter((n) => ws.elements[n.element]).map((n) => [n.element, n]));
  const inLoop = (n: ViewNode) => {
    const seen = new Set<Id>();
    for (let p = n.parent; p && byId.has(p) && !seen.has(p); p = byId.get(p)!.parent) {
      if (p === n.element) return true;
      seen.add(p);
    }
    return false;
  };
  const out = new Map<Id | undefined, ViewNode[]>();
  for (const n of byId.values()) {
    const parent = n.parent && byId.has(n.parent) && !inLoop(n) ? n.parent : undefined;
    out.set(parent, [...(out.get(parent) ?? []), n]);
  }
  return out;
}
