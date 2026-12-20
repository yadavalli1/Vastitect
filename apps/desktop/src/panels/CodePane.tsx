import { useEffect, useMemo, useRef, useState } from "react";
import "monaco-editor/esm/vs/editor/edcore.main";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import "monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { alignRoundTrip, codeToCommands, syncViewFromPatch, viewToCode, type Command, type Id } from "@vastitecture/core";
import { app, dispatch, model, registry, set, toast, useApp, useModel, useRegistryVersion } from "../state";
import { sizeOf } from "../ops";
import { t } from "../i18n";
import { Copy, X } from "lucide-react";
import { IconButton } from "../ui";

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: () => new EditorWorker() };

/** Monarch grammars for the two modelling DSLs. */
function registerLanguages() {
  if (monaco.languages.getLanguages().some((l) => l.id === "structurizr")) return;
  const brace = { brackets: [["{", "}"]] as [string, string][], comments: { lineComment: "//", blockComment: ["/*", "*/"] as [string, string] }, autoClosingPairs: [{ open: "{", close: "}" }, { open: '"', close: '"' }] };
  monaco.languages.register({ id: "structurizr", extensions: [".dsl"] });
  monaco.languages.setLanguageConfiguration("structurizr", brace);
  monaco.languages.setMonarchTokensProvider("structurizr", {
    ignoreCase: true,
    keywords: ["workspace", "model", "views", "person", "softwareSystem", "container", "component", "deploymentEnvironment", "deploymentNode", "infrastructureNode", "containerInstance", "softwareSystemInstance", "group", "systemLandscape", "systemContext", "dynamic", "deployment", "include", "exclude", "autoLayout", "title", "description", "technology", "tags", "url", "properties", "styles", "element", "relationship", "shape", "theme", "themes"],
    tokenizer: {
      root: [
        [/\/\/.*$/, "comment"],
        [/\/\*/, "comment", "@comment"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/->/, "operator"],
        [/![a-zA-Z]+/, "keyword.directive"],
        [/[a-zA-Z_][\w.]*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
        [/[{}]/, "delimiter.bracket"],
        [/=/, "operator"],
      ],
      comment: [[/\*\//, "comment", "@pop"], [/./, "comment"]],
    },
  });
  monaco.languages.register({ id: "cml", extensions: [".cml"] });
  monaco.languages.setLanguageConfiguration("cml", brace);
  monaco.languages.setMonarchTokensProvider("cml", {
    keywords: ["ContextMap", "BoundedContext", "Domain", "Subdomain", "Aggregate", "Entity", "ValueObject", "DomainEvent", "CommandEvent", "Service", "Module", "contains", "implements", "type", "state", "domainVisionStatement", "responsibilities", "implementationTechnology", "knowledgeLevel", "realizes", "refines", "owner", "exposedAggregates", "downstreamRights", "Partnership", "SharedKernel", "Customer-Supplier", "Upstream-Downstream", "Downstream-Upstream", "UseCase", "CORE_DOMAIN", "SUPPORTING_DOMAIN", "GENERIC_SUBDOMAIN", "TEAM", "FEATURE", "APPLICATION", "SYSTEM", "aggregateRoot", "event", "command"],
    tokenizer: {
      root: [
        [/\/\/.*$/, "comment"],
        [/\/\*/, "comment", "@comment"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/<->|->|<-/, "operator"],
        [/\b(U|D|P|SK|OHS|PL|ACL|CF|S|C)\b/, "type"],
        [/[A-Za-z_][\w-]*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
        [/[{}[\]()]/, "delimiter.bracket"],
      ],
      comment: [[/\*\//, "comment", "@pop"], [/./, "comment"]],
    },
  });
}

interface Format {
  id: string;
  label: string;
  language: string;
  toText(viewId: Id): Promise<string> | string;
  toCommands(viewId: Id, text: string): Promise<Command[]> | Command[];
}

function formatsFor(notation: string): Format[] {
  const out: Format[] = [
    { id: "yaml", label: "YAML", language: "yaml", toText: (v) => viewToCode(model.state, v), toCommands: (v, text) => codeToCommands(model.state, v, text, sizeOf) },
  ];
  for (const e of registry.exporters.values()) {
    const imp = e.roundTripWith ? registry.importers.get(e.roundTripWith) : undefined;
    if (e.scope !== "view" || !imp || (e.notations && !e.notations.includes(notation))) continue;
    out.push({
      id: e.id,
      label: e.label.replace(/\s*\(.*\)$/, ""),
      language: e.language ?? "plaintext",
      toText: async (v) => String(await e.export(model.state, { view: v })),
      toCommands: async (v, text) => {
        // Read the model's own text too, so the edit is compared with what it replaced: a renamed
        // declaration stays the same element, and what the language cannot express is left alone.
        const ws = model.state;
        const name = "editor." + e.extension;
        const [edited, baseline] = await Promise.all([imp.import({ name, text }, ws), Promise.resolve(e.export(ws, { view: v })).then((base) => imp.import({ name, text: String(base) }, ws))]);
        const { patch, hints, representable } = alignRoundTrip(ws, v, baseline, edited);
        return syncViewFromPatch(ws, v, patch, sizeOf, { hints, representable });
      },
    });
  }
  return out;
}

/** Split view: text on one side, canvas on the other, synced both ways. */
export default function CodePane({ viewId, width = 420 }: { viewId: Id; width?: number }) {
  useRegistryVersion();
  const view = useModel((ws) => ws.views[viewId]);
  const elements = useModel((ws) => ws.elements);
  const relationships = useModel((ws) => ws.relationships);
  const theme = useApp((s) => s.theme);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>();
  const programmatic = useRef(false);
  const disposedRef = useRef(false);
  const applySeqRef = useRef(0);
  const refreshSeqRef = useRef(0);
  const [formatId, setFormatId] = useState("yaml");
  const [error, setError] = useState<string>();
  const formats = useMemo(() => formatsFor(view?.notation ?? ""), [view?.notation]);
  const format = formats.find((f) => f.id === formatId) ?? formats[0];
  const formatRef = useRef(format);
  formatRef.current = format;

  useEffect(() => {
    disposedRef.current = false;
    registerLanguages();
    monaco.editor.defineTheme("vastitecture-dark", { base: "vs-dark", inherit: true, rules: [], colors: { "editor.background": "#121215" } });
    monaco.editor.defineTheme("vastitecture-light", { base: "vs", inherit: true, rules: [], colors: { "editor.background": "#ffffff" } });
    const ed = monaco.editor.create(host.current!, {
      value: "",
      language: "yaml",
      theme: app.getState().theme === "dark" ? "vastitecture-dark" : "vastitecture-light",
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 12,
      fontFamily: "var(--mono)",
      scrollBeyondLastLine: false,
      tabSize: 2,
      ariaLabel: t("Diagram source"),
      wordWrap: "on",
    });
    editor.current = ed;
    // Test hook: read and replace the editor text the same way a user edit would.
    const hook = (window as unknown as { __vastitecture?: Record<string, unknown> }).__vastitecture;
    if (hook) hook.code = { get: () => ed.getValue(), set: (text: string) => (ed.focus(), ed.setValue(text)) };
    let timer: ReturnType<typeof setTimeout>;
    const apply = async () => {
      const seq = ++applySeqRef.current;
      try {
        const cmds = await formatRef.current.toCommands(viewId, ed.getValue());
        if (disposedRef.current || seq !== applySeqRef.current) return;
        setError(undefined);
        if (cmds.length) dispatch(cmds, t("Edit as code"));
      } catch (e) {
        if (disposedRef.current || seq !== applySeqRef.current) return;
        setError(e instanceof Error ? e.message : String(e));
      }
    };
    ed.onDidChangeModelContent(() => {
      if (programmatic.current || disposedRef.current) return;
      clearTimeout(timer);
      timer = setTimeout(() => void apply(), 450);
    });
    // Leaving the editor normalises the text back to the canonical form of the model.
    ed.onDidBlurEditorText(() => void refresh(true));
    return () => {
      disposedRef.current = true;
      clearTimeout(timer);
      editor.current = undefined;
      if (hook) delete hook.code;
      ed.dispose();
    };
  }, [viewId]);

  const refresh = async (force = false) => {
    const ed = editor.current;
    if (!ed || disposedRef.current || (!force && ed.hasTextFocus())) return;
    const seq = ++refreshSeqRef.current;
    try {
      const text = await formatRef.current.toText(viewId);
      if (disposedRef.current || seq !== refreshSeqRef.current || editor.current !== ed) return;
      if (text === ed.getValue()) return;
      programmatic.current = true;
      ed.setValue(text);
      programmatic.current = false;
      setError(undefined);
    } catch {
      programmatic.current = false;
    }
  };

  useEffect(() => {
    void refresh();
  }, [view, elements, relationships]);
  useEffect(() => {
    const m = editor.current?.getModel();
    if (m) monaco.editor.setModelLanguage(m, format.language);
    void refresh(true);
  }, [format.id]);
  useEffect(() => monaco.editor.setTheme(theme === "dark" ? "vastitecture-dark" : "vastitecture-light"), [theme]);

  return (
    <section className="panel chrome flex flex-col border-l" style={{ width, minWidth: 260, flex: "none" }} aria-label={t("Diagram as code")} data-testid="code-pane">
      <div className="flex items-center gap-2" style={{ padding: "4px 8px", borderBottom: "1px solid var(--border)" }}>
        <strong>{t("Code")}</strong>
        <select className="btn sm" aria-label={t("Language")} value={format.id} onChange={(e) => setFormatId(e.target.value)}>
          {formats.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
        <span className="muted" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{t("Edits apply as you type; undo works across text and canvas.")}</span>
        <IconButton
          size="sm"
          icon={Copy}
          label={t("Copy code")}
          onClick={() => editor.current && void navigator.clipboard.writeText(editor.current.getValue()).then(() => toast(t("Copied code"), "ok")).catch(() => {})}
        />
        <IconButton size="sm" icon={X} label={t("Close")} onClick={() => set({ codeOpen: false })} />
      </div>
      <div ref={host} style={{ flex: 1, minHeight: 0 }} />
      {error && <div role="alert" className="sev-error" style={{ padding: "4px 8px", borderTop: "1px solid var(--border)", fontSize: 12 }} data-testid="code-error">{error}</div>}
    </section>
  );
}
