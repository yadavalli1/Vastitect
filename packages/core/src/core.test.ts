import { describe, expect, it } from "vitest";
import {
  MemoryFS,
  ModelStore,
  Persister,
  Registry,
  describeFieldChange,
  diffPatch,
  emptyWorkspace,
  fromFiles,
  impact,
  impliedRelationships,
  makeElement,
  makeRelationship,
  makeView,
  multiplicityProblem,
  presentationType,
  reconcilePatch,
  toFiles,
  validate,
  DEFAULT_MAPPINGS,
  type Workspace,
} from "./index";

function sample() {
  const store = new ModelStore(emptyWorkspace("Shop", ["generic"]));
  const sysA = makeElement("x:System", "Shop");
  const sysB = makeElement("x:System", "Payments");
  const web = makeElement("x:Container", "Web", { parent: sysA.id, description: "UI" });
  const api = makeElement("x:Container", "Pay API", { parent: sysB.id });
  const rel = makeRelationship("x:Uses", web.id, api.id, { label: "charges" });
  const view = makeView("x", "Landscape", {
    nodes: [
      { element: sysA.id, x: 10.4, y: 20, w: 120, h: 60 },
      { element: sysB.id, x: 300, y: 20, w: 120, h: 60 },
    ],
  });
  store.dispatch([
    { type: "addElement", element: sysA },
    { type: "addElement", element: sysB },
    { type: "addElement", element: web },
    { type: "addElement", element: api },
    { type: "addRelationship", relationship: rel },
    { type: "addView", view },
  ]);
  return { store, sysA, sysB, web, api, rel, view };
}

describe("store", () => {
  it("undo restores the exact previous snapshot and redo reapplies", () => {
    const { store, web } = sample();
    const before = store.state;
    store.dispatch({ type: "updateElement", id: web.id, patch: { name: "Storefront" } });
    expect(store.state.elements[web.id].name).toBe("Storefront");
    store.undo();
    expect(store.state).toEqual(before);
    store.redo();
    expect(store.state.elements[web.id].name).toBe("Storefront");
  });

  it("removing an element cascades to relationships, placements and children as one undo step", () => {
    const { store, sysA, web, rel, view } = sample();
    const before = store.state;
    store.dispatch({ type: "removeElement", id: sysA.id });
    expect(store.state.views[view.id].nodes).toHaveLength(1);
    expect(store.state.elements[web.id].parent).toBeUndefined();
    store.dispatch({ type: "removeElement", id: web.id });
    expect(store.state.relationships[rel.id]).toBeUndefined();
    store.undo();
    store.undo();
    expect(store.state).toEqual(before);
  });

  it("apply-then-undo is identity for every command kind", () => {
    const { store, sysA, rel, view } = sample();
    const before = store.state;
    const note = { id: "n1", kind: "note" as const, x: 0, y: 0, w: 10, h: 10, text: "hi" };
    const cmds = [
      { type: "updateRelationship", id: rel.id, patch: { label: undefined, technology: "HTTPS" } },
      { type: "putNode", view: view.id, node: { element: rel.source, x: 1, y: 2, w: 3, h: 4, parent: sysA.id } },
      { type: "updateNodes", view: view.id, nodes: [{ element: sysA.id, x: 99 }] },
      { type: "putEdge", view: view.id, edge: { relationship: rel.id } },
      { type: "putAnnotation", view: view.id, annotation: note },
      { type: "removeNode", view: view.id, element: sysA.id },
      { type: "setMappings", mappings: DEFAULT_MAPPINGS },
      { type: "putAdr", adr: { id: "0001", title: "Use YAML", status: "accepted", elements: [sysA.id], body: "Because." } },
      { type: "removeRelationship", id: rel.id },
      { type: "removeView", id: view.id },
    ] as const;
    for (const c of cmds) store.dispatch(c as never);
    while (store.canUndo) store.undo();
    expect(store.state).toEqual(emptyWorkspace("Shop", ["generic"]));
    while (store.canRedo) store.redo();
    while (store.canUndo) store.undo();
    expect(before).not.toBe(store.state);
  });
});

