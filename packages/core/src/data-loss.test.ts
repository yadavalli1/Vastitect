import { describe, expect, it } from "vitest";
import {
  MemoryFS,
  ModelStore,
  Persister,
  codeToCommands,
  diffPatch,
  emptyWorkspace,
  fromFiles,
  impact,
  makeElement,
  makeRelationship,
  makeView,
  syncViewFromPatch,
  toFiles,
  viewToCode,
  type Element,
  type Workspace,
} from "./index";

const BROKEN = "<<<<<<< HEAD\nid: b\nname: B\n=======\nid: b\nname: Bee\n>>>>>>> theirs\n";
const DIR = "model/elements/x/box/";

/** Two saved elements, A and B, in a workspace that is open. */
async function open() {
  const ws = emptyWorkspace("W");
  const a = makeElement("x:Box", "A");
  const b = makeElement("x:Box", "B");
  ws.elements = { [a.id]: a, [b.id]: b };
  const fs = new MemoryFS(toFiles(ws).files);
  const p = new Persister(fs);
  const store = new ModelStore((await p.load()).workspace);
  const rename = (e: Element, name: string) => store.dispatch({ type: "updateElement", id: e.id, patch: { name } });
  const edit = (path: string, from: string, to: string) => fs.externalWrite(path, fs.files[path].replace(from, to));
  const reload = async () => {
    const c = await p.checkExternal(() => store.state);
    if (c) store.dispatch({ type: "replace", workspace: c.workspace }, { silent: true });
    return c;
  };
  return { fs, p, store, a, b, rename, edit, reload, A: DIR + "a.yaml", B: DIR + "b.yaml" };
}

describe("files with an unresolved conflict", () => {
  async function conflicted() {
    const s = await open();
    s.rename(s.a, "A ours");
    s.rename(s.b, "B ours");
    s.edit(s.A, "name: A", "name: A theirs");
    s.edit(s.B, "name: B", "name: B theirs");
    const c = await s.reload();
    expect(c!.conflicts.map((x) => x.path).sort()).toEqual([s.A, s.B]);
    return s;
  }

  it("are not written by a save, which still writes everything else", async () => {
    const s = await conflicted();
    const c = makeElement("x:Box", "C");
    s.store.dispatch({ type: "addElement", element: c });
    await s.p.save(s.store.state);
    expect(s.fs.files[s.A]).toContain("A theirs");
    expect(s.fs.files[s.B]).toContain("B theirs");
    expect(s.fs.files[DIR + "c.yaml"]).toContain("name: C");
  });

  it("resolving one leaves the others on disk as they are", async () => {
    const s = await conflicted();
    s.p.keepOurs(s.A);
    await s.p.save(s.store.state);
    expect(s.fs.files[s.A]).toContain("A ours");
    expect(s.fs.files[s.B]).toContain("B theirs");
    const { workspace } = s.p.withFile(s.store.state, s.B, s.fs.files[s.B]);
    expect(workspace.elements[s.b.id].name).toBe("B theirs");
    expect(workspace.elements[s.a.id].name).toBe("A ours");
    await s.p.save(workspace);
    expect(s.fs.files[s.B]).toContain("B theirs");
  });

  it("stay conflicts, with their base, when something else changes on disk", async () => {
    const s = await conflicted();
    s.fs.externalWrite(DIR + "d.yaml", "id: d\ntype: x:Box\nname: D\n");
    const c = await s.reload();
    expect(c!.workspace.elements.d.name).toBe("D");
    expect(c!.conflicts.map((x) => x.path).sort()).toEqual([s.A, s.B]);
    const a = c!.conflicts.find((x) => x.path === s.A)!;
    expect(a.base).toContain("name: A\n");
    expect(a.theirs).toContain("A theirs");
  });

  it("survive deleting or tidying the element here", async () => {
    const s = await conflicted();
    s.store.dispatch({ type: "removeElement", id: s.a.id });
    const again = makeElement("x:Box", "A");
    s.store.dispatch({ type: "addElement", element: again });
    await s.p.save(s.store.state);
    await s.p.tidyPaths(s.store.state);
    expect(s.fs.files[s.A]).toContain("A theirs");
    expect(s.fs.files[s.B]).toContain("B theirs");
    expect(s.fs.files[DIR + "a-2.yaml"]).toContain(again.id);
  });

  it("taking theirs does not leave the element in two files when its type changed here", async () => {
    const s = await open();
    s.store.dispatch({ type: "updateElement", id: s.a.id, patch: { type: "x:Circle" } });
    s.edit(s.A, "name: A", "name: A theirs");
    await s.reload();
    await s.p.save(s.store.state);
    const { workspace } = s.p.withFile(s.store.state, s.A, s.fs.files[s.A]);
    expect(workspace.elements[s.a.id]).toMatchObject({ name: "A theirs", type: "x:Box" });
    await s.p.save(workspace);
    expect(Object.values(s.fs.files).filter((f) => f.includes(s.a.id))).toHaveLength(1);
  });
});

