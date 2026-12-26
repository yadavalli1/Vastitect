import { makeElement, makeRelationship, makeView, type Element, type Id, type LayoutDirection, type ModelPatch, type Relationship, type Workspace } from "@vastitecture/plugin-sdk";
import { nodesByParent } from "./nesting";

/** Mermaid node brackets → generic shapes. Longest openers first. */
const SHAPES: [string, string, string][] = [
  ["([", "])", "generic:StartEnd"],
  ["[[", "]]", "generic:Process"],
  ["[(", ")]", "generic:Database"],
  ["((", "))", "generic:RoundedBox"],
  ["{{", "}}", "generic:Decision"],
  ["[/", "/]", "generic:Data"],
  ["[\\", "\\]", "generic:Data"],
  ["(", ")", "generic:RoundedBox"],
  ["[", "]", "generic:Box"],
  ["{", "}", "generic:Decision"],
  [">", "]", "generic:Box"],
];
const SIZE: Record<string, [number, number]> = { "generic:Decision": [130, 90], "generic:Database": [110, 90], "generic:Group": [320, 220] };

const ENTITIES: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'", nbsp: " " };
/** Mermaid writes characters its syntax uses as `#quot;` or `#35;`. */
const decode = (s: string) =>
  s.replace(/#(\w+);/g, (m, code: string) => {
    const n = /^\d+$/.test(code) ? Number(code) : NaN;
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : (ENTITIES[code] ?? m);
  });

/** Whether every bracket in a label is closed in order. Quoted text is masked by then, so a quote left over is one that never closes. */
function balanced(s: string): boolean {
  const open: string[] = [];
  for (const c of s) {
    if (c === "[" || c === "{" || c === "(") open.push(c === "[" ? "]" : c === "{" ? "}" : ")");
    else if ((c === "]" || c === "}" || c === ")") && open.pop() !== c) return false;
  }
  return !open.length && !s.replace(/"\u0001\d+\u0002"/g, "").includes('"');
}

interface NodeToken {
  id: string;
  label?: string;
  type?: string;
  /** What follows the id is not a node shape: a bracket or quote that never closes, or syntax that is not read. */
  malformed?: boolean;
}

/** Parse a node token like  id["Label"],  id((Label))  or  id[Label]:::className. */
function nodeToken(s: string): NodeToken | undefined {
  const m = /^([\w.-]+)(.*)$/.exec(s.trim());
  if (!m) return undefined;
  const rest = m[2].replace(/:::[\w-]+\s*$/, "").trim();
  if (!rest) return { id: m[1] };
  for (const [open, close, type] of SHAPES)
    if (rest.length >= open.length + close.length && rest.startsWith(open) && rest.endsWith(close)) {
      const label = rest.slice(open.length, rest.length - close.length).trim();
      return balanced(label) ? { id: m[1], label, type } : { id: m[1], malformed: true };
    }
  return { id: m[1], malformed: true };
}

/** Link syntax: a --> b, a -->|text| b, a -- text --> b, a -. text .-> b, a == text ==> b. */
const ARROW = /\s*(<?(?:-->|---|-\.->|-\.-|==>|===|--[ox>]|<-->)(?:\|([^|]*)\|)?|--\s*([^-]+?)\s*-->|-\.\s*([^.]+?)\s*\.->|==\s*([^=]+?)\s*==>)\s*/;

const directionOf = (code = ""): LayoutDirection => ({ LR: "RIGHT", RL: "LEFT", BT: "UP" } as Record<string, LayoutDirection>)[code.toUpperCase()] ?? "DOWN";
const directionCode = (d: unknown) => ({ RIGHT: "LR", LEFT: "RL", UP: "BT" } as Record<string, string>)[String(d)] ?? "TD";

