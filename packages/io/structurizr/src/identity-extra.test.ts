// Regression tests from the fourth review of PR 82: identity must not leak across parents or views.
import { expect, it } from "vitest";
import {
  ModelStore, alignRoundTrip, emptyWorkspace, makeElement, makeRelationship, makeView,
  roundTripAnchor, syncViewFromPatch, type Element, type View,
} from "@vastitecture/core";
import { c4TypeOf, parseDsl, writeDsl } from "./index";

function edit(store: ModelStore, view: View, change: (text: string) => string) {
  const ws = store.state;
  const text = writeDsl(ws, { view: view.id, typeOf: c4TypeOf(ws) });
  const next = change(text);
  expect(next).not.toBe(text);
  const anchor = roundTripAnchor(ws, view.id, parseDsl(text));
  const { patch, hints, representable } = alignRoundTrip(ws, view.id, anchor, parseDsl(next));
  const cmds = syncViewFromPatch(ws, view.id, patch, undefined, { hints, representable });
  store.dispatch(cmds);
  return store.state;
}
const nodes = (els: Element[]) => els.map((e, i) => ({
  element: e.id, x: i * 220, y: 0, w: 200, h: 120, ...(e.parent ? { parent: e.parent } : {}),
}));

it("adding Alpha's API leaves the API in Beta alone", () => {
  const store = new ModelStore(emptyWorkspace("Demo", ["c4"]));
  const alpha = makeElement("c4:SoftwareSystem", "Alpha");
  const beta = makeElement("c4:SoftwareSystem", "Beta");
  const betaApi = makeElement("c4:Container", "API", { parent: beta.id, description: "Beta endpoint" });
  const web = makeElement("c4:Container", "Web", { parent: alpha.id });
  const a = makeView("c4", "Alpha containers", { viewpoint: "c4:container", subject: alpha.id, nodes: nodes([alpha, web]) });
  const b = makeView("c4", "Beta containers", { viewpoint: "c4:container", subject: beta.id, nodes: nodes([beta, betaApi]) });
  store.dispatch({ type: "applyPatch", patch: { elements: [alpha, beta, betaApi, web], views: [a, b] } });
  const ws = edit(store, a, (text) => text.replace('web = container "Web"', 'web = container "Web"\n            api = container "API" "Alpha endpoint"').replace("include alpha.web", "include alpha.web alpha.api"));
  expect(ws.elements[betaApi.id]).toEqual(betaApi);
  expect(Object.values(ws.elements).filter((e) => e.name === "API")).toHaveLength(2);
});

it.each(["whitespace", "rename"])("keeps identically labelled relationships separate on a %s edit", (kind) => {
  const store = new ModelStore(emptyWorkspace("Demo", ["c4"]));
  const customer = makeElement("c4:Person", "Customer");
  const shop = makeElement("c4:SoftwareSystem", "Shop");
  const elements = [customer, shop];
  const relationships = ["HTTPS", "SFTP"].map((technology) => makeRelationship("c4:Uses", customer.id, shop.id, { label: "Orders", technology }));
  const views = relationships.map((r) => makeView("c4", r.technology!, { viewpoint: "c4:landscape", nodes: nodes(elements), edges: [{ relationship: r.id }] }));
  store.dispatch({ type: "applyPatch", patch: { elements, relationships, views } });
  const ws = edit(store, views[1], (text) => (kind === "whitespace" ? text + "\n" : text.replace('"Orders" "SFTP"', '"Purchases" "SFTP"')));
  expect(ws.relationships[relationships[0].id]).toEqual(relationships[0]);
  expect(ws.relationships[relationships[1].id].label).toBe(kind === "whitespace" ? "Orders" : "Purchases");
  expect(ws.views[views[1].id].edges).toEqual(views[1].edges);
});

it.each(["whitespace", "rename"])("keeps fully identical relationships on different views separate on a %s edit", (kind) => {
  const store = new ModelStore(emptyWorkspace("Demo", ["c4"]));
  const customer = makeElement("c4:Person", "Customer");
  const shop = makeElement("c4:SoftwareSystem", "Shop");
  const elements = [customer, shop];
  const relationships = [1, 2].map(() => makeRelationship("c4:Uses", customer.id, shop.id, { label: "Orders" }));
  const views = relationships.map((r, i) => makeView("c4", `View ${i}`, { viewpoint: "c4:landscape", nodes: nodes(elements), edges: [{ relationship: r.id }] }));
  store.dispatch({ type: "applyPatch", patch: { elements, relationships, views } });
  const ws = edit(store, views[1], (text) => (kind === "whitespace" ? text + "\n" : text.replace('"Orders"', '"Purchases"')));
  expect(ws.relationships[relationships[0].id]).toEqual(relationships[0]);
  expect(ws.relationships[relationships[1].id].label).toBe(kind === "whitespace" ? "Orders" : "Purchases");
  expect(ws.views[views[1].id].edges).toEqual(views[1].edges);
  expect(ws.views[views[0].id].edges).toEqual(views[0].edges);
});

