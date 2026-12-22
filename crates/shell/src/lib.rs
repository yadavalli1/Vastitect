//! Native services kept deliberately thin. All domain logic lives in TypeScript;
//! this crate only moves bytes, indexes text and shells out to Git.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use rusqlite::{params, Connection};
use serde::Serialize;

pub type Result<T> = std::result::Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// A temp file name next to `path` that no other write in this process is using at the same time.
fn temp_sibling(path: &Path) -> Result<PathBuf> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = path.parent().ok_or("No parent directory")?;
    let name = path.file_name().ok_or("No file name")?.to_string_lossy();
    Ok(dir.join(format!(".{name}.{}.{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))))
}

/// Write and flush `bytes` to a fresh temp file next to `path`, returning the temp path.
fn stage(path: &Path, bytes: &[u8]) -> Result<PathBuf> {
    let dir = path.parent().ok_or("No parent directory")?;
    fs::create_dir_all(dir).map_err(err)?;
    let tmp = temp_sibling(path)?;
    let res = (|| -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()
    })();
    if let Err(e) = res {
        let _ = fs::remove_file(&tmp);
        return Err(err(e));
    }
    Ok(tmp)
}

/// True for paths that are part of the workspace format.
pub fn is_workspace_path(rel: &str) -> bool {
    rel == "vastitecture.yaml"
        || rel == "model/relationships.yaml"
        || ((rel.starts_with("model/elements/") || rel.starts_with("views/")) && rel.ends_with(".yaml"))
        || (rel.starts_with("adrs/") && rel.ends_with(".md"))
        || (rel.starts_with("comments/") && rel.ends_with(".yaml"))
}

/// Resolve a workspace-relative path, refusing anything that escapes the root: absolute paths, `..`,
/// and symbolic links anywhere below the root (a workspace may come from someone else's repository,
/// and a committed link such as `adrs -> ..` would otherwise let saves reach files outside it).
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf> {
    let p = Path::new(rel);
    if rel.is_empty() || p.is_absolute() || p.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(format!("Refusing path outside the workspace: {rel}"));
    }
    let mut cur = root.to_path_buf();
    for c in p.components() {
        cur.push(c);
        match fs::symlink_metadata(&cur) {
            Ok(m) if m.file_type().is_symlink() => return Err(format!("Refusing path through a symbolic link: {rel}")),
            Ok(_) => {}
            Err(_) => break, // the rest does not exist yet, so it cannot be a link
        }
    }
    Ok(root.join(p))
}

fn walk(dir: &Path, prefix: &str, out: &mut BTreeMap<String, String>) -> Result<()> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };
    for entry in entries {
        let entry = entry.map_err(err)?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let rel = format!("{prefix}{name}");
        // file_type() does not follow links: symbolic links are skipped, so nothing outside the root is read.
        let ty = entry.file_type().map_err(err)?;
        if ty.is_symlink() {
            continue;
        } else if ty.is_dir() {
            walk(&entry.path(), &format!("{rel}/"), out)?;
        } else if is_workspace_path(&rel) {
            out.insert(rel, fs::read_to_string(entry.path()).map_err(err)?);
        }
    }
    Ok(())
}

/// Read every workspace file in one call so the webview gets a single batched payload.
pub fn read_all(root: &Path) -> Result<BTreeMap<String, String>> {
    // A folder that is gone (renamed, deleted, unmounted) is an error, never an empty workspace:
    // otherwise a stale recent entry would open as a blank "Untitled" model.
    if !fs::metadata(root).map(|m| m.is_dir()).unwrap_or(false) {
        return Err(format!("Folder not found: {}", root.display()));
    }
    let mut out = BTreeMap::new();
    let settings = root.join("vastitecture.yaml");
    if fs::symlink_metadata(&settings).map(|m| m.is_file()).unwrap_or(false) {
        out.insert("vastitecture.yaml".into(), fs::read_to_string(settings).map_err(err)?);
    }
    for dir in ["model", "views", "adrs", "comments"] {
        let path = root.join(dir);
        if fs::symlink_metadata(&path).map(|m| m.is_dir()).unwrap_or(false) {
            walk(&path, &format!("{dir}/"), &mut out)?;
        }
    }
    Ok(out)
}

/// Atomic write: temp file in the same directory, then rename.
pub fn write_file(root: &Path, rel: &str, content: &str) -> Result<()> {
    let path = resolve(root, rel)?;
    let tmp = stage(&path, content.as_bytes())?;
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        err(e)
    })
}

/// Write a set of files under `dir` (creating it), refusing paths that leave it. Returns `dir`.
pub fn write_files(dir: &Path, files: &BTreeMap<String, String>) -> Result<String> {
    fs::create_dir_all(dir).map_err(err)?;
    for (rel, text) in files {
        write_file(dir, rel, text)?;
    }
    Ok(dir.to_string_lossy().to_string())
}

/// Remove a file and any directories it leaves empty (up to the root).
pub fn remove_file(root: &Path, rel: &str) -> Result<()> {
    let path = resolve(root, rel)?;
    if path.exists() {
        fs::remove_file(&path).map_err(err)?;
    }
    let mut dir = path.parent();
    while let Some(d) = dir {
        if d == root || fs::remove_dir(d).is_err() {
            break;
        }
        dir = d.parent();
    }
    Ok(())
}

