/** Regression tests for the connector findings of the December 2026 repository review. */
import { describe, expect, it } from "vitest";
import { emptyWorkspace, makeElement, type Element, type Relationship, type Workspace } from "@vastitecture/core";
import { applyServiceNowWriteBack, fetchServiceNow, parseCostFiles, planServiceNowWriteBack, serviceNowToPatch } from "./index";
import { ardoqToPatch, leanixToPatch } from "./enterprise";
import { observeTraces } from "./traces";

const json = (name: string, data: unknown) => ({ name, text: JSON.stringify(data) });

describe("exports that are a bare JSON list", () => {
  it("Zipkin: spans of one file are read together, so calls between services are found", () => {
    const span = (id: string, service: string, kind: string, parentId?: string) => ({ traceId: "t1", id, parentId, kind, localEndpoint: { serviceName: service } });
    const spans = [span("1", "web", "CLIENT"), span("2", "api", "SERVER", "1")];
    for (const data of [spans, [spans]]) {
      const obs = observeTraces([json("z.json", data)]);
      expect([...obs.edges.values()].map((e) => `${e.from} → ${e.to}`)).toEqual(["web → service:api"]);
    }
    const report: string[] = [];
    observeTraces([json("x.json", [{ hello: 1 }])], report);
    expect(report).toEqual(["x.json: no spans or dependency data found, skipped"]);
  });
  it("LeanIX and Ardoq: every item is imported", () => {
    const sheets = [{ id: "1", type: "Application", name: "CRM" }, { id: "2", type: "Application", name: "ERP" }];
    for (const data of [sheets, sheets.map((node) => ({ node }))]) expect(leanixToPatch([json("l.json", data)]).elements!.map((e) => e.name)).toEqual(["CRM", "ERP"]);
    const comps = [{ _id: "1", name: "CRM", type: "Application" }, { _id: "2", name: "ERP", type: "Application" }, { _id: "r", source: "1", target: "2", type: "depends on" }];
    const p = ardoqToPatch([json("a.json", comps)]);
    expect(p.elements!.map((e) => e.name)).toEqual(["CRM", "ERP"]);
    expect(p.relationships).toHaveLength(1);
    expect(ardoqToPatch([json("a.json", { values: comps })]).elements).toHaveLength(2);
  });
});

