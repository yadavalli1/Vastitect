import { t } from "./i18n";

/** The build this app came from (#54): its release tag and commit, as CI or the local checkout set them. */
export function buildId(): string {
  const b = typeof __APP_BUILD__ !== "undefined" ? __APP_BUILD__ : { commit: "", tag: "" };
  const parts = [b.tag, b.commit && t("commit {commit}", { commit: b.commit })].filter(Boolean);
  return parts.length ? parts.join(", ") : t("build not identified");
}

/** "Vastitecture 0.8.2 (v0.8.2-dev.37, commit 1a2b3c4d5e6f)", as About shows and copies it. */
export const versionLine = () => `Vastitecture ${typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "?"} (${buildId()})`;
