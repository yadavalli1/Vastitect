import { contentHash, fromFiles, toFiles, type FileMap, type Workspace } from "@vastitecture/core";
import { recordDiagnostic } from "./diagnostics";

/**
 * Saved versions: snapshots of a workspace kept on this computer (IndexedDB in the app's own
 * storage, never in the workspace folder), so earlier states can be compared and restored after
 * the app is restarted, including edits that could not be written to the folder.
 */
export type VersionReason = "session-start" | "autosave" | "unsaved" | "before-restore" | "session-end";

export interface VersionMeta {
  id: number;
  /** Which workspace: "folder:<path>" or "store:<name>". */
  key: string;
  at: number;
  reason: VersionReason;
  session: string;
  hash: string;
  counts: { elements: number; relationships: number; views: number };
}
interface VersionRecord extends VersionMeta {
  files: FileMap;
}

/** Versions kept per workspace; the oldest go first. */
export const MAX_VERSIONS = 40;
/** At most one autosave version this often, however often the folder is written. */
export const AUTOSAVE_VERSION_EVERY_MS = 5 * 60_000;

const DB = "vastitecture-versions";
const STORE = "versions";
export const SESSION_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

let dbPromise: Promise<IDBDatabase | undefined> | undefined;
/** Used when IndexedDB is unavailable (private windows, some test runners): versions last for the session. */
const memory: VersionRecord[] = [];
let memoryId = 1;

function open(): Promise<IDBDatabase | undefined> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(undefined);
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
        store.createIndex("key", "key");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        recordDiagnostic("warn", `Saved versions unavailable: ${req.error?.message ?? "IndexedDB failed"}`);
        resolve(undefined);
      };
    } catch (e) {
      recordDiagnostic("warn", `Saved versions unavailable: ${e instanceof Error ? e.message : String(e)}`);
      resolve(undefined);
    }
  });
  return dbPromise;
}

const done = <T>(req: IDBRequest<T>) => new Promise<T>((res, rej) => ((req.onsuccess = () => res(req.result)), (req.onerror = () => rej(req.error))));

async function all(key: string): Promise<VersionRecord[]> {
  const db = await open();
  const list = db ? await done(db.transaction(STORE).objectStore(STORE).index("key").getAll(key) as IDBRequest<VersionRecord[]>) : memory.filter((v) => v.key === key);
  return list.sort((a, b) => b.at - a.at || b.id - a.id);
}

const meta = ({ files: _f, ...m }: VersionRecord): VersionMeta => m;

/** Newest first. */
export async function listVersions(key: string): Promise<VersionMeta[]> {
  try {
    return (await all(key)).map(meta);
  } catch (e) {
    recordDiagnostic("warn", `Could not list saved versions: ${String(e)}`);
    return [];
  }
}

export async function loadVersion(id: number): Promise<{ meta: VersionMeta; workspace: Workspace } | undefined> {
  const db = await open();
  const rec = db ? await done(db.transaction(STORE).objectStore(STORE).get(id) as IDBRequest<VersionRecord | undefined>) : memory.find((v) => v.id === id);
  return rec ? { meta: meta(rec), workspace: fromFiles(rec.files).workspace } : undefined;
}

let lastAutosave = new Map<string, number>();

/**
 * Keep a version of `ws`. Skipped when it matches the newest version of the same workspace (a
 * session-end over identical content just marks that version), or for autosaves made too soon.
 */
export async function recordVersion(key: string, ws: Workspace, reason: VersionReason, opts: { force?: boolean } = {}): Promise<VersionMeta | undefined> {
  try {
    const now = Date.now();
    if ((reason === "autosave" || reason === "unsaved") && !opts.force) {
      const last = lastAutosave.get(`${reason}:${key}`) ?? 0;
      if (now - last < (reason === "autosave" ? AUTOSAVE_VERSION_EVERY_MS : 60_000)) return undefined;
    }
    const files = toFiles(ws).files;
    const hash = contentHash(files);
    const existing = await all(key);
    if (existing[0]?.hash === hash && reason !== "before-restore" && reason !== "unsaved") return meta(existing[0]);
    const rec: Omit<VersionRecord, "id"> = {
      key,
      at: now,
      reason,
      session: SESSION_ID,
      hash,
      counts: { elements: Object.keys(ws.elements).length, relationships: Object.keys(ws.relationships).length, views: Object.keys(ws.views).length },
      files,
    };
    const db = await open();
    let id: number;
    if (db) {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      id = Number(await done(store.add(rec)));
      for (const old of existing.slice(MAX_VERSIONS - 1)) store.delete(old.id);
      await new Promise<void>((res, rej) => ((tx.oncomplete = () => res()), (tx.onerror = () => rej(tx.error))));
    } else {
      id = memoryId++;
      memory.push({ ...rec, id });
      const drop = new Set(existing.slice(MAX_VERSIONS - 1).map((v) => v.id));
      for (let i = memory.length - 1; i >= 0; i--) if (drop.has(memory[i].id)) memory.splice(i, 1);
    }
    if (reason === "autosave" || reason === "unsaved") lastAutosave.set(`${reason}:${key}`, now);
    return { ...meta({ ...rec, id }) };
  } catch (e) {
    recordDiagnostic("warn", `Could not keep a saved version: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

/** Whether each workspace's last session ended cleanly, so a restart after a crash can offer recovery. */
const SESSION_KEY = (key: string) => `vastitecture/session/${key}`;

/** Mark a session as started; returns the previous session's record if it did not end cleanly. */
export function beginSession(key: string): { session: string; at: number } | undefined {
  let previous: { session: string; at: number; clean: boolean } | undefined;
  try {
    previous = JSON.parse(localStorage.getItem(SESSION_KEY(key)) ?? "null") ?? undefined;
  } catch {
    previous = undefined;
  }
  localStorage.setItem(SESSION_KEY(key), JSON.stringify({ session: SESSION_ID, at: Date.now(), clean: false }));
  return previous && !previous.clean && previous.session !== SESSION_ID ? previous : undefined;
}

export function endSession(key: string) {
  localStorage.setItem(SESSION_KEY(key), JSON.stringify({ session: SESSION_ID, at: Date.now(), clean: true }));
}

/** Reset throttling (tests). */
export function resetVersionThrottle() {
  lastAutosave = new Map();
}
