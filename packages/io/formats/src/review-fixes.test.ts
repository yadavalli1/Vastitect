/** Regression tests for the import and export findings of the December 2026 repository review. */
import { describe, expect, it } from "vitest";
import { DEFAULT_MAPPINGS, ModelStore, emptyWorkspace, makeElement, makeRelationship, makeView, type Element, type ModelPatch, type Relationship, type Workspace } from "@vastitecture/core";
import { inventoryTable, parseC4Text, parseDrawio, parseInventoryCsv, parseInventoryXlsx, parseMermaidFlowchart, readXlsx, rowsToPatch, svgToPdfPage, tableToCsv, tableToXlsx, unzip, writeC4Text, writeDrawio, writeMermaidFlowchart, writeVectorPdf, zip } from "./index";

const empty = (): Workspace => ({ ...emptyWorkspace("T"), mappings: DEFAULT_MAPPINGS });
const apply = (patch: ModelPatch, base = empty()) => {
  const s = new ModelStore(base);
  s.dispatch({ type: "applyPatch", patch });
  return s.state;
};
/** A workspace with one view that shows everything, in a row. */
const shown = (notation: string, els: Element[], rels: Relationship[] = [], viewpoint?: string) => {
  const ws = empty();
  for (const e of els) ws.elements[e.id] = e;
  for (const r of rels) ws.relationships[r.id] = r;
  const v = makeView(notation, "V", { id: "v", ...(viewpoint ? { viewpoint } : {}), nodes: els.map((e, i) => ({ element: e.id, x: i * 200, y: 0, w: 100, h: 60, ...(e.parent ? { parent: e.parent } : {}) })), edges: rels.map((r) => ({ relationship: r.id })) });
  ws.views.v = v;
  return ws;
};
const type = (e: { type: string }) => e.type;
const names = (p: { elements?: { name: string }[] }) => p.elements!.map((e) => e.name);
const ends = (p: ModelPatch) => p.relationships!.map((r) => [r.source, r.target].map((id) => p.elements!.find((e) => e.id === id)!.name).join(" → "));

describe("Mermaid C4 and C4-PlantUML", () => {
  const a = makeElement("c4:Component", 'Bob\'s "best" 100%% cache', { properties: { kind: "Database", location: "External", technology: "it's Redis" } });
  const b = makeElement("c4:Component", "Jobs", { properties: { kind: "Queue", location: "External" } });
  const c = makeElement("c4:SoftwareSystem", "Store", { properties: { kind: "Database" } });
  const r = makeRelationship("c4:Uses", a.id, b.id, { label: "doesn't wait" });
  it.each(["mermaid", "plantuml"] as const)("%s keeps quotes, percent signs and the database and queue kinds", (target) => {
    const ws = shown("c4", [a, b, c], [r], "c4:component");
    ws.views.v.name = "Tom's 50%% view";
    const p = parseC4Text(writeC4Text(ws, "v", target, type), target);
    expect(p.report!.slice(1)).toEqual([]);
    expect(names(p)).toEqual(["Bob's 'best' 100%% cache", "Jobs", "Store"]);
    expect(p.elements!.map((e) => [e.properties.kind, e.properties.location])).toEqual([["Database", "External"], ["Queue", "External"], ["Database", undefined]]);
    expect(p.elements![0].properties.technology).toBe("it's Redis");
    expect(p.relationships![0].label).toBe("doesn't wait");
    expect(p.views![0].name).toBe("Tom's 50%% view");
  });
  it("still drops comments", () => {
    const p = parseC4Text(`@startuml\n' a comment "with a quote\nPerson(a, "A") ' trailing "x"\nPerson(b, "B's")\n@enduml`, "plantuml");
    expect([names(p), p.report!.length]).toEqual([["A", "B's"], 1]);
    const m = parseC4Text(`C4Context\n%% note\nPerson(a, "A") %% trailing\nPerson(b, "B")`, "mermaid");
    expect([names(m), m.report!.length]).toEqual([["A", "B"], 1]);
  });
  it("writes nodes whose parent is not in the view, or that contain each other", () => {
    const [x, y, z] = ["X", "Y", "Z"].map((n) => makeElement("c4:Container", n));
    const ws = shown("c4", [x, y, z]);
    const [nx, ny, nz] = ws.views.v.nodes;
    nx.parent = "gone";
    ny.parent = z.id;
    nz.parent = y.id;
    for (const text of [writeC4Text(ws, "v", "mermaid", type), writeMermaidFlowchart(ws, "v")]) for (const n of ["X", "Y", "Z"]) expect(text.split(`"${n}"`)).toHaveLength(2);
  });
});

