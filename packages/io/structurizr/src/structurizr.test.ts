import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { ModelStore, emptyWorkspace, DEFAULT_MAPPINGS, makeElement, type ModelPatch, type Workspace } from "@vastitecture/core";
import { c4TypeOf, parseDsl, parseWorkspaceJson, writeDsl, writeWorkspaceJson } from "./index";

const require = createRequire(import.meta.url);

/** The published DSL templates shipped inside the `create-structurizr` npm package. */
function publishedTemplates(): Record<string, string> {
  const src = readFileSync(require.resolve("create-structurizr/index.js"), "utf8");
  const out: Record<string, string> = {};
  const re = /templateType === '(\w+)'\) \{\s*dslContent = `([\s\S]*?)`;|\} else \{\s*dslContent = `([\s\S]*?)`;/g;
  for (let m; (m = re.exec(src)); ) out[m[1] ?? "basic"] = (m[2] ?? m[3]).replace(/\$\{workspaceName\}/g, "Sample").trim();
  return out;
}

function apply(patch: ModelPatch, base: Workspace = emptyWorkspace("Imported", ["c4"])): Workspace {
  const store = new ModelStore(base);
  store.dispatch({ type: "applyPatch", patch });
  return store.state;
}

/** Notation-independent fingerprint of a model: what must survive a round trip. */
function fingerprint(ws: Workspace) {
  const name = (id: string | undefined) => (id ? ws.elements[id]?.name : undefined);
  return {
    elements: Object.values(ws.elements)
      .map((e) => [e.type, e.name, e.description ?? "", String(e.properties.technology ?? ""), name(e.parent) ?? ""].join(" | "))
      .sort(),
    relationships: Object.values(ws.relationships)
      .map((r) => [name(r.source), name(r.target), r.label ?? "", r.technology ?? ""].join(" | "))
      .sort(),
    views: Object.values(ws.views)
      .map((v) => `${v.viewpoint} ${name(v.subject) ?? "*"}: ${v.nodes.map((n) => `${name(n.element)}${n.parent ? "<" + name(n.parent) : ""}`).sort().join(", ")} / ${v.edges.length} edges`)
      .sort(),
  };
}

const roundTrip = (text: string) => {
  const first = apply(parseDsl(text));
  const dsl = writeDsl(first, { typeOf: c4TypeOf(first) });
  const second = apply(parseDsl(dsl));
  return { first, second, dsl };
};

