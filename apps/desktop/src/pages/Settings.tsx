import { useEffect, useRef, useState } from "react";
import { testConnection } from "@vastitecture/ai";
import { aiFetch, aiSettings, useAiSettings } from "../ai";
import { collectDiagnostics } from "../diagnostics";
import { isTauri, saveFile, secrets } from "../platform";
import { setDevMode } from "../pluginHostUi";
import { DEFAULT_PLUGIN_TIMEOUTS, pluginTimeouts, usePluginTimeouts } from "../pluginTimeouts";
import { model, setTheme, toast, useApp } from "../state";
import { checkForUpdate } from "../updates";
import { t } from "../i18n";
import { ClipboardCopy, Download, KeyRound, Monitor, Moon, RefreshCw, Settings as SettingsIcon, Sun, Wifi } from "lucide-react";
import { PageHeader } from "../ui";

export function SettingsPage() {
  const ai = useAiSettings();
  const timeouts = usePluginTimeouts();
  const themePref = useApp((s) => s.themePref);
  const devMode = useApp((s) => s.devMode);
  const [key, setKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [keyError, setKeyError] = useState<string>();
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string }>();
  const [diagStatus, setDiagStatus] = useState<string>();
  const [updateStatus, setUpdateStatus] = useState<string>();
  const [pendingUpdate, setPendingUpdate] = useState<{ version: string; install(): Promise<void> }>();
  const testAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    void aiSettings
      .hasKey()
      .then(setHasKey)
      .catch((e) => setKeyError(e instanceof Error ? e.message : String(e)));
    return () => testAbort.current?.abort();
  }, []);

  const runTest = async () => {
    setTesting(true);
    setTestResult(undefined);
    const ac = new AbortController();
    testAbort.current = ac;
    try {
      const apiKey = key || (await secrets.get("ai-api-key").catch(() => undefined));
      const res = await testConnection({ baseUrl: ai.baseUrl, apiKey }, aiFetch, ac.signal);
      // Cancelled by the user: that is not a failed test.
      if (ac.signal.aborted) return;
      if (res.ok) {
        setTestResult({
          ok: true,
          text: res.modelsCount !== undefined
            ? t("Connected ({ms} ms, {count} models)", { ms: res.latencyMs, count: res.modelsCount })
            : t("Connected ({ms} ms)", { ms: res.latencyMs }),
        });
      } else {
        setTestResult({ ok: false, text: res.error ?? t("Connection failed") });
      }
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      setTestResult({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      testAbort.current = null;
      setTesting(false);
    }
  };

  const diagPayload = () =>
    collectDiagnostics({
      elements: Object.keys(model.state.elements).length,
      relationships: Object.keys(model.state.relationships).length,
      views: Object.keys(model.state.views).length,
    });

  return (
    <div className="page" style={{ maxWidth: 760 }} data-testid="settings-page">
      <PageHeader icon={SettingsIcon} title={t("Settings")} description={t("Preferences for this computer. Workspace settings live in vastitecture.yaml.")} />
      <section className="card card-pad stack">
        <h3 style={{ marginTop: 0 }}>{t("Appearance")}</h3>
        <div className="flex items-center gap-3">
          <span className="muted" style={{ width: 120 }}>{t("Theme")}</span>
          <div className="tabs" role="radiogroup" aria-label={t("Theme")}>
            {(
              [
                ["light", t("Light"), Sun],
                ["dark", t("Dark"), Moon],
                ["system", t("System"), Monitor],
              ] as const
            ).map(([x, label, Icon]) => (
              <button key={x} type="button" role="radio" aria-checked={themePref === x} className={themePref === x ? "seg on" : "seg"} onClick={() => setTheme(x)}>
                <Icon size={14} strokeWidth={1.8} aria-hidden /> {label}
              </button>
            ))}
          </div>
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={devMode} onChange={(e) => setDevMode(e.target.checked)} /> {t("Plugin developer mode")}</label>
        <p className="hint" style={{ marginTop: -6, marginLeft: 22 }}>{t("Reload plugins from their folders when their files change, and show plugin errors in full.")}</p>
      </section>
      <section className="card card-pad stack" style={{ marginTop: 16 }} data-testid="plugin-timeouts">
        <h3 style={{ marginTop: 0 }}>{t("Plugin time limits")}</h3>
        <p className="muted" style={{ margin: 0 }}>{t("How long a plugin may run before Vastitecture stops waiting for it. Raise these if large syncs or imports time out. 0 means no limit.")}</p>
        <div className="flex items-center gap-3">
          <label className="muted" style={{ width: 240 }} htmlFor="timeout-long">{t("Connectors, importers and exporters")}</label>
          <input id="timeout-long" className="input" type="number" min={0} step={30} style={{ width: 110 }} value={timeouts.long} onChange={(e) => pluginTimeouts.set({ long: Number(e.target.value) })} />
          <span className="muted">{t("seconds")}</span>
        </div>
        <div className="flex items-center gap-3">
          <label className="muted" style={{ width: 240 }} htmlFor="timeout-quick">{t("Other plugin calls")}</label>
          <input id="timeout-quick" className="input" type="number" min={0} step={5} style={{ width: 110 }} value={timeouts.quick} onChange={(e) => pluginTimeouts.set({ quick: Number(e.target.value) })} />
          <span className="muted">{t("seconds")}</span>
        </div>
        {(timeouts.long !== DEFAULT_PLUGIN_TIMEOUTS.long || timeouts.quick !== DEFAULT_PLUGIN_TIMEOUTS.quick) && (
          <div>
            <button type="button" className="btn" onClick={() => pluginTimeouts.reset()}>{t("Reset to defaults")}</button>
          </div>
        )}
      </section>
      <section className="card card-pad" style={{ marginTop: 16 }}>
        <div className="flex items-center gap-2">
          <h3 style={{ margin: 0, flex: 1 }}>{t("AI assistant")}</h3>
          <span className={`badge${ai.enabled ? " ok" : ""}`}>{ai.enabled ? t("On") : t("Off")}</span>
        </div>
        <p className="muted" style={{ marginTop: 6 }}>
          {t("Optional and off by default. Vastitecture is fully usable without it. When on, it sends the parts of the model you ask about to the endpoint below, only when you run an assistant action. Every change it proposes is shown as a diff before anything is applied.")}
        </p>
        <label className="flex items-center gap-2"><input type="checkbox" checked={ai.enabled} onChange={(e) => aiSettings.set({ enabled: e.target.checked })} /> {t("Enable the assistant")}</label>
        <label className="label" htmlFor="ai-url">{t("OpenAI-compatible base URL")}</label>
        <input id="ai-url" className="input" value={ai.baseUrl} onChange={(e) => aiSettings.set({ baseUrl: e.target.value })} placeholder={t("https://api.openai.com/v1")} />
        <p className="hint">{t("Examples: http://localhost:11434/v1 (Ollama), http://localhost:4000/v1 (LiteLLM), https://api.openai.com/v1")}</p>
        <label className="label" htmlFor="ai-model">{t("Model")}</label>
        <input id="ai-model" className="input" value={ai.model} onChange={(e) => aiSettings.set({ model: e.target.value })} />
        <label className="label" htmlFor="ai-key">{t("API key")}</label>
        <div className="flex gap-2">
          <input id="ai-key" className="input" type="password" autoComplete="off" value={key} placeholder={hasKey ? t("A key is stored") : t("Not needed for local models")} onChange={(e) => setKey(e.target.value)} />
          <button
            type="button"
            className="btn"
            disabled={!key}
            onClick={async () => {
              setKeyError(undefined);
              try {
                await aiSettings.setKey(key);
                setKey("");
                setHasKey(true);
              } catch (e) {
                setKeyError(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            {t("Save key")}
          </button>
          {hasKey && (
            <button
              type="button"
              className="btn danger"
              onClick={async () => {
                setKeyError(undefined);
                try {
                  await aiSettings.setKey("");
                  setHasKey(false);
                } catch (e) {
                  setKeyError(e instanceof Error ? e.message : String(e));
                }
              }}
            >
              {t("Remove key")}
            </button>
          )}
        </div>
        {keyError && <p role="alert" className="callout danger" style={{ marginTop: 8 }}>{keyError}</p>}
        <p className="hint flex items-center gap-1"><KeyRound size={12} strokeWidth={1.8} aria-hidden /> {isTauri ? t("The key is stored in your operating system's keychain.") : t("In the browser build the key is kept in memory for this session only. Use the desktop app to store it in the OS keychain.")}</p>
        <div className="flex items-center gap-2 mt-3">
          <button type="button" className="btn" disabled={testing || !ai.baseUrl.trim()} onClick={() => void runTest()}>
            <Wifi size={14} strokeWidth={1.8} aria-hidden /> {testing ? t("Testing…") : t("Test connection")}
          </button>
          {testing && (
            <button type="button" className="btn" onClick={() => testAbort.current?.abort()}>
              {t("Cancel")}
            </button>
          )}
          {testResult && (
            <span role="status" className={testResult.ok ? "badge ok" : "sev-error"} data-testid="ai-test-result">
              {testResult.text}
            </span>
          )}
        </div>
      </section>
      <section className="card card-pad" style={{ marginTop: 16 }}>
        <h3 style={{ marginTop: 0 }}>{t("Diagnostics & Updates")}</h3>
        <div className="flex items-center gap-2" style={{ flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const text = await diagPayload();
              try {
                await navigator.clipboard.writeText(text);
                setDiagStatus(t("Copied diagnostics"));
                toast(t("Copied diagnostics"), "ok");
              } catch {
                setDiagStatus(t("Diagnostics collected ({bytes} bytes)", { bytes: text.length }));
              }
            }}
          >
            <ClipboardCopy size={14} strokeWidth={1.8} aria-hidden /> {t("Copy diagnostics")}
          </button>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              await saveFile("vastitecture-diagnostics.txt", await diagPayload(), "text/plain");
              setDiagStatus(t("Exported diagnostics"));
            }}
          >
            <Download size={14} strokeWidth={1.8} aria-hidden /> {t("Export diagnostics")}
          </button>
          {isTauri && (
            <button
              type="button"
              className="btn"
              onClick={async () => {
                setUpdateStatus(t("Checking for updates…"));
                setPendingUpdate(undefined);
                try {
                  const update = await checkForUpdate();
                  if (!update) {
                    setUpdateStatus(t("You are up to date."));
                    return;
                  }
                  setUpdateStatus(t("Update {version} is available.", { version: update.version }));
                  setPendingUpdate({
                    version: update.version,
                    install: async () => {
                      setUpdateStatus(t("Downloading version {version}…", { version: update.version }));
                      await update.downloadAndInstall();
                      setUpdateStatus(t("Version {version} is installed. Restart Vastitecture to use it.", { version: update.version }));
                      setPendingUpdate(undefined);
                    },
                  });
                } catch (e) {
                  setUpdateStatus(t("Could not check for updates: {error}", { error: e instanceof Error ? e.message : String(e) }));
                }
              }}
            >
              <RefreshCw size={14} strokeWidth={1.8} aria-hidden /> {t("Check for updates")}
            </button>
          )}
          {pendingUpdate && (
            <button type="button" className="btn primary" onClick={() => void pendingUpdate.install().catch((e) => setUpdateStatus(e instanceof Error ? e.message : String(e)))}>
              {t("Download & install")}
            </button>
          )}
        </div>
        {diagStatus && <p role="status" className="muted mt-2" data-testid="diag-status" style={{ marginBottom: 0 }}>{diagStatus}</p>}
        {updateStatus && <p role="status" className="muted mt-2" style={{ marginBottom: 0 }}>{updateStatus}</p>}
      </section>
    </div>
  );
}