/** Import a Mermaid flowchart (`graph` / `flowchart`) as generic whiteboard shapes; subgraphs become groups. */
export function parseMermaidFlowchart(text: string): ModelPatch {
  const report: string[] = [];
  const warnings: string[] = [];
  const elements: Element[] = [];
  const relationships: Relationship[] = [];
  const nodes = new Map<string, Element>();
  const groups: Element[] = [];
  let direction: LayoutDirection = "DOWN";
  /** A subgraph's own direction, by element id. */
  const directions = new Map<Id, LayoutDirection>();
  // Quoted text is set aside while a line is taken apart, so nothing in it is read as an arrow, "&" or a comment.
  const quoted: string[] = [];
  const mask = (s: string) => s.replace(/[\u0001\u0002]/g, "").replace(/"([^"]*)"/g, (_m, t: string) => `"\u0001${quoted.push(t) - 1}\u0002"`);
  const label = (s: string) => decode(s.replace(/^"|"$/g, "").replace(/\u0001(\d+)\u0002/g, (_m, i: string) => quoted[Number(i)]).trim());
  const node = (tok: NodeToken) => {
    let e = nodes.get(tok.id);
    if (!e) {
      e = makeElement(tok.type ?? "generic:Box", tok.label !== undefined ? label(tok.label) : tok.id, groups.length ? { parent: groups[groups.length - 1].id } : {});
      nodes.set(tok.id, e);
      elements.push(e);
    } else if (tok.label) {
      e.name = label(tok.label);
      if (tok.type) e.type = tok.type;
    }
    return e;
  };
  for (const [n, raw] of text.replace(/\r/g, "").split("\n").entries()) {
    // Text pasted through a text field (macOS smart dashes) or a word processor turns "--" into an
    // en or em dash, which would hide every link: read a dash that is part of an arrow as hyphens.
    const line = mask(raw).replace(/%%.*$/, "").replace(/[\u2013\u2014](?=[->])|(?<=-)[\u2013\u2014]/g, "--").trim().replace(/;$/, "");
    if (!line || line.startsWith("```") || /^(classDef|class|style|linkStyle|click)\b/.test(line)) continue;
    const dir = /^direction\s+(TD|TB|BT|LR|RL)$/i.exec(line);
    if (dir) {
      if (groups.length) directions.set(groups[groups.length - 1].id, directionOf(dir[1]));
      continue;
    }
    const head = /^(graph|flowchart)\s*(TD|TB|BT|LR|RL)?/i.exec(line);
    if (head) {
      direction = directionOf(head[2]);
      continue;
    }
    const sg = /^subgraph\s+([\w.-]+)?\s*(?:\[(.*)\])?\s*(.*)$/.exec(line);
    if (sg) {
      if (sg[2] === undefined && !balanced(sg[3])) warnings.push(`Line ${n + 1}: the title of the subgraph in "${raw.trim().slice(0, 60)}" is never closed`);
      const g = makeElement("generic:Group", label((sg[2] ?? sg[3] ?? sg[1] ?? "Group").trim()) || sg[1] || "Group", groups.length ? { parent: groups[groups.length - 1].id } : {});
      elements.push(g);
      if (sg[1]) nodes.set(sg[1], g);
      groups.push(g);
      continue;
    }
    if (line === "end") {
      groups.pop();
      continue;
    }
    // A chain: a --> b -- text --> c, with "&" fan-out.
    const parts: string[] = [];
    const labels: (string | undefined)[] = [];
    const types: string[] = [];
    let rest = line;
    for (let m; (m = ARROW.exec(rest)); ) {
      parts.push(rest.slice(0, m.index));
      const text = m[2] ?? m[3] ?? m[4] ?? m[5];
      labels.push(text === undefined ? undefined : label(text.trim()));
      const link = m[1].replace(/\|.*$/, ""); // without its text, which may hold dots and dashes too
      types.push(m[4] !== undefined || /^<?-\./.test(link) ? "generic:Dashed" : link === "---" || link === "===" ? "generic:Line" : "generic:Arrow");
      rest = rest.slice(m.index + m[0].length);
    }
    parts.push(rest);
    const groupsOf = parts.map((p) => p.split("&").map((x) => nodeToken(x)).filter((x) => x !== undefined));
    if (groupsOf.some((g) => !g.length)) {
      warnings.push(`Line ${n + 1}: "${raw.trim().slice(0, 60)}" was not understood and was skipped`);
      continue;
    }
    for (const bad of groupsOf.flat().filter((x) => x.malformed))
      warnings.push(`Line ${n + 1}: the declaration of "${bad.id}" in "${raw.trim().slice(0, 60)}" is incomplete or not supported, so its text and shape were skipped`);
    const els = groupsOf.map((g) => g.map((t) => node(t)));
    for (let i = 1; i < els.length; i++)
      for (const a of els[i - 1])
        for (const b of els[i]) relationships.push(makeRelationship(types[i - 1], a.id, b.id, labels[i - 1] ? { label: labels[i - 1] } : {}));
  }
  if (groups.length) warnings.push(`${groups.length} subgraph(s) have no "end", so everything after them was placed inside: ${groups.map((g) => g.name).join(", ").slice(0, 80)}`);
  const ids = new Set(elements.map((e) => e.id));
  const view = makeView("generic", "Mermaid flowchart", { viewpoint: "generic:flowchart" });
  view.nodes = elements.map((e) => ({ element: e.id, x: 0, y: 0, w: (SIZE[e.type] ?? [140, 70])[0], h: (SIZE[e.type] ?? [140, 70])[1], ...(e.parent && ids.has(e.parent) ? { parent: e.parent } : {}), ...(directions.has(e.id) ? { direction: directions.get(e.id) } : {}) }));
  view.edges = relationships.map((r) => ({ relationship: r.id }));
  if (direction !== "DOWN") view.properties.direction = direction;
  // Mermaid's rule, which the layout follows too: say so, since the picture then differs from what the text asks for.
  const within = (id: Id | undefined, box: Id) => {
    for (let p = id; p; p = elements.find((e) => e.id === p)?.parent) if (p === box) return true;
    return false;
  };
  for (const box of elements)
    if (directions.has(box.id) && relationships.some((r) => r.source !== box.id && r.target !== box.id && within(r.source, box.id) !== within(r.target, box.id)))
      report.push(`"${box.name}" follows the direction around it instead of its own, as in Mermaid, because something inside it links to something outside`);
  report.unshift(`Mermaid flowchart: ${elements.length} nodes, ${relationships.length} links`);
  return { elements, relationships, views: [view], layout: [view.id], report, ...(warnings.length ? { warnings } : {}) };
}

