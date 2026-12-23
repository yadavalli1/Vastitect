import { useSyncExternalStore } from "react";
import { installInBrowser, loadInstalledPlugins, loaded, pluginsVersion, reloadPlugin, subscribePlugins, uninstall } from "../plugins";
import { setDevMode, workspaceRoot } from "../pluginHostUi";
import { toast, useApp } from "../state";
import { pickFiles } from "../platform";
import { t } from "../i18n";
import { Puzzle } from "lucide-react";
import { PageHeader } from "../ui";

export function PluginsPage() {
  useSyncExternalStore(subscribePlugins, pluginsVersion);
  const devMode = useApp((s) => s.devMode);
  const list = [...loaded.values()];
  const failed = (e: unknown) => toast(e instanceof Error ? e.message : String(e), "danger");
  const row = (p: (typeof list)[number]) => {
    const h = p.host.plugins.get(p.manifest.id)!;
    const perms = p.manifest.permissions ?? {};
    return (
      <tr key={p.manifest.id} data-plugin={p.manifest.id}>
        <td style={{ minWidth: 200, padding: "8px 10px" }}><strong>{p.manifest.name}</strong><div className="faint mono" style={{ fontSize: 11 }}>{p.manifest.id} · {p.manifest.version}</div></td>
        <td style={{ whiteSpace: "nowrap" }}>{p.origin === "builtin" ? t("Built-in") : p.origin === "user" ? t("User folder") : p.origin === "workspace" ? t("Workspace folder") : t("Browser storage")}</td>
        <td><span className={`badge ${h.status === "active" ? "ok" : h.status === "failed" ? "danger" : ""}`}>{h.status === "active" ? t("Active") : h.status === "loading" ? t("Loading…") : t("Failed: {error}", { error: h.error ?? "" })}</span></td>
        <td style={{ fontSize: 12, padding: "8px 10px" }}>{h.registered.map((r) => `${r.kind}: ${r.id}`).join(", ")}</td>
        <td style={{ fontSize: 12, padding: "8px 10px" }} className="muted">{[perms.network?.length ? `network: ${perms.network.join(", ")}` : "", perms.fs?.length ? `files: ${perms.fs.join(", ")}` : "", perms.secrets?.length ? `secrets: ${perms.secrets.join(", ")}` : ""].filter(Boolean).join(" · ") || <span className="muted">{t("none")}</span>}</td>
        <td>
          {p.origin !== "builtin" && (
            <span className="flex gap-1">
              <button className="btn" onClick={() => void reloadPlugin(p.manifest.id).catch(failed)}>{t("Reload")}</button>
              <button className="btn" onClick={() => uninstall(p.manifest.id)}>{p.origin === "browser" ? t("Remove") : t("Unload")}</button>
            </span>
          )}
        </td>
      </tr>
    );
  };
  return (
    <div className="page" data-testid="plugins-page">
      <PageHeader icon={Puzzle} title={t("Plugins")} description={t("Every notation, importer, exporter and connector is a plugin. Built-ins and third-party plugins use the same API and run in sandboxed workers. To install one, drop its folder into ~/.vastitecture/plugins or the workspace's .vastitecture/plugins, then press Rescan.")} />
      <div className="flex gap-2 items-center" style={{ marginBottom: 10 }}>
        <button className="btn" onClick={() => void loadInstalledPlugins(workspaceRoot()).then(() => toast(t("Plugin folders rescanned"))).catch(failed)}>{t("Rescan plugin folders")}</button>
        <button className="btn" onClick={async () => {
          const files = await pickFiles(".json,.js,.mjs", true);
          const manifest = files.find((f) => f.name === "plugin.json");
          if (!manifest?.text) return toast(t("Select the plugin's plugin.json and its entry file together"));
          try {
            const parsed = JSON.parse(manifest.text) as { entry?: string };
            const entryName = parsed.entry ?? "index.js";
            const code = files.find((f) => f.name === entryName.replace(/^.*\//, ""));
            if (!code?.text) return toast(t("Select the plugin's plugin.json and its entry file together"));
            await installInBrowser(manifest.text, code.text);
          } catch (e) {
            failed(e);
          }
        }}>{t("Install from files…")}</button>
        <label className="flex items-center gap-2" style={{ marginLeft: 12 }}>
          <input type="checkbox" checked={devMode} onChange={(e) => setDevMode(e.target.checked)} /> {t("Developer mode (hot-reload plugin folders)")}
        </label>
      </div>
      <table className="data-table">
        <thead><tr><th>{t("Plugin")}</th><th>{t("From")}</th><th>{t("Status")}</th><th>{t("Provides")}</th><th>{t("Permissions")}</th><th /></tr></thead>
        <tbody>{list.filter((p) => p.origin !== "builtin").map(row)}{list.filter((p) => p.origin === "builtin").map(row)}</tbody>
      </table>
    </div>
  );
}
