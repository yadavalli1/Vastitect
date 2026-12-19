import { makeElement, makeRelationship, makeView, type Annotation, type Element, type Id, type ModelPatch, type Relationship, type View, type Workspace } from "@vastitecture/plugin-sdk";
import { pack, toArchimate3Type } from "@vastitecture/notation-archimate";
import { Migration, esc, parseXml, text, type X } from "./common";

/** Element and relationship type names of the 2.x exchange format (schema 1.x) that were renamed in 3.x. */
const LEGACY_TYPES: Record<string, string> = {
  InfrastructureService: "TechnologyService",
  InfrastructureInterface: "TechnologyInterface",
  InfrastructureFunction: "TechnologyFunction",
  Network: "CommunicationNetwork",
  UsedByRelationship: "ServingRelationship",
  UsedBy: "ServingRelationship",
  RealisationRelationship: "RealizationRelationship",
  SpecialisationRelationship: "SpecializationRelationship",
};

/**
 * Model fields the exchange format has no place for, written as properties under these names so
 * they survive a round trip through Vastitecture (other tools show them as ordinary properties).
 */
const FIELD_PROPS = {
  owner: "vastitecture:owner",
  tags: "vastitecture:tags",
  lifecycle: "vastitecture:lifecycle",
  lifecycleDates: "vastitecture:lifecycleDates",
  links: "vastitecture:links",
  technology: "vastitecture:technology",
  sourceMultiplicity: "vastitecture:sourceMultiplicity",
  targetMultiplicity: "vastitecture:targetMultiplicity",
  /** "none" for a Common Domain element (Role, Process…) used in no particular domain. */
  domain: "vastitecture:domain",
} as const;
const splitTags = (s: string) => s.split(/[;,]/).map((x) => x.trim()).filter(Boolean);
const json = <T>(s: string | undefined): T | undefined => {
  try {
    return s ? (JSON.parse(s) as T) : undefined;
  } catch {
    return undefined;
  }
};

/** Move the round-trip properties of an imported element back into the fields they came from. */
function restoreElementFields(el: Element) {
  const p = el.properties as Record<string, unknown>;
  const take = (k: string) => {
    const v = p[k];
    delete p[k];
    return typeof v === "string" && v !== "" ? v : undefined;
  };
  const owner = take(FIELD_PROPS.owner);
  if (owner) el.owner = owner;
  const tags = take(FIELD_PROPS.tags);
  if (tags) el.tags = splitTags(tags);
  const phase = take(FIELD_PROPS.lifecycle);
  const dates = json<Record<string, string>>(take(FIELD_PROPS.lifecycleDates));
  if (phase || dates) el.lifecycle = { ...(phase ? { phase: phase as NonNullable<Element["lifecycle"]>["phase"] } : {}), ...(dates && typeof dates === "object" ? { dates } : {}) };
  const links = json<Element["links"]>(take(FIELD_PROPS.links));
  if (Array.isArray(links)) el.links = links.filter((l) => l && typeof l.href === "string");
}

/**
 * ArchiMate 3.x has no Common Domain, so a Role used in no particular domain is written as a
 * BusinessRole, which reads back as a Role in the Business domain (and is drawn yellow, not grey).
 * The marker written on export takes that domain back off (#43).
 */
function restoreCommonDomain(el: Element, marker: unknown) {
  if (marker === "none") delete (el.properties as Record<string, unknown>).domain;
}

function restoreRelationshipFields(rel: Relationship) {
  const p = rel.properties as Record<string, unknown>;
  const take = (k: string) => {
    const v = p[k];
    delete p[k];
    return typeof v === "string" && v !== "" ? v : undefined;
  };
  const technology = take(FIELD_PROPS.technology);
  if (technology) rel.technology = technology;
  const source = take(FIELD_PROPS.sourceMultiplicity), target = take(FIELD_PROPS.targetMultiplicity);
  if (source || target) rel.multiplicity = { ...(source ? { source } : {}), ...(target ? { target } : {}) };
}

const vpKey = (s: string) => s.toLowerCase().replace(/co-?operation/g, "cooperation").replace(/[^a-z]/g, "");
/** ArchiMate viewpoint name (as written in the exchange format) -> ArchiMate 4 viewpoint id. */
const VIEWPOINT_BY_NAME = new Map(pack.viewpoints.map((v) => [vpKey(v.name), v.id] as const));
/** Viewpoint names that the 3.1 exchange schema's ViewpointsEnum accepts. */
const EXCHANGE_VIEWPOINTS = new Set([
  "Application Cooperation", "Application Usage", "Business Process Cooperation", "Capability Map", "Goal Realization", "Implementation and Deployment",
  "Implementation and Migration", "Information Structure", "Layered", "Migration", "Motivation", "Organization", "Outcome Realization", "Physical", "Product",
  "Project", "Requirements Realization", "Resource Map", "Service Realization", "Stakeholder", "Strategy", "Technology", "Technology Usage", "Value Stream",
]);