describe("serialisation", () => {
  it("round-trips and is byte-stable", () => {
    const { store } = sample();
    store.dispatch({ type: "putAdr", adr: { id: "0001", title: "Use YAML", status: "accepted", elements: [], body: "Because diffs." } });
    const a = toFiles(store.state);
    const loaded = fromFiles(a.files);
    expect(loaded.issues).toEqual([]);
    const b = toFiles(loaded.workspace, loaded.index);
    expect(b.files).toEqual(a.files);
    expect(Object.keys(a.files).some((p) => p.startsWith("model/elements/x/system/"))).toBe(true);
    expect(a.files["adrs/0001-use-yaml.md"]).toContain("Because diffs.");
  });

  it("an unnamed element is written with an empty name and reads back", () => {
    const store = new ModelStore(emptyWorkspace("Shop", ["generic"]));
    const el = makeElement("x:System", "");
    store.dispatch({ type: "addElement", element: el });
    const loaded = fromFiles(toFiles(store.state).files);
    expect(loaded.issues).toEqual([]);
    expect(loaded.workspace.elements[el.id].name).toBe("");
  });

  it("a rename is a one-line diff and does not move the file", () => {
    const { store, web } = sample();
    const a = toFiles(store.state);
    store.dispatch({ type: "updateElement", id: web.id, patch: { name: "Storefront" } });
    const b = toFiles(store.state, a.index);
    const changed = Object.keys(b.files).filter((p) => a.files[p] !== b.files[p]);
    expect(changed).toEqual([a.index[web.id]]);
    const before = a.files[changed[0]].split("\n");
    const after = b.files[changed[0]].split("\n");
    expect(after.filter((l, i) => l !== before[i])).toEqual(["name: Storefront"]);
  });

  it("stores integer coordinates and omits empty fields", () => {
    const { store, view } = sample();
    const { files, index } = toFiles(store.state);
    expect(files[index[view.id]]).toContain("x: 10\n");
    expect(files[index[view.id]]).not.toContain("annotations");
  });

  it("reports unparsable files and conflict markers instead of failing", () => {
    const { store, web } = sample();
    const { files, index } = toFiles(store.state);
    files[index[web.id]] = "<<<<<<< HEAD\nname: a\n=======\nname: b\n>>>>>>> x\n";
    const r = fromFiles(files);
    expect(r.issues).toHaveLength(1);
    expect(r.workspace.elements[web.id]).toBeUndefined();
  });
});

describe("persister", () => {
  it("writes only changed files, ignores its own echoes and picks up outside edits", async () => {
    const { store, web, sysB } = sample();
    const fs = new MemoryFS();
    const p = new Persister(fs);
    await p.load();
    expect((await p.save(store.state)).length).toBeGreaterThan(4);
    expect(await p.save(store.state)).toEqual([]);
    expect(await p.checkExternal(() => store.state)).toBeUndefined();

    const path = Object.keys(fs.files).find((f) => fs.files[f].includes("name: Web"))!;
    fs.externalWrite(path, fs.files[path].replace("name: Web", "name: Web UI"));
    const ext = await p.checkExternal(() => store.state);
    expect(ext!.workspace.elements[web.id].name).toBe("Web UI");
    expect(ext!.conflicts).toEqual([]);

    // unsaved local edit to the same file + another outside edit = conflict
    store.reset(ext!.workspace);
    store.dispatch({ type: "updateElement", id: web.id, patch: { name: "Mine" } });
    store.dispatch({ type: "updateElement", id: sysB.id, patch: { name: "Pay" } });
    fs.externalWrite(path, fs.files[path].replace("name: Web UI", "name: Theirs"));
    const c = await p.checkExternal(() => store.state);
    expect(c!.conflicts.map((x) => x.path)).toEqual([path]);
    expect(c!.workspace.elements[web.id].name).toBe("Mine");
    expect(c!.workspace.elements[sysB.id].name).toBe("Pay");
  });
});