describe("Structurizr DSL", () => {
  const templates = publishedTemplates();

  it("finds the published templates", () => {
    expect(Object.keys(templates).sort()).toEqual(["advanced", "basic"]);
    expect(templates.advanced).toContain("softwareSystem");
  });

  it.each(["basic", "advanced"])("imports the published %s template and exports it back without losing elements or relationships", (key) => {
    const patch = parseDsl(templates[key]);
    expect(patch.report!.filter((l) => /skipped|not found|not supported/.test(l))).toEqual([]);
    const { first, second } = roundTrip(templates[key]);
    const fp = fingerprint(first);
    expect(fp.elements.length).toBe(key === "advanced" ? 6 : 4);
    expect(fp.relationships.length).toBe(key === "advanced" ? 4 : 2);
    expect(fp.views).toHaveLength(2);
    expect(fingerprint(second)).toEqual(fp);
    expect(patch.layout).toHaveLength(2);
  });

  it("reads the advanced template's structure correctly", () => {
    const ws = apply(parseDsl(templates.advanced));
    const by = (n: string) => Object.values(ws.elements).find((e) => e.name === n)!;
    expect(by("Database").type).toBe("c4:Container");
    expect(by("Database").properties.kind).toBe("Database");
    expect(by("Database").properties.technology).toBe("SQL");
    expect(by("API").parent).toBe(by("My Software System").id);
    expect(by("Employee").tags).toContain("Staff");
    expect(by("Customer").properties.group).toBe("Organization");
    const context = Object.values(ws.views).find((v) => v.viewpoint === "c4:context")!;
    expect(context.nodes.map((n) => ws.elements[n.element].name).sort()).toEqual(["Customer", "Employee", "My Software System"]);
    const containers = Object.values(ws.views).find((v) => v.viewpoint === "c4:container")!;
    expect(containers.nodes.filter((n) => n.parent === by("My Software System").id)).toHaveLength(3);
    expect(containers.properties.autoLayout).toBe("lr");
  });

  it("round-trips a workspace with components, deployment, dynamic views and groups", () => {
    const text = readFileSync(new URL("../../../../fixtures/structurizr/internet-banking.dsl", import.meta.url), "utf8");
    const patch = parseDsl(text);
    expect(patch.report!.slice(1)).toEqual([]);
    const { first, second, dsl } = roundTrip(text);
    const fp = fingerprint(first);
    expect(fp.elements).toHaveLength(20);
    expect(fp.relationships).toHaveLength(13);
    expect(fp.views).toHaveLength(6);
    expect(fingerprint(second)).toEqual(fp);
    expect(dsl).toContain('deploymentEnvironment "Live"');
    expect(dsl).toMatch(/containerInstance internetBankingSystem\.database/);
    const dyn = Object.values(first.views).find((v) => v.viewpoint === "c4:dynamic")!;
    expect(dyn.edges.map((e) => e.order)).toEqual([1, 2, 3]);
    const dep = Object.values(first.views).find((v) => v.viewpoint === "c4:deployment")!;
    const db = Object.values(first.elements).find((e) => e.name === "Database")!;
    expect(first.elements[dep.nodes.find((n) => n.element === db.id)!.parent!].name).toBe("Oracle - Primary");
    // the component view keeps sibling containers as containers and lifts everything else to systems
    const comp = fp.views.find((v) => v.startsWith("c4:component"))!;
    expect(comp).toContain("Single-Page Application");
    expect(comp).toContain("Mainframe Banking System");
  });

  it("reports unsupported syntax instead of failing or silently dropping it", () => {
    const patch = parseDsl(`workspace { model { a = person "A"\n a -> nobody "x"\n !include other.dsl\n } views { filtered "x" include "y" } }`.replace(/ \{ /g, " {\n").replace(/ \} /g, "\n}\n"));
    expect(patch.elements).toHaveLength(1);
    expect(patch.report!.join("\n")).toMatch(/unknown element "nobody"/);
    expect(patch.report!.join("\n")).toMatch(/!include/);
    expect(patch.report!.join("\n")).toMatch(/filtered/);
  });

  it("exports elements from other notations through the mapping table", () => {
    const ws: Workspace = { ...emptyWorkspace("X"), mappings: DEFAULT_MAPPINGS };
    const app = makeElement("archimate:ApplicationComponent", "Billing");
    const actor = makeElement("archimate:BusinessActor", "Clerk");
    ws.elements[app.id] = app;
    ws.elements[actor.id] = actor;
    const dsl = writeDsl(ws, { typeOf: c4TypeOf(ws) });
    expect(dsl).toContain('billing = softwareSystem "Billing"');
    expect(dsl).toContain('clerk = person "Clerk"');
  });

  it("exports one view on its own for the split editor", () => {
    const text = readFileSync(new URL("../../../../fixtures/structurizr/internet-banking.dsl", import.meta.url), "utf8");
    const ws = apply(parseDsl(text));
    const ctx = Object.values(ws.views).find((v) => v.viewpoint === "c4:context")!;
    const dsl = writeDsl(ws, { view: ctx.id, typeOf: c4TypeOf(ws) });
    expect(dsl).not.toContain("container ");
    expect(dsl).toContain("systemContext internetBankingSystem");
    expect(apply(parseDsl(dsl)).views).not.toEqual({});
  });
});

describe("Structurizr workspace JSON", () => {
  it("round-trips elements, relationships, views and positions", () => {
    const text = readFileSync(new URL("../../../../fixtures/structurizr/internet-banking.dsl", import.meta.url), "utf8");
    const first = apply(parseDsl(text));
    // give one view real positions so the JSON carries them
    const landscape = Object.values(first.views).find((v) => v.viewpoint === "c4:landscape")!;
    const store = new ModelStore(first);
    store.dispatch({ type: "updateNodes", view: landscape.id, nodes: landscape.nodes.map((n, i) => ({ element: n.element, x: i * 220, y: 110 })) });
    const json = writeWorkspaceJson(store.state, { typeOf: c4TypeOf(store.state) });
    const patch = parseWorkspaceJson(json);
    const second = apply(patch);
    expect(fingerprint(second)).toEqual(fingerprint(store.state));
    const again = Object.values(second.views).find((v) => v.viewpoint === "c4:landscape")!;
    expect(again.nodes.map((n) => n.x).sort((a, b) => a - b)).toEqual(landscape.nodes.map((_, i) => i * 220));
    expect(patch.layout).not.toContain(again.id);
    expect(JSON.parse(json).model.deploymentNodes[0].environment).toBe("Live");
  });
});

