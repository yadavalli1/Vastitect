import type { Workspace } from "./model";
import { fromFiles, isWorkspacePath, toFiles, type FileMap, type LoadIssue, type PathIndex } from "./serialize";

export interface WorkspaceChanges {
  writes: Record<string, string>;
  removes: string[];
}

/** Minimal filesystem abstraction over a workspace folder. Paths are '/'-separated and relative to the root. */
export interface WorkspaceFS {
  /** Human-readable location, shown in the title bar. */
  readonly label: string;
  /** Read every workspace-format file under the root. */
  readAll(): Promise<FileMap>;
  write(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** Optional atomic batch write/remove for native backends. */
  applyChanges?(changes: WorkspaceChanges): Promise<void>;
  /** Notify when files change outside the app. Optional. */
  watch?(onChange: () => void): () => void;
}

export class MemoryFS implements WorkspaceFS {
  label = "memory";
  private watchers = new Set<() => void>();
  constructor(public files: FileMap = {}) {}
  async readAll() {
    return { ...this.files };
  }
  async write(path: string, content: string) {
    this.files[path] = content;
  }
  async remove(path: string) {
    delete this.files[path];
  }
  watch(cb: () => void) {
    this.watchers.add(cb);
    return () => void this.watchers.delete(cb);
  }
  /** Simulate an outside edit (tests, git pull). */
  externalWrite(path: string, content: string | null) {
    if (content === null) delete this.files[path];
    else this.files[path] = content;
    for (const w of this.watchers) w();
  }
}

export interface ExternalChange {
  workspace: Workspace;
  issues: LoadIssue[];
  /** Paths changed on disk that also have unsaved local edits. */
  conflicts: { path: string; ours: string | undefined; theirs: string | undefined; base: string | undefined }[];
}

/**
 * Keeps a folder in sync with the model: writes only changed files, ignores its own echoes,
 * and detects outside edits (and conflicts with unsaved local changes).
 */
export class Persister {
  /** Last content known to be on disk, per path. */
  private disk: FileMap = {};
  private index: PathIndex = {};
  /** Files that failed to load (bad YAML, Git conflict markers). They are never rewritten or deleted. */
  private unreadable = new Set<string>();
  /**
   * Files with an unresolved conflict, with the content both sides started from. Saves leave them as
   * they are on disk until the user has chosen a version.
   */
  private conflicted = new Map<string, string | undefined>();

  constructor(public fs: WorkspaceFS) {}

  async load(): Promise<{ workspace: Workspace; issues: LoadIssue[] }> {
    const files = await this.fs.readAll();
    const { workspace, index, issues } = fromFiles(files);
    this.disk = Object.fromEntries(Object.entries(files).filter(([p]) => isWorkspacePath(p)));
    this.index = index;
    this.unreadable = new Set(issues.map((i) => i.path));
    this.conflicted.clear();
    return { workspace, issues };
  }

  /** The workspace as files, never giving an entity the path of a file that a save will not write. */
  private serialize(ws: Workspace, index: PathIndex) {
    const reserved = new Set(this.unreadable);
    const owned = new Set(
      Object.entries(index)
        .filter(([key]) => (key.startsWith("adr:") ? ws.adrs[key.slice(4)] : ws.elements[key] ?? ws.views[key]))
        .map(([, path]) => path),
    );
    // A conflicted file stays with its entity; one whose entity is gone here is not free to reuse.
    for (const path of this.conflicted.keys()) if (!owned.has(path)) reserved.add(path);
    return toFiles(ws, index, reserved);
  }

  /** Whether saves must leave this file alone for now. */
  private isProtected = (path: string) => this.unreadable.has(path) || this.conflicted.has(path);

  private async commitFiles(files: FileMap, index: PathIndex): Promise<string[]> {
    const writes: Record<string, string> = {};
    const removes: string[] = [];
    for (const [path, content] of Object.entries(files)) {
      if (this.isProtected(path)) continue;
      if (this.disk[path] !== content) writes[path] = content;
    }
    for (const path of Object.keys(this.disk)) {
      if (!(path in files) && !this.isProtected(path)) removes.push(path);
    }
    const changed = [...Object.keys(writes), ...removes];
    if (changed.length) {
      if (this.fs.applyChanges) {
        await this.fs.applyChanges({ writes, removes });
        for (const [path, content] of Object.entries(writes)) this.disk[path] = content;
        for (const path of removes) delete this.disk[path];
      } else {
        for (const [path, content] of Object.entries(writes)) {
          await this.fs.write(path, content);
          this.disk[path] = content;
        }
        for (const path of removes) {
          await this.fs.remove(path);
          delete this.disk[path];
        }
      }
    }
    for (const path of [...this.unreadable, ...this.conflicted.keys()]) {
      if (this.disk[path] !== undefined) files[path] = this.disk[path];
      else delete files[path];
    }
    this.disk = files;
    this.index = index;
    return changed;
  }