describe("queries", () => {
  it("rolls relationships between hidden children up to visible parents", () => {
    const { store, sysA, sysB, rel, view } = sample();
    const implied = impliedRelationships(store.state, store.state.views[view.id]);
    expect(implied).toHaveLength(1);
    expect(implied[0]).toMatchObject({ source: sysA.id, target: sysB.id, via: [rel.id] });
  });

  it("answers what breaks if an element is retired", () => {
    const { store, sysA, sysB, web, api } = sample();
    const hit = impact(store.state, sysB.id, "usedBy");
    expect([...hit.keys()].sort()).toEqual([api.id, web.id, sysA.id].sort());
    expect([...impact(store.state, web.id, "dependsOn").keys()]).toEqual([api.id]);
  });

  it("resolves presentation through facets and the mapping table", () => {
    const ws: Workspace = { ...emptyWorkspace(), mappings: DEFAULT_MAPPINGS };
    const sys = makeElement("c4:SoftwareSystem", "Shop");
    expect(presentationType(ws, sys, "c4")).toBe("c4:SoftwareSystem");
    expect(presentationType(ws, sys, "archimate")).toBe("archimate:ApplicationComponent");
    expect(presentationType(ws, sys, "ddd")).toBe("ddd:BoundedContext");
    expect(presentationType(ws, { ...sys, facets: { ddd: { type: "ddd:ExternalSystem" } } }, "ddd")).toBe("ddd:ExternalSystem");
    expect(presentationType(ws, makeElement("generic:Box", "x"), "c4")).toBeUndefined();
  });

  it("reconciles a rediscovered patch onto existing ids and diffs it", () => {
    const { store, web } = sample();
    const again = makeElement("x:Container", "Web", { properties: { image: "nginx" } });
    const fresh = makeElement("x:Container", "Worker");
    const patch = reconcilePatch(store.state, { elements: [again, fresh], relationships: [makeRelationship("x:Uses", again.id, fresh.id)] });
    expect(patch.elements![0].id).toBe(web.id);
    expect(patch.elements![0].description).toBe("UI");
    expect(patch.relationships![0].source).toBe(web.id);
    const d = diffPatch(store.state, patch);
    expect(d.added.map((a) => a.kind)).toEqual(["element", "relationship"]);
    expect(d.changed[0].fields.map((f) => f.field)).toEqual(["properties"]);
  });

  it("describes a changed view's nodes in words, not raw JSON", () => {
    const { store, view } = sample();
    const cache = makeElement("x:Container", "Orders Cache");
    const cur = store.state.views[view.id];
    const next = { ...cur, nodes: [{ ...cur.nodes[0], x: 500 }, cur.nodes[1], { element: cache.id, x: 0, y: 200, w: 120, h: 60 }] };
    const patch = { elements: [cache], views: [next] };
    const f = diffPatch(store.state, patch).changed.find((c) => c.kind === "view")!.fields.find((x) => x.field === "nodes")!;
    expect(describeFieldChange(store.state, patch, f.field, f.before, f.after)).toBe("2 → 3 node(s): added Orders Cache; 1 node(s) moved or resized");
    expect(describeFieldChange(store.state, patch, "name", "A", "x".repeat(400)).length).toBeLessThan(170);
  });

  it("names the property that changed instead of showing the whole properties object (#37)", () => {
    const { store } = sample();
    const ops = Array.from({ length: 19 }, (_, i) => `GET /path/${i}: Operation number ${i}`);
    const before = { servers: ["https://petstore3.swagger.io/api/v3"], operations: ops.map((o) => o.split(":")[0]), operationSummaries: [...ops, "POST /pet: Add a new pet to the store."] };
    const after = { ...before, operationSummaries: [...ops, "POST /pet: QA changed add pet summary"] };
    expect(describeFieldChange(store.state, {}, "properties", before, after)).toBe(
      'operationSummaries: removed "POST /pet: Add a new pet to the store."; added "POST /pet: QA changed add pet summary"',
    );
    expect(describeFieldChange(store.state, {}, "properties", { owner: "A", tier: 1 }, { owner: "B", tier: 1, team: "X" })).toBe("owner: A → B; team: ∅ → X");
    expect(describeFieldChange(store.state, {}, "owner", "Team Fulfilment", "Team Logistics")).toBe("Team Fulfilment → Team Logistics");
  });
});