describe("Mermaid flowchart", () => {
  it("reads and writes lines without an arrowhead as lines", () => {
    const p = parseMermaidFlowchart("flowchart TD\nA --- B\nB === C\nC -.- D\nD --> A\nA -.-> C\nA ---|text| D");
    expect(p.relationships!.map((r) => r.type.slice(8))).toEqual(["Line", "Line", "Dashed", "Arrow", "Dashed", "Line"]);
    const ws = apply(p);
    const again = parseMermaidFlowchart(writeMermaidFlowchart(ws, Object.keys(ws.views)[0]));
    expect(again.relationships!.map((r) => r.type)).toEqual(p.relationships!.map((r) => r.type));
  });
  it("round-trips any text in names and labels", () => {
    const texts = ["R&D | Ops", "a --> b -- c", 'say "hi" #1;', "50%% off; (ok) [x] {y}", "#quot; stays", "x]--y; <b>&amp;", "end", "–> dash"];
    const els = texts.map((t) => makeElement("generic:Box", t));
    const group = makeElement("generic:Group", "Group [1] & \"co\"");
    els[1].parent = group.id;
    const rels = texts.slice(1).map((t, i) => makeRelationship("generic:Arrow", els[i].id, els[i + 1].id, { label: t }));
    const p = parseMermaidFlowchart(writeMermaidFlowchart(shown("generic", [group, ...els], rels), "v"));
    expect(names(p).sort()).toEqual([group.name, ...texts].sort());
    expect(p.relationships!.map((r) => r.label)).toEqual(texts.slice(1));
    expect(ends(p)).toEqual(texts.slice(1).map((t, i) => `${texts[i]} → ${t}`));
    expect(p.report).toHaveLength(1);
  });
  it("reads entity codes and fan-out", () => {
    const p = parseMermaidFlowchart('graph LR\nA["x #quot;y#quot; #38; #9829;"] & B --> C["C & D"] %% note "here"');
    expect(names(p)).toEqual(['x "y" & ♥', "B", "C & D"]);
    expect(p.relationships).toHaveLength(2);
  });
});

describe("inventory", () => {
  it("keeps parents when a child's row comes before its parent's", async () => {
    const sys = makeElement("c4:SoftwareSystem", "Shop"), con = makeElement("c4:Container", "API", { parent: sys.id }), com = makeElement("c4:Component", "Orders", { parent: con.id });
    const table = inventoryTable(shown("c4", [sys, con, com]));
    for (const p of [parseInventoryCsv(tableToCsv(table), empty()), await parseInventoryXlsx(tableToXlsx(table), empty())]) {
      expect(p.report).toHaveLength(1);
      const out = Object.fromEntries(p.elements!.map((e) => [e.name, p.elements!.find((x) => x.id === e.parent)?.name]));
      expect(out).toEqual({ Orders: "API", API: "Shop", Shop: undefined });
    }
  });
  it("never nests an element in itself, and keeps the parent it has when the name fits it", () => {
    const [p1, p2] = [makeElement("c4:SoftwareSystem", "Core"), makeElement("c4:SoftwareSystem", "Core")];
    const c1 = makeElement("c4:Container", "API", { parent: p1.id }), c2 = makeElement("c4:Container", "UI", { parent: p2.id });
    const ws = shown("c4", [p1, p2, c1, c2]);
    const out = rowsToPatch([["id", "parent"], [c1.id, "Core"], [c2.id, "Core"]], ws);
    expect(out.elements!.map((e) => e.parent)).toEqual([p1.id, p2.id]);
    const loop = rowsToPatch([["name", "type", "parent"], ["A", "c4:Container", "B"], ["B", "c4:Container", "A"], ["C", "c4:Container", "C"]], empty());
    const by = new Map(loop.elements!.map((e) => [e.id, e]));
    for (const e of loop.elements!) {
      let steps = 0;
      for (let x: Element | undefined = e; x?.parent; x = by.get(x.parent)) if (++steps > 5) throw new Error("cycle");
    }
    expect(loop.report!.join()).toMatch(/Row \d: parent/);
  });
  it("accepts ids that are also names of object members", () => {
    for (const id of ["constructor", "__proto__", "toString"]) expect(rowsToPatch([["id", "name", "type"], [id, "X", "c4:Container"]], empty()).elements![0]).toMatchObject({ name: "X", type: "c4:Container" });
  });
});