describe("Structurizr workspace JSON keeps references whole", () => {
  it("leaves out relationships and placements whose ends have no place in the C4 model", () => {
    const ws: Workspace = { ...emptyWorkspace("X", ["c4", "archimate"]), mappings: DEFAULT_MAPPINGS };
    const person = makeElement("c4:Person", "User");
    const sys = makeElement("c4:SoftwareSystem", "QA System");
    const data = makeElement("archimate:DataObject", "Order"); // maps to a container, but has no system around it
    for (const e of [person, sys, data]) ws.elements[e.id] = e;
    ws.relationships.r1 = { id: "r1", type: "c4:Uses", source: person.id, target: sys.id, label: "Uses", properties: {}, tags: [] } as never;
    ws.relationships.r2 = { id: "r2", type: "archimate:Access", source: sys.id, target: data.id, properties: {}, tags: [] } as never;
    ws.views.v = { id: "v", name: "V", notation: "c4", viewpoint: "c4:landscape", nodes: [person, sys, data].map((e) => ({ element: e.id, x: 0, y: 0, w: 1, h: 1 })), edges: [{ relationship: "r1" }, { relationship: "r2" }], annotations: [], properties: {} } as never;
    const json = JSON.parse(writeWorkspaceJson(ws, { typeOf: c4TypeOf(ws) }));
    const ids = new Set<string>();
    const walk = (o: unknown): void => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === "object") {
        const j = o as Record<string, unknown>;
        if (typeof j.id === "string" && typeof j.name === "string") ids.add(j.id);
        Object.values(j).forEach(walk);
      }
    };
    walk(json.model);
    const rels: { sourceId: string; destinationId: string }[] = [];
    const collect = (o: unknown): void => {
      if (Array.isArray(o)) o.forEach(collect);
      else if (o && typeof o === "object") {
        const j = o as Record<string, unknown>;
        if (typeof j.destinationId === "string") rels.push(j as never);
        Object.values(j).forEach(collect);
      }
    };
    collect(json.model);
    expect(rels).toHaveLength(1);
    for (const r of rels) expect(ids.has(r.sourceId) && ids.has(r.destinationId)).toBe(true);
    for (const e of json.views.systemLandscapeViews[0].elements) expect(ids.has(e.id)).toBe(true);
    expect(parseWorkspaceJson(JSON.stringify(json)).report!.join("\n")).not.toMatch(/unknown end/);
  });
});

describe("DSL export keeps model text inert", () => {
  it("no name or view property can start a new DSL statement", () => {
    const ws = { ...emptyWorkspace("W"), mappings: DEFAULT_MAPPINGS };
    const c = makeElement("c4:Container", "x\n!include /etc/passwd\n//");
    const s = makeElement("c4:SoftwareSystem", "a\r!script groovy");
    ws.elements[c.id] = c;
    ws.elements[s.id] = s;
    ws.views.v = { id: "v", name: "V", notation: "c4", viewpoint: "c4:landscape", nodes: [{ element: s.id, x: 0, y: 0, w: 1, h: 1 }], edges: [], annotations: [], properties: { autoLayout: "lr\n!include /etc/passwd" } } as never;
    const dsl = writeDsl(ws, { typeOf: c4TypeOf(ws) });
    expect(dsl).not.toMatch(/^\s*!(include|script)/m);
    expect(dsl).not.toContain("\r");
  });
});


