import { useEffect, useMemo, useRef, useState } from "react";
import "monaco-editor/esm/vs/editor/edcore.main";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import "monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { alignRoundTrip, codeToCommands, roundTripAnchor, syncViewFromPatch, type RoundTripAnchor, viewToCode, type Command, type Id } from "@vastitecture/core";
import { app, currentWorkspaceSession, dispatch, model, registry, set, toast, useApp, useModel, useRegistryVersion } from "../state";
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
  toCommands(viewId: Id, text: string, session: RoundTripSession): Promise<Edit> | Edit;
}
/** Commands for an edit, and what to do once they are applied. */
interface Edit {
  commands: Command[];
  applied?: () => void;
}
/** Per editor: the text an edit is compared with (cleared whenever the editor shows the model's text again). */
interface RoundTripSession {
  anchor?: RoundTripAnchor;
}

function formatsFor(notation: string): Format[] {
  const out: Format[] = [
    { id: "yaml", label: "YAML", language: "yaml", toText: (v) => viewToCode(model.state, v), toCommands: (v, text) => ({ commands: codeToCommands(model.state, v, text, sizeOf) }) },
  ];
  for (const e of registry.exporters.values()) {
    const imp = e.roundTripWith ? registry.importers.get(e.roundTripWith) : undefined;
    if (e.scope !== "view" || !imp || (e.notations && !e.notations.includes(notation))) continue;
    out.push({
      id: e.id,
      label: e.label.replace(/\s*\(.*\)$/, ""),
      language: e.language ?? "plaintext",
      toText: async (v) => String(await e.export(model.state, { view: v })),
      toCommands: async (v, text, session) => {
        // An edit is compared with the text it was made from (the anchor), so a declaration keeps its
        // element, only what changed in the text changes in the model, and what the language cannot
        // express is left alone.
        const ws = model.state;
        const name = "editor." + e.extension;
        session.anchor ??= roundTripAnchor(ws, v, await imp.import({ name, text: String(await e.export(ws, { view: v })) }, ws));
        const edited = await imp.import({ name, text }, ws);
        const { patch, hints, representable } = alignRoundTrip(ws, v, session.anchor, edited);
        return {
          commands: syncViewFromPatch(ws, v, patch, sizeOf, { hints, representable }),
          // From now on the edited text is the anchor, keyed on the model as it is after the edit.
          applied: () => (session.anchor = roundTripAnchor(model.state, v, edited, hints)),
        };
      },
    });
  }
  return out;
}

/** Split view: text on one side, canvas on the other, synced both ways. */
export default function CodePane({ viewId, width = 420 }: { viewId: Id; width?: number }) {
  const regVersion = useRegistryVersion();
  const view = useModel((ws) => ws.views[viewId]);
  const elements = useModel((ws) => ws.elements);
  const relationships = useModel((ws) => ws.relationships);
  const theme = useApp((s) => s.theme);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>();
  const programmatic = useRef(false);
  const disposedRef = useRef(false);
  const refreshSeqRef = useRef(0);
  const sessionRef = useRef<RoundTripSession>({});
  const flushRef = useRef<() => Promise<void>>();
  const [formatId, setFormatId] = useState("yaml");
  const [error, setError] = useState<string>();
  const formats = useMemo(() => formatsFor(view?.notation ?? ""), [view?.notation, regVersion]);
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
      language: formatRef.current.language,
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
    // An edit waits a moment for more typing. It keeps the language it was typed in, which may be changed
    // before it is applied.
    let waiting: { timer: ReturnType<typeof setTimeout>; format: Format; session: RoundTripSession } | undefined;
    let lastApply = Promise.resolve();
    let applySeq = 0;
    const apply = async (format: Format, session: RoundTripSession, leaving: boolean) => {
      const seq = ++applySeq;
      const text = ed.getValue();
      const workspace = currentWorkspaceSession();
      try {
        const edit = await format.toCommands(viewId, text, session);
        if (seq !== applySeq || workspace !== currentWorkspaceSession() || !model.state.views[viewId]) return;
        if (!disposedRef.current) setError(undefined);
        if (edit.commands.length) dispatch(edit.commands, t("Edit as code"));
        edit.applied?.();
      } catch (e) {
        if (seq !== applySeq) return;
        const message = e instanceof Error ? e.message : String(e);
        // The text is about to go, and an error in the pane would go with it.
        if (leaving) toast(t("The last code edit was not applied: {error}", { error: message }), "warn");
        else setError(message);
      }
    };
    /** Apply an edit that is still waiting, now. */
    const flush = (leaving = true) => {
      if (waiting) {
        const { timer, format, session } = waiting;
        clearTimeout(timer);
        waiting = undefined;
        lastApply = apply(format, session, leaving);
      }
      return lastApply;
    };
    flushRef.current = flush;
    let closed = false;
    ed.onDidChangeModelContent(() => {
      if (programmatic.current || closed) return;
      clearTimeout(waiting?.timer);
      waiting = { timer: setTimeout(() => void flush(false), 450), format: formatRef.current, session: sessionRef.current };
    });
    // Leaving the editor normalises the text back to the canonical form of the model.
    ed.onDidBlurEditorText(() => void flush().then(() => refresh(true)));
    return () => {
      closed = true;
      void flush();
      disposedRef.current = true;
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
      sessionRef.current = {};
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
    // An edit in the previous language is applied before the text is replaced.
    void flushRef.current?.().then(() => {
      sessionRef.current = {};
      return refresh(true);
    });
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