describe("cost files", () => {
  it("read tags written as a JSON list", () => {
    const tags = JSON.stringify([{ key: "system", value: "Shop" }, { Key: "user:env", Value: "prod" }]).replace(/"/g, '""');
    expect(parseCostFiles([{ name: "c.csv", text: `ResourceId,Cost,Tags\nr1,5,"${tags}"\n` }])[0].tags).toEqual({ system: "Shop", env: "prod" });
  });
});

describe("ServiceNow", () => {
  const A = "a".repeat(32), B = "b".repeat(32);
  const auth = { instance: "acme", token: "t" };
  const ws = (els: Element[], rels: Relationship[] = []): Workspace => ({ ...emptyWorkspace(), elements: Object.fromEntries(els.map((e) => [e.id, e])), relationships: Object.fromEntries(rels.map((r) => [r.id, r])) });
  const ci = (id: string, extra: Partial<Element> = {}) => makeElement("c4:Container", "app", { properties: { externalId: `servicenow:${id}` }, ...extra });
  const instance = (rows: Record<string, unknown>[]) => {
    const urls: string[] = [], headers: Record<string, string>[] = [];
    return { urls, headers, fetch: async (url: string, init?: { headers?: Record<string, string> }) => (urls.push(url), headers.push(init?.headers ?? {}), { status: 200, text: JSON.stringify({ result: url.includes("/cmdb_ci?") ? rows : [] }) }) };
  };

  it("a description that came from the long field is not a change to write back", async () => {
    const f = instance([{ sys_id: A, name: "app", short_description: "", description: "Long text" }]);
    expect((await planServiceNowWriteBack(f.fetch, auth, ws([ci(A, { description: "Long text" })]))).items).toEqual([]);
    expect((await planServiceNowWriteBack(f.fetch, auth, ws([ci(A, { description: "New" })]))).items.map((i) => i.after)).toEqual(["New"]);
  });
  it("signs in with names and passwords outside Latin-1", async () => {
    const expected = `Basic ${Buffer.from("zoë:пароль", "utf8").toString("base64")}`;
    const login = { instance: "acme", username: "zoë", password: "пароль" };
    const a = instance([]), b = instance([]);
    await planServiceNowWriteBack(a.fetch, login, ws([ci(A)]));
    await fetchServiceNow(b.fetch, { ...login, tables: ["cmdb_ci_appl"] });
    expect([a.headers[0].Authorization, b.headers[0].Authorization]).toEqual([expected, expected]);
  });
  it("sends credentials only to a plain host name", async () => {
    for (const bad of ["acme.service-now.com@evil.test", "evil.test?x=.service-now.com", "evil.test#", "a b.com", "acme.service-now.com\\@evil.test"]) {
      const f = instance([]);
      await expect(fetchServiceNow(f.fetch, { ...auth, instance: bad }), bad).rejects.toThrow(/instance/);
      await expect(planServiceNowWriteBack(f.fetch, { ...auth, instance: bad }, ws([ci(A)])), bad).rejects.toThrow(/instance/);
      expect(f.urls).toEqual([]);
    }
    const ok = instance([]);
    await fetchServiceNow(ok.fetch, { ...auth, instance: "https://cmdb.example.org/nav_to.do", tables: ["cmdb_ci_appl"] });
    expect(ok.urls[0]).toMatch(/^https:\/\/cmdb\.example\.org\/api\/now\//);
  });
  it("an id from the workspace cannot change the query", async () => {
    const f = instance([]);
    await planServiceNowWriteBack(f.fetch, auth, ws([ci(A), ci(`${B}^ORnameLIKE`), ci("x,y")]));
    expect(new URL(f.urls[0]).searchParams.get("sysparm_query")).toBe(`sys_idIN${A}`);
  });
  it("writes only names, short descriptions and relationships", async () => {
    const sent: string[] = [];
    const fetch = async (url: string, init?: { method?: string }) => (sent.push(`${init?.method} ${new URL(url).pathname}`), { status: 200, text: "{}" });
    const item = (label: string, method: "PATCH" | "POST", path: string, body: Record<string, unknown>) => ({ id: label, kind: "update" as const, label, after: "", request: { method, path: `/api/now/table/${path}`, body } });
    const good = [item("name", "PATCH", `cmdb_ci/${A}`, { name: "x" }), item("desc", "PATCH", `cmdb_ci/${A}`, { short_description: "x" }), item("rel", "POST", "cmdb_rel_ci", { parent: A, child: B, type: B })];
    const bad = [
      item("other field", "PATCH", `cmdb_ci/${A}`, { name: "x", install_status: "7" }), item("no fields", "PATCH", `cmdb_ci/${A}`, {}), item("whole table", "PATCH", "cmdb_ci", { name: "x" }),
      item("new ci", "POST", "cmdb_ci", { name: "x" }), item("edit rel", "PATCH", `cmdb_rel_ci/${A}`, { parent: B }), item("rel field", "POST", "cmdb_rel_ci", { parent: A, child: B, type: B, x: 1 }), item("half rel", "POST", "cmdb_rel_ci", { parent: A }),
    ];
    const out = await applyServiceNowWriteBack(fetch, auth, [...good, ...bad]);
    expect(out.map((l) => l[0]).join("")).toBe("✓✓✓✗✗✗✗✗✗✗");
    expect(sent).toHaveLength(3);
  });
  it("nests by the child's parent, and never in a circle", () => {
    const c = (sys_id: string, cls: string) => ({ sys_id, name: sys_id, sys_class_name: cls });
    const rel = (parent: string, child: string, type: string) => ({ parent, child, type });
    const patch = serviceNowToPatch({
      cis: [c("dc", "cmdb_ci_server"), c("rack", "cmdb_ci_server"), c("blade", "cmdb_ci_server"), c("other", "cmdb_ci_server")],
      rels: [rel("dc", "rack", "Contains::Contained by"), rel("rack", "blade", "Contains::Contained by"), rel("other", "blade", "Contains::Contained by"), rel("dc", "blade", "Runs on::Runs"), rel("blade", "dc", "Contains::Contained by")],
    });
    const by = new Map(patch.elements!.map((e) => [e.id, e]));
    const parent = (n: string) => by.get(patch.elements!.find((e) => e.name === n)!.parent ?? "")?.name;
    expect([parent("rack"), parent("blade"), parent("dc")]).toEqual(["dc", "rack", undefined]);
  });
});