describe("editing the DSL of one view (#71)", async () => {
  const { alignRoundTrip, roundTripAnchor, syncViewFromPatch, makeRelationship, makeView } = await import("@vastitecture/core");
  type Anchor = ReturnType<typeof roundTripAnchor>;

  /** A model with two people, a system with links and typed properties, and a second view of Customer. */
  function setup() {
    const store = new ModelStore(emptyWorkspace("Shop", ["c4"]));
    const customer = makeElement("c4:Person", "Customer", { description: "Buys things" });
    const admin = makeElement("c4:Person", "Admin");
    const shop = makeElement("c4:SoftwareSystem", "Online Shop", {
      links: [{ kind: "runbook", href: "https://runbooks.example/shop" }, { kind: "repo", href: "https://git.example/shop" }],
      properties: { annualCost: 1200, tier: "gold" },
    });
    const uses = makeRelationship("c4:Uses", customer.id, shop.id, { label: "Browses" });
    const manages = makeRelationship("c4:Uses", admin.id, shop.id, { label: "Manages" });
    const view = makeView("c4", "Online Shop – context", {
      viewpoint: "c4:context",
      nodes: [{ element: customer.id, x: 0, y: 0, w: 150, h: 150 }, { element: admin.id, x: 0, y: 300, w: 150, h: 150 }, { element: shop.id, x: 300, y: 0, w: 200, h: 110 }],
      edges: [{ relationship: uses.id }, { relationship: manages.id }],
    });
    const other = makeView("c4", "Customers", { viewpoint: "c4:context", nodes: [{ element: customer.id, x: 0, y: 0, w: 150, h: 150 }] });
    store.dispatch([
      ...[customer, admin, shop].map((element) => ({ type: "addElement" as const, element })),
      { type: "addRelationship", relationship: uses },
      { type: "addRelationship", relationship: manages },
      { type: "addView", view },
      { type: "addView", view: other },
    ]);
    const text = writeDsl(store.state, { view: view.id, typeOf: c4TypeOf(store.state) });
    let anchor: Anchor = roundTripAnchor(store.state, view.id, parseDsl(text));
    /** Apply edited text as the code pane does, keeping the anchor up to date. */
    const edit = (next: string) => {
      const edited = parseDsl(next);
      const { patch, hints, representable } = alignRoundTrip(store.state, view.id, anchor, edited);
      store.dispatch(syncViewFromPatch(store.state, view.id, patch, undefined, { hints, representable }));
      anchor = roundTripAnchor(store.state, view.id, edited, hints);
    };
    return { store, customer, admin, shop, uses, view, other, text, edit };
  }

  it("treats a changed display name as a rename of the same element", () => {
    const { store, customer, uses, view, text, edit } = setup();
    expect(text).toMatch(/customer = person "Customer"/);
    edit(text.replace('person "Customer"', 'person "QA Customer"'));
    const after = store.state;
    expect(Object.keys(after.elements)).toHaveLength(3);
    expect(after.elements[customer.id]).toMatchObject({ name: "QA Customer", description: "Buys things" });
    expect(after.views[view.id].nodes).toHaveLength(3);
    expect(after.relationships[uses.id]).toMatchObject({ source: customer.id, label: "Browses" });
  });

  it("keeps links and typed properties the DSL writes lossily when only the name changes", () => {
    const { store, shop, text, edit } = setup();
    const before = store.state.elements[shop.id];
    edit(text.replace('softwareSystem "Online Shop"', 'softwareSystem "Web Shop"'));
    const after = store.state.elements[shop.id];
    expect(after.name).toBe("Web Shop");
    expect(after.links).toEqual(before.links);
    expect(after.properties).toEqual(before.properties);
    expect(after.properties.annualCost).toBe(1200);
  });

  it("keeps edits in step over several applies, as when typing", () => {
    const { store, customer, text, edit } = setup();
    const t1 = text.replace('person "Customer"', 'person "QA Customer"');
    edit(t1);
    edit(t1.replace('"Buys things"', '"Buys more things"'));
    expect(store.state.elements[customer.id]).toMatchObject({ name: "QA Customer", description: "Buys more things" });
    expect(Object.keys(store.state.elements)).toHaveLength(3);
  });

  it("a new identifier is a new element: the old one is left as it is elsewhere", () => {
    const { store, customer, view, other, text, edit } = setup();
    edit(text.replace('customer = person "Customer"', 'auditor = person "Auditor"').replace(/\bcustomer\b/g, "auditor"));
    const after = store.state;
    expect(after.elements[customer.id].name).toBe("Customer");
    expect(after.views[other.id].nodes.map((n) => n.element)).toEqual([customer.id]);
    const auditor = Object.values(after.elements).find((e) => e.name === "Auditor");
    expect(auditor).toBeDefined();
    expect(after.views[view.id].nodes.some((n) => n.element === auditor!.id)).toBe(true);
    expect(after.views[view.id].nodes.some((n) => n.element === customer.id)).toBe(false);
  });

  it("renaming two people at once keeps each with its own declaration", () => {
    const { store, customer, admin, text, edit } = setup();
    edit(text.replace('person "Customer"', 'person "Zed"').replace('person "Admin"', 'person "Alpha"'));
    expect(store.state.elements[customer.id].name).toBe("Zed");
    expect(store.state.elements[admin.id].name).toBe("Alpha");
  });

  it("leaving an element out of the view keeps its relationships in the model", () => {
    const { store, admin, uses, view, text, edit } = setup();
    const include = /include ([^\n]+)/.exec(text)![1];
    edit(text.replace(include, include.split(/\s+/).filter((x) => x !== "customer").join(" ")));
    const after = store.state;
    expect(after.relationships[uses.id]).toBeTruthy();
    expect(after.views[view.id].edges.map((e) => e.relationship)).not.toContain(uses.id);
    expect(after.views[view.id].nodes.map((n) => n.element)).toContain(admin.id);
    expect(Object.keys(after.elements)).toHaveLength(3);
  });

  it("deleting a relationship's declaration removes it", () => {
    const { store, uses, text, edit } = setup();
    edit(text.split("\n").filter((l) => !/customer -> /.test(l)).join("\n"));
    expect(store.state.relationships[uses.id]).toBeUndefined();
  });

  it("clearing a relationship's label clears it", () => {
    const { store, uses, text, edit } = setup();
    edit(text.replace(/(customer -> \w+) "Browses"/, "$1"));
    expect(store.state.relationships[uses.id].label).toBeUndefined();
    expect(Object.keys(store.state.relationships)).toHaveLength(2);
  });
});

