import type { ModelPatch, Workspace } from "@vastitecture/core";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The difference between a workspace and the result of applying a spec, as a patch for the app's review
 * dialog, plus settings changes (workspace name, rules) that a patch does not carry.
 */
export function specPatch(base: Workspace, next: Workspace): { patch: ModelPatch; settings?: { name?: string; rules?: unknown[] } } {
  const changed = <T extends { id: string }>(a: Record<string, T>, b: Record<string, T>) => Object.values(b).filter((x) => !same(a[x.id], x));
  const gone = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(a).filter((id) => !(id in b));
  const patch: ModelPatch = {
    elements: changed(base.elements, next.elements),
    relationships: changed(base.relationships, next.relationships),
    views: changed(base.views, next.views),
    adrs: changed(base.adrs, next.adrs),
    removeElements: gone(base.elements, next.elements),
    removeRelationships: gone(base.relationships, next.relationships),
    removeViews: gone(base.views, next.views),
    removeAdrs: gone(base.adrs, next.adrs),
  };
  const settings = {
    ...(next.name !== base.name ? { name: next.name } : {}),
    ...(!same(next.rules, base.rules) ? { rules: next.rules } : {}),
  };
  return { patch, ...(Object.keys(settings).length ? { settings } : {}) };
}

export const patchIsEmpty = (p: ModelPatch) =>
  !p.elements?.length && !p.relationships?.length && !p.views?.length && !p.adrs?.length && !p.removeElements?.length && !p.removeRelationships?.length && !p.removeViews?.length && !p.removeAdrs?.length;
