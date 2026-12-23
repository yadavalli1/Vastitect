import { useEffect, useState } from "react";
import type { PluginManifest } from "@vastitecture/plugin-sdk";
import { loadInstalledPlugins, setApprover } from "./plugins";
import { app, set } from "./state";
import { isTauri } from "./platform";
import { Modal } from "./panels/Dialogs";
import { t } from "./i18n";
import { Button } from "./ui";

interface PendingApproval {
  key: string;
  origin: string;
  manifest: PluginManifest;
  resolvers: ((ok: boolean) => void)[];
}

const queue: PendingApproval[] = [];
const approvalListeners = new Set<() => void>();
const notify = () => {
  for (const l of approvalListeners) l();
};

setApprover(
  (manifest, origin, key) =>
    new Promise((resolve) => {
      const existing = queue.find((q) => q.key === key);
      if (existing) {
        existing.resolvers.push(resolve);
        return;
      }
      queue.push({ key, origin, manifest, resolvers: [resolve] });
      notify();
    }),
);

/** Shown before a plugin's code is ever run: queued so concurrent or dev-mode reloads never drop prompts. */
export function PluginApproval() {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    approvalListeners.add(l);
    return () => void approvalListeners.delete(l);
  }, []);
  const current = queue[0];
  if (!current) return null;
  const { manifest: m, origin } = current;
  const done = (ok: boolean) => {
    queue.shift();
    for (const r of current.resolvers) r(ok);
    notify();
  };
  const perms = m.permissions ?? {};
  return (
    <Modal
      title={t("Allow plugin “{name}”?", { name: m.name })}
      onClose={() => done(false)}
      footer={
        <>
          <Button onClick={() => done(false)}>{t("Don’t allow")}</Button>
          <Button variant="primary" onClick={() => done(true)}>{t("Allow")}</Button>
        </>
      }
    >
      <div data-testid="plugin-approval">
        <p>
          <strong>{m.name}</strong> {m.version} <span className="muted">({m.id}, {origin})</span>
        </p>
        {m.description && <p>{m.description}</p>}
        <p>{t("It runs in a sandbox and can only do what is listed here:")}</p>
        <ul className="prose-list">
          <li>{t("Adds: {capabilities}", { capabilities: m.capabilities.join(", ") })}</li>
          <li>{perms.network?.length ? t("Contacts these hosts when you run it: {hosts}", { hosts: perms.network.join(", ") }) : t("No network access")}</li>
          <li>{perms.fs?.length ? t("Reads files: {scopes}", { scopes: perms.fs.join(", ") }) : t("No file access beyond what you hand it")}</li>
          <li>{perms.secrets?.length ? t("Reads these secrets from the keychain: {names}", { names: perms.secrets.join(", ") }) : t("No access to stored secrets")}</li>
        </ul>
      </div>
    </Modal>
  );
}

export const workspaceRoot = () => {
  const label = app.getState().fsLabel;
  return isTauri && !label.startsWith("browser:") ? label : undefined;
};

/** Developer mode: reload plugins whose files changed on disk. */
let devTimer: ReturnType<typeof setInterval> | undefined;
let devPolling = false;
/** One look at the plugin folders at a time: one can take longer than the interval, for example while it asks for approval. */
async function pollPlugins() {
  if (devPolling) return;
  devPolling = true;
  try {
    await loadInstalledPlugins(workspaceRoot(), true);
  } catch (e) {
    console.error("Could not check the plugin folders", e);
  } finally {
    devPolling = false;
  }
}
export function setDevMode(on: boolean) {
  localStorage.setItem("vastitecture/dev", on ? "1" : "0");
  set({ devMode: on });
  clearInterval(devTimer);
  devTimer = undefined;
  if (on && isTauri) devTimer = setInterval(() => void pollPlugins(), 2000);
}

export function initDevMode() {
  if (app.getState().devMode) setDevMode(true);
}