describe("malformed DSL (#77)", () => {
  it("is reported instead of imported as a partial guess", () => {
    expect(() => parseDsl('workspace {\nmodel {\na = person "unterminated\n')).toThrow(/Line 3: .*closing quote/);
    expect(() => parseDsl('workspace {\nmodel {\na = person "QA"\n')).toThrow(/Line 2: "\{" is never closed/);
    expect(() => parseDsl('workspace {\n}\n}\n')).toThrow(/Line 3/);
    expect(parseDsl('workspace {\nmodel {\na = person "QA"\n}\n}\n').elements).toHaveLength(1);
  });
});

describe("identity in DSL round trips (third review)", async () => {
  const { alignRoundTrip, roundTripAnchor, syncViewFromPatch, makeRelationship, makeView } = await import("@vastitecture/core");
  type Anchor = ReturnType<typeof roundTripAnchor>;
  const session = (store: ModelStore, viewId: string) => {
    const text = writeDsl(store.state, { view: viewId, typeOf: c4TypeOf(store.state) });
    let anchor: Anchor = roundTripAnchor(store.state, viewId, parseDsl(text));
    const edit = (next: string) => {
      const edited = parseDsl(next);
      const { patch, hints, representable } = alignRoundTrip(store.state, viewId, anchor, edited);
      store.dispatch(syncViewFromPatch(store.state, viewId, patch, undefined, { hints, representable }));
      anchor = roundTripAnchor(store.state, viewId, edited, hints);
    };
    return { text, edit };
  };

  function twoApis(both: boolean) {
    const store = new ModelStore(emptyWorkspace("Two", ["c4"]));
    // Beta first, so a match by name alone would find Beta's API before Alpha's.
    const beta = makeElement("c4:SoftwareSystem", "Beta");
    const betaApi = makeElement("c4:Container", "API", { parent: beta.id });
    const alpha = makeElement("c4:SoftwareSystem", "Alpha");
    const alphaApi = makeElement("c4:Container", "API", { parent: alpha.id });
    const shown = both ? [alpha, alphaApi, beta, betaApi] : [alpha, alphaApi];
    const view = makeView("c4", "Containers", {
      viewpoint: "c4:container",
      nodes: shown.map((e, i) => ({ element: e.id, x: i * 300, y: 0, w: 200, h: 120, ...(e.parent ? { parent: e.parent } : {}) })),
    });
    store.dispatch([...[beta, betaApi, alpha, alphaApi].map((element) => ({ type: "addElement" as const, element })), { type: "addView", view }]);
    return { store, alphaApi, betaApi, ...session(store, view.id) };
  }

  for (const both of [false, true])
    it(`renaming Alpha's API leaves Beta's alone (${both ? "both systems shown" : "only Alpha shown"})`, () => {
      const { store, alphaApi, betaApi, text, edit } = twoApis(both);
      // The API declared inside Alpha's block.
      const at = text.indexOf('softwareSystem "Alpha"');
      const i = text.indexOf('container "API"', at);
      edit(text.slice(0, i) + 'container "Public API"' + text.slice(i + 'container "API"'.length));
      expect(store.state.elements[alphaApi.id].name).toBe("Public API");
      expect(store.state.elements[betaApi.id].name).toBe("API");
      expect(Object.keys(store.state.elements)).toHaveLength(4);
    });

  it("editing one of two relationships between the same pair edits that one", () => {
    const store = new ModelStore(emptyWorkspace("Pair", ["c4"]));
    const alice = makeElement("c4:Person", "Alice");
    const shop = makeElement("c4:SoftwareSystem", "Shop");
    const orders = makeRelationship("c4:Uses", alice.id, shop.id, { label: "Orders" });
    const returns = makeRelationship("c4:Uses", alice.id, shop.id, { label: "Returns" });
    const view = makeView("c4", "Context", {
      viewpoint: "c4:context",
      nodes: [{ element: alice.id, x: 0, y: 0, w: 150, h: 150 }, { element: shop.id, x: 300, y: 0, w: 200, h: 110 }],
      edges: [{ relationship: orders.id }, { relationship: returns.id }],
    });
    store.dispatch([alice, shop].map((element) => ({ type: "addElement" as const, element })));
    store.dispatch([{ type: "addRelationship", relationship: orders }, { type: "addRelationship", relationship: returns }, { type: "addView", view }]);
    const { text, edit } = session(store, view.id);
    edit(text.replace('"Orders"', '"Purchases"'));
    expect(store.state.relationships[orders.id].label).toBe("Purchases");
    expect(store.state.relationships[returns.id].label).toBe("Returns");
    expect(Object.keys(store.state.relationships)).toHaveLength(2);
    // And the other way round, after the first edit.
    edit(text.replace('"Orders"', '"Purchases"').replace('"Returns"', '"Refunds"'));
    expect(store.state.relationships[orders.id].label).toBe("Purchases");
    expect(store.state.relationships[returns.id].label).toBe("Refunds");
  });
});