describe("files that cannot be read", () => {
  it("never share their path with a new or tidied element", async () => {
    const s = await open();
    s.fs.files[DIR + "new.yaml"] = BROKEN;
    s.store.reset((await s.p.load()).workspace);
    const n = makeElement("x:Box", "New");
    s.store.dispatch({ type: "addElement", element: n });
    s.rename(s.a, "New");
    await s.p.save(s.store.state);
    await s.p.tidyPaths(s.store.state);
    expect(s.fs.files[DIR + "new.yaml"]).toBe(BROKEN);
    const back = fromFiles(s.fs.files).workspace;
    expect(Object.keys(back.elements).sort()).toEqual([s.a.id, s.b.id, n.id].sort());
  });

  it("are kept, and reported, when chosen as the version to keep", async () => {
    const s = await open();
    s.rename(s.a, "A ours");
    s.fs.externalWrite(s.A, BROKEN);
    const c = await s.reload();
    expect(c!.conflicts.map((x) => x.path)).toEqual([s.A]);
    const { workspace, issues } = s.p.withFile(s.store.state, s.A, c!.conflicts[0].theirs);
    expect(issues.map((i) => i.path)).toEqual([s.A]);
    await s.p.save(workspace);
    expect(s.fs.files[s.A]).toBe(BROKEN);
  });
});

describe("reloading from disk", () => {
  it("keeps an edit made while the folder is being read", async () => {
    const s = await open();
    s.edit(s.B, "name: B", "name: B theirs");
    const read = s.fs.readAll.bind(s.fs);
    s.fs.readAll = async () => {
      const files = await read();
      s.rename(s.a, "A typed meanwhile");
      return files;
    };
    await s.reload();
    expect(s.store.state.elements[s.a.id].name).toBe("A typed meanwhile");
    expect(s.store.state.elements[s.b.id].name).toBe("B theirs");
  });

  it("removes comments that are gone, and drops undo steps that no longer fit", () => {
    const v = makeView("x", "V", { nodes: ["a", "b", "c"].map((element) => ({ element, x: 0, y: 0, w: 1, h: 1 })) });
    const store = new ModelStore({ ...emptyWorkspace("W"), views: { [v.id]: v }, comments: { c1: { id: "c1", target: { kind: "view", id: v.id }, author: "", date: "2026-01-01", text: "hi" } } });
    store.dispatch({ type: "updateNodes", view: v.id, nodes: [{ element: "c", x: 50 }] });
    const next: Workspace = { ...emptyWorkspace("W"), views: { [v.id]: { ...v, nodes: [v.nodes[0]] } } };
    store.dispatch({ type: "replace", workspace: next }, { silent: true });
    expect(store.state.comments).toBeUndefined();
    expect(store.canUndo).toBe(false);
    expect(store.undo()).toBeUndefined();
    expect(store.state.views[v.id].nodes).toEqual([v.nodes[0]]);
  });
});

describe("workspace files", () => {
  it("read back with empty names, titles and comment texts", () => {
    const ws = emptyWorkspace("");
    const e = makeElement("x:Box", "");
    const v = makeView("x", "");
    ws.elements[e.id] = e;
    ws.views[v.id] = v;
    ws.adrs["0001"] = { id: "0001", title: "", status: "proposed", elements: [], body: "" };
    ws.comments = { c1: { id: "c1", target: { kind: "element", id: e.id }, author: "", date: "", text: "" } };
    const back = fromFiles(toFiles(ws).files);
    expect(back.issues).toEqual([]);
    expect(back.workspace.comments).toEqual(ws.comments);
    expect(Object.keys(back.workspace.elements)).toEqual([e.id]);
  });

  it("read a decision with Windows line endings", () => {
    const text = "\uFEFF---\nid: \"0007\"\ntitle: Use Kafka\nstatus: accepted\ndate: 2026-01-02\nelements:\n  - e1\n---\n\n## Context\n\nText\n".replace(/\n/g, "\r\n");
    const { workspace, issues } = fromFiles({ "adrs/0007-use-kafka.md": text });
    expect(issues).toEqual([]);
    expect(workspace.adrs["0007"]).toEqual({ id: "0007", title: "Use Kafka", status: "accepted", date: "2026-01-02", elements: ["e1"], body: "## Context\n\nText" });
  });

  it("a patch can remove a decision, and the review lists it", () => {
    const store = new ModelStore({ ...emptyWorkspace("W"), adrs: { "0001": { id: "0001", title: "Old", status: "proposed", elements: [], body: "" } } });
    const patch = { removeAdrs: ["0001"] };
    expect(diffPatch(store.state, patch).removed).toEqual([{ kind: "decision", id: "0001", label: "0001 Old" }]);
    store.dispatch({ type: "applyPatch", patch });
    expect(store.state.adrs).toEqual({});
  });
});