const hex = (c: X | undefined): string | undefined => {
  if (!c || c["@r"] === undefined || c["@g"] === undefined || c["@b"] === undefined) return undefined;
  return "#" + [c["@r"], c["@g"], c["@b"]].map((v) => Math.max(0, Math.min(255, Number(v) || 0)).toString(16).padStart(2, "0")).join("");
};
const rgb = (h: unknown): string | undefined => {
  const m = typeof h === "string" ? /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h) : null;
  return m ? `r="${parseInt(m[1], 16)}" g="${parseInt(m[2], 16)}" b="${parseInt(m[3], 16)}"` : undefined;
};

/** Import an ArchiMate Model Exchange File Format document (3.x, or the older 2.x schema), migrating it to ArchiMate 4. */
export function parseExchange(xml: string): ModelPatch {
  const doc = parseXml(xml, ["element", "relationship", "view", "node", "connection", "property", "propertyDefinition", "propertydef", "bendpoint", "item"]);
  const model: X = doc.model;
  if (!model) throw new Error("Not an ArchiMate exchange file: no <model> root element");
  const mig = new Migration();
  const extra: string[] = [];
  // The 2.x exchange format (ArchiMate 2.1) names things with <label>, lower-case reference attributes and older type names.
  const legacy = !model.views?.diagrams && (model.propertydefs !== undefined || /\/xsd\/archimate\/?$/.test(String(model["@xmlns"] ?? "")) || (model.elements?.element ?? []).some((e: X) => e.label !== undefined && e.name === undefined));
  if (legacy) extra.push("Older exchange format (ArchiMate 2.x) was converted: labels became names and renamed concepts (Used By, Realisation, Infrastructure…) were mapped to their 3.x equivalents");
  const nameOf = (x: X) => text(x.name) ?? text(x.label);
  const legacyType = (t: string | undefined) => (t && LEGACY_TYPES[t]) ?? t ?? "";
  const propNames = new Map<string, string>();
  for (const d of model.propertyDefinitions?.propertyDefinition ?? []) propNames.set(d["@identifier"], text(d.name) ?? d["@identifier"]);
  for (const d of model.propertydefs?.propertydef ?? []) propNames.set(d["@identifier"], d["@name"] ?? text(d.name) ?? d["@identifier"]);
  const props = (x: X): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const p of x.properties?.property ?? []) {
      const ref = p["@propertyDefinitionRef"] ?? p["@identifierref"];
      out[propNames.get(ref) ?? ref] = text(p.value) ?? "";
    }
    return out;
  };

  const elements: Element[] = [];
  const ids = new Set<Id>();
  for (const e of model.elements?.element ?? []) {
    const el = makeElement("", nameOf(e) ?? "", { id: e["@identifier"], properties: props(e) });
    const doc = text(e.documentation);
    if (doc) el.description = doc;
    const domainMarker = el.properties[FIELD_PROPS.domain];
    delete el.properties[FIELD_PROPS.domain];
    restoreElementFields(el);
    mig.element(el, legacyType(e["@xsi:type"]));
    restoreCommonDomain(el, domainMarker);
    elements.push(el);
    ids.add(el.id);
  }

  const relationships: Relationship[] = [];
  const relIds = new Set<Id>();
  let skippedRels = 0;
  for (const r of model.relationships?.relationship ?? []) {
    const type = mig.relationshipType(legacyType(r["@xsi:type"]));
    if (!type || !ids.has(r["@source"]) || !ids.has(r["@target"])) {
      skippedRels++;
      continue;
    }
    const rel = makeRelationship(type, r["@source"], r["@target"], { id: r["@identifier"], properties: props(r) });
    restoreRelationshipFields(rel);
    const name = nameOf(r);
    if (name) rel.label = name;
    if (r["@accessType"]) rel.properties.accessType = r["@accessType"];
    if (r["@modifier"]) rel.properties.modifier = r["@modifier"];
    if (r["@isDirected"]) rel.properties.isDirected = r["@isDirected"];
    const doc = text(r.documentation);
    if (doc) rel.properties.documentation = doc;
    relationships.push(rel);
    relIds.add(rel.id);
  }
  if (skippedRels) extra.push(`${skippedRels} relationship(s) skipped: they connect to another relationship or to a missing element`);

  const views: View[] = [];
  let duplicates = 0;
  for (const v of model.views?.diagrams?.view ?? model.views?.view ?? []) {
    const view = makeView("archimate", nameOf(v) ?? "View", { id: v["@identifier"], properties: props(v) });
    const doc = text(v.documentation);
    if (doc) view.description = doc;
    if (v["@viewpoint"]) {
      view.properties.viewpointName = v["@viewpoint"];
      const vp = VIEWPOINT_BY_NAME.get(vpKey(v["@viewpoint"]));
      if (vp) view.viewpoint = vp;
    }
    const nodeElement = new Map<string, Id>();
    const walk = (nodes: X[], parent: { el?: Id; x: number; y: number }) => {
      for (const n of nodes) {
        const x = Number(n["@x"] ?? 0), y = Number(n["@y"] ?? 0), w = Number(n["@w"] ?? 120), h = Number(n["@h"] ?? 55);
        const ref = n["@elementRef"] ?? n["@elementref"];
        const kind = n["@xsi:type"] ?? (ref ? "Element" : n["@type"] === "group" ? "Container" : "Label");
        const fill = hex(n.style?.fillColor);
        if (kind === "Element" && ids.has(ref)) {
          const el = ref as Id;
          nodeElement.set(n["@identifier"], el);
          if (view.nodes.some((k) => k.element === el)) duplicates++;
          else view.nodes.push({ element: el, x: x - parent.x, y: y - parent.y, w, h, ...(parent.el ? { parent: parent.el } : {}), ...(fill ? { style: { fill } } : {}) });
          walk(n.node ?? [], { el, x, y });
        } else {
          const ann: Annotation = { id: n["@identifier"], kind: kind === "Container" ? "group" : "note", x, y, w, h };
          const label = text(n.label);
          if (label) ann.text = label;
          if (fill) ann.style = { fill };
          view.annotations.push(ann);
          // annotations cannot be parents, so their children keep absolute positions
          walk(n.node ?? [], { el: undefined, x: 0, y: 0 });
        }
      }
    };
    walk(v.node ?? [], { x: 0, y: 0 });
    for (const c of v.connection ?? []) {
      const rel = c["@relationshipRef"] ?? c["@relationshipref"];
      if (!rel || !relIds.has(rel) || view.edges.some((e) => e.relationship === rel)) continue;
      const waypoints = (c.bendpoint ?? []).map((b: X) => ({ x: Number(b["@x"]), y: Number(b["@y"]) }));
      view.edges.push({ relationship: rel, ...(waypoints.length ? { waypoints } : {}) });
    }
    views.push(view);
  }
  if (duplicates) extra.push(`${duplicates} repeated placement(s) of an element within one view were merged: a view shows each element once`);
  if (model.organizations) extra.push("Folder organisation is not imported; views are grouped by notation and viewpoint instead");
  const patch: ModelPatch = { elements, relationships, views };
  patch.report = mig.report(patch, `Model "${text(model.name) ?? ""}" (exchange format)`, extra);
  return patch;
}