describe("validation", () => {
  const reg = new Registry();
  reg.registerPack({
    id: "x",
    name: "X",
    elementTypes: [
      { id: "x:System", name: "System", shape: "rect", category: "sys" },
      { id: "x:Container", name: "Container", shape: "rect" },
    ],
    relationshipTypes: [{ id: "x:Uses", name: "Uses" }, { id: "x:Owns", name: "Owns" }],
    viewpoints: [{ id: "x:systems", name: "Systems", elementTypes: ["x:System"] }],
    validity: { mode: "rules", rules: [{ source: "x:Container", target: "x:Container", types: ["x:Uses"] }, { source: "category:sys", target: "*", types: ["x:Owns"] }] },
  });

  it("offers only valid relationship types for a pair", () => {
    expect(reg.validRelationships("x", "x:Container", "x:Container").types).toEqual(["x:Uses"]);
    expect(reg.validRelationships("x", "x:System", "x:Container").types).toEqual(["x:Owns"]);
    expect(reg.validRelationships("x", "x:Container", "x:System").types).toEqual([]);
    expect(reg.paletteFor("x", "x:systems").map((t) => t.id)).toEqual(["x:System"]);
  });

  it("flags lifecycle dates that go backwards (#69)", () => {
    const store = new ModelStore(emptyWorkspace("L", ["x"]));
    const ok = makeElement("x:System", "Ok", { lifecycle: { dates: { plan: "2026-01-01", active: "2026-06-01", endOfLife: "2030-01-01" } } });
    const bad = makeElement("x:System", "Bad", { lifecycle: { phase: "active", dates: { plan: "2026-12-25", phaseIn: "2026-12-15", active: "2026-12-10" } } });
    store.dispatch([{ type: "addElement", element: ok }, { type: "addElement", element: bad }]);
    const found = validate(store.state, reg).filter((p) => p.code === "lifecycle-order");
    expect(found).toHaveLength(1);
    expect(found[0].target.id).toBe(bad.id);
    expect(found[0].message).toMatch(/Phase in \(2026-12-15\) is before Plan \(2026-12-25\)/);
  });

  it("flags a multiplicity range that cannot describe a count, in every validity mode", () => {
    expect(multiplicityProblem("2..1")).toMatch(/lower bound greater/);
    expect(multiplicityProblem("many")).toMatch(/not a multiplicity/);
    for (const ok of ["1", "*", "0..1", "1..*", "2..2", " 0 .. 5 "]) expect(multiplicityProblem(ok), ok).toBeUndefined();
    const store = new ModelStore(emptyWorkspace("M", ["generic"]));
    const a = makeElement("y:Thing", "A"), b = makeElement("y:Thing", "B");
    const r = makeRelationship("y:Link", a.id, b.id, { multiplicity: { source: "2..1", target: "0..1" } });
    store.dispatch([{ type: "addElement", element: a }, { type: "addElement", element: b }, { type: "addRelationship", relationship: r }]);
    const permissive = new Registry();
    permissive.registerPack({ id: "y", name: "Y", elementTypes: [{ id: "y:Thing", name: "Thing", shape: "rect" }], relationshipTypes: [{ id: "y:Link", name: "Link" }], viewpoints: [], validity: { mode: "permissive" } });
    const found = validate(store.state, permissive).filter((p) => p.code === "invalid-multiplicity");
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(/Source multiplicity.*2\.\.1/);
    store.dispatch(found[0].fixes![0].commands);
    expect(store.state.relationships[r.id].multiplicity).toEqual({ target: "0..1" });
  });

  it("flags invalid relationships, duplicates, viewpoint violations and dangling refs with fixes", () => {
    const { store, sysA, web, api, view } = sample();
    const bad = makeRelationship("x:Uses", sysA.id, api.id);
    const dup = makeElement("x:Container", "web", { parent: sysA.id });
    store.dispatch([
      { type: "addRelationship", relationship: bad },
      { type: "addElement", element: dup },
      { type: "updateView", id: view.id, patch: { viewpoint: "x:systems" } },
      { type: "putNode", view: view.id, node: { element: web.id, x: 0, y: 0, w: 1, h: 1 } },
    ]);
    const problems = validate(store.state, reg);
    const codes = problems.map((p) => p.code);
    expect(codes).toContain("invalid-relationship");
    expect(codes.filter((c) => c === "duplicate-name")).toHaveLength(2);
    expect(codes).toContain("not-in-viewpoint");
    const fix = problems.find((p) => p.code === "invalid-relationship")!.fixes![0];
    expect(fix.label).toBe("Change to Owns");
    store.dispatch(fix.commands);
    expect(validate(store.state, reg).some((p) => p.code === "invalid-relationship")).toBe(false);
  });
});