describe("impact", () => {
  function model(parents: Record<string, string | undefined>, uses: [string, string][]) {
    const ws = emptyWorkspace();
    for (const [id, parent] of Object.entries(parents)) ws.elements[id] = { ...makeElement("x:Box", id), id, ...(parent ? { parent } : {}) };
    uses.forEach(([s, t], i) => (ws.relationships[`r${i}`] = { ...makeRelationship("x:Uses", s, t), id: `r${i}` }));
    return ws;
  }

  it("does not spread from an affected part to the unrelated parts beside it", () => {
    const ws = model({ Db: undefined, Shop: undefined, Api: "Shop", Web: "Shop", Jobs: "Shop", Bi: undefined, Mail: undefined }, [["Api", "Db"], ["Bi", "Shop"], ["Mail", "Jobs"]]);
    const hit = impact(ws, "Db", "usedBy");
    expect(Object.fromEntries([...hit].map(([id, h]) => [id, h.depth]))).toEqual({ Api: 1, Shop: 1, Bi: 2 });
  });

  it("still opens a parent that is itself a dependent, and gives shortest distances", () => {
    // Shop is reached through Api first, then depends on Db itself: all of it is affected.
    const ws = model({ Db: undefined, Shop: undefined, Api: "Shop", Web: "Shop", Far: undefined }, [["Api", "Db"], ["Shop", "Db"], ["Far", "Web"]]);
    expect(Object.fromEntries([...impact(ws, "Db", "usedBy")].map(([id, h]) => [id, h.depth]))).toEqual({ Api: 1, Shop: 1, Web: 1, Far: 2 });
    // Deep containment costs no steps: X is one step from Root's inner part, not two through Mid.
    const deep = model({ Root: undefined, In1: "Root", In2: "In1", Mid: undefined, X: undefined }, [["Mid", "Root"], ["X", "Mid"], ["X", "In2"]]);
    expect(impact(deep, "Root", "usedBy").get("X")!.depth).toBe(1);
  });
});

describe("code edits", () => {
  function setup() {
    const [a, b, c] = ["A", "B", "C"].map((n) => makeElement("x:Box", n, { description: `${n} text` }));
    const r = makeRelationship("x:Uses", a.id, b.id, { label: "calls", properties: { keep: "me" } });
    const v = makeView("x", "Main", { nodes: [a, b, c].map((e, i) => ({ element: e.id, x: i * 200, y: 0, w: 100, h: 50 })), edges: [{ relationship: r.id, order: 1 }] });
    const store = new ModelStore({ ...emptyWorkspace("W"), elements: { [a.id]: a, [b.id]: b, [c.id]: c }, relationships: { [r.id]: r }, views: { [v.id]: v } });
    return { store, a, b, c, r, v };
  }

  it("keep a relationship that is moved off an element removed in the same edit", () => {
    const { store, a, b, c, r, v } = setup();
    const doc = viewToCode(store.state, v.id).replace("to: B", "to: C");
    const from = doc.indexOf("  - name: B"), to = doc.indexOf("  - name: C");
    store.dispatch(codeToCommands(store.state, v.id, doc.slice(0, from) + doc.slice(to)));
    expect(store.state.elements[b.id]).toBeUndefined();
    expect(store.state.relationships[r.id]).toMatchObject({ source: a.id, target: c.id, properties: { keep: "me" } });
    expect(store.state.views[v.id].edges.map((e) => e.relationship)).toEqual([r.id]);
  });

  it("without ids are the same elements and relationships", () => {
    const { store, v } = setup();
    const text = viewToCode(store.state, v.id).replace(/^ +id: .*\n/gm, "");
    expect(text).not.toContain("id:");
    expect(codeToCommands(store.state, v.id, text)).toEqual([]);
  });

  it("an entry without an id does not take an element that a later entry names by id", () => {
    const { store, a, v } = setup();
    const text = viewToCode(store.state, v.id).replace("elements:\n", "elements:\n  - name: A\n    type: x:Box\n");
    store.dispatch(codeToCommands(store.state, v.id, text));
    expect(store.state.elements[a.id].description).toBe("A text");
    expect(Object.values(store.state.elements).filter((e) => e.name === "A")).toHaveLength(2);
  });

  it("in another language follow a changed container and a removed step number", () => {
    const { store, a, b, c, r, v } = setup();
    const ws = store.state;
    const sync = (parent: string | undefined, order: number | undefined) => {
      const els = [a, b, { ...c, ...(parent ? { parent } : {}) }];
      const view = { ...v, nodes: els.map((e) => ({ element: e.id, x: 0, y: 0, w: 1, h: 1, ...("parent" in e && e.parent ? { parent: e.parent as string } : {}) })), edges: [{ relationship: r.id, ...(order ? { order } : {}) }] };
      store.dispatch(syncViewFromPatch(store.state, v.id, { elements: els, relationships: [r], views: [view] }, undefined, { hints: new Map([...els.map((e) => [e.id, e.id] as const), [r.id, r.id] as const]) }));
    };
    const node = () => store.state.views[v.id].nodes.find((n) => n.element === c.id)!;
    sync(undefined, 1);
    expect(store.state).toBe(ws);
    sync(a.id, undefined);
    expect(node().parent).toBe(a.id);
    expect(store.state.elements[c.id].parent).toBe(a.id);
    expect(store.state.views[v.id].edges).toEqual([{ relationship: r.id }]);
    sync(undefined, undefined);
    expect(node().parent).toBeUndefined();
  });
});
