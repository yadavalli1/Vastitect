/** Regression tests for the Archi findings of the December 2026 repository review. */
import { expect, it } from "vitest";
import { parseArchi } from "./archi";

const archi = (diagram: string, elements = "") => `<?xml version="1.0" encoding="UTF-8"?>
<archimate:model xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:archimate="http://www.archimatetool.com/archimate" name="M" id="m">
  <folder name="Business" id="f" type="business">
    <element xsi:type="archimate:BusinessActor" name="A" id="a"/><element xsi:type="archimate:BusinessActor" name="B" id="b"/><element xsi:type="archimate:BusinessActor" name="C" id="c"/>${elements}
  </folder>
  <folder name="Views" id="v" type="diagrams"><element xsi:type="archimate:ArchimateDiagramModel" name="D" id="d">${diagram}</element></folder>
</archimate:model>`;
const obj = (el: string, x: number, y: number, inner = "") => `<child xsi:type="archimate:DiagramObject" id="o-${el}" archimateElement="${el}"><bounds x="${x}" y="${y}" width="100" height="50"/>${inner}</child>`;
const group = (x: number, y: number, inner = "") => `<child xsi:type="archimate:Group" id="g${x}" name="G"><bounds x="${x}" y="${y}" width="300" height="200"/>${inner}</child>`;

it("keeps an element in its parent when a visual group sits between them", () => {
  const nodes = parseArchi(archi(obj("a", 100, 100, group(10, 20, obj("b", 5, 6, obj("c", 1, 2))))))!.views![0].nodes;
  expect(nodes.map(({ element, x, y, parent }) => ({ element, x, y, parent }))).toEqual([
    { element: "a", x: 100, y: 100, parent: undefined },
    { element: "b", x: 15, y: 26, parent: "a" },
    { element: "c", x: 1, y: 2, parent: "b" },
  ]);
  expect(parseArchi(archi(group(10, 20, group(30, 40, obj("a", 1, 2)))))!.views![0].nodes[0]).toMatchObject({ x: 41, y: 62 });
});

it("imports a model with more than a thousand escaped characters", () => {
  const many = Array.from({ length: 1500 }, (_, i) => `<element xsi:type="archimate:BusinessActor" name="&lt;R&gt; ${i}" id="n${i}"/>`).join("");
  expect(parseArchi(archi("", many)).elements!.at(-1)!.name).toBe("<R> 1499");
});