// Fifth review of PR 82.
const pair = () => {
  const store = new ModelStore(emptyWorkspace("Demo", ["c4"]));
  const customer = makeElement("c4:Person", "Customer");
  const shop = makeElement("c4:SoftwareSystem", "Shop");
  return { store, customer, shop, elements: [customer, shop] };
};

it("renaming the first of two parallel relationships keeps each one's technology and identity", () => {
  const { store, customer, shop, elements } = pair();
  const r1 = makeRelationship("c4:Uses", customer.id, shop.id, { label: "Orders", technology: "HTTPS", properties: { owner: "web" } });
  const r2 = makeRelationship("c4:Uses", customer.id, shop.id, { label: "Orders", technology: "SFTP", properties: { owner: "batch" } });
  const view = makeView("c4", "Both", { viewpoint: "c4:landscape", nodes: nodes(elements), edges: [{ relationship: r1.id }, { relationship: r2.id }] });
  store.dispatch({ type: "applyPatch", patch: { elements, relationships: [r1, r2], views: [view] } });
  const ws = edit(store, view, (text) => text.replace('"Orders" "HTTPS"', '"Purchases" "HTTPS"'));
  expect(ws.relationships[r1.id]).toMatchObject({ label: "Purchases", technology: "HTTPS", properties: { owner: "web" } });
  expect(ws.relationships[r2.id]).toEqual(r2);
});

it("a relationship added on one view does not take over another view's relationship", () => {
  const { store, customer, shop, elements } = pair();
  const sftp = makeRelationship("c4:Uses", customer.id, shop.id, { label: "Orders", technology: "SFTP", properties: { contract: "C-7" } });
  const other = makeView("c4", "Batch", { viewpoint: "c4:landscape", nodes: nodes(elements), edges: [{ relationship: sftp.id }] });
  const view = makeView("c4", "Online", { viewpoint: "c4:landscape", nodes: nodes(elements) });
  store.dispatch({ type: "applyPatch", patch: { elements, relationships: [sftp], views: [other, view] } });
  const ws = edit(store, view, (text) => text.replace(/^(\s*)(shop = softwareSystem "Shop".*)$/m, '$1$2\n$1customer -> shop "Payments" "TCP"'));
  expect(ws.relationships[sftp.id]).toEqual(sftp);
  const added = Object.values(ws.relationships).filter((r) => r.id !== sftp.id);
  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({ label: "Payments", technology: "TCP" });
});

it("a whitespace edit of a dynamic view keeps an element that no step uses", () => {
  const { store, customer, shop, elements } = pair();
  const loner = makeElement("c4:SoftwareSystem", "Loner");
  const uses = makeRelationship("c4:Uses", customer.id, shop.id, { label: "Orders" });
  const view = makeView("c4", "Ordering", { viewpoint: "c4:dynamic", nodes: nodes([...elements, loner]), edges: [{ relationship: uses.id, order: 1 }] });
  store.dispatch({ type: "applyPatch", patch: { elements: [...elements, loner], relationships: [uses], views: [view] } });
  const ws = edit(store, view, (text) => text + "\n");
  expect(ws.views[view.id].nodes.map((n) => n.element)).toContain(loner.id);
  expect(Object.keys(ws.elements)).toHaveLength(3);
});

it("declaring a relationship identical to one on another view reuses it with its properties", () => {
  const { store, customer, shop, elements } = pair();
  const sftp = makeRelationship("c4:Uses", customer.id, shop.id, { label: "Orders", technology: "SFTP", properties: { note: "SFTP" } });
  const a = makeView("c4", "A", { viewpoint: "c4:landscape", nodes: nodes(elements), edges: [{ relationship: sftp.id }] });
  const b = makeView("c4", "B", { viewpoint: "c4:landscape", nodes: nodes(elements) });
  store.dispatch({ type: "applyPatch", patch: { elements, relationships: [sftp], views: [a, b] } });
  const ws = edit(store, b, (text) => text.replace(/^(\s*)(shop = softwareSystem "Shop".*)$/m, '$1$2\n$1customer -> shop "Orders" "SFTP"'));
  expect(ws.relationships[sftp.id]).toEqual(sftp);
  expect(Object.keys(ws.relationships)).toHaveLength(1);
  expect(ws.views[b.id].edges.map((e) => e.relationship)).toEqual([sftp.id]);
});
