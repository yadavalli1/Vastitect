import { t } from "./i18n";

/** The newest version, or undefined if this is it. Throws when this build cannot check. */
export async function checkForUpdate() {
  const { invoke } = await import("@tauri-apps/api/core");
  // A build without the key that updates are checked against cannot install any.
  if (!(await invoke<boolean>("updates_available"))) throw new Error(t("automatic updates are not set up in this build. Get new versions from https://github.com/yadavalli1/Vastitect/releases"));
  const { check } = await import("@tauri-apps/plugin-updater");
  return (await check()) ?? undefined;
}
