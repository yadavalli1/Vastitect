import type { ExportResult, Exporter, ImportInput, Importer, ModelPatch } from "@vastitecture/core";
import { exportOmissions } from "@vastitecture/core";
import { app, currentWorkspaceSession, model, registry, set, toast } from "./state";
import { pickFiles, saveFile } from "./platform";
import { contributeCommands } from "./commands";
import { t } from "./i18n";

const ext = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();

/** Pick the importer for a file: extension first, then each candidate's content sniff. */
export async function importerFor(input: ImportInput): Promise<Importer | undefined> {
  const all = [...registry.importers.values()];
  const byExt = all.filter((i) => i.extensions.includes(ext(input.name)));
  // Importers may live in a sandbox, so their content sniff is asynchronous.
  for (const i of byExt.length ? byExt : all) if (i.detect && (await i.detect(input))) return i;
  return byExt.length === 1 ? byExt[0] : byExt.find((i) => !i.detect);
}

function merge(patches: ModelPatch[]): ModelPatch {
  const out: ModelPatch = { elements: [], relationships: [], views: [], adrs: [], layout: [], report: [], warnings: [] };
  for (const p of patches) {
    out.elements!.push(...(p.elements ?? []));
    out.relationships!.push(...(p.relationships ?? []));
    out.views!.push(...(p.views ?? []));
    out.adrs!.push(...(p.adrs ?? []));
    out.layout!.push(...(p.layout ?? []));
    out.report!.push(...(p.report ?? []));
    out.warnings!.push(...(p.warnings ?? []));
  }
  return out;
}

/** Run importers and open the result as a reviewable diff. Nothing touches the model until the user applies it. */
/**
 * Import files or text and open the review. Returns the reasons anything could not be imported; with
 * `quiet` they are only returned (the caller shows them, e.g. beside text that can still be edited).
 */
export async function importInputs(inputs: ImportInput[], importerId?: string, opts: { quiet?: boolean } = {}): Promise<string[]> {
  const session = currentWorkspaceSession();
  const patches: ModelPatch[] = [];
  const used = new Set<string>();
  const errors: string[] = [];
  const fail = (msg: string) => (errors.push(msg), opts.quiet || toast(msg));
  for (const input of inputs) {
    const imp = importerId ? registry.importers.get(importerId) : await importerFor(input);
    if (!imp) {
      fail(t("No importer recognises {name}", { name: input.name }));
      continue;
    }
    try {
      patches.push(await imp.import(input, model.state));
      used.add(imp.label);
    } catch (e) {
      console.error(e);
      fail(t("Could not import {name}: {error}", { name: input.name, error: e instanceof Error ? e.message : String(e) }));
    }
  }
  if (!patches.length || (opts.quiet && errors.length)) return errors;
  // Made against a workspace that is no longer open: it must not be offered to this one.
  if (session !== currentWorkspaceSession()) return errors;
  const patch = merge(patches);
  set({ review: { title: t("Import: {formats}", { formats: [...used].join(", ") }), patch, layoutViews: patch.layout } });
  return errors;
}

export async function importFiles() {
  const accept = [...new Set([...registry.importers.values()].flatMap((i) => i.extensions.map((e) => "." + e)))].join(",");
  try {
    const files = await pickFiles(accept);
    if (files.length) await importInputs(files);
  } catch (e) {
    // Never return to the workspace silently: say why nothing was imported.
    console.error(e);
    toast(t("Could not open the file: {error}", { error: e instanceof Error ? e.message : String(e) }));
  }
}

const MIME: Record<string, string> = { svg: "image/svg+xml", png: "image/png", pdf: "application/pdf", json: "application/json", csv: "text/csv", xml: "application/xml", html: "text/html", md: "text/markdown", zip: "application/zip" };

export async function saveExport(result: ExportResult, base: string, extension: string) {
  if (typeof result === "string" || result instanceof Uint8Array) return saveFile(`${base}.${extension}`, result, MIME[extension]);
  // Several files (e.g. a static site): delivered as one zip archive.
  const { zip } = await import("@vastitecture/io-formats");
  await saveFile(`${base}.zip`, zip(result), MIME.zip);
}

/**
 * A whole-workspace export into a format the app can also read (Structurizr JSON or DSL) is read back,
 * and what did not make it is reported, with counts and names, instead of being left out silently (#56).
 */
async function reportOmissions(exp: Exporter, result: ExportResult) {
  const imp = registry.importers.get(exp.id);
  if (exp.scope !== "workspace" || !imp || typeof result !== "string") return;
  try {
    const back = await imp.import({ name: `export.${exp.extension}`, text: result }, model.state);
    const o = exportOmissions(model.state, back);
    const total = o.elements.length + o.relationships.length + o.views.length;
    if (!total) return;
    const list = (xs: string[]) => (xs.length > 3 ? `${xs.slice(0, 3).join(", ")}…` : xs.join(", "));
    const parts = [
      o.elements.length && t("{count} element(s): {names}", { count: o.elements.length, names: list(o.elements) }),
      o.relationships.length && t("{count} relationship(s): {names}", { count: o.relationships.length, names: list(o.relationships) }),
      o.views.length && t("{count} view(s): {names}", { count: o.views.length, names: list(o.views) }),
    ].filter(Boolean);
    toast(t("{format} has no place for some of the model, so the file leaves out {parts}.", { format: exp.label, parts: parts.join("; ") }), "info");
  } catch {
    // The file was saved; a check that cannot read it back says nothing rather than something wrong.
  }
}

export async function runExporter(chosen: Exporter) {
  // Menus and commands hold the definition they were built with. If the plugin was reloaded since (a
  // built-in worker restart, developer mode), use the one registered now rather than a dead one.
  const exp = registry.exporters.get(chosen.id) ?? chosen;
  const s = app.getState();
  if (exp.scope === "view" && !s.activeView) return toast(t("Open a view first"));
  const view = exp.scope === "view" ? model.state.views[s.activeView!] : undefined;
  if (view && exp.notations && !exp.notations.includes(view.notation)) return toast(t("{format} cannot export a {notation} view", { format: exp.label, notation: registry.packs.get(view.notation)?.name ?? view.notation }));
  try {
    const result = await exp.export(model.state, { view: view?.id });
    const base = (view?.name ?? model.state.name).replace(/[^\w.-]+/g, "-").toLowerCase() || "export";
    await saveExport(result, base, exp.extension);
    await reportOmissions(exp, result);
  } catch (e) {
    console.error(e);
    toast(t("Export failed: {error}", { error: e instanceof Error ? e.message : String(e) }));
  }
}

contributeCommands(() => [
  { id: "import", label: t("Import file…"), run: importFiles },
  { id: "import-paste", label: t("Import from pasted text…"), run: () => void window.dispatchEvent(new CustomEvent("vastitecture:paste-import")) },
  ...[...registry.exporters.values()].map((e) => ({ id: "export-" + e.id, label: t("Export: {format}", { format: e.label }), run: () => runExporter(e) })),
]);