/// Apply a batch of workspace writes and removals. Every path is checked and every new file's
/// content is written and flushed to a temp file first, so a full disk, a permission error or a bad
/// path changes nothing. Only then are the temp files renamed into place and removals done: renames
/// within a folder are near-instant, but not one transaction, so a failure there can leave part of
/// the batch applied (the caller re-saves what is left on its next save).
pub fn apply_changes(root: &Path, writes: &BTreeMap<String, String>, removes: &[String]) -> Result<Vec<String>> {
    let mut targets = Vec::with_capacity(writes.len());
    for rel in writes.keys().chain(removes.iter()) {
        if !is_workspace_path(rel) {
            return Err(format!("Refusing non-workspace path: {rel}"));
        }
        resolve(root, rel)?;
    }
    for (rel, content) in writes {
        let path = resolve(root, rel)?;
        match stage(&path, content.as_bytes()) {
            Ok(tmp) => targets.push((rel, tmp, path)),
            Err(e) => {
                for (_, tmp, _) in &targets {
                    let _ = fs::remove_file(tmp);
                }
                return Err(format!("Could not write {rel}: {e}"));
            }
        }
    }
    let mut changed = Vec::with_capacity(writes.len() + removes.len());
    let mut pending = targets.into_iter();
    while let Some((rel, tmp, path)) = pending.next() {
        if let Err(e) = fs::rename(&tmp, &path) {
            let _ = fs::remove_file(&tmp);
            for (_, rest, _) in pending {
                let _ = fs::remove_file(rest);
            }
            return Err(format!("Could not replace {rel}: {e}"));
        }
        changed.push(rel.clone());
    }
    for rel in removes {
        remove_file(root, rel)?;
        changed.push(rel.clone());
    }
    Ok(changed)
}

/// Write arbitrary bytes atomically via a sibling temporary file and rename.
pub fn write_binary_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = stage(path, bytes)?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        err(e)
    })
}

/// Validate that an outgoing HTTP bridge URL uses http:// or https:// and contains no control characters.
/// An error with every cause it wraps, so "error sending request for url (…)" says why (a timeout,
/// a refused connection, a DNS or TLS failure) instead of ending there (#73).
pub fn error_chain(e: &(dyn std::error::Error + 'static)) -> String {
    let mut out = e.to_string();
    let mut cur = e.source();
    while let Some(c) = cur {
        let text = c.to_string();
        if !text.is_empty() && !out.contains(&text) {
            out.push_str(": ");
            out.push_str(&text);
        }
        cur = c.source();
    }
    out
}

#[cfg(test)]
mod error_chain_tests {
    use super::error_chain;
    use std::fmt;

    #[derive(Debug)]
    struct Outer(std::io::Error);
    impl fmt::Display for Outer {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            write!(f, "error sending request for url (https://api.github.com/)")
        }
    }
    impl std::error::Error for Outer {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            Some(&self.0)
        }
    }

    #[test]
    fn names_the_cause() {
        let e = Outer(std::io::Error::new(std::io::ErrorKind::TimedOut, "operation timed out"));
        assert_eq!(error_chain(&e), "error sending request for url (https://api.github.com/): operation timed out");
    }
}

pub fn validate_http_url(url: &str) -> Result<()> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("Refusing unsupported URL scheme: only http:// and https:// are allowed".into());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Refusing malformed URL containing whitespace or control characters".into());
    }
    Ok(())
}

/// Append a log line to `vastitecture.log`, rotating to `vastitecture.log.1` when exceeding `max_bytes`.
pub fn append_log_with_limit(log_dir: &Path, level: &str, message: &str, max_bytes: u64) -> Result<()> {
    fs::create_dir_all(log_dir).map_err(err)?;
    let path = log_dir.join("vastitecture.log");
    if fs::metadata(&path).map(|m| m.len() >= max_bytes).unwrap_or(false) {
        let backup = log_dir.join("vastitecture.log.1");
        let _ = fs::remove_file(&backup);
        let _ = fs::rename(&path, &backup);
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let clean: String = message.replace(['\r', '\n'], " ").chars().take(4000).collect();
    let mut f = fs::OpenOptions::new().create(true).append(true).open(&path).map_err(err)?;
    writeln!(f, "[{ts}] [{level}] {clean}").map_err(err)
}

pub fn append_log(log_dir: &Path, level: &str, message: &str) -> Result<()> {
    append_log_with_limit(log_dir, level, message, 2_000_000)
}

/// Read the tail of the rotating desktop log (up to `max_bytes`).
pub fn read_recent_logs(log_dir: &Path, max_bytes: usize) -> String {
    let mut combined = String::new();
    for name in ["vastitecture.log.1", "vastitecture.log"] {
        if let Ok(text) = fs::read_to_string(log_dir.join(name)) {
            combined.push_str(&text);
        }
    }
    if combined.len() <= max_bytes {
        return combined;
    }
    let mut start = combined.len() - max_bytes;
    while !combined.is_char_boundary(start) && start < combined.len() {
        start += 1;
    }
    combined[start..].to_string()
}

#[derive(Serialize, Debug, PartialEq)]
pub struct GitFile {
    pub status: String,
    pub path: String,
}

#[derive(Serialize, Debug, Default)]
pub struct GitInfo {
    pub is_repo: bool,
    pub branch: String,
    pub files: Vec<GitFile>,
}

/// Settings a repository's own `.git/config` could use to run a program. The workspace may come from
/// someone else (an archive with its `.git` folder), so these are overridden on every call.
const GIT_SAFE: [&str; 16] = [
    "-c", "core.fsmonitor=false",
    "-c", "core.hooksPath=",
    "-c", "log.showSignature=false",
    "-c", "gpg.program=false",
    "-c", "diff.external=",
    "-c", "core.pager=cat",
    "-c", "protocol.allow=never",
    "-c", "core.sshCommand=false",
];

fn git(root: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git")
        .args(GIT_SAFE)
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env_remove("GIT_EXTERNAL_DIFF")
        .output()
        .ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).to_string())
}

