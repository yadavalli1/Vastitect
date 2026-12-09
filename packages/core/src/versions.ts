import type { FileMap } from "./serialize";

/** A stable fingerprint of a workspace's files, to tell whether two saved versions differ. */
export function contentHash(files: FileMap): string {
  // FNV-1a over the sorted paths and contents: fast, deterministic and good enough to spot changes.
  let h = 0x811c9dc5;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  for (const path of Object.keys(files).sort()) {
    feed(path);
    feed("\u0000");
    feed(files[path]);
    feed("\u0001");
  }
  return `${h.toString(16).padStart(8, "0")}-${Object.keys(files).length}`;
}
