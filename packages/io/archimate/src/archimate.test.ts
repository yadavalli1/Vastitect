import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { ModelStore, Registry, emptyWorkspace, validate, DEFAULT_MAPPINGS, makeElement, makeRelationship, type ModelPatch, type Workspace } from "@vastitecture/core";
import { buildPack, migrateElementType, pack, toArchimate3Type } from "@vastitecture/notation-archimate";
import { archimateTypeOf, parseArchi, parseExchange, writeExchange } from "./index";

const require = createRequire(import.meta.url);
/** The ArchiSurance sample as published in the `mcp-archimate` npm package (not copied into this repo). */
const sample = (file: string) => readFileSync(require.resolve(`mcp-archimate/data/${file}`), "utf8");

const apply = (patch: ModelPatch, base: Workspace = emptyWorkspace("Imported", ["archimate"])) => {
  const store = new ModelStore(base);
  store.dispatch({ type: "applyPatch", patch });
  return store.state;
};
const count = (re: RegExp, s: string) => (s.match(re) ?? []).length;

describe("ArchiMate 4 pack", () => {
  it("is built entirely from the data files", () => {
    expect(pack.elementTypes).toHaveLength(43); // 42 concepts + the junction connector
    expect(pack.relationshipTypes).toHaveLength(11);
    expect(pack.validity).toMatchObject({ mode: "permissive" });
    const custom = buildPack({
      elements: { domains: { X: "#fff" }, elements: [{ id: "archimate:Thing", name: "Thing", domain: "X", aspect: "active", shape: "rect" }] },
      relationships: { relationships: [{ id: "archimate:Serving", name: "Serving" }] },
      viewpoints: { viewpoints: [{ id: "archimate:x", name: "X", elements: ["domain:X"] }] },
      validity: { mode: "table", table: { "archimate:Thing": { "archimate:Thing": ["archimate:Serving"] } } },
    });
    expect(custom.elementTypes.map((t) => t.id)).toEqual(["archimate:Thing"]);
    expect(custom.viewpoints[0].elementTypes).toContain("archimate:Thing");
    expect(custom.validity).toMatchObject({ mode: "table" });
  });

  it("restricts the palette per viewpoint and expands domain references", () => {
    const reg = new Registry();
    reg.registerPack(pack);
    const motivation = reg.paletteFor("archimate", "archimate:motivation").map((t) => t.name);
    expect(motivation).toContain("Stakeholder");
    expect(motivation).toContain("Grouping");
    expect(motivation).not.toContain("Node");
    expect(reg.paletteFor("archimate", "archimate:layered")).toHaveLength(43);
  });

  it("validates relationships from a data table once one is supplied (synthetic table)", () => {
    const reg = new Registry();
    reg.registerPack(
      buildPack({
        elements: { domains: {}, elements: [{ id: "archimate:A", name: "A", domain: "D", aspect: "active", shape: "rect" }, { id: "archimate:B", name: "B", domain: "D", aspect: "active", shape: "rect" }] },
        relationships: { relationships: [{ id: "archimate:Serving", name: "Serving" }, { id: "archimate:Flow", name: "Flow" }] },
        viewpoints: { viewpoints: [] },
        validity: { mode: "table", table: { "archimate:A": { "archimate:B": ["archimate:Serving"] } } },
      }),
    );
    expect(reg.validRelationships("archimate", "archimate:A", "archimate:B")).toEqual({ types: ["archimate:Serving"], strict: true });
    expect(reg.validRelationships("archimate", "archimate:B", "archimate:A").types).toEqual([]);
    const a = makeElement("archimate:A", "a", { description: "x" }), b = makeElement("archimate:B", "b", { description: "x" });
    const ok = makeRelationship("archimate:Serving", a.id, b.id), bad = makeRelationship("archimate:Flow", a.id, b.id);
    const ws = apply({ elements: [a, b], relationships: [ok, bad] });
    const problems = validate(ws, reg).filter((p) => p.code === "invalid-relationship");
    expect(problems).toHaveLength(1);
    expect(problems[0].target.id).toBe(bad.id);
    expect(problems[0].fixes![0].label).toBe("Change to Serving");
  });

  it("is permissive, and says so, until the licensed table is supplied", () => {
    const reg = new Registry();
    reg.registerPack(pack);
    expect(reg.validRelationships("archimate", "archimate:Goal", "archimate:Node").strict).toBe(false);
    const notes = validate(emptyWorkspace("x", ["archimate"]), reg).filter((p) => p.code === "validity-note");
    expect(notes[0].message).toMatch(/permissive/);
  });

  it("maps the seven removed concepts and the merged ones, and back again for 3.x export", () => {
    expect(migrateElementType("BusinessInteraction")).toMatchObject({ type: "archimate:Process", properties: { domain: "Business", archimate3Type: "BusinessInteraction" }, change: { kind: "removed" } });
    expect(migrateElementType("ApplicationInteraction").type).toBe("archimate:Process");
    expect(migrateElementType("TechnologyInteraction").type).toBe("archimate:Process");
    expect(migrateElementType("Representation").type).toBe("archimate:Material");
    expect(migrateElementType("Contract").type).toBe("archimate:BusinessObject");
    expect(migrateElementType("Constraint").type).toBe("archimate:Requirement");
    expect(migrateElementType("Gap").type).toBe("archimate:Assessment");
    expect(migrateElementType("ApplicationService")).toMatchObject({ type: "archimate:Service", properties: { domain: "Application" }, change: { kind: "merged" } });
    expect(migrateElementType("Goal")).toEqual({ type: "archimate:Goal", properties: {} });
    expect(toArchimate3Type("archimate:Service", { domain: "Technology" })).toBe("TechnologyService");
    expect(toArchimate3Type("archimate:Requirement", { archimate3Type: "Constraint" })).toBe("Constraint");
    expect(toArchimate3Type("archimate:Role", {})).toBe("BusinessRole");
    expect(toArchimate3Type("archimate:Junction", { junctionType: "or" })).toBe("OrJunction");
  });
});