/// Read-only Git status for the workspace. Pull, commit and push are left to the user's own tooling.
pub fn git_status(root: &Path) -> GitInfo {
    let Some(porcelain) = git(root, &["status", "--porcelain", "--untracked-files=all", "--", "."]) else {
        return GitInfo::default();
    };
    GitInfo {
        is_repo: true,
        branch: git(root, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap_or_default().trim().to_string(),
        files: porcelain
            .lines()
            .filter(|l| l.len() > 3)
            .map(|l| GitFile { status: l[..2].trim().to_string(), path: l[3..].to_string() })
            .collect(),
    }
}

/// Unified diff of one workspace file against HEAD.
pub fn git_diff(root: &Path, rel: &str) -> Result<String> {
    resolve(root, rel)?;
    Ok(git(root, &["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", rel]).unwrap_or_default())
}

/// A revision name a user may pick: a commit hash, branch, tag or HEAD~n. Never an option.
fn safe_rev(rev: &str) -> bool {
    !rev.is_empty() && rev.len() <= 80 && !rev.starts_with('-') && rev.chars().all(|c| c.is_ascii_alphanumeric() || "_./~^-".contains(c)) && !rev.contains("..")
}


/// The workspace's files as they were at a revision (for comparing the model with an earlier version).
pub fn git_files_at(root: &Path, rev: &str) -> Result<std::collections::BTreeMap<String, String>> {
    if !safe_rev(rev) {
        return Err(format!("Not a revision name: {rev}"));
    }
    let list = git(root, &["ls-tree", "-r", "--name-only", rev, "--", "."]).ok_or_else(|| format!("{rev} is not a revision of this repository, or the workspace is not under Git"))?;
    let mut out = std::collections::BTreeMap::new();
    for p in list.lines().filter(|p| is_workspace_path(p)) {
        if let Some(text) = git(root, &["show", "--no-textconv", &format!("{rev}:./{p}")]) {
            out.insert(p.to_string(), text);
        }
    }
    Ok(out)
}

/// One file of a folder the user picked for discovery. Text is read only for small files that connectors
/// parse (specs, manifests, state, exports); other files are listed by name, which is enough to detect languages.
#[derive(Serialize, Debug, PartialEq)]
pub struct TreeFile {
    pub path: String,
    pub text: Option<String>,
}

const SKIP_DIRS: [&str; 9] = ["node_modules", "vendor", "dist", "build", "target", "__pycache__", ".venv", "venv", ".vastitecture"];
const TEXT_EXT: [&str; 13] = ["yaml", "yml", "json", "tfstate", "xml", "xmi", "csv", "toml", "gradle", "mod", "md", "txt", "lock"];
const TEXT_NAMES: [&str; 6] = ["Dockerfile", "CODEOWNERS", "Gemfile", "Makefile", "Procfile", "config"];

/// Read a folder for the discovery connectors, depth-first, at most `limit` entries and 2 MB per file.
pub fn read_tree(root: &Path, limit: usize) -> Result<Vec<TreeFile>> {
    let base = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), format!("{base}/"))];
    while let Some((dir, prefix)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            if out.len() >= limit {
                return Ok(out);
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(ty) = entry.file_type() else { continue };
            let rel = format!("{prefix}{name}");
            let in_git = prefix.ends_with(".git/");
            if ty.is_dir() {
                if !in_git && !SKIP_DIRS.contains(&name.as_str()) && (!name.starts_with('.') || name == ".git" || name == ".github") {
                    stack.push((entry.path(), format!("{rel}/")));
                }
                continue;
            }
            if in_git && name != "config" {
                continue;
            }
            let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
            let wanted = TEXT_EXT.contains(&ext.as_str()) || TEXT_NAMES.contains(&name.as_str());
            let small = entry.metadata().map(|m| m.len() <= 2_000_000).unwrap_or(false);
            out.push(TreeFile { path: rel, text: if wanted && small { fs::read_to_string(entry.path()).ok() } else { None } });
        }
    }
    Ok(out)
}

#[derive(Serialize, Debug, PartialEq)]
pub struct GitCommit {
    pub hash: String,
    pub subject: String,
    pub date: String,
}

/// Recent commits that touched the workspace.
pub fn git_log(root: &Path, limit: usize) -> Vec<GitCommit> {
    git(root, &["log", "--no-show-signature", &format!("-n{}", limit.min(200)), "--format=%h%x1f%s%x1f%cs", "--", "."])
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut p = l.split('\x1f');
            Some(GitCommit { hash: p.next()?.to_string(), subject: p.next()?.to_string(), date: p.next()?.to_string() })
        })
        .collect()
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SearchHit {
    pub path: String,
    pub snippet: String,
}

