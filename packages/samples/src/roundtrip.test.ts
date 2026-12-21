import { describe, expect, it } from "vitest";
import { ModelStore, alignRoundTrip, roundTripAnchor, syncViewFromPatch, type Command, type Exporter, type Importer, type ModelPatch, type Workspace } from "@vastitecture/core";
import cml from "../../io/cml/src/index";
import formats from "../../io/formats/src/index";
import structurizr from "../../io/structurizr/src/index";
import { SAMPLES } from "./index";

// Every view of every sample, in every language its code pane can edit.
const importers = new Map<string, Importer>();
const exporters: Exporter[] = [];
const none = { register() {} };
for (const p of [cml, formats, structurizr])
  p.activate({ importers: { register: (i: Importer) => importers.set(i.id, i) }, exporters: { register: (e: Exporter) => exporters.push(e) }, notations: none, validators: none, connectors: none, layouts: none, themes: none, panels: none } as never);
const roundTrips = exporters.filter((e) => e.scope === "view" && e.roundTripWith);

async function session(ws0: Workspace, viewId: string, e: Exporter) {
  const store = new ModelStore(ws0);
  const imp = importers.get(e.roundTripWith!)!;
  const read = async (text: string) => (await imp.import({ name: "editor." + e.extension, text }, store.state)) as ModelPatch;
  const text = String(await e.export(store.state, { view: viewId }));
  let anchor = roundTripAnchor(store.state, viewId, await read(text));
  const edit = async (next: string): Promise<Command[]> => {
    const edited = await read(next);
    const { patch, hints, representable } = alignRoundTrip(store.state, viewId, anchor, edited);
    const cmds = syncViewFromPatch(store.state, viewId, patch, undefined, { hints, representable });
    store.dispatch(cmds);
    anchor = roundTripAnchor(store.state, viewId, edited, hints);
    return cmds;
  };
  return { store, text, edit };
}

describe("code pane round trips on the samples", () => {
  for (const sample of SAMPLES) {
    const ws = sample.build();
    for (const view of Object.values(ws.views))
      for (const e of roundTrips.filter((x) => !x.notations || x.notations.includes(view.notation)))
        it(`${sample.id} / ${view.name} / ${e.id}: an edit that changes nothing changes nothing`, async () => {
          const fresh = sample.build();
          const id = Object.values(fresh.views).find((v) => v.name === view.name)!.id;
          const { store, text, edit } = await session(fresh, id, e);
          const before = store.state;
          expect(await edit(text + "\n")).toEqual([]);
          expect(await edit(text + "\n\n")).toEqual([]);
          expect(Object.keys(store.state.elements).length).toBe(Object.keys(before.elements).length);
          expect(Object.keys(store.state.relationships).length).toBe(Object.keys(before.relationships).length);
        });
  }

  it("retail context map in CML: an edit changes only what was edited", async () => {
    const ws = SAMPLES[0].build();
    const view = Object.values(ws.views).find((v) => v.name === "Context map")!;
    const { store, text, edit } = await session(ws, view.id, roundTrips.find((e) => e.id === "cml-view")!);
    const counts = [Object.keys(store.state.elements).length, Object.keys(store.state.relationships).length];
    const cmds = await edit(text.replace("Sends order confirmations and shipping updates.", "Sends every email."));
    expect(cmds).toHaveLength(1);
    expect(Object.values(store.state.elements).find((e) => e.name === "Email Service")!.description).toBe("Sends every email.");
    expect([Object.keys(store.state.elements).length, Object.keys(store.state.relationships).length]).toEqual(counts);
  });
});