describe("Persister keeps files it cannot read", () => {
  it("never deletes a file that failed to load (e.g. one with Git conflict markers)", async () => {
    const fs = new MemoryFS();
    const ws = emptyWorkspace("W");
    const a = makeElement("c4:Container", "A");
    ws.elements[a.id] = a;
    const { files } = toFiles(ws);
    for (const [path, text] of Object.entries(files)) await fs.write(path, text);
    const broken = "model/elements/c4/container/b.yaml";
    await fs.write(broken, "<<<<<<< HEAD\nid: b\nname: B\n=======\nid: b\nname: Bee\n>>>>>>> theirs\n");
    const p = new Persister(fs);
    const loaded = await p.load();
    expect(loaded.issues.map((i) => i.path)).toEqual([broken]);
    const s = new ModelStore(loaded.workspace);
    s.dispatch({ type: "updateElement", id: a.id, patch: { name: "A2" } });
    await p.save(s.state);
    expect((await fs.readAll())[broken]).toContain("<<<<<<< HEAD");
    // Once fixed on disk, it loads normally and is managed again.
    await fs.write(broken, "id: b\ntype: c4:Container\nname: B\n");
    const ext = await p.checkExternal(() => s.state);
    expect(ext?.issues).toEqual([]);
    expect(Object.values(ext!.workspace.elements).map((e) => e.name).sort()).toEqual(["A2", "B"]);
  });

  it("records partial writes on save failure so already-written files do not trigger false conflicts", async () => {
    const fs = new MemoryFS();
    let failOn = 2;
    let writes = 0;
    const flakyFs = {
      label: "flaky",
      readAll: () => fs.readAll(),
      write: async (path: string, content: string) => {
        writes++;
        if (writes === failOn) throw new Error("disk full");
        await fs.write(path, content);
      },
      remove: (path: string) => fs.remove(path),
    };
    const p = new Persister(flakyFs);
    await p.load();
    const s = new ModelStore(emptyWorkspace("W"));
    const a = makeElement("c4:Container", "A");
    const b = makeElement("c4:Container", "B");
    s.dispatch([{ type: "addElement", element: a }, { type: "addElement", element: b }]);
    await expect(p.save(s.state)).rejects.toThrow("disk full");
    // The first file succeeded and was recorded in `disk`, so checkExternal reports no false conflict.
    expect(await p.checkExternal(() => s.state)).toBeUndefined();
    failOn = 999;
    await p.save(s.state);
    expect(await p.checkExternal(() => s.state)).toBeUndefined();
  });

  it("uses applyChanges when provided and supports tidyPaths", async () => {
    const fs = new MemoryFS();
    const batches: { writes: string[]; removes: string[] }[] = [];
    const batchFs = {
      label: "batch",
      readAll: () => fs.readAll(),
      write: (path: string, content: string) => fs.write(path, content),
      remove: (path: string) => fs.remove(path),
      applyChanges: async ({ writes, removes }: { writes: Record<string, string>; removes: string[] }) => {
        batches.push({ writes: Object.keys(writes).sort(), removes: [...removes].sort() });
        for (const [k, v] of Object.entries(writes)) await fs.write(k, v);
        for (const k of removes) await fs.remove(k);
      },
    };
    const p = new Persister(batchFs);
    await p.load();
    const s = new ModelStore(emptyWorkspace("W"));
    const a = makeElement("c4:Container", "Old Name");
    s.dispatch({ type: "addElement", element: a });
    await p.save(s.state);
    expect(batches).toHaveLength(1);
    expect(fs.files["model/elements/c4/container/old-name.yaml"]).toContain("Old Name");

    s.dispatch({ type: "updateElement", id: a.id, patch: { name: "New Name" } });
    await p.save(s.state);
    expect(fs.files["model/elements/c4/container/old-name.yaml"]).toContain("New Name");

    const res = await p.tidyPaths(s.state);
    expect(res.moved).toEqual([{ from: "model/elements/c4/container/old-name.yaml", to: "model/elements/c4/container/new-name.yaml" }]);
    expect(fs.files["model/elements/c4/container/old-name.yaml"]).toBeUndefined();
    expect(fs.files["model/elements/c4/container/new-name.yaml"]).toContain("New Name");
  });
});