/// A stable file name for per-workspace caches: FNV-1a of the canonical path, in hex.
pub fn path_key(root: &Path) -> String {
    let canon = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let mut h: u64 = 0xcbf29ce484222325;
    for b in canon.to_string_lossy().as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

/// True when `host` matches one of a plugin manifest's network entries: an exact name, `*`, or `*.suffix`.
pub fn host_allowed(allowed: &[String], host: &str) -> bool {
    allowed.iter().any(|h| h == "*" || h == host || (h.starts_with("*.") && host.ends_with(&h[1..])))
}

/// Full-text index over the workspace files. A cache: it can be deleted at any time and is rebuilt from the files.
pub struct SearchIndex {
    conn: Connection,
}

impl SearchIndex {
    pub fn open(db: Option<&Path>) -> Result<Self> {
        let conn = match db {
            Some(p) => {
                if let Some(dir) = p.parent() {
                    fs::create_dir_all(dir).map_err(err)?;
                }
                let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_CREATE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW;
                Connection::open_with_flags(p, flags)
            }
            None => Connection::open_in_memory(),
        }
        .map_err(err)?;
        conn.execute_batch(
            "PRAGMA trusted_schema = OFF;
             CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(path UNINDEXED, body, tokenize='unicode61 remove_diacritics 2');
             CREATE TABLE IF NOT EXISTS seen(path TEXT PRIMARY KEY, hash INTEGER NOT NULL);",
        )
        .map_err(err)?;
        Ok(Self { conn })
    }

    fn hash(s: &str) -> i64 {
        // FNV-1a: only used to skip unchanged files.
        let mut h: u64 = 0xcbf29ce484222325;
        for b in s.as_bytes() {
            h ^= *b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        h as i64
    }

    /// Bring the index in line with the files. Returns how many documents were (re)indexed.
    pub fn sync(&mut self, files: &BTreeMap<String, String>) -> Result<usize> {
        let tx = self.conn.transaction().map_err(err)?;
        let mut changed = 0;
        {
            let mut known: BTreeMap<String, i64> = BTreeMap::new();
            let mut stmt = tx.prepare("SELECT path, hash FROM seen").map_err(err)?;
            for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))).map_err(err)? {
                let (p, h) = row.map_err(err)?;
                known.insert(p, h);
            }
            for (path, body) in files {
                let h = Self::hash(body);
                if known.remove(path) == Some(h) {
                    continue;
                }
                tx.execute("DELETE FROM docs WHERE path = ?1", params![path]).map_err(err)?;
                tx.execute("INSERT INTO docs(path, body) VALUES (?1, ?2)", params![path, body]).map_err(err)?;
                tx.execute("INSERT OR REPLACE INTO seen(path, hash) VALUES (?1, ?2)", params![path, h]).map_err(err)?;
                changed += 1;
            }
            for path in known.keys() {
                tx.execute("DELETE FROM docs WHERE path = ?1", params![path]).map_err(err)?;
                tx.execute("DELETE FROM seen WHERE path = ?1", params![path]).map_err(err)?;
            }
        }
        tx.commit().map_err(err)?;
        Ok(changed)
    }

    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        // Quote each term so user input is never parsed as FTS syntax; the last term is a prefix match.
        let terms: Vec<String> = query.split_whitespace().map(|t| format!("\"{}\"", t.replace('"', ""))).collect();
        if terms.is_empty() {
            return Ok(vec![]);
        }
        let q = format!("{}*", terms.join(" "));
        let mut stmt = self
            .conn
            .prepare("SELECT path, snippet(docs, 1, '[', ']', '…', 12) FROM docs WHERE docs MATCH ?1 ORDER BY rank LIMIT ?2")
            .map_err(err)?;
        let rows = stmt
            .query_map(params![q, limit as i64], |r| Ok(SearchHit { path: r.get(0)?, snippet: r.get(1)? }))
            .map_err(err)?;
        rows.collect::<std::result::Result<Vec<_>, _>>().map_err(err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_files_stays_inside_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let skill = dir.path().join("skills").join("s");
        let mut files = BTreeMap::new();
        files.insert("SKILL.md".to_string(), "hi".to_string());
        files.insert("reference/a.md".to_string(), "a".to_string());
        write_files(&skill, &files).unwrap();
        assert_eq!(fs::read_to_string(skill.join("reference/a.md")).unwrap(), "a");
        files.insert("../escape.md".to_string(), "x".to_string());
        assert!(write_files(&skill, &files).is_err());
        assert!(!dir.path().join("skills/escape.md").exists());
    }

    #[cfg(unix)]
    #[test]
    fn symbolic_links_never_lead_outside_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside");
        fs::create_dir_all(outside.join("a")).unwrap();
        fs::write(outside.join("a/README.md"), "mine").unwrap();
        let root = dir.path().join("ws");
        fs::create_dir_all(root.join("model")).unwrap();
        fs::write(root.join("vastitecture.yaml"), "name: x\n").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("adrs")).unwrap();
        std::os::unix::fs::symlink(outside.join("a/README.md"), root.join("model/relationships.yaml")).unwrap();
        // links are not followed when reading
        let files = read_all(&root).unwrap();
        assert_eq!(files.keys().collect::<Vec<_>>(), vec!["vastitecture.yaml"]);
        // and writes or deletes through them are refused
        assert!(write_file(&root, "adrs/a/README.md", "x").is_err());
        assert!(remove_file(&root, "adrs/a/README.md").is_err());
        assert!(write_file(&root, "model/relationships.yaml", "x").is_err());
        assert_eq!(fs::read_to_string(outside.join("a/README.md")).unwrap(), "mine");
        // ordinary paths still work
        write_file(&root, "views/v.yaml", "id: v\n").unwrap();
        assert!(resolve(&root, "../x").is_err() && resolve(&root, "").is_err());
    }

    #[test]
    fn git_ignores_repository_settings_that_run_programs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let run = |args: &[&str]| Command::new("git").arg("-C").arg(root).args(args).output().unwrap();
        if run(&["init", "-q"]).status.code() != Some(0) {
            return; // git not installed
        }
        let marker = root.join("ran");
        let script = root.join("prog.sh");
        fs::write(&script, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", marker.display())).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let prog = script.to_string_lossy().to_string();
        for (k, v) in [("core.fsmonitor", prog.as_str()), ("diff.external", prog.as_str()), ("log.showSignature", "true"), ("gpg.program", prog.as_str())] {
            run(&["config", k, v]);
        }
        write_file(root, "vastitecture.yaml", "name: a\n").unwrap();
        run(&["-c", "core.fsmonitor=false", "add", "vastitecture.yaml"]);
        run(&["-c", "core.fsmonitor=false", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one"]);
        write_file(root, "vastitecture.yaml", "name: b\n").unwrap();
        let _ = git_status(root);
        let _ = git_diff(root, "vastitecture.yaml");
        let _ = git_log(root, 5);
        let _ = git_files_at(root, "HEAD");
        assert!(!marker.exists(), "a repository setting ran a program");
    }

    #[test]
    fn reads_only_workspace_files_and_writes_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write_file(root, "vastitecture.yaml", "name: Shop\n").unwrap();
        write_file(root, "model/elements/c4/container/web.yaml", "id: a\nname: Web\n").unwrap();
        write_file(root, "views/c4/context.yaml", "id: v\n").unwrap();
        write_file(root, "adrs/0001-use-yaml.md", "# hi\n").unwrap();
        fs::write(root.join("README.md"), "ignored").unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/config"), "ignored").unwrap();
        let files = read_all(root).unwrap();
        assert_eq!(
            files.keys().cloned().collect::<Vec<_>>(),
            vec!["adrs/0001-use-yaml.md", "model/elements/c4/container/web.yaml", "vastitecture.yaml", "views/c4/context.yaml"]
        );
        assert!(!root.join("model/elements/c4/container/.web.yaml.tmp").exists());

        remove_file(root, "model/elements/c4/container/web.yaml").unwrap();
        assert!(!root.join("model").exists(), "empty directories are pruned");
        assert!(root.join("views").exists());
    }

    #[test]
    fn refuses_paths_that_escape_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        assert!(write_file(dir.path(), "../evil.yaml", "x").is_err());
        assert!(write_file(dir.path(), "/etc/evil.yaml", "x").is_err());
        assert!(remove_file(dir.path(), "model/../../x").is_err());
    }

    #[test]
    fn search_index_is_incremental_and_safe_against_fts_syntax() {
        let mut idx = SearchIndex::open(None).unwrap();
        let mut files = BTreeMap::new();
        files.insert("model/elements/a.yaml".to_string(), "name: Order Service\ndescription: Accepts customer orders".to_string());
        files.insert("model/elements/b.yaml".to_string(), "name: Payment Gateway".to_string());
        assert_eq!(idx.sync(&files).unwrap(), 2);
        assert_eq!(idx.sync(&files).unwrap(), 0);
        assert_eq!(idx.search("ord", 10).unwrap()[0].path, "model/elements/a.yaml");
        assert_eq!(idx.search("payment gate", 10).unwrap().len(), 1);
        assert!(idx.search("\"unbalanced AND (", 10).is_ok());
        files.remove("model/elements/b.yaml");
        files.insert("model/elements/a.yaml".to_string(), "name: Ordering".to_string());
        assert_eq!(idx.sync(&files).unwrap(), 1);
        assert!(idx.search("payment", 10).unwrap().is_empty());
        assert!(idx.search("customer", 10).unwrap().is_empty());
    }

    #[test]
    fn git_files_at_reads_a_committed_workspace_and_refuses_options() {
        let dir = std::env::temp_dir().join(format!("vast-git-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("ws/model/elements/c4/container")).unwrap();
        let run = |args: &[&str]| assert!(Command::new("git").arg("-C").arg(&dir).args(args).output().unwrap().status.success(), "git {args:?}");
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@example.com"]);
        run(&["config", "user.name", "t"]);
        fs::write(dir.join("ws/vastitecture.yaml"), "format: 1\nname: A\n").unwrap();
        fs::write(dir.join("ws/model/elements/c4/container/api.yaml"), "id: x\n").unwrap();
        fs::write(dir.join("ws/notes.txt"), "not part of the model").unwrap();
        run(&["add", "."]);
        run(&["commit", "-qm", "first"]);
        fs::write(dir.join("ws/vastitecture.yaml"), "format: 1\nname: B\n").unwrap();
        let ws = dir.join("ws");
        let files = git_files_at(&ws, "HEAD").unwrap();
        assert_eq!(files.keys().collect::<Vec<_>>(), vec!["model/elements/c4/container/api.yaml", "vastitecture.yaml"]);
        assert_eq!(files["vastitecture.yaml"], "format: 1\nname: A\n");
        assert!(git_files_at(&ws, "--output=/tmp/x").is_err());
        assert!(git_files_at(&ws, "HEAD..main").is_err());
        assert_eq!(git_log(&ws, 5).iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), vec!["first"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_all_includes_comments_and_read_tree_skips_build_output() {
        let dir = std::env::temp_dir().join(format!("vast-tree-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for p in ["ws/comments", "ws/model/elements/c4/container", "repo/node_modules/x", "repo/.git/objects", "repo/k8s"] {
            fs::create_dir_all(dir.join(p)).unwrap();
        }
        fs::write(dir.join("ws/vastitecture.yaml"), "format: 1\nname: A\n").unwrap();
        fs::write(dir.join("ws/comments/01a.yaml"), "id: 01a\n").unwrap();
        let files = read_all(&dir.join("ws")).unwrap();
        assert!(files.contains_key("comments/01a.yaml"));
        assert!(read_all(&dir.join("missing")).unwrap_err().contains("Folder not found"));
        fs::write(dir.join("repo/k8s/app.yaml"), "kind: Deployment\n").unwrap();
        fs::write(dir.join("repo/main.go"), "package main").unwrap();
        fs::write(dir.join("repo/node_modules/x/index.json"), "{}").unwrap();
        fs::write(dir.join("repo/.git/config"), "[remote]").unwrap();
        fs::write(dir.join("repo/.git/objects/ab"), "x").unwrap();
        let tree = read_tree(&dir.join("repo"), 100).unwrap();
        let mut got: Vec<_> = tree.iter().map(|f| (f.path.as_str(), f.text.is_some())).collect();
        got.sort();
        assert_eq!(got, vec![("repo/.git/config", true), ("repo/k8s/app.yaml", true), ("repo/main.go", false)]);
        assert_eq!(read_tree(&dir.join("repo"), 1).unwrap().len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_status_reports_changes_or_no_repo() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(!git_status(root).is_repo);
        if Command::new("git").arg("-C").arg(root).arg("init").arg("-q").status().map(|s| s.success()).unwrap_or(false) {
            write_file(root, "vastitecture.yaml", "name: x\n").unwrap();
            let info = git_status(root);
            assert!(info.is_repo);
            assert_eq!(info.files, vec![GitFile { status: "??".into(), path: "vastitecture.yaml".into() }]);
        }
    }
}

#[derive(Serialize, Debug)]
pub struct PluginFolder {
    /// Absolute folder path.
    pub dir: String,
    /// Raw plugin.json contents; parsed and validated by the host in TypeScript.
    pub manifest: String,
    /// "user" for ~/.vastitecture/plugins, "workspace" for <workspace>/.vastitecture/plugins.
    pub source: String,
}

/// Find plugin folders (those containing a plugin.json) directly under `dir`.
pub fn list_plugins(dir: &Path, source: &str) -> Vec<PluginFolder> {
    let Ok(entries) = fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<PluginFolder> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .filter_map(|e| {
            let manifest = fs::read_to_string(e.path().join("plugin.json")).ok()?;
            Some(PluginFolder { dir: e.path().to_string_lossy().to_string(), manifest, source: source.to_string() })
        })
        .collect();
    out.sort_by(|a, b| a.dir.cmp(&b.dir));
    out
}

/// Read one file from inside a plugin folder. Nothing outside the folder is reachable.
pub fn read_plugin_file(plugin_dir: &Path, rel: &str) -> Result<String> {
    fs::read_to_string(resolve(plugin_dir, rel.trim_start_matches("./"))?).map_err(err)
}

#[cfg(test)]
mod plugin_tests {
    use super::*;

    #[test]
    fn lists_plugin_folders_and_confines_reads() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("hello")).unwrap();
        fs::create_dir_all(dir.path().join("not-a-plugin")).unwrap();
        fs::write(dir.path().join("hello/plugin.json"), "{\"id\":\"hello\"}").unwrap();
        fs::write(dir.path().join("hello/index.js"), "export default {}").unwrap();
        let found = list_plugins(dir.path(), "user");
        assert_eq!(found.len(), 1);
        assert_eq!(read_plugin_file(Path::new(&found[0].dir), "./index.js").unwrap(), "export default {}");
        assert!(read_plugin_file(Path::new(&found[0].dir), "../not-a-plugin/x").is_err());
    }
}

/// Only read-only AWS CLI operations may run: describe-*, list-* and sts get-caller-identity.
pub fn aws_read_only(service: &str, operation: &str) -> bool {
    let word = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    word(service)
        && word(operation)
        && (operation.starts_with("describe-") || operation.starts_with("list-") || (service == "sts" && operation == "get-caller-identity"))
}

/// Run one read-only AWS CLI call with the user's local profile and return its JSON output.
pub fn aws_cli(service: &str, operation: &str, profile: Option<&str>, region: Option<&str>) -> Result<String> {
    if !aws_read_only(service, operation) {
        return Err(format!("Refusing AWS operation {service} {operation}: only read-only describe-/list- calls are allowed"));
    }
    let profile_ok = |s: &str| s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    let mut cmd = Command::new("aws");
    cmd.args([service, operation, "--output", "json", "--no-cli-pager"]);
    if let Some(p) = profile.filter(|p| !p.is_empty()) {
        if !profile_ok(p) {
            return Err("Invalid profile name".into());
        }
        cmd.args(["--profile", p]);
    }
    if let Some(r) = region.filter(|r| !r.is_empty()) {
        if !profile_ok(r) {
            return Err("Invalid region".into());
        }
        cmd.args(["--region", r]);
    }
    let out = cmd.output().map_err(|e| format!("Could not run the AWS CLI ({e}). Is it installed and on PATH?"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

#[cfg(test)]
mod aws_tests {
    use super::*;

    #[test]
    fn only_read_only_aws_calls_are_allowed() {
        assert!(aws_read_only("ec2", "describe-instances"));
        assert!(aws_read_only("lambda", "list-functions"));
        assert!(aws_read_only("sts", "get-caller-identity"));
        assert!(!aws_read_only("ec2", "terminate-instances"));
        assert!(!aws_read_only("s3", "rm"));
        assert!(!aws_read_only("iam", "get-caller-identity"));
        assert!(!aws_read_only("ec2", "describe-instances --dry-run"));
        assert!(!aws_read_only("ec2;rm", "describe-x"));
        assert!(aws_cli("ec2", "run-instances", None, None).is_err());
    }
}

/// Open a directory in the platform's file manager (Finder, Explorer, or the desktop's default).
pub fn reveal_folder(path: &Path) -> Result<()> {
    if !path.is_dir() {
        return Err(format!("{} is not a folder", path.display()));
    }
    let program = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(target_os = "windows") {
        "explorer"
    } else {
        "xdg-open"
    };
    Command::new(program).arg(path).spawn().map(|_| ()).map_err(|e| format!("Could not open the folder: {e}"))
}

/// Words that make a cloud CLI change something (as a command or a command prefix such as `create-for-rbac`).
/// `run` is not listed: it is also the Cloud Run command group (`gcloud run services list`).
const MUTATING: [&str; 61] = [
    "create", "delete", "set", "unset", "update", "add", "remove", "start", "stop", "restart", "deploy", "import",
    "export", "reset", "enable", "disable", "attach", "detach", "assign", "grant", "revoke", "apply", "patch",
    "replace", "exec", "execute", "invoke", "move", "copy", "cp", "rm", "mv", "upload", "download", "login",
    "logout", "activate", "purge", "rotate", "renew", "regenerate", "scale", "resize", "upgrade", "rollback",
    "restore", "failover", "promote", "cancel", "approve", "reject", "publish", "sign", "swap", "mount", "unmount",
    "lock", "unlock", "ssh", "connect", "register",
];

fn mutating_verb(word: &str) -> bool {
    MUTATING.iter().any(|v| word == *v || word.starts_with(&format!("{v}-")))
}

/// Read-only cloud CLI calls for discovery. Only listing and describing verbs are accepted, flags come
/// from a short allow-list, and every value is restricted to a safe character set, so no plugin or
/// connector can make the user's cloud login change anything.
pub fn cloud_read_only(tool: &str, args: &[String]) -> Result<()> {
    let word = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    // kubectl takes a comma-separated resource list: `get deployments,services`.
    let resources = |s: &str| !s.is_empty() && s.len() <= 200 && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == ',' || c == '.');
    if tool == "kubectl" {
        return if args.len() == 2 && args[0] == "get" && resources(&args[1]) && !args[1].split(',').any(|r| r.starts_with("secret")) {
            Ok(())
        } else {
            Err(format!("Refusing kubectl {}: only `kubectl get <resources>` (never secrets) is allowed", args.join(" ")))
        };
    }
    if args.is_empty() || args.len() > 6 || !args.iter().all(|a| word(a) && !a.starts_with('-')) {
        return Err(format!("Refusing {tool} command: arguments must be plain lowercase words, without options"));
    }
    // The read verb must be the last word, and nothing before it may be a verb that changes something:
    // otherwise `gcloud config set project list` or `az group delete show` would pass the last-word check.
    if args[..args.len() - 1].iter().any(|a| mutating_verb(a)) {
        return Err(format!("Refusing {tool} {}: only read-only list/describe/show commands are allowed", args.join(" ")));
    }
    let verb = args.last().unwrap().as_str();
    let ok = match tool {
        "aws" => args.len() == 2 && (verb.starts_with("describe-") || verb.starts_with("list-") || (args[0] == "sts" && verb == "get-caller-identity")),
        "gcloud" => matches!(verb, "list" | "describe") || args == ["config", "get-value", "project"],
        "az" => matches!(verb, "list" | "show"),
        _ => return Err(format!("Unknown cloud CLI {tool}")),
    };
    if ok { Ok(()) } else { Err(format!("Refusing {tool} {}: only read-only list/describe/show commands are allowed", args.join(" "))) }
}

/// Run one read-only cloud CLI command with the user's own login and return its JSON output.
/// `flags` are (name, value) pairs such as ("--profile", "dev"); names must be on the tool's allow-list.
pub fn cloud_cli(tool: &str, args: &[String], flags: &[(String, String)]) -> Result<String> {
    cloud_read_only(tool, args)?;
    let allowed: &[&str] = match tool {
        "aws" => &["--profile", "--region"],
        "gcloud" => &["--project"],
        "az" => &["--subscription"],
        "kubectl" => &["--context", "--namespace"],
        _ => &[],
    };
    let safe = |s: &str| !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || " -_.".contains(c));
    let mut cmd = Command::new(if cfg!(windows) && (tool == "gcloud" || tool == "az") { format!("{tool}.cmd") } else { tool.to_string() });
    cmd.args(args);
    match tool {
        "aws" => cmd.args(["--output", "json", "--no-cli-pager"]),
        "gcloud" => cmd.args(["--format=json", "--quiet"]),
        "kubectl" => {
            if !flags.iter().any(|(n, v)| n == "--namespace" && !v.is_empty()) {
                cmd.arg("--all-namespaces");
            }
            cmd.args(["-o", "json", "--request-timeout=20s"])
        }
        _ => cmd.args(["-o", "json", "--only-show-errors"]),
    };
    for (name, value) in flags {
        if value.is_empty() {
            continue;
        }
        if !allowed.contains(&name.as_str()) || !safe(value) {
            return Err(format!("Refusing flag {name} for {tool}"));
        }
        cmd.args([name.as_str(), value.as_str()]);
    }
    let out = cmd.output().map_err(|e| format!("Could not run {tool} ({e}). Is it installed, on PATH, and signed in?"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

#[cfg(test)]
mod cloud_tests {
    use super::*;
    fn a(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn kubectl_may_only_get_non_secret_resources() {
        assert!(cloud_read_only("kubectl", &a(&["get", "deployments,statefulsets,services,ingresses.networking.k8s.io"])).is_ok());
        assert!(cloud_read_only("kubectl", &a(&["get", "secrets"])).is_err());
        assert!(cloud_read_only("kubectl", &a(&["get", "pods,secret"])).is_err());
        assert!(cloud_read_only("kubectl", &a(&["delete", "pods"])).is_err());
        assert!(cloud_read_only("kubectl", &a(&["get", "pods", "--kubeconfig=/x"])).is_err());
        assert!(cloud_read_only("kubectl", &a(&["get", "pods;rm"])).is_err());
    }

    #[test]
    fn only_read_only_cloud_commands_are_allowed() {
        assert!(cloud_read_only("gcloud", &a(&["compute", "instances", "list"])).is_ok());
        assert!(cloud_read_only("gcloud", &a(&["config", "get-value", "project"])).is_ok());
        assert!(cloud_read_only("az", &a(&["network", "vnet", "list"])).is_ok());
        assert!(cloud_read_only("az", &a(&["account", "show"])).is_ok());
        assert!(cloud_read_only("aws", &a(&["ec2", "describe-vpcs"])).is_ok());
        assert!(cloud_read_only("gcloud", &a(&["compute", "instances", "delete"])).is_err());
        assert!(cloud_read_only("gcloud", &a(&["config", "set", "project"])).is_err());
        assert!(cloud_read_only("az", &a(&["vm", "delete"])).is_err());
        assert!(cloud_read_only("az", &a(&["group", "list;rm"])).is_err());
        assert!(cloud_read_only("az", &a(&["vm", "list", "--query"])).is_err());
        assert!(cloud_read_only("terraform", &a(&["show"])).is_err());
        // the last word alone used to decide: these mutate although they end in a read verb
        assert!(cloud_read_only("gcloud", &a(&["config", "set", "project", "list"])).is_err());
        assert!(cloud_read_only("gcloud", &a(&["iam", "service-accounts", "create", "describe"])).is_err());
        assert!(cloud_read_only("az", &a(&["ad", "sp", "create-for-rbac", "--name", "show"])).is_err());
        assert!(cloud_read_only("az", &a(&["group", "delete", "--yes", "--name", "show"])).is_err());
        assert!(cloud_read_only("az", &a(&["group", "delete", "show"])).is_err());
        for c in [&["run", "services", "list"][..], &["sql", "instances", "list"], &["storage", "buckets", "list"], &["pubsub", "topics", "list"]] {
            assert!(cloud_read_only("gcloud", &a(c)).is_ok(), "{c:?}");
        }
        for c in [&["postgres", "flexible-server", "list"][..], &["servicebus", "namespace", "list"], &["resource", "list"], &["functionapp", "list"]] {
            assert!(cloud_read_only("az", &a(c)).is_ok(), "{c:?}");
        }
        assert!(cloud_cli("az", &a(&["vm", "list"]), &[("--resource-group".into(), "x".into())]).is_err());
        assert!(cloud_cli("gcloud", &a(&["compute", "instances", "list"]), &[("--project".into(), "a;b".into())]).is_err());
    }

    #[test]
    fn batch_apply_atomic_binary_url_check_and_log_rotation() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("ws");
        fs::create_dir_all(&root).unwrap();

        let mut writes = BTreeMap::new();
        writes.insert("vastitecture.yaml".into(), "format: 1\nname: Batch\n".into());
        writes.insert("model/elements/c4/container/api.yaml".into(), "id: api\nname: API\n".into());
        let changed = apply_changes(&root, &writes, &[]).unwrap();
        assert_eq!(changed.len(), 2);

        // Fails fast before touching anything if any path escapes or is non-workspace
        let mut bad_writes = BTreeMap::new();
        bad_writes.insert("views/c4/ctx.yaml".into(), "id: v\n".into());
        bad_writes.insert("../escape.yaml".into(), "x".into());
        assert!(apply_changes(&root, &bad_writes, &[]).is_err());
        assert!(!root.join("views/c4/ctx.yaml").exists());

        // A write that cannot be staged (its folder is a file) leaves every other file untouched.
        fs::create_dir_all(root.join("views")).unwrap();
        fs::write(root.join("views/c4"), "not a folder").unwrap();
        let mut blocked = BTreeMap::new();
        blocked.insert("vastitecture.yaml".into(), "format: 1\nname: Changed\n".into());
        blocked.insert("views/c4/ctx.yaml".into(), "id: v\n".into());
        assert!(apply_changes(&root, &blocked, &[]).is_err());
        assert_eq!(fs::read_to_string(root.join("vastitecture.yaml")).unwrap(), "format: 1\nname: Batch\n");
        assert!(fs::read_dir(&root).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
        fs::remove_file(root.join("views/c4")).unwrap();

        let removes = vec!["model/elements/c4/container/api.yaml".into()];
        apply_changes(&root, &BTreeMap::new(), &removes).unwrap();
        assert!(!root.join("model/elements/c4/container/api.yaml").exists());

        let bin = dir.path().join("out/test.png");
        write_binary_atomic(&bin, b"\x89PNG\r\n\x1a\n").unwrap();
        assert_eq!(fs::read(&bin).unwrap(), b"\x89PNG\r\n\x1a\n");

        assert!(validate_http_url("https://api.example.com/v1").is_ok());
        assert!(validate_http_url("http://localhost:11434/v1").is_ok());
        assert!(validate_http_url("file:///etc/passwd").is_err());
        assert!(validate_http_url("ftp://example.com").is_err());

        let logs = dir.path().join("logs");
        append_log_with_limit(&logs, "info", &"x".repeat(50), 40).unwrap();
        append_log_with_limit(&logs, "error", "boom\nline2", 40).unwrap();
        assert!(logs.join("vastitecture.log.1").exists());
        let tail = read_recent_logs(&logs, 200);
        assert!(tail.contains("[error] boom line2"));
    }
}