const OUT: Record<string, [string, string]> = {
  "generic:StartEnd": ["([", "])"],
  "generic:Decision": ["{", "}"],
  "generic:Database": ["[(", ")]"],
  "generic:Data": ["[/", "/]"],
  "generic:RoundedBox": ["(", ")"],
};

/** Write any view as a Mermaid flowchart. Containers become subgraphs. */
export function writeMermaidFlowchart(ws: Workspace, viewId: Id): string {
  const view = ws.views[viewId];
  const id = new Map<Id, string>(view.nodes.map((n, i) => [n.element, `n${i + 1}`]));
  const kids = nodesByParent(ws, view);
  const q = (s: string) => `"${s.replace(/[\r\n\u000b\u000c\u0085\u2028\u2029]+/g, " ").replace(/#(?=\w+;)/g, "#35;").replace(/"/g, "#quot;")}"`;
  const out = [`flowchart ${directionCode(view.properties.direction)}`];
  const write = (parent: Id | undefined, ind: string) => {
    for (const n of (kids.get(parent) ?? []).sort((a, b) => a.y - b.y || a.x - b.x)) {
      const e = ws.elements[n.element];
      if (kids.has(n.element)) {
        out.push(`${ind}subgraph ${id.get(n.element)} [${q(e.name)}]`);
        if (n.direction) out.push(`${ind}  direction ${directionCode(n.direction)}`);
        write(n.element, ind + "  ");
        out.push(`${ind}end`);
      } else {
        const [o, c] = OUT[e.type] ?? (e.type === "c4:Person" ? ["((", "))"] : e.properties.kind === "Database" ? ["[(", ")]"] : ["[", "]"]);
        out.push(`${ind}${id.get(n.element)}${o}${q(e.name)}${c}`);
      }
    }
  };
  write(undefined, "  ");
  for (const ed of view.edges) {
    const r = ws.relationships[ed.relationship];
    if (!r || !id.has(r.source) || !id.has(r.target)) continue;
    const label = [r.label, r.technology && `[${r.technology}]`].filter(Boolean).join(" ");
    const arrow = r.type === "generic:Dashed" ? "-.->" : r.type === "generic:Line" ? "---" : "-->";
    out.push(`  ${id.get(r.source)} ${arrow}${label ? `|${q(label)}|` : ""} ${id.get(r.target)}`);
  }
  return out.join("\n") + "\n";
}