describe("draw.io", () => {
  it("adds a colour to an imported style without breaking it", async () => {
    for (const style of ["rounded=1;html=1", "rounded=1;html=1;", "html=1;fillColor=#000000;rounded=1"]) {
      const e = makeElement("generic:Box", "a < b & c", { properties: { drawioStyle: style } });
      const ws = shown("generic", [e]);
      ws.views.v.nodes[0].style = { fill: "#ff0000" };
      const p = await parseDrawio(writeDrawio(ws, ["v"]));
      const out = String(p.elements![0].properties.drawioStyle);
      expect(out.split(";").filter((s) => s.startsWith("fillColor"))).toEqual(["fillColor=#ff0000"]);
      expect(out.split(";")).toContain("html=1");
      expect(p.elements![0].name).toBe("a < b & c");
      expect(p.views![0].nodes[0].style).toEqual({ fill: "#ff0000" });
    }
  });
  it("round-trips descriptions as they are", async () => {
    const text = 'Uses <T> & "quotes"\n\nsecond paragraph &lt;kept&gt;';
    for (const drawioStyle of [undefined, "rounded=1;", "rounded=1;html=1;"]) {
      const e = makeElement("generic:Box", "A", { description: text, properties: drawioStyle ? { drawioStyle } : {} });
      let p = await parseDrawio(writeDrawio(shown("generic", [e]), ["v"]));
      expect(p.elements![0].description).toBe(text);
      p = await parseDrawio(writeDrawio(apply(p), [p.views![0].id]));
      expect(p.elements![0].description).toBe(text);
    }
  });
  it("survives nodes that contain each other", () => {
    const [a, b] = ["A", "B"].map((n) => makeElement("generic:Box", n));
    const ws = shown("generic", [a, b]);
    ws.views.v.nodes[0].parent = b.id;
    ws.views.v.nodes[1].parent = a.id;
    expect(writeDrawio(ws, ["v"])).toContain('value="A"');
  });
});

