import { buildId } from "./version";
const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface DiagnosticEntry {
  ts: string;
  level: "info" | "warn" | "error";
  message: string;
}

const MAX_ENTRIES = 200;
const entries: DiagnosticEntry[] = [];

/** Record a diagnostic event without secrets or model payloads. */
export function recordDiagnostic(level: "info" | "warn" | "error", message: string) {
  const clean = message.replace(/\r?\n/g, " ").slice(0, 2000);
  entries.push({ ts: new Date().toISOString(), level, message: clean });
  if (entries.length > MAX_ENTRIES) entries.shift();
  if (isTauri) {
    void import("@tauri-apps/api/core")
      .then(({ invoke }) => invoke("log_event", { level, message: clean }))
      .catch(() => {});
  }
}

export function recentDiagnostics(): DiagnosticEntry[] {
  return [...entries];
}

export async function collectDiagnostics(summary?: Record<string, unknown>): Promise<string> {
  const lines: string[] = [
    `Vastitecture Diagnostics (${new Date().toISOString()})`,
    `Version: ${typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "unknown"} (${buildId()})`,
    `Platform: ${typeof navigator !== "undefined" ? navigator.platform : "unknown"}`,
    `UserAgent: ${typeof navigator !== "undefined" ? navigator.userAgent : "unknown"}`,
    `Runtime: ${isTauri ? "tauri-desktop" : "web"}`,
  ];
  if (summary) lines.push(`Summary: ${JSON.stringify(summary)}`);
  lines.push("", "--- Client Events ---");
  for (const e of entries) lines.push(`[${e.ts}] [${e.level}] ${e.message}`);
  if (isTauri) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const native = await invoke<{ os: string; arch: string; version: string; log_tail: string }>("get_diagnostics");
      lines.push("", `--- Native (${native.os}/${native.arch} v${native.version}) ---`);
      if (native.log_tail.trim()) lines.push(native.log_tail.trim());
    } catch (e) {
      lines.push("", `--- Native diagnostics unavailable: ${e instanceof Error ? e.message : String(e)} ---`);
    }
  }
  return lines.join("\n");
}