describe("store history, appendToLastUndo and cycle guards", () => {
  it("prevents Element.parent cycles, merges follow-up dispatches with appendToLastUndo, and exposes history", () => {
    const { store, sysA, web } = sample();
    // Self-parent and ancestor cycle are ignored
    store.dispatch({ type: "updateElement", id: sysA.id, patch: { parent: sysA.id } });
    expect(store.state.elements[sysA.id].parent).toBeUndefined();
    store.dispatch({ type: "updateElement", id: sysA.id, patch: { parent: web.id } });
    expect(store.state.elements[sysA.id].parent).toBeUndefined();

    // appendToLastUndo folds follow-up layout into the preceding import entry
    const before = store.state;
    store.dispatch({ type: "updateElement", id: web.id, patch: { name: "Imported" } }, { label: "Import" });
    store.dispatch({ type: "updateElement", id: sysA.id, patch: { name: "Laid out" } }, { label: "Auto-layout", appendToLastUndo: true });
    expect(store.history.undo[0].label).toBe("Import");
    store.undo();
    expect(store.state).toEqual(before);
    expect(store.history.redo[0].label).toBe("Import");
  });

  it("appendTo joins only the undo step it was captured from, even if the user edited meanwhile", () => {
    const { store, sysA, web } = sample();
    store.dispatch({ type: "updateElement", id: web.id, patch: { name: "Child view" } }, { label: "Open child view" });
    const depth = store.history.undo.length;
    const token = store.lastUndoEntry;
    // A slow layout is still running when the user renames something.
    store.dispatch({ type: "updateElement", id: sysA.id, patch: { name: "Renamed" } }, { label: "Rename" });
    store.dispatch({ type: "updateElement", id: web.id, patch: { description: "laid out" } }, { label: "Auto-layout", appendTo: token });
    expect(store.history.undo.slice(0, 3).map((e) => e.label)).toEqual(["Auto-layout", "Rename", "Open child view"]);
    // Still on top: joins it.
    const top = store.lastUndoEntry;
    store.dispatch({ type: "updateElement", id: web.id, patch: { description: "again" } }, { label: "Auto-layout 2", appendTo: top });
    expect(store.history.undo.length).toBe(depth + 2);
    expect(store.history.undo.slice(0, 3).map((e) => e.label)).toEqual(["Auto-layout", "Rename", "Open child view"]);
  });

  it("tells whether an applied change has been undone (#36)", () => {
    const { store, sysA, web } = sample();
    store.dispatch({ type: "updateElement", id: web.id, patch: { name: "Applied" } }, { label: "Apply proposal" });
    const token = store.lastUndoEntry!;
    expect(store.isUndone(token)).toBe(false);
    store.undo();
    expect(store.isUndone(token)).toBe(true);
    store.redo();
    expect(store.isUndone(token)).toBe(false);
    store.undo();
    // A new edit drops it from the redo stack: it stays undone.
    store.dispatch({ type: "updateElement", id: sysA.id, patch: { name: "Other" } }, { label: "Rename" });
    expect(store.isUndone(token)).toBe(true);
  });
});