describe("ZIP and Excel files that are damaged or hostile", () => {
  const patched = (bytes: Uint8Array, change: (v: DataView, end: number) => void) => {
    const out = bytes.slice();
    change(new DataView(out.buffer), out.length - 22);
    return out;
  };
  it("fail with a clear error", async () => {
    const ok = zip({ "a.txt": "hello" });
    expect(Object.keys(await unzip(ok))).toEqual(["a.txt"]);
    const cd = new DataView(ok.buffer).getUint32(ok.length - 6, true);
    for (const bad of [
      patched(ok, (v, end) => v.setUint32(end + 16, 0xfffffff0, true)),
      patched(ok, (v) => v.setUint32(cd + 42, 0xfffffff0, true)),
      patched(ok, (v) => v.setUint32(cd + 20, 0x7fffffff, true)),
      patched(ok, (v, end) => v.setUint16(end + 10, 500, true)),
    ])
      await expect(unzip(bad)).rejects.toThrow(/ZIP/);
  });
  it("cannot place entries outside the archive or on an object's own members", async () => {
    const rename = (to: string) => {
      const b = zip({ ["x".repeat(to.length)]: "data" });
      const at = new DataView(b.buffer).getUint32(b.length - 6, true) + 46;
      b.set(new TextEncoder().encode(to), at);
      return b;
    };
    await expect(unzip(rename("../../evil"))).rejects.toThrow(/name/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(await unzip(rename("__proto__")))).not.toBeInstanceOf(Uint8Array);
  });
  it("a small file cannot unpack to an unlimited size", async () => {
    const big = new Uint8Array(await new Response(new Blob([new Uint8Array(3_000_000)]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    const stored = zip({ "a.bin": big });
    const cd = new DataView(stored.buffer).getUint32(stored.length - 6, true);
    const bomb = patched(stored, (v) => (v.setUint16(cd + 10, 8, true), v.setUint16(8, 8, true)));
    expect((await unzip(bomb))["a.bin"]).toHaveLength(3_000_000);
    await expect(unzip(bomb, { maxBytes: 1_000_000 })).rejects.toThrow(/too large/);
  });
  it("a far-away cell reference does not fill the memory", async () => {
    const sheet = (rows: string) => zip({ "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows}</sheetData></worksheet>` });
    for (const bad of ['<row r="1"><c r="ZZZZZZ1"><v>1</v></c></row>', '<row r="999999999"><c r="A999999999"><v>1</v></c></row>', '<row r="0"><c r="A0"><v>1</v></c></row>', '<row r="1"><c r="1A"><v>1</v></c></row>', '<row r="1e9"><c r="A1"><v>1</v></c></row>'])
      await expect(readXlsx(sheet(bad)), bad).rejects.toThrow(/cell|row/i);
    // many wide, almost empty rows
    await expect(readXlsx(sheet(Array.from({ length: 2000 }, (_, i) => `<row r="${i + 1}"><c r="XFD${i + 1}"><v>1</v></c></row>`).join("")))).rejects.toThrow(/cells/i);
    expect(await readXlsx(sheet('<row r="1"><c r="A1"><v>1</v></c><c r="C1"><v>3</v></c></row><row r="3"><c r="A3"><v>9</v></c></row>'))).toEqual([[1, "", 3], [], [9]]);
  });
});

describe("vector PDF opacity", () => {
  const page = (body: string) => svgToPdfPage(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">${body}</svg>`);
  const states = (body: string) => {
    const p = page(body);
    const pdf = new TextDecoder("latin1").decode(writeVectorPdf([p]));
    const defs = Object.fromEntries([...pdf.matchAll(/\/(GA\d+) << \/ca ([\d.]+) \/CA ([\d.]+) >>/g)].map((m) => [m[1], [Number(m[2]), Number(m[3])]]));
    return [...p.content.matchAll(/\/(GA\d+) gs/g)].map((m) => defs[m[1]]);
  };
  it("keeps the fill's and the line's opacity apart", () => {
    const rect = (a: string) => `<rect x="0" y="0" width="9" height="9" fill="#ff0000" stroke="#000000" ${a}/>`;
    expect(states(rect('fill-opacity="0.2"'))).toEqual([[0.2, 1]]);
    expect(states(rect('stroke-opacity="0.3"'))).toEqual([[1, 0.3]]);
    expect(states(rect('fill-opacity="0.2" stroke-opacity="0.3"'))).toEqual([[0.2, 0.3]]);
    expect(states(rect('opacity="0.5" fill-opacity="0.5"'))).toEqual([[0.25, 0.5]]);
    expect(states(rect(""))).toEqual([]);
  });
  it("inherits line opacity, and multiplies nested opacity", () => {
    expect(states('<g stroke-opacity="0.4"><path d="M0 0 L9 9" fill="none" stroke="#000000"/></g>')).toEqual([[1, 0.4]]);
    expect(states('<g opacity="0.5"><path opacity="0.5" d="M0 0 L9 9" fill="#000000"/></g>')).toEqual([[0.25, 0.25]]);
    expect(states('<g opacity="0.5"><text x="1" y="1" fill="#000000">hi</text></g>')).toEqual([[0.5, 0.5]]);
  });
});

describe("large files", () => {
  it("imports a file with more than a thousand escaped characters", async () => {
    const els = Array.from({ length: 1500 }, (_, i) => makeElement("generic:Box", `A & B <${i}>`));
    const back = await parseDrawio(writeDrawio(shown("generic", els), ["v"]));
    expect(back.elements!.map((e) => e.name)).toContain("A & B <1499>");
    const table = { name: "T", columns: ["Name"], rows: els.map((e) => [e.name]) };
    expect((await readXlsx(tableToXlsx(table as never)))[1500][0]).toBe("A & B <1499>");
  });
});
