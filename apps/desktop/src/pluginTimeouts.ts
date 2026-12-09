import { useSyncExternalStore } from "react";
import type { Capability } from "@vastitecture/plugin-sdk";

/** User-chosen limits, in seconds, for how long a plugin call may run. 0 means no limit. */
export interface PluginTimeouts {
  /** Validators, panels, notations, layouts and themes: calls that should return quickly. */
  quick: number;
  /** Connectors, importers and exporters: calls that page through remote APIs or large files. */
  long: number;
}

const KEY = "vastitecture/plugin-timeouts";
export const DEFAULT_PLUGIN_TIMEOUTS: PluginTimeouts = { quick: 30, long: 300 };
const LONG_RUNNING = new Set<Capability>(["connector", "importer", "exporter"]);
/** One day: anything above is treated as a typo rather than a wish. */
const MAX_SECONDS = 86_400;

const clean = (v: unknown, fallback: number) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), MAX_SECONDS) : fallback;
};

function read(): PluginTimeouts {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<PluginTimeouts>;
    return { quick: clean(raw.quick, DEFAULT_PLUGIN_TIMEOUTS.quick), long: clean(raw.long, DEFAULT_PLUGIN_TIMEOUTS.long) };
  } catch {
    return { ...DEFAULT_PLUGIN_TIMEOUTS };
  }
}

let current = read();
const listeners = new Set<() => void>();

export const pluginTimeouts = {
  get: () => current,
  set(patch: Partial<PluginTimeouts>) {
    current = { quick: clean(patch.quick ?? current.quick, current.quick), long: clean(patch.long ?? current.long, current.long) };
    localStorage.setItem(KEY, JSON.stringify(current));
    for (const l of listeners) l();
  },
  reset() {
    pluginTimeouts.set(DEFAULT_PLUGIN_TIMEOUTS);
  },
};

/** Passed to every PluginHost: read on each call, so a changed setting applies without reloading plugins. */
export const callTimeoutMs = (capability: Capability) => (LONG_RUNNING.has(capability) ? current.long : current.quick) * 1000;

export function usePluginTimeouts() {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => current,
  );
}
