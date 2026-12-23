/** Regression tests for the Context Mapper findings of the December 2026 repository review. */
import { describe, expect, it } from "vitest";
import { DEFAULT_MAPPINGS, emptyWorkspace, makeElement, makeRelationship, makeView, type Element, type Workspace } from "@vastitecture/core";
import { parseCml, writeCml } from "./cml";

const typeOf = (e: Element) => (e.type.startsWith("ddd:") ? e.type : undefined);

const SAMPLE = `ContextMap Map {
  type = SYSTEM_LANDSCAPE
  contains Orders, Billing
  Orders [ACL]Customer-Supplier[OHS,PL] Billing : Pay { implementationTechnology = "REST" exposedAggregates = Invoice }
  Orders [D,CF]<-[U,OHS] Stock
}
BoundedContext Orders implements Sales { type = FEATURE
  domainVisionStatement = "Takes orders"
  Module m { Aggregate Order { owner = Team  Entity Line { aggregateRoot int n } Service S { void f(); } } } }
Domain Shop { Subdomain Sales supports X { type = CORE_DOMAIN Entity Buyer { String name } } domainVisionStatement = "x" }
UseCase Buy { actor = "me" }
`;

describe("Context Mapper import", () => {
  it("keeps the roles of relationships written downstream first", () => {
    const p = parseCml("ContextMap M {\n A [ACL]Customer-Supplier[OHS,PL] B\n C [CF]Downstream-Upstream[OHS] D\n E [OHS]Upstream-Downstream[ACL] F\n}");
    const name = (id: string) => p.elements!.find((e) => e.id === id)!.name;
    expect(p.relationships!.map((r) => [name(r.source), name(r.target), r.properties.upstreamRoles, r.properties.downstreamRoles])).toEqual([["B", "A", "OHS,PL", "ACL"], ["D", "C", "OHS", "CF"], ["E", "F", "OHS", "ACL"]]);
  });
  it("reads a file cut off at any point without crashing", () => {
    for (let n = 0; n <= SAMPLE.length; n++) expect(() => parseCml(SAMPLE.slice(0, n)), JSON.stringify(SAMPLE.slice(Math.max(0, n - 30), n))).not.toThrow();
    expect(parseCml("BoundedContext A {").report!.join("\n")).toMatch(/never closed/);
    expect(parseCml(SAMPLE).report!.join("\n")).not.toMatch(/never closed/);
  });
});

describe("Context Mapper export", () => {
  it("does not name a subdomain that the file does not define", () => {
    const ws: Workspace = { ...emptyWorkspace("T"), mappings: DEFAULT_MAPPINGS };
    const els = [makeElement("ddd:BoundedContext", "Orders", { id: "c" }), makeElement("ddd:Domain", "Shop", { id: "d" }), makeElement("ddd:Subdomain", "Sales", { id: "s", parent: "d" }), makeElement("ddd:Subdomain", "Loose", { id: "l" })];
    for (const e of els) ws.elements[e.id] = e;
    for (const t of ["s", "l"]) ws.relationships[t] = makeRelationship("ddd:Implements", "c", t, { id: t });
    ws.views.v = makeView("ddd", "Map", { id: "v", viewpoint: "ddd:context-map", nodes: [{ element: "c", x: 0, y: 0, w: 9, h: 9 }] });
    const all = writeCml(ws, { typeOf });
    expect(all).toMatch(/BoundedContext Orders implements Sales \{/);
    expect(all).toMatch(/\/\/ .*Loose/);
    const one = writeCml(ws, { typeOf, view: "v" });
    expect(one).toMatch(/BoundedContext Orders \{/);
    expect(one).toMatch(/\/\/ .*Loose, Sales/);
    expect(parseCml(one).report!.join("\n")).not.toMatch(/unknown subdomain/);
  });
});