export interface ExchangeOptions {
  /** How an element is presented in ArchiMate (own type, facet or mapping table). */
  typeOf(el: Element): string | undefined;
  /** How a relationship is presented in ArchiMate. Default: only archimate: relationships are exported. */
  relationshipTypeOf?(rel: Relationship): string | undefined;
}

/** Export as ArchiMate Model Exchange File Format 3.x, the version every ArchiMate tool reads. */
export function writeExchange(ws: Workspace, opts: ExchangeOptions): string {
  const type = new Map<Id, string>();
  for (const e of Object.values(ws.elements)) {
    const t = opts.typeOf(e);
    if (t) type.set(e.id, t);
  }
  const xid = (id: string) => (/^[A-Za-z_]/.test(id) ? id : "id-" + id);
  const HIDDEN = new Set(["archimate3Type", "domain", "junctionType", "accessType", "modifier", "isDirected", "documentation"]);
  const defs = new Map<string, string>();
  const propId = (name: string) => defs.get(name) ?? (defs.set(name, `propid-${defs.size + 1}`), defs.get(name)!);
  const out: string[] = [];
  const props = (p: Record<string, unknown>, indent: string) => {
    const entries = Object.entries(p).filter(([k, v]) => !HIDDEN.has(k) && v !== null && typeof v !== "object").sort(([a], [b]) => a.localeCompare(b));
    if (!entries.length) return;
    out.push(`${indent}<properties>`);
    for (const [k, v] of entries) out.push(`${indent}  <property propertyDefinitionRef="${propId(k)}">`, `${indent}    <value xml:lang="en">${esc(v)}</value>`, `${indent}  </property>`);
    out.push(`${indent}</properties>`);
  };
  const body: string[] = [];
  const emit = (fn: () => void) => {
    const start = out.length;
    fn();
    body.push(...out.splice(start));
  };

  const els = Object.values(ws.elements).filter((e) => type.has(e.id)).sort((a, b) => a.id.localeCompare(b.id));
  emit(() => {
    out.push("  <elements>");
    for (const e of els) {
      const type3 = toArchimate3Type(type.get(e.id)!, e.properties);
      // A Common Domain type with no domain is written with a domain's 3.x type: note that it had none.
      const noDomain = typeof e.properties.domain !== "string" && typeof e.properties.archimate3Type !== "string" && type3 !== type.get(e.id)!.replace(/^archimate:/, "") && !/Junction$/.test(type3);
      out.push(`    <element identifier="${esc(xid(e.id))}" xsi:type="${esc(type3)}">`, `      <name xml:lang="en">${esc(e.name)}</name>`);
      if (e.description) out.push(`      <documentation xml:lang="en">${esc(e.description)}</documentation>`);
      props(
        {
          ...e.properties,
          ...(e.owner ? { [FIELD_PROPS.owner]: e.owner } : {}),
          ...(e.tags?.length ? { [FIELD_PROPS.tags]: e.tags.join("; ") } : {}),
          ...(e.lifecycle?.phase ? { [FIELD_PROPS.lifecycle]: e.lifecycle.phase } : {}),
          ...(e.lifecycle?.dates && Object.keys(e.lifecycle.dates).length ? { [FIELD_PROPS.lifecycleDates]: JSON.stringify(e.lifecycle.dates) } : {}),
          ...(e.links?.length ? { [FIELD_PROPS.links]: JSON.stringify(e.links) } : {}),
          ...(noDomain ? { [FIELD_PROPS.domain]: "none" } : {}),
        },
        "      ",
      );
      out.push("    </element>");
    }
    out.push("  </elements>");
  });
  const relType = (r: Relationship) => (opts.relationshipTypeOf ? opts.relationshipTypeOf(r) : r.type.startsWith("archimate:") ? r.type : undefined);
  const rels = Object.values(ws.relationships).filter((r) => relType(r)?.startsWith("archimate:") && type.has(r.source) && type.has(r.target)).sort((a, b) => a.id.localeCompare(b.id));
  const relSet = new Set(rels.map((r) => r.id));
  if (rels.length)
    emit(() => {
      out.push("  <relationships>");
      for (const r of rels) {
        const attrs = [`identifier="${esc(xid(r.id))}"`, `source="${esc(xid(r.source))}"`, `target="${esc(xid(r.target))}"`, `xsi:type="${esc(relType(r)!.slice(10))}"`];
        for (const k of ["accessType", "modifier", "isDirected"]) if (r.properties[k] !== undefined) attrs.push(`${k}="${esc(r.properties[k])}"`);
        const inner = out.length;
        out.push(`    <relationship ${attrs.join(" ")}>`);
        if (r.label) out.push(`      <name xml:lang="en">${esc(r.label)}</name>`);
        if (r.properties.documentation) out.push(`      <documentation xml:lang="en">${esc(r.properties.documentation)}</documentation>`);
        props(
          {
            ...r.properties,
            ...(r.technology ? { [FIELD_PROPS.technology]: r.technology } : {}),
            ...(r.multiplicity?.source ? { [FIELD_PROPS.sourceMultiplicity]: r.multiplicity.source } : {}),
            ...(r.multiplicity?.target ? { [FIELD_PROPS.targetMultiplicity]: r.multiplicity.target } : {}),
          },
          "      ",
        );
        if (out.length === inner + 1) out[inner] = `    <relationship ${attrs.join(" ")} />`;
        else out.push("    </relationship>");
      }
      out.push("  </relationships>");
    });

  const views = Object.values(ws.views).filter((v) => v.notation === "archimate").sort((a, b) => a.id.localeCompare(b.id));
  if (views.length)
    emit(() => {
      out.push("  <views>", "    <diagrams>");
      for (const v of views) {
        const vpName = v.viewpoint ? pack.viewpoints.find((p) => p.id === v.viewpoint)?.name : typeof v.properties.viewpointName === "string" ? v.properties.viewpointName : undefined;
        const vpAttr = vpName && EXCHANGE_VIEWPOINTS.has(vpName) ? ` viewpoint="${esc(vpName)}"` : "";
        out.push(`      <view identifier="${esc(xid(v.id))}" xsi:type="Diagram"${vpAttr}>`, `        <name xml:lang="en">${esc(v.name)}</name>`);
        if (v.description) out.push(`        <documentation xml:lang="en">${esc(v.description)}</documentation>`);
        props(Object.fromEntries(Object.entries(v.properties).filter(([k]) => k !== "viewpointName" && k !== "showImplied")), "        ");
        const nodeId = (el: Id) => `n-${xid(v.id)}-${xid(el)}`.replace(/[^\w.-]/g, "_");
        const kids = new Map<Id | undefined, typeof v.nodes>();
        for (const n of v.nodes) {
          if (!type.has(n.element)) continue;
          const p = n.parent && v.nodes.some((k) => k.element === n.parent) && type.has(n.parent) ? n.parent : undefined;
          kids.set(p, [...(kids.get(p) ?? []), n]);
        }
        const write = (parent: Id | undefined, ox: number, oy: number, indent: string) => {
          for (const n of (kids.get(parent) ?? []).sort((a, b) => a.element.localeCompare(b.element))) {
            const x = Math.round(ox + n.x), y = Math.round(oy + n.y);
            const head = `${indent}<node identifier="${esc(nodeId(n.element))}" elementRef="${esc(xid(n.element))}" xsi:type="Element" x="${x}" y="${y}" w="${Math.round(n.w)}" h="${Math.round(n.h)}"`;
            const fill = rgb(n.style?.fill);
            if (kids.has(n.element) || fill) {
              out.push(head + ">");
              if (fill) out.push(`${indent}  <style>`, `${indent}    <fillColor ${fill} />`, `${indent}  </style>`);
              write(n.element, x, y, indent + "  ");
              out.push(`${indent}</node>`);
            } else out.push(head + " />");
          }
        };
        for (const a of [...v.annotations].sort((x, y) => x.id.localeCompare(y.id))) {
          out.push(`        <node identifier="${esc(xid(a.id))}" xsi:type="${a.kind === "group" ? "Container" : "Label"}" x="${Math.round(a.x)}" y="${Math.round(a.y)}" w="${Math.round(a.w)}" h="${Math.round(a.h)}">`);
          if (a.text) out.push(`          <label xml:lang="en">${esc(a.text)}</label>`);
          const fill = rgb(a.style?.fill);
          if (fill) out.push("          <style>", `            <fillColor ${fill} />`, "          </style>");
          out.push("        </node>");
        }
        write(undefined, 0, 0, "        ");
        const placed = new Set(v.nodes.filter((n) => type.has(n.element)).map((n) => n.element));
        for (const e of [...v.edges].sort((a, b) => a.relationship.localeCompare(b.relationship))) {
          const r = ws.relationships[e.relationship];
          if (!r || !relSet.has(r.id) || !placed.has(r.source) || !placed.has(r.target)) continue;
          const head = `        <connection identifier="${esc(`c-${xid(v.id)}-${xid(r.id)}`.replace(/[^\w.-]/g, "_"))}" relationshipRef="${esc(xid(r.id))}" xsi:type="Relationship" source="${esc(nodeId(r.source))}" target="${esc(nodeId(r.target))}"`;
          if (e.waypoints?.length) {
            out.push(head + ">");
            for (const p of e.waypoints) out.push(`          <bendpoint x="${Math.round(p.x)}" y="${Math.round(p.y)}" />`);
            out.push("        </connection>");
          } else out.push(head + " />");
        }
        out.push("      </view>");
      }
      out.push("    </diagrams>", "  </views>");
    });

  const head = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<model xmlns="http://www.opengroup.org/xsd/archimate/3.0/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.opengroup.org/xsd/archimate/3.0/ http://www.opengroup.org/xsd/archimate/3.1/archimate3_Diagram.xsd" identifier="${esc(xid("model-" + ws.name.replace(/\W+/g, "-")))}">`,
    `  <name xml:lang="en">${esc(ws.name)}</name>`,
  ];
  // Schema order: elements, relationships, organizations, propertyDefinitions, views.
  const viewsAt = body.indexOf("  <views>");
  const before = viewsAt >= 0 ? body.slice(0, viewsAt) : body;
  const after = viewsAt >= 0 ? body.slice(viewsAt) : [];
  const defsXml = defs.size
    ? ["  <propertyDefinitions>", ...[...defs].flatMap(([name, id]) => [`    <propertyDefinition identifier="${id}" type="string">`, `      <name>${esc(name)}</name>`, "    </propertyDefinition>"]), "  </propertyDefinitions>"]
    : [];
  return [...head, ...before, ...defsXml, ...after, "</model>", ""].join("\n");
}
