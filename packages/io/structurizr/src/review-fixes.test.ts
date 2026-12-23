/** Regression tests for the Structurizr findings of the December 2026 repository review. */
import { describe, expect, it } from "vitest";
import { DEFAULT_MAPPINGS, emptyWorkspace, makeElement, makeRelationship, makeView, type Element, type Workspace } from "@vastitecture/core";
import { parseDsl, writeDsl } from "./dsl";
import { parseWorkspaceJson } from "./json";

const typeOf = (e: Element) => (e.type.startsWith("c4:") ? e.type : undefined);

/** One system with two containers, deployed on nodes. `nodes` gives each root node's name, environment and the views showing it. */
const deployed = (nodes: { name: string; env?: string; views: string[] }[], viewEnv: Record<string, string | undefined>): Workspace => {
  const ws: Workspace = { ...emptyWorkspace("T"), mappings: DEFAULT_MAPPINGS };
  const sys = makeElement("c4:SoftwareSystem", "Shop", { id: "shop" });
  const web = makeElement("c4:Container", "Web", { id: "web", parent: "shop" });
  for (const e of [sys, web]) ws.elements[e.id] = e;
  for (const n of nodes) ws.elements[n.name + n.env] = makeElement("c4:DeploymentNode", n.name, { id: n.name + n.env, properties: n.env ? { environment: n.env } : {} });
  for (const [name, env] of Object.entries(viewEnv)) {
    const v = makeView("c4", name, { id: name, viewpoint: "c4:deployment", properties: env ? { environment: env } : {} });
    for (const n of nodes.filter((n) => n.views.includes(name))) {
      v.nodes.push({ element: n.name + n.env, x: 0, y: 0, w: 9, h: 9 }, { element: "web", x: 0, y: 0, w: 9, h: 9, parent: n.name + n.env });
    }
    ws.views[name] = v;
  }
  return ws;
};
const instancesIn = (dsl: string) => dsl.split("\n").filter((l) => l.includes("containerInstance")).length;

describe("Structurizr JSON", () => {
  const doc = (linked: Record<string, unknown>) => ({
    name: "T",
    model: {
      softwareSystems: [{ id: "1", name: "S", containers: [{ id: "2", name: "Web", relationships: [{ id: "10", sourceId: "2", destinationId: "3", description: "reads" }] }, { id: "3", name: "DB" }] }],
      deploymentNodes: [{ id: "4", name: "Host", environment: "Live", containerInstances: [{ id: "5", containerId: "2", relationships: [{ id: "11", sourceId: "5", destinationId: "6", linkedRelationshipId: "10", ...linked }] }, { id: "6", containerId: "3" }] }],
    },
    views: { deploymentViews: [{ key: "d", environment: "Live", elements: [{ id: "4" }, { id: "5" }, { id: "6" }], relationships: [{ id: "11" }] }] },
  });
  it("shows the relationships between instances in a deployment view", () => {
    const p = parseWorkspaceJson(JSON.stringify(doc({})));
    expect(p.relationships).toHaveLength(1);
    expect(p.views![0].edges.map((e) => e.relationship)).toEqual([p.relationships![0].id]);
  });
  it("survives a relationship that is linked to itself", () => {
    expect(parseWorkspaceJson(JSON.stringify(doc({ linkedRelationshipId: "11" }))).views![0].edges).toEqual([]);
  });
});

describe("Structurizr DSL export of deployments", () => {
  it("keeps the instances when the node and the view name different environments", () => {
    for (const ws of [
      deployed([{ name: "Host", env: "Live", views: ["Zed"] }], { Zed: undefined }),
      deployed([{ name: "Host", views: ["Zed"] }], { Zed: "Production" }),
      deployed([{ name: "Host", env: "Live", views: ["Zed"] }], { Zed: "Production" }),
    ]) {
      const dsl = writeDsl(ws, { typeOf });
      expect(instancesIn(dsl), dsl).toBe(1);
      expect(dsl).not.toMatch(/deploymentEnvironment "[^"]*" \{\s*\}/);
      const back = parseDsl(dsl);
      expect(back.views![0].nodes.map((n) => back.elements!.find((e) => e.id === n.element)!.name).sort(), dsl).toEqual(["Host", "Web"]);
    }
    expect(writeDsl(deployed([{ name: "Host", env: "Live", views: ["Zed"] }], { Zed: undefined }), { typeOf })).toContain('deploymentEnvironment "Live"');
  });
  it("writes an instance shown in two views once", () => {
    expect(instancesIn(writeDsl(deployed([{ name: "Host", env: "Live", views: ["A", "B"] }], { A: "Live", B: "Live" }), { typeOf }))).toBe(1);
  });
  it("gives nodes with the same name in two environments, or a system's name, their own identifiers", () => {
    const ws = deployed([{ name: "Shop", env: "Live", views: ["A"] }, { name: "Shop", env: "Test", views: ["B"] }], { A: "Live", B: "Test" });
    ws.relationships.r = makeRelationship("c4:Uses", "ShopLive", "ShopTest", { id: "r", label: "copies" });
    const dsl = writeDsl(ws, { typeOf });
    const idents = [...dsl.matchAll(/^\s+(\w+) = (?:softwareSystem|deploymentNode)/gm)].map((m) => m[1]);
    expect(new Set(idents).size, dsl).toBe(3);
    const back = parseDsl(dsl);
    const rel = back.relationships!.find((r) => r.label === "copies")!;
    expect(rel.source).not.toBe(rel.target);
  });
});

it("keeps a ${name} that is not a constant", () => {
  const p = parseDsl('workspace {\n !const ORG "Acme"\n model {\n a = softwareSystem "${ORG} ${UNKNOWN}"\n }\n}');
  expect(p.elements![0].name).toBe("Acme ${UNKNOWN}");
});