  /** Write the files that differ from disk. Returns the changed paths. */
  async save(ws: Workspace): Promise<string[]> {
    const { files, index } = this.serialize(ws, this.index);
    return this.commitFiles(files, index);
  }

  /** Rename workspace files to match current element/view/ADR names. */
  async tidyPaths(ws: Workspace): Promise<{ moved: { from: string; to: string }[] }> {
    const prev = { ...this.index };
    // A file with an unresolved conflict keeps its name until the conflict is resolved.
    const { files, index } = this.serialize(ws, Object.fromEntries(Object.entries(prev).filter(([, path]) => this.conflicted.has(path))));
    const moved: { from: string; to: string }[] = [];
    for (const [id, to] of Object.entries(index)) {
      const from = prev[id];
      if (from && from !== to) moved.push({ from, to });
    }
    await this.commitFiles(files, index);
    return { moved };
  }

  /**
   * Compare the folder with what we last wrote. Returns undefined when nothing changed outside
   * (including our own write echoes). `current` gives the in-memory workspace, used to detect conflicts;
   * it is read once the folder has been, so edits made in the meantime are kept.
   */
  async checkExternal(current: () => Workspace): Promise<ExternalChange | undefined> {
    const onDisk = await this.fs.readAll();
    const theirs: FileMap = Object.fromEntries(Object.entries(onDisk).filter(([p]) => isWorkspacePath(p)));
    const paths = new Set([...Object.keys(theirs), ...Object.keys(this.disk)]);
    const changedOutside = [...paths].filter((p) => theirs[p] !== this.disk[p]);
    if (!changedOutside.length) return undefined;

    const ours = this.serialize(current(), this.index).files;
    // We never held unreadable files in memory, so "ours" for them is what was on disk.
    for (const p of this.unreadable) if (this.disk[p] !== undefined) ours[p] = this.disk[p];
    // A conflict from an earlier change stays one until it is resolved, against the same base.
    const conflicts = [...new Set([...this.conflicted.keys(), ...changedOutside])]
      .filter((p) => (this.conflicted.has(p) || ours[p] !== this.disk[p]) && ours[p] !== theirs[p])
      .map((path) => ({ path, ours: ours[path], theirs: theirs[path], base: this.conflicted.has(path) ? this.conflicted.get(path) : this.disk[path] }));

    // Outside changes win for files we have not touched; unsaved local edits to other files are kept.
    const merged: FileMap = { ...ours };
    for (const p of changedOutside) {
      if (conflicts.some((c) => c.path === p)) continue;
      if (theirs[p] === undefined) delete merged[p];
      else merged[p] = theirs[p];
    }
    const { workspace, index, issues } = fromFiles(merged);
    this.disk = theirs;
    this.index = { ...this.index, ...index };
    this.unreadable = new Set(issues.map((i) => i.path));
    this.conflicted = new Map(conflicts.map((c) => [c.path, c.base]));
    return { workspace, issues, conflicts };
  }

  /** Resolve a conflict with our version: the next save writes it. */
  keepOurs(path: string) {
    this.conflicted.delete(path);
  }

  /**
   * Resolve a conflict with the version on disk: the workspace with that file's content replaced. A
   * file that cannot be read is reported in `issues` and, like any other, never rewritten or deleted.
   */
  withFile(current: Workspace, path: string, content: string | undefined): { workspace: Workspace; issues: LoadIssue[] } {
    this.conflicted.delete(path);
    const { files } = this.serialize(current, this.index);
    if (content === undefined) delete files[path];
    else {
      // The entity may live in another file here (its type changed); it must not be read twice.
      for (const key of Object.keys(fromFiles({ [path]: content }).index)) if (this.index[key]) delete files[this.index[key]];
      files[path] = content;
    }
    const r = fromFiles(files);
    this.index = { ...this.index, ...r.index };
    this.unreadable.delete(path);
    for (const i of r.issues) this.unreadable.add(i.path);
    return { workspace: r.workspace, issues: r.issues };
  }

  /** The file an entity is stored in (`adr:<id>` for a decision), once it has been loaded or saved. */
  pathOf(key: string): string | undefined {
    return this.index[key];
  }

  /** Which entity a workspace file holds (for full-text search hits). */
  entityAt(path: string): { kind: "element" | "view" | "adr"; id: string } | undefined {
    for (const [id, p] of Object.entries(this.index))
      if (p === path) return id.startsWith("adr:") ? { kind: "adr", id: id.slice(4) } : path.startsWith("views/") ? { kind: "view", id } : { kind: "element", id };
    return undefined;
  }
}