describe("what a Structurizr export leaves out (#56)", async () => {
  const { exportOmissions, makeRelationship, makeView } = await import("@vastitecture/core");
  const mixed = () => {
    const store = new ModelStore(emptyWorkspace("Mixed", ["c4", "generic"]));
    const person = makeElement("c4:Person", "Person");
    const system = makeElement("c4:SoftwareSystem", "Software System");
    const data = makeElement("generic:Data", "Data");
    const uses = makeRelationship("c4:Uses", person.id, system.id, { label: "Uses" });
    const arrow = makeRelationship("generic:Arrow", system.id, data.id);
    const landscape = makeView("c4", "System Landscape", { viewpoint: "c4:landscape", nodes: [person, system].map((e, i) => ({ element: e.id, x: i * 200, y: 0, w: 150, h: 80 })), edges: [{ relationship: uses.id }] });
    const board = makeView("generic", "Whiteboard", { nodes: [system, data].map((e, i) => ({ element: e.id, x: i * 200, y: 0, w: 150, h: 80 })), edges: [{ relationship: arrow.id }] });
    store.dispatch({ type: "applyPatch", patch: { elements: [person, system, data], relationships: [uses, arrow], views: [landscape, board] } });
    return store.state;
  };
  it("names the omitted element, relationship and view, and not the exported system", () => {
    const ws = mixed();
    for (const text of [writeWorkspaceJson(ws, { typeOf: c4TypeOf(ws) }), writeDsl(ws, { typeOf: c4TypeOf(ws) })]) {
      const back = text.trim().startsWith("{") ? parseWorkspaceJson(text) : parseDsl(text);
      expect(exportOmissions(ws, back)).toEqual({ elements: ["Data"], relationships: ["Software System → Data"], views: ["Whiteboard"] });
    }
  });
  it("reports nothing for a C4-only workspace", () => {
    const ws = mixed();
    const c4only = new ModelStore(ws);
    c4only.dispatch([{ type: "removeView", id: Object.values(ws.views).find((v) => v.name === "Whiteboard")!.id }, { type: "removeElement", id: Object.values(ws.elements).find((e) => e.name === "Data")!.id }]);
    const s = c4only.state;
    const back = parseWorkspaceJson(writeWorkspaceJson(s, { typeOf: c4TypeOf(s) }));
    expect(exportOmissions(s, back)).toEqual({ elements: [], relationships: [], views: [] });
  });
});
