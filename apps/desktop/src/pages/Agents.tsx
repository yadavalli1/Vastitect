import { useMemo, useState } from "react";
import { Bot, Check, ClipboardCopy, Download, FileCheck2, PackagePlus } from "lucide-react";
import { SKILL_FILES, SKILL_NAME, applySpec, describe, parseSpec, patchIsEmpty, specPatch, specToYaml } from "@vastitecture/spec";
import { registry } from "../plugins";
import { model, set, toast, useApp, useModel } from "../state";
import { isTauri, saveFile } from "../platform";
import { t } from "../i18n";
import { Button, PageHeader, Tabs } from "../ui";

const EXAMPLE = SKILL_FILES["examples/c4-system.yaml"];
const RELEASES = "https://github.com/yadavalli1/Vastitect/releases/latest";

/** The result of checking a spec: its errors, or a summary of what it would change. */
type Checked = { errors: string[]; summary?: string };

/**
 * Working with AI agents. Agents such as Claude Code, Codex or Cursor create and change models by
 * writing a model spec, a short name-based YAML format, and applying it with the command-line tool or
 * MCP server. The same specs can be pasted here; they arrive as a diff in the review dialog, like any
 * other AI change.
 */
export function AgentsPage() {
  const ws = useModel((w) => w);
  const fsLabel = useApp((s) => s.fsLabel);
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<Checked>();
  const [tab, setTab] = useState<"skill" | "mcp" | "cli">("skill");
  const folder = isTauri && !fsLabel.startsWith("browser:") ? fsLabel : "/path/to/architecture";
  const current = useMemo(() => specToYaml(describe(ws)), [ws]);

  const run = (review: boolean) => {
    let spec;
    try {
      spec = parseSpec(text);
    } catch (e) {
      return setChecked({ errors: [t("The spec is not valid YAML or JSON: {error}", { error: e instanceof Error ? e.message : String(e) })] });
    }
    const r = applySpec(model.state, spec, registry);
    if (r.errors.length) return setChecked({ errors: r.errors });
    const { patch, settings } = specPatch(model.state, r.workspace);
    const s = r.summary;
    const summary = t("{added} element(s) added, {updated} updated, {relationships} relationship(s), {views} view(s)", {
      added: s.elements.added.length,
      updated: s.elements.updated.length,
      relationships: s.relationships.added + s.relationships.updated,
      views: s.views.added.length + s.views.updated.length,
    });
    setChecked({ errors: [], summary });
    if (!review) return;
    if (patchIsEmpty(patch) && !settings) return toast(t("The spec matches the model already: nothing to change"));
    patch.report = [summary, ...(settings?.rules ? [t("Architecture rules in vastitecture.yaml are replaced or extended")] : []), ...(settings?.name ? [t("The workspace is renamed to {name}", { name: settings.name })] : [])];
    set({ review: { title: t("Apply model spec"), patch, settings, layoutViews: [] } });
  };

  const installSkill = async (target: "claude" | "codex") => {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const dir = await invoke<string>("install_skill", { target });
      toast(t("Skill installed in {path}", { path: dir }));
    } catch (e) {
      toast(t("Could not install the skill: {error}", { error: String(e) }));
    }
  };
  const downloadSkill = async () => {
    const { zip } = await import("@vastitecture/io-formats");
    await saveFile(`${SKILL_NAME}.zip`, zip(Object.fromEntries(Object.entries(SKILL_FILES).map(([p, text]) => [`${SKILL_NAME}/${p}`, text]))), "application/zip");
  };
  const copy = (s: string) => navigator.clipboard.writeText(s).then(() => toast(t("Copied")), () => toast(t("Could not copy")));
  const mcpJson = JSON.stringify({ mcpServers: { vastitecture: { command: "node", args: ["/path/to/vastitecture.mjs", "mcp", folder] } } }, null, 2);

  return (
    <div className="page" data-testid="agents-page">
      <PageHeader
        icon={Bot}
        title={t("AI agents")}
        description={t("Let Claude Code, Codex, Cursor or another AI agent create and change this model. Agents write a model spec, a short YAML file that names elements, relationships and views, and apply it with the command-line tool or MCP server. Every spec is checked against the notations, and changes made here go through the review dialog.")}
      />

      <section className="card card-pad" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>{t("Apply a model spec")}</h3>
        <p className="muted" style={{ marginTop: 0 }}>{t("Paste a spec an agent wrote, or write one yourself. Elements are matched by name, new views are laid out automatically, and nothing changes until you apply it in the review.")}</p>
        <textarea
          className="input"
          aria-label={t("Model spec")}
          spellCheck={false}
          style={{ width: "100%", minHeight: 220, fontFamily: "var(--mono)", fontSize: 12 }}
          value={text}
          placeholder={EXAMPLE}
          onChange={(e) => (setText(e.target.value), setChecked(undefined))}
        />
        <div className="flex gap-2 mt-4" style={{ flexWrap: "wrap" }}>
          <Button variant="primary" icon={FileCheck2} disabled={!text.trim()} onClick={() => run(true)}>{t("Review changes")}</Button>
          <Button icon={Check} disabled={!text.trim()} onClick={() => run(false)}>{t("Check")}</Button>
          <Button onClick={() => (setText(EXAMPLE), setChecked(undefined))}>{t("Insert example")}</Button>
        </div>
        {checked && (
          <div role="status" data-testid="spec-result" style={{ marginTop: 12 }}>
            {checked.errors.length ? (
              <>
                <p className="sev-error" style={{ margin: "0 0 4px" }}>{t("{count} problem(s). Nothing was changed.", { count: checked.errors.length })}</p>
                <ul className="prose-list" style={{ margin: 0, fontSize: 12 }}>{checked.errors.map((e) => <li key={e}>{e}</li>)}</ul>
              </>
            ) : (
              <p style={{ margin: 0 }}>{t("Valid: {summary}", { summary: checked.summary ?? "" })}</p>
            )}
          </div>
        )}
      </section>

      <section className="card card-pad" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>{t("Connect an agent")}</h3>
        <Tabs<"skill" | "mcp" | "cli"> label={t("How to connect")} value={tab} onChange={setTab} tabs={[["skill", t("Skill")], ["mcp", t("MCP server")], ["cli", t("Command line")]]} />
        {tab === "skill" && (
          <div style={{ marginTop: 12 }}>
            <p style={{ marginTop: 0 }}>{t("The skill teaches an agent the spec format, which notation answers which question, and the commands to run. Claude Code and Codex load it automatically when you ask for a model.")}</p>
            <div className="flex gap-2" style={{ flexWrap: "wrap" }}>
              {isTauri && <Button variant="primary" icon={PackagePlus} onClick={() => void installSkill("claude")}>{t("Install for Claude Code")}</Button>}
              {isTauri && <Button icon={PackagePlus} onClick={() => void installSkill("codex")}>{t("Install for Codex")}</Button>}
              <Button icon={Download} onClick={() => void downloadSkill()}>{t("Download the skill (.zip)")}</Button>
            </div>
            <p className="hint">{t("Installing replaces an earlier copy of the skill. For other tools, unzip it into their skills folder, or point their instructions file (AGENTS.md, .cursor/rules) at its SKILL.md.")}</p>
          </div>
        )}
        {tab === "mcp" && (
          <div style={{ marginTop: 12 }}>
            <p style={{ marginTop: 0 }}>{t("Chat apps and editors that use MCP (Claude Desktop, Cursor, Codex, Claude Code) can call the model tools directly. The server reads and writes only inside the folder you give it. Download vastitecture.mjs from the latest release and add this to the tool's MCP settings:")}</p>
            <pre className="code-block" data-testid="mcp-config" style={{ whiteSpace: "pre-wrap" }}>{mcpJson}</pre>
            <div className="flex gap-2" style={{ flexWrap: "wrap" }}>
              <Button icon={ClipboardCopy} onClick={() => void copy(mcpJson)}>{t("Copy")}</Button>
              <a className="btn" href={RELEASES} target="_blank" rel="noreferrer">{t("Get vastitecture.mjs")}</a>
            </div>
            <p className="hint">{t("Claude Code: claude mcp add vastitecture -- node /path/to/vastitecture.mjs mcp {folder}", { folder })}</p>
          </div>
        )}
        {tab === "cli" && (
          <div style={{ marginTop: 12 }}>
            <p style={{ marginTop: 0 }}>{t("Agents that run shell commands use the command-line tool, a single file that runs on Node 20 or later:")}</p>
            <pre className="code-block" style={{ whiteSpace: "pre-wrap" }}>{`node vastitecture.mjs types\nnode vastitecture.mjs show ${folder}\nnode vastitecture.mjs apply ${folder} spec.yaml --dry-run\nnode vastitecture.mjs apply ${folder} spec.yaml\nnode vastitecture.mjs check ${folder}`}</pre>
            <a className="btn" href={RELEASES} target="_blank" rel="noreferrer">{t("Get vastitecture.mjs")}</a>
          </div>
        )}
      </section>

      <section className="card card-pad">
        <h3 style={{ marginTop: 0 }}>{t("This model as a spec")}</h3>
        <p className="muted" style={{ marginTop: 0 }}>{t("Give this to an agent so it knows what already exists, or edit it and paste it back above.")}</p>
        <div className="flex gap-2" style={{ marginBottom: 8 }}>
          <Button icon={ClipboardCopy} onClick={() => void copy(current)}>{t("Copy")}</Button>
          <Button icon={Download} onClick={() => void saveFile(`${ws.name.replace(/[^\w.-]+/g, "-") || "model"}.spec.yaml`, current, "text/yaml")}>{t("Download")}</Button>
          <Button onClick={() => (setText(current), setChecked(undefined), window.scrollTo({ top: 0 }))}>{t("Edit above")}</Button>
        </div>
        <pre className="code-block" data-testid="model-spec" tabIndex={0} aria-label={t("This model as a spec")} style={{ maxHeight: 320, overflow: "auto" }}>{current}</pre>
      </section>
    </div>
  );
}