describe("Archi sample model (ArchiSurance)", () => {
  const archi = sample("archisurance.archimate");
  const patch = parseArchi(archi);

  it("imports every element, relationship and diagram", () => {
    const rels = count(/xsi:type="archimate:\w+Relationship"/g, archi);
    const diagrams = count(/xsi:type="archimate:ArchimateDiagramModel"/g, archi);
    const elements = count(/<element /g, archi) - rels - diagrams;
    expect(patch.elements).toHaveLength(elements);
    expect(patch.views).toHaveLength(diagrams);
    const skipped = Number(/(\d+) relationship\(s\) skipped/.exec(patch.report!.join("\n"))?.[1] ?? 0);
    expect(patch.relationships!.length + skipped).toBe(rels);
    expect(patch.relationships!.length).toBeGreaterThan(380);
  });

  it("migrates to ArchiMate 4 with a report of every change", () => {
    const types = new Set(patch.elements!.map((e) => e.type));
    for (const t of types) expect(pack.elementTypes.some((d) => d.id === t), t).toBe(true);
    expect([...types].some((t) => /Business(Process|Function|Event)|Application(Service|Process|Function)|Technology(Service|Function)/.test(t))).toBe(false);
    const report = patch.report!.join("\n");
    expect(report).toMatch(/Merged into the Common Domain: BusinessProcess → Process \(11 elements/);
    expect(report).toMatch(/ApplicationService → Service \(8 elements/);
    const proc = patch.elements!.find((e) => e.type === "archimate:Process")!;
    expect(["Business", "Application", "Technology"]).toContain(proc.properties.domain);
  });

  it("renders: every view places real elements with sizes, nested where Archi nested them", () => {
    const ws = apply(patch);
    const reg = new Registry();
    reg.registerPack(pack);
    const problems = validate(ws, reg).filter((p) => p.severity === "error");
    expect(problems).toEqual([]);
    const nodes = Object.values(ws.views).flatMap((v) => v.nodes);
    expect(nodes.length).toBeGreaterThan(400);
    expect(nodes.every((n) => ws.elements[n.element] && n.w > 0 && n.h > 0)).toBe(true);
    expect(nodes.some((n) => n.parent)).toBe(true);
    expect(Object.values(ws.views).flatMap((v) => v.edges).every((e) => ws.relationships[e.relationship])).toBe(true);
    expect(Object.values(ws.views).some((v) => v.annotations.some((a) => a.kind === "group"))).toBe(true);
  });

  it("round-trips through the exchange format", () => {
    const first = apply(patch);
    const xml = writeExchange(first, { typeOf: archimateTypeOf(first) });
    const second = apply(parseExchange(xml));
    const fp = (ws: Workspace) => ({
      elements: Object.values(ws.elements).map((e) => `${e.id}|${e.type}|${e.name}|${e.description ?? ""}|${JSON.stringify(Object.entries(e.properties).sort())}`).sort(),
      relationships: Object.values(ws.relationships).map((r) => `${r.id}|${r.type}|${r.source}|${r.target}|${r.label ?? ""}|${r.properties.accessType ?? ""}`).sort(),
      views: Object.values(ws.views).map((v) => `${v.id}|${v.name}|${v.nodes.map((n) => `${n.element}@${n.x},${n.y},${n.w},${n.h}^${n.parent ?? ""}`).sort().join(";")}|${v.edges.map((e) => e.relationship).sort().join(";")}|${v.annotations.map((a) => `${a.kind}@${a.x},${a.y}:${a.text ?? ""}`).sort().join(";")}`).sort(),
    });
    expect(fp(second)).toEqual(fp(first));
    // the 3.x file uses 3.x type names again
    expect(xml).toContain('xsi:type="BusinessProcess"');
    expect(xml).not.toContain('xsi:type="Process"');
  });
});

describe("Model Exchange File Format sample (ArchiSurance)", () => {
  const xml = sample("archisurance.xml");
  const patch = parseExchange(xml);

  it("imports the published exchange file and reports removed concepts", () => {
    expect(patch.elements).toHaveLength(count(/<element identifier=/g, xml));
    expect(patch.views).toHaveLength(count(/xsi:type="Diagram"/g, xml));
    const report = patch.report!.join("\n");
    expect(report).toMatch(/Removed concept: .*Representation → Material/);
    expect(report).toMatch(/Removed concept: .*TechnologyInteraction → Process/);
    expect(patch.elements!.find((e) => e.properties.archimate3Type === "Representation")!.type).toBe("archimate:Material");
    expect(patch.elements!.some((e) => e.properties["Capability Level"] !== undefined)).toBe(true);
  });

  it("exports and re-imports without losing elements, relationships or placements", () => {
    const first = apply(patch);
    const second = apply(parseExchange(writeExchange(first, { typeOf: archimateTypeOf(first) })));
    expect(Object.keys(second.elements).sort()).toEqual(Object.keys(first.elements).sort());
    expect(Object.keys(second.relationships).sort()).toEqual(Object.keys(first.relationships).sort());
    for (const id of Object.keys(first.elements)) expect(second.elements[id]).toEqual(first.elements[id]);
    for (const v of Object.values(first.views)) {
      const w = second.views[v.id];
      expect(w.nodes.map((n) => [n.element, n.x, n.y, n.w, n.h, n.parent]).sort()).toEqual(v.nodes.map((n) => [n.element, n.x, n.y, n.w, n.h, n.parent]).sort());
      expect(w.edges.length).toBe(v.edges.length);
      expect(w.edges.filter((e) => e.waypoints).length).toBe(v.edges.filter((e) => e.waypoints).length);
    }
  });

  it("exports elements from other notations through the mapping table", () => {
    const ws: Workspace = { ...emptyWorkspace("X"), mappings: DEFAULT_MAPPINGS };
    const sys = makeElement("c4:SoftwareSystem", "Billing");
    ws.elements[sys.id] = sys;
    const out = writeExchange(ws, { typeOf: archimateTypeOf(ws) });
    expect(out).toContain('xsi:type="ApplicationComponent"');
    expect(out).toContain("<name xml:lang=\"en\">Billing</name>");
  });
});

describe("exchange format details", () => {
  // Shape of the 2.x exchange format (schema 1.x, ArchiMate 2.1), as Archi wrote it before 3.x.
  const legacy = `<?xml version="1.0" encoding="UTF-8"?>
<model xmlns="http://www.opengroup.org/xsd/archimate" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" identifier="id-m">
  <name xml:lang="en">Legacy</name>
  <elements>
    <element identifier="id-1" xsi:type="BusinessInterface"><label xml:lang="en">mail</label></element>
    <element identifier="id-2" xsi:type="InfrastructureService"><label xml:lang="en">Hosting</label><properties><property identifierref="propid-1"><value>gold</value></property></properties></element>
    <element identifier="id-3" xsi:type="ApplicationComponent"><label xml:lang="en">CRM</label></element>
  </elements>
  <relationships>
    <relationship identifier="id-r1" source="id-2" target="id-3" xsi:type="UsedByRelationship" />
    <relationship identifier="id-r2" source="id-3" target="id-1" xsi:type="RealisationRelationship" />
  </relationships>
  <propertydefs><propertydef identifier="propid-1" name="Tier" type="string" /></propertydefs>
  <views>
    <view identifier="id-v" viewpoint="Application Co-operation">
      <label xml:lang="en">Apps</label>
      <node identifier="id-g" x="0" y="0" w="400" h="200" type="group">
        <label xml:lang="en">Group</label>
        <node identifier="id-n3" elementref="id-3" x="20" y="40" w="120" h="55"><style><fillColor r="223" g="123" b="123" /></style></node>
      </node>
      <node identifier="id-n2" elementref="id-2" x="300" y="300" w="120" h="55" />
      <connection identifier="id-c" relationshipref="id-r1" source="id-n2" target="id-n3" />
    </view>
  </views>
</model>`;

  it("refuses XML that is not well formed instead of previewing a guess (#47)", () => {
    const bad = `<model xmlns="http://www.opengroup.org/xsd/archimate/3.0/"><elements><element identifier="a"></elements></model>`;
    expect(() => parseExchange(bad)).toThrow(/Not well-formed XML.*closing tag/);
    expect(() => parseArchi(`<archimate:model xmlns:archimate="http://www.archimatetool.com/archimate"><folder></archimate:model>`)).toThrow(/Not well-formed XML/);
  });

  it("reads the older 2.x exchange format: labels as names, renamed types, views and properties", () => {
    const patch = parseExchange(legacy);
    expect(patch.elements!.map((e) => e.name)).toEqual(["mail", "Hosting", "CRM"]);
    expect(patch.elements![1]).toMatchObject({ type: "archimate:Service", properties: { domain: "Technology", Tier: "gold" } });
    expect(patch.relationships!.map((r) => r.type)).toEqual(["archimate:Serving", "archimate:Realization"]);
    expect(patch.views).toHaveLength(1);
    const v = patch.views![0];
    expect(v).toMatchObject({ name: "Apps", viewpoint: "archimate:application-cooperation" });
    expect(v.nodes.map((n) => n.element).sort()).toEqual(["id-2", "id-3"]);
    expect(v.nodes.find((n) => n.element === "id-3")!.style).toEqual({ fill: "#df7b7b" });
    expect(v.edges).toEqual([{ relationship: "id-r1" }]);
    expect(v.annotations[0]).toMatchObject({ kind: "group", text: "Group" });
    expect(patch.report!.join("\n")).toMatch(/Older exchange format/);
  });

  it("keeps a node's fill colour and the view's viewpoint through a 3.x round trip", () => {
    const first = apply(parseExchange(legacy));
    const xml = writeExchange(first, { typeOf: archimateTypeOf(first) });
    expect(xml).toContain('viewpoint="Application Cooperation"');
    expect(xml).toContain('<fillColor r="223" g="123" b="123" />');
    const second = apply(parseExchange(xml));
    const v = Object.values(second.views)[0];
    expect(v.viewpoint).toBe("archimate:application-cooperation");
    expect(v.nodes.find((n) => n.element === "id-3")!.style).toEqual({ fill: "#df7b7b" });
  });

  it("keeps owner, tags, lifecycle, links, technology and multiplicities through a 3.x round trip (#42)", () => {
    const ws = emptyWorkspace("QA", ["archimate"]);
    const actor = makeElement("archimate:BusinessActor", "QA Customer", {
      description: "Fictional customer for workflow testing.",
      owner: "QA Team",
      tags: ["qa", "synthetic"],
      lifecycle: { phase: "active", dates: { active: "2026-01-01" } },
      links: [{ kind: "doc", label: "Wiki", href: "https://example.com/qa" }],
      properties: { criticality: "High" },
    });
    const role = makeElement("archimate:Role", "QA Buyer");
    const rel = makeRelationship("archimate:Assignment", actor.id, role.id, { technology: "SSO", multiplicity: { source: "1..*", target: "0..1" } });
    Object.assign(ws.elements, { [actor.id]: actor, [role.id]: role });
    ws.relationships[rel.id] = rel;
    const xml = writeExchange(ws, { typeOf: archimateTypeOf(ws) });
    expect(xml).toContain("QA Team");
    expect(xml).toContain("qa; synthetic");
    const back = apply(parseExchange(xml));
    const a = Object.values(back.elements).find((e) => e.name === "QA Customer")!;
    expect(a.owner).toBe("QA Team");
    expect(a.tags).toEqual(["qa", "synthetic"]);
    expect(a.lifecycle).toEqual({ phase: "active", dates: { active: "2026-01-01" } });
    expect(a.links).toEqual([{ kind: "doc", label: "Wiki", href: "https://example.com/qa" }]);
    expect(a.properties).toEqual({ criticality: "High" });
    const r = Object.values(back.relationships)[0];
    expect(r.technology).toBe("SSO");
    expect(r.multiplicity).toEqual({ source: "1..*", target: "0..1" });
    expect(Object.keys(r.properties).filter((k) => k.startsWith("vastitecture:"))).toEqual([]);
  });

  it("keeps a Common Domain element with no domain out of the Business domain through a 3.x round trip (#43)", () => {
    const ws = emptyWorkspace("QA", ["archimate"]);
    const plain = makeElement("archimate:Role", "QA Buyer");
    const business = makeElement("archimate:Role", "Clerk", { properties: { domain: "Business" } });
    Object.assign(ws.elements, { [plain.id]: plain, [business.id]: business });
    const xml = writeExchange(ws, { typeOf: archimateTypeOf(ws) });
    expect(count(/xsi:type="BusinessRole"/g, xml)).toBe(2);
    const back = apply(parseExchange(xml));
    const byName = (n: string) => Object.values(back.elements).find((e) => e.name === n)!;
    expect(byName("QA Buyer").type).toBe("archimate:Role");
    expect(byName("QA Buyer").properties.domain).toBeUndefined();
    expect(byName("QA Buyer").properties).toEqual({});
    expect(byName("Clerk").properties.domain).toBe("Business");
    // Files from other tools carry no marker and still land in the domain their 3.x type names.
    const foreign = apply(parseExchange(xml.replace(/<property propertyDefinitionRef="[^"]+">\s*<value xml:lang="en">none<\/value>\s*<\/property>/g, "")));
    expect(Object.values(foreign.elements).find((e) => e.name === "QA Buyer")!.properties.domain).toBe("Business");
  });
});
