import { describe, expect, it } from "vitest";
import { contentHash, diffWorkspaces, emptyWorkspace, toFiles, type Element, type Workspace } from "./index";

const el = (id: string, name: string): Element => ({ id, name, type: "c4:Container", properties: {}, tags: [], links: [] }) as unknown as Element;

function base(): Workspace {
  const ws = emptyWorkspace("Bank");
  ws.elements = { a: el("a", "API"), b: el("b", "DB") };
  ws.relationships = { r: { id: "r", type: "c4:Uses", source: "a", target: "b", properties: {}, tags: [] } as never };
  return ws;
}

describe("saved versions", () => {
  it("hashes the same files the same way and spots any change", () => {
    const one = toFiles(base()).files;
    const two = toFiles(base()).files;
    expect(contentHash(one)).toBe(contentHash(two));
    const changed = base();
    changed.elements.a.name = "Gateway";
    expect(contentHash(toFiles(changed).files)).not.toBe(contentHash(one));
  });

  it("tells added, removed and changed entities apart for the version comparison", () => {
    const from = base();
    const to = base();
    to.elements.a = { ...to.elements.a, name: "Gateway" };
    delete to.elements.b;
    delete to.relationships.r;
    to.elements.c = el("c", "Cache");
    const d = diffWorkspaces(from, to);
    expect(d.added.map((x) => x.label)).toEqual(["Cache (c4:Container)"]);
    expect(d.removed.map((x) => x.kind).sort()).toEqual(["element", "relationship"]);
    expect(d.changed.map((x) => x.id)).toEqual(["a"]);
  });
});
