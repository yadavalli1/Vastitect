//! Native services kept deliberately thin. All domain logic lives in TypeScript;
//! this crate only moves bytes, indexes text and shells out to Git.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, TryLockError};
use std::time::{Duration, Instant};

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

/// Create a temp file next to `path`. `create_new` refuses a name that already exists, symbolic links
/// included, so a link committed under a guessable temp name is never followed out of the workspace.
fn create_temp(path: &Path) -> Result<(PathBuf, fs::File)> {
    for _ in 0..1000 {
        let tmp = temp_sibling(path)?;
        match fs::OpenOptions::new().write(true).create_new(true).open(&tmp) {
            Ok(f) => return Ok((tmp, f)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(err(e)),
        }
    }
    Err(format!("Could not create a temporary file next to {}", path.display()))
}

/// Write and flush `bytes` to a fresh temp file next to `path`, returning the temp path.
fn stage(path: &Path, bytes: &[u8]) -> Result<PathBuf> {
    let dir = path.parent().ok_or("No parent directory")?;
    fs::create_dir_all(dir).map_err(err)?;
    let (tmp, mut f) = create_temp(path)?;
    let res = f.write_all(bytes).and_then(|_| f.sync_all());
    drop(f);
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
        } else if ty.is_file() && is_workspace_path(&rel) {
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
        // A folder with a file's name could be neither replaced nor removed, halfway through the batch.
        if resolve(root, rel)?.is_dir() {
            return Err(format!("Could not write {rel}: a folder has that name"));
        }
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
    // One writer at a time: two that both find the log full would rotate twice, and the second rotation
    // replaces the backup with an almost empty log. The wait is bounded because the panic hook logs too,
    // possibly from a thread that holds the lock.
    static WRITING: Mutex<()> = Mutex::new(());
    let mut turn = None;
    for _ in 0..100 {
        match WRITING.try_lock() {
            Ok(guard) => turn = Some(guard),
            Err(TryLockError::Poisoned(e)) => turn = Some(e.into_inner()),
            Err(TryLockError::WouldBlock) => {
                std::thread::sleep(Duration::from_millis(5));
                continue;
            }
        }
        break;
    }
    let _turn = turn;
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
/// someone else (an archive with its `.git` folder), so these are overridden on every call. Settings
/// whose names the repository chooses (`filter.<name>.*`, `protocol.<name>.allow`) cannot be listed
/// here: see `filter_overrides` and the environment set in `git_command`.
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

fn git_command(root: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.args(GIT_SAFE)
        .arg("--no-pager")
        .arg("-C")
        .arg(root)
        .env("GIT_TERMINAL_PROMPT", "0")
        // An empty list allows no transport at all, and unlike `protocol.allow` the repository's
        // `protocol.<name>.allow` cannot override it: a partial clone that fetches a missing object
        // would otherwise run its `remote.<name>.uploadpack` or an `ext::` command.
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1")
        // Do not write a refreshed index: these calls only read.
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env_remove("GIT_EXTERNAL_DIFF");
    cmd
}

fn git(root: &Path, args: &[&str]) -> Option<String> {
    let out = git_command(root).args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).to_string())
}

/// `-c` options that switch off every content filter configured for the repository. `git status` and
/// `git diff` run `filter.<name>.clean` or `.process` on changed files that `.gitattributes` assigns to
/// it. None when the filters cannot be listed or switched off, in which case neither command may run.
fn filter_overrides(root: &Path) -> Option<Vec<String>> {
    let out = git_command(root).args(["config", "-z", "--name-only", "--get-regexp", r"^filter\."]).output().ok()?;
    match out.status.code() {
        Some(0) => {}
        Some(1) => return Some(vec![]), // no filter is configured
        _ => return None,
    }
    let keys = String::from_utf8(out.stdout).ok()?;
    let mut names: Vec<&str> = keys.split('\0').filter_map(|k| k.strip_prefix("filter.")?.rsplit_once('.').map(|(name, _)| name)).collect();
    names.sort_unstable();
    names.dedup();
    let mut opts = Vec::with_capacity(names.len() * 8);
    for name in names {
        // `-c` ends the key at the first `=`, so such a filter would stay active.
        if name.contains(['=', '\n']) {
            return None;
        }
        for (key, value) in [("clean", ""), ("smudge", ""), ("process", ""), ("required", "false")] {
            opts.push("-c".to_string());
            opts.push(format!("filter.{name}.{key}={value}"));
        }
    }
    Some(opts)
}

/// Run a Git command that compares the working tree, with every content filter switched off.
/// Submodules are left out: Git would inspect each one with that repository's own configuration.
fn git_worktree(root: &Path, command: &str, args: &[&str]) -> Option<String> {
    let overrides = filter_overrides(root)?;
    let out = git_command(root).args(overrides).args([command, "--ignore-submodules=all"]).args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).to_string())
}

/// Read-only Git status for the workspace. Pull, commit and push are left to the user's own tooling.
pub fn git_status(root: &Path) -> GitInfo {
    // `-z`: names as they are, not quoted and escaped when they contain anything but plain ASCII.
    let Some(porcelain) = git_worktree(root, "status", &["--porcelain", "-z", "--untracked-files=all", "--", "."]) else {
        return GitInfo::default();
    };
    // Status names files from the top of the repository, which may be above the workspace.
    let prefix = git(root, &["rev-parse", "--show-prefix"]).unwrap_or_default();
    let prefix = prefix.trim_end_matches(['\r', '\n']);
    let mut files = Vec::new();
    let mut entries = porcelain.split('\0');
    while let Some(entry) = entries.next() {
        let (Some(status), Some(path)) = (entry.get(..2), entry.get(3..)) else { continue };
        // A rename or copy is followed by the name it had before.
        if status.contains(['R', 'C']) {
            entries.next();
        }
        files.push(GitFile { status: status.trim().to_string(), path: path.strip_prefix(prefix).unwrap_or(path).to_string() });
    }
    GitInfo {
        is_repo: true,
        branch: git(root, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap_or_default().trim().to_string(),
        files,
    }
}

/// Unified diff of one workspace file against HEAD.
pub fn git_diff(root: &Path, rel: &str) -> Result<String> {
    resolve(root, rel)?;
    Ok(git_worktree(root, "diff", &["--no-ext-diff", "--no-textconv", "HEAD", "--", rel]).unwrap_or_default())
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
    let list = git(root, &["ls-tree", "-r", "-z", "--name-only", rev, "--", "."]).ok_or_else(|| format!("{rev} is not a revision of this repository, or the workspace is not under Git"))?;
    let mut out = std::collections::BTreeMap::new();
    for p in list.split('\0').filter(|p| is_workspace_path(p)) {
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

const MAX_TREE_TEXT: u64 = 2_000_000;

/// The text of a file of at most `MAX_TREE_TEXT` bytes. The limit is on what is read, not on the size
/// the file system reports.
fn read_small_text(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    fs::File::open(path).ok()?.take(MAX_TREE_TEXT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_TREE_TEXT {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// Read a folder for the discovery connectors, depth-first, at most `limit` entries and 2 MB per file.
/// Symbolic links, pipes and devices are skipped: a link could lead anywhere on this computer.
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
            if !ty.is_file() || (in_git && name != "config") {
                continue;
            }
            let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
            let wanted = TEXT_EXT.contains(&ext.as_str()) || TEXT_NAMES.contains(&name.as_str());
            out.push(TreeFile { path: rel, text: if wanted { read_small_text(&entry.path()) } else { None } });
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
/// Case and the trailing dot of a fully qualified name do not matter; `*.` alone matches nothing.
pub fn host_allowed(allowed: &[String], host: &str) -> bool {
    let bare = |h: &str| h.strip_suffix('.').unwrap_or(h).to_ascii_lowercase();
    let host = bare(host);
    allowed.iter().any(|entry| match entry.strip_prefix("*.") {
        Some(suffix) => {
            let suffix = bare(suffix);
            !suffix.is_empty() && host.strip_suffix(&suffix).is_some_and(|rest| rest.ends_with('.'))
        }
        None => entry == "*" || (!host.is_empty() && bare(entry) == host),
    })
}

/// Addresses where cloud machines serve their own credentials without a password. Nothing the app
/// connects to lives there, so requests to them are always refused. The whole link-local range counts.
pub fn is_metadata_ip(ip: std::net::IpAddr) -> bool {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    match ip {
        // Alibaba Cloud and Azure use addresses outside the link-local range.
        IpAddr::V4(v4) => v4.is_link_local() || v4 == Ipv4Addr::new(100, 100, 100, 200) || v4 == Ipv4Addr::new(168, 63, 129, 16),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_metadata_ip(IpAddr::V4(v4)),
            None => (v6.segments()[0] & 0xffc0) == 0xfe80 || v6 == Ipv6Addr::new(0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254),
        },
    }
}

/// `is_metadata_ip` for the host part of a URL: an address (IPv6 in brackets) or Google's metadata name.
pub fn is_metadata_host(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']').trim_end_matches('.').to_ascii_lowercase();
    host == "metadata.google.internal" || host == "metadata" || host.parse().is_ok_and(is_metadata_ip)
}

/// The folders this app may read and change: those the user picked in a native dialog, confirmed, or
/// passed on the command line. The webview names a folder on every call, so without this list a
/// compromised page could name any folder on the computer.
#[derive(Default)]
pub struct FolderGrants {
    session: BTreeSet<PathBuf>,
    remembered: BTreeSet<PathBuf>,
    store: Option<PathBuf>,
}

impl FolderGrants {
    /// Grants remembered in `store` (one path per line), which later remembered grants are written to.
    pub fn open(store: PathBuf) -> Self {
        let remembered = fs::read_to_string(&store).unwrap_or_default().lines().filter(|l| !l.is_empty()).map(PathBuf::from).collect();
        Self { session: BTreeSet::new(), remembered, store: Some(store) }
    }

    /// Allow `folder` until the app quits, or from now on with `remember` (workspaces reopen at start-up).
    pub fn grant(&mut self, folder: &Path, remember: bool) -> Result<()> {
        let path = fs::canonicalize(folder).map_err(|_| format!("Folder not found: {}", folder.display()))?;
        self.session.insert(path.clone());
        // A path that is not one line of UTF-8 cannot be stored: it is allowed for this session only.
        let storable = path.to_str().is_some_and(|p| !p.contains(['\n', '\r']));
        if remember && storable && self.remembered.insert(path) {
            if let Some(store) = &self.store {
                let text: String = self.remembered.iter().map(|p| format!("{}\n", p.display())).collect();
                write_binary_atomic(store, text.as_bytes())?;
            }
        }
        Ok(())
    }

    pub fn allows(&self, folder: &Path) -> bool {
        fs::canonicalize(folder).is_ok_and(|p| self.session.contains(&p) || self.remembered.contains(&p))
    }

    /// An error the user can act on, unless `folder` is allowed.
    pub fn check(&self, folder: &Path) -> Result<()> {
        if !folder.is_dir() {
            return Err(format!("Folder not found: {}", folder.display()));
        }
        if self.allows(folder) { Ok(()) } else { Err(format!("This folder has not been opened in Vastitecture: {}. Choose it with \u{201c}Open folder\u{2026}\u{201d} first.", folder.display())) }
    }
}

/// Full-text index over the workspace files. A cache: it can be deleted at any time and is rebuilt from the files.
pub struct SearchIndex {
    conn: Connection,
    db: Option<PathBuf>,
}

/// The database file itself is damaged (a crash, a full disk), as opposed to busy or not writable.
fn is_damaged(e: &rusqlite::Error) -> bool {
    matches!(e.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase))
}

impl SearchIndex {
    pub fn open(db: Option<&Path>) -> Result<Self> {
        if let Some(dir) = db.and_then(Path::parent) {
            fs::create_dir_all(dir).map_err(err)?;
        }
        let conn = match (Self::connect(db), db) {
            (Err(e), Some(p)) if is_damaged(&e) => {
                Self::delete(p)?;
                Self::connect(db)
            }
            (other, _) => other,
        }
        .map_err(err)?;
        Ok(Self { conn, db: db.map(Path::to_path_buf) })
    }

    fn connect(db: Option<&Path>) -> rusqlite::Result<Connection> {
        let conn = match db {
            Some(p) => {
                let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_CREATE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW;
                Connection::open_with_flags(p, flags)
            }
            None => Connection::open_in_memory(),
        }?;
        conn.execute_batch(
            "PRAGMA trusted_schema = OFF;
             CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(path UNINDEXED, body, tokenize='unicode61 remove_diacritics 2');
             CREATE TABLE IF NOT EXISTS seen(path TEXT PRIMARY KEY, hash INTEGER NOT NULL);",
        )?;
        Ok(conn)
    }

    fn delete(db: &Path) -> Result<()> {
        for suffix in ["-journal", "-wal", "-shm"] {
            let mut name = db.as_os_str().to_owned();
            name.push(suffix);
            let _ = fs::remove_file(name);
        }
        fs::remove_file(db).map_err(|e| format!("Could not replace the damaged search index: {e}"))
    }

    /// Bring the index in line with the files and search it. A damaged index is a cache like any other:
    /// it is deleted and built again.
    pub fn sync_and_search(&mut self, files: &BTreeMap<String, String>, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        let first = self.try_sync(files).and_then(|_| self.try_search(query, limit));
        match (first, self.db.clone()) {
            (Err(e), Some(db)) if is_damaged(&e) => {
                // Close it first: Windows does not delete an open file.
                self.conn = Connection::open_in_memory().map_err(err)?;
                Self::delete(&db)?;
                self.conn = Self::connect(Some(&db)).map_err(err)?;
                self.try_sync(files).and_then(|_| self.try_search(query, limit)).map_err(err)
            }
            (other, _) => other.map_err(err),
        }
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
        self.try_sync(files).map_err(err)
    }

    fn try_sync(&mut self, files: &BTreeMap<String, String>) -> rusqlite::Result<usize> {
        let tx = self.conn.transaction()?;
        let mut changed = 0;
        {
            let mut known: BTreeMap<String, i64> = BTreeMap::new();
            let mut stmt = tx.prepare("SELECT path, hash FROM seen")?;
            for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
                let (p, h) = row?;
                known.insert(p, h);
            }
            for (path, body) in files {
                let h = Self::hash(body);
                if known.remove(path) == Some(h) {
                    continue;
                }
                tx.execute("DELETE FROM docs WHERE path = ?1", params![path])?;
                tx.execute("INSERT INTO docs(path, body) VALUES (?1, ?2)", params![path, body])?;
                tx.execute("INSERT OR REPLACE INTO seen(path, hash) VALUES (?1, ?2)", params![path, h])?;
                changed += 1;
            }
            for path in known.keys() {
                tx.execute("DELETE FROM docs WHERE path = ?1", params![path])?;
                tx.execute("DELETE FROM seen WHERE path = ?1", params![path])?;
            }
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        self.try_search(query, limit).map_err(err)
    }

    fn try_search(&self, query: &str, limit: usize) -> rusqlite::Result<Vec<SearchHit>> {
        // Quote each term so user input is never parsed as FTS syntax; the last term is a prefix match.
        let terms: Vec<String> = query.split_whitespace().map(|t| format!("\"{}\"", t.replace('"', ""))).collect();
        if terms.is_empty() {
            return Ok(vec![]);
        }
        let q = format!("{}*", terms.join(" "));
        let mut stmt = self
            .conn
            .prepare("SELECT path, snippet(docs, 1, '[', ']', '…', 12) FROM docs WHERE docs MATCH ?1 ORDER BY rank LIMIT ?2")
            ?;
        let rows = stmt
            .query_map(params![q, limit as i64], |r| Ok(SearchHit { path: r.get(0)?, snippet: r.get(1)? }))
            ?;
        rows.collect()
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

    /// A repository with one commit whose `vastitecture.yaml` has since changed.
    #[cfg(unix)]
    fn changed_repo() -> (tempfile::TempDir, PathBuf, impl Fn(&[&str])) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("ws");
        fs::create_dir_all(root.join("views")).unwrap();
        let at = root.clone();
        let run = move |args: &[&str]| assert!(Command::new("git").arg("-C").arg(&at).args(args).output().unwrap().status.success(), "git {args:?}");
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@example.com"]);
        run(&["config", "user.name", "t"]);
        run(&["config", "commit.gpgsign", "false"]);
        fs::write(root.join("vastitecture.yaml"), "name: A\n").unwrap();
        fs::write(root.join("views/v.yaml"), "id: v\n").unwrap();
        fs::write(root.join(".gitattributes"), "*.yaml filter=evil\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "-qm", "first"]);
        fs::write(root.join("vastitecture.yaml"), "name: Changed\n").unwrap();
        (dir, root, run)
    }

    #[cfg(unix)]
    #[test]
    fn git_never_runs_a_content_filter_the_repository_configures() {
        for key in ["filter.evil.clean", "filter.evil.process", "filter.EVIL two.clean"] {
            let (dir, root, run) = changed_repo();
            let mark = dir.path().join("ran");
            run(&["config", key, &format!("touch '{}'; cat", mark.display())]);
            run(&["config", "filter.evil.required", "true"]);
            let info = git_status(&root);
            assert_eq!(info.files, vec![GitFile { status: "M".into(), path: "vastitecture.yaml".into() }]);
            assert!(git_diff(&root, "vastitecture.yaml").unwrap().contains("+name: Changed"));
            assert!(!mark.exists(), "{key} ran");
        }
        // A name that cannot be overridden on the command line: Git is not run at all.
        let (dir, root, run) = changed_repo();
        let mark = dir.path().join("ran");
        fs::write(root.join(".gitattributes"), "*.yaml filter=a=b\n").unwrap();
        run(&["config", "filter.a=b.clean", &format!("touch '{}'; cat", mark.display())]);
        assert!(!git_status(&root).is_repo);
        assert_eq!(git_diff(&root, "vastitecture.yaml").unwrap(), "");
        assert!(!mark.exists());
    }

    #[cfg(unix)]
    #[test]
    fn git_never_fetches_missing_objects_through_a_program_the_repository_configures() {
        for url in ["upstream", "ext"] {
            let (dir, root, run) = changed_repo();
            let mark = dir.path().join("ran");
            let up = dir.path().join("up.git");
            run(&["clone", "-q", "--bare", ".", up.to_str().unwrap()]);
            // A partial clone that lacks the commit's files and may use any transport.
            for (k, v) in [("core.repositoryformatversion", "1"), ("extensions.partialclone", "origin"), ("remote.origin.promisor", "true"), ("protocol.file.allow", "always"), ("protocol.ext.allow", "always")] {
                run(&["config", k, v]);
            }
            let touch = format!("touch {}", mark.display());
            if url == "ext" {
                run(&["config", "remote.origin.url", &format!("ext::{touch}")]);
            } else {
                run(&["config", "remote.origin.url", up.to_str().unwrap()]);
                run(&["config", "remote.origin.uploadpack", &format!("{touch}; git-upload-pack")]);
            }
            let rev = |r: &str| String::from_utf8(Command::new("git").arg("-C").arg(&root).args(["rev-parse", r]).output().unwrap().stdout).unwrap().trim().to_string();
            let missing = [rev("HEAD:vastitecture.yaml"), rev("HEAD:views")];
            for id in &missing {
                fs::remove_file(root.join(".git/objects").join(&id[..2]).join(&id[2..])).unwrap();
            }
            let _ = git_files_at(&root, "HEAD");
            let _ = git_log(&root, 5);
            let _ = git_status(&root);
            let _ = git_diff(&root, "vastitecture.yaml");
            assert!(!mark.exists(), "{url}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn writes_never_follow_a_link_planted_under_a_temp_name() {
        let dir = tempfile::tempdir().unwrap();
        let victim = dir.path().join("victim");
        fs::write(&victim, "keep").unwrap();
        let ws = dir.path().join("ws");
        fs::create_dir_all(&ws).unwrap();
        let link = |name: String| std::os::unix::fs::symlink(&victim, ws.join(name)).unwrap();
        link(".vastitecture.yaml.tmp".into());
        // The names the next writes will try; other tests may use some of the numbers meanwhile.
        let probe = temp_sibling(&ws.join("vastitecture.yaml")).unwrap();
        let next: u64 = probe.to_str().unwrap().rsplit('.').nth(1).unwrap().parse().unwrap();
        for n in next + 1..next + 200 {
            link(format!(".vastitecture.yaml.{}.{n}.tmp", std::process::id()));
        }
        write_file(&ws, "vastitecture.yaml", "name: x\n").unwrap();
        assert_eq!(fs::read_to_string(&victim).unwrap(), "keep");
        assert!(fs::symlink_metadata(ws.join("vastitecture.yaml")).unwrap().is_file());
        assert_eq!(fs::read_to_string(ws.join("vastitecture.yaml")).unwrap(), "name: x\n");
    }

    #[cfg(unix)]
    #[test]
    fn reading_folders_skips_links_and_pipes_and_caps_what_is_read() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("secret.yaml"), "password: x\n").unwrap();
        let repo = dir.path().join("repo");
        fs::create_dir_all(repo.join("views")).unwrap();
        symlink(dir.path().join("secret.yaml"), repo.join("docker-compose.yaml")).unwrap();
        symlink("/dev/zero", repo.join("zero.json")).unwrap();
        for pipe in ["pipe.yaml", "views/pipe.yaml"] {
            assert!(Command::new("mkfifo").arg(repo.join(pipe)).status().unwrap().success());
        }
        fs::write(repo.join("ok.yaml"), "a: 1\n").unwrap();
        fs::write(repo.join("big.json"), vec![b' '; MAX_TREE_TEXT as usize + 1]).unwrap();
        fs::write(repo.join("vastitecture.yaml"), "name: A\n").unwrap();
        // On a thread: opening a pipe nobody writes to would block for ever.
        let (tx, rx) = std::sync::mpsc::channel();
        let root = repo.clone();
        std::thread::spawn(move || tx.send((read_tree(&root, 100).unwrap(), read_all(&root).unwrap())));
        let (tree, all) = rx.recv_timeout(std::time::Duration::from_secs(20)).expect("reading must not block");
        let got: Vec<_> = tree.iter().map(|f| (f.path.as_str(), f.text.is_some())).collect();
        assert_eq!(got, vec![("repo/big.json", false), ("repo/ok.yaml", true), ("repo/vastitecture.yaml", true)]);
        assert_eq!(all.keys().collect::<Vec<_>>(), vec!["vastitecture.yaml"]);
    }

    #[test]
    fn plugin_hosts_match_whole_names_only() {
        let ok = |entry: &str, host: &str| host_allowed(&[entry.to_string()], host);
        assert!(ok("api.example.com", "API.example.com."));
        assert!(ok("*.example.com", "a.b.example.com."));
        assert!(ok("*", "anything.test"));
        assert!(!ok("*.example.com", "example.com"));
        assert!(!ok("*.example.com", "evilexample.com"));
        for host in ["evil.test", "evil.test.", "", "."] {
            assert!(!ok("*.", host), "{host}");
            assert!(!ok("", host), "{host}");
        }
    }

    #[test]
    fn metadata_addresses_are_recognised_however_written() {
        for h in ["169.254.169.254", "[::ffff:169.254.169.254]", "[fe80::1]", "[fd00:ec2::254]", "100.100.100.200", "metadata.google.internal", "Metadata.Google.Internal."] {
            assert!(is_metadata_host(h), "{h}");
        }
        for h in ["localhost", "127.0.0.1", "10.0.0.5", "[::1]", "example.com"] {
            assert!(!is_metadata_host(h), "{h}");
        }
    }

    #[test]
    fn only_granted_folders_are_allowed_and_remembered_ones_survive_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        for d in ["ws", "once", "other"] {
            fs::create_dir_all(dir.path().join(d).join("sub")).unwrap();
        }
        let (ws, once, other) = (dir.path().join("ws"), dir.path().join("once"), dir.path().join("other"));
        let store = dir.path().join("config/folders");
        let mut g = FolderGrants::open(store.clone());
        assert!(g.check(&ws).is_err());
        g.grant(&ws, true).unwrap();
        g.grant(&once, false).unwrap();
        assert!(g.allows(&ws) && g.allows(&once) && g.allows(&ws.join("sub/..")));
        assert!(!g.allows(&other) && !g.allows(dir.path()) && !g.allows(&ws.join("sub")) && !g.allows(&ws.join("../other")));
        assert!(g.grant(&dir.path().join("missing"), true).is_err());
        let g = FolderGrants::open(store);
        assert!(g.allows(&ws) && !g.allows(&once));
        assert!(g.check(&dir.path().join("missing")).unwrap_err().contains("Folder not found"));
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

const PLUGINS_DIR: &str = ".vastitecture/plugins";

/// Plugin folders (those containing a plugin.json) of the user's home folder.
pub fn user_plugins(home: &Path) -> Vec<PluginFolder> {
    // The user made whatever links are here, for example to a plugin they are developing.
    list_plugins(&home.join(PLUGINS_DIR), "user", true)
}

/// Plugin folders of a workspace. A workspace may come from someone else's repository, so symbolic
/// links are skipped at every level.
pub fn workspace_plugins(workspace: &Path) -> Vec<PluginFolder> {
    resolve(workspace, PLUGINS_DIR).map(|dir| list_plugins(&dir, "workspace", false)).unwrap_or_default()
}

fn list_plugins(dir: &Path, source: &str, follow_links: bool) -> Vec<PluginFolder> {
    let Ok(entries) = fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<PluginFolder> = entries
        .filter_map(|e| e.ok())
        .filter(|e| if follow_links { e.path().is_dir() } else { e.file_type().is_ok_and(|t| t.is_dir()) })
        .filter_map(|e| {
            let manifest = read_inside(&e.path(), "plugin.json").ok()?;
            Some(PluginFolder { dir: e.path().to_string_lossy().to_string(), manifest, source: source.to_string() })
        })
        .collect();
    out.sort_by(|a, b| a.dir.cmp(&b.dir));
    out
}

/// Read a regular file from inside `dir`. Nothing outside it is reachable, also not through a link.
fn read_inside(dir: &Path, rel: &str) -> Result<String> {
    let path = resolve(dir, rel.trim_start_matches("./"))?;
    if !fs::symlink_metadata(&path).map_err(err)?.is_file() {
        return Err(format!("Not a file: {rel}"));
    }
    fs::read_to_string(path).map_err(err)
}

/// Read one file of a plugin. `plugin_dir` must be a folder directly under the home folder's plugins, or
/// under those of a workspace the user has opened (`allowed`).
pub fn read_plugin_file(plugin_dir: &Path, rel: &str, home: Option<&Path>, allowed: impl Fn(&Path) -> bool) -> Result<String> {
    let refuse = || format!("Not a plugin folder: {}", plugin_dir.display());
    let name = plugin_dir.file_name().and_then(|n| n.to_str()).ok_or_else(refuse)?;
    let is_plugin_of = |base: &Path| base.join(PLUGINS_DIR).join(name) == plugin_dir;
    if !home.is_some_and(is_plugin_of) {
        let workspace = plugin_dir.ancestors().nth(3).ok_or_else(refuse)?;
        if !is_plugin_of(workspace) || !allowed(workspace) {
            return Err(refuse());
        }
        resolve(workspace, &format!("{PLUGINS_DIR}/{name}"))?;
    }
    read_inside(plugin_dir, rel)
}

#[cfg(test)]
mod plugin_tests {
    use super::*;

    #[test]
    fn lists_plugin_folders_and_confines_reads() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(PLUGINS_DIR);
        fs::create_dir_all(dir.join("hello")).unwrap();
        fs::create_dir_all(dir.join("not-a-plugin")).unwrap();
        fs::write(dir.join("hello/plugin.json"), "{\"id\":\"hello\"}").unwrap();
        fs::write(dir.join("hello/index.js"), "export default {}").unwrap();
        let found = user_plugins(home.path());
        assert_eq!(found.len(), 1);
        let hello = Path::new(&found[0].dir);
        assert_eq!(read_plugin_file(hello, "./index.js", Some(home.path()), |_| false).unwrap(), "export default {}");
        assert!(read_plugin_file(hello, "../not-a-plugin/x", Some(home.path()), |_| false).is_err());
        // The same folder as a workspace: only once the user has opened it.
        assert!(read_plugin_file(hello, "index.js", None, |_| false).is_err());
        assert!(read_plugin_file(hello, "index.js", None, |w| w == home.path()).is_ok());
        // Any other folder is refused, however it is spelled.
        fs::write(home.path().join("secret.txt"), "s").unwrap();
        assert!(read_plugin_file(home.path(), "secret.txt", Some(home.path()), |_| true).is_err());
        assert!(read_plugin_file(&hello.join("../../.."), "secret.txt", Some(home.path()), |_| true).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn workspace_plugins_never_follow_links() {
        use std::os::unix::fs::symlink;
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("plugin.json"), "{}").unwrap();
        fs::write(outside.path().join("index.js"), "secret").unwrap();
        let ws = tempfile::tempdir().unwrap();
        let plugins = ws.path().join(PLUGINS_DIR);
        fs::create_dir_all(plugins.join("manifest-link")).unwrap();
        fs::create_dir_all(plugins.join("entry-link")).unwrap();
        symlink(outside.path(), plugins.join("linked")).unwrap();
        symlink(outside.path().join("plugin.json"), plugins.join("manifest-link/plugin.json")).unwrap();
        fs::write(plugins.join("entry-link/plugin.json"), "{}").unwrap();
        symlink(outside.path().join("index.js"), plugins.join("entry-link/index.js")).unwrap();
        let found = workspace_plugins(ws.path());
        assert_eq!(found.iter().map(|f| Path::new(&f.dir).file_name().unwrap().to_str().unwrap()).collect::<Vec<_>>(), vec!["entry-link"]);
        assert!(read_plugin_file(&plugins.join("entry-link"), "index.js", None, |_| true).is_err());
        assert!(read_plugin_file(&plugins.join("linked"), "index.js", None, |_| true).is_err());

        let ws2 = tempfile::tempdir().unwrap();
        symlink(ws.path().join(".vastitecture"), ws2.path().join(".vastitecture")).unwrap();
        assert!(workspace_plugins(ws2.path()).is_empty());
    }
}

/// Only read-only AWS CLI operations may run: describe-*, list-* and sts get-caller-identity.
pub fn aws_read_only(service: &str, operation: &str) -> bool {
    let word = |s: &str| !s.is_empty() && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    word(service)
        && word(operation)
        && (operation.starts_with("describe-") || operation.starts_with("list-") || (service == "sts" && operation == "get-caller-identity"))
}

/// Run one read-only AWS CLI call with the user's local profile and return its JSON output.
pub fn aws_cli(service: &str, operation: &str, profile: Option<&str>, region: Option<&str>) -> Result<String> {
    let flags = [("--profile", profile), ("--region", region)].map(|(name, value)| (name.to_string(), value.unwrap_or_default().to_string()));
    cloud_cli("aws", &[service.to_string(), operation.to_string()], &flags)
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
    // An absolute path never starts with `-`, so a folder's name is not taken for an option.
    let path = std::path::absolute(path).map_err(err)?;
    let mut child = Command::new(program).arg(path).spawn().map_err(|e| format!("Could not open the folder: {e}"))?;
    // Collect its exit status, or it stays in the process table until the app quits.
    std::thread::spawn(move || child.wait());
    Ok(())
}

/// A path without the `\\?\` prefix that Windows adds when it resolves one: other programs, and people
/// reading it, do not expect it. Any other path is returned as it is.
pub fn without_verbatim_prefix(path: &str) -> String {
    let Some(rest) = path.strip_prefix(r"\\?\") else { return path.to_string() };
    if let Some(share) = rest.strip_prefix(r"UNC\") {
        return format!(r"\\{share}");
    }
    // Only a drive path means the same without the prefix.
    let drive = rest.as_bytes();
    if drive.len() >= 3 && drive[0].is_ascii_alphabetic() && drive[1] == b':' && drive[2] == b'\\' { rest.to_string() } else { path.to_string() }
}

/// How long one cloud command may take, and how much it may print.
const CLI_TIMEOUT: Duration = Duration::from_secs(180);
const CLI_MAX_OUTPUT: u64 = 64 * 1024 * 1024;

/// Run a command to its end and return what it printed. It gets no input, so it cannot wait for an
/// answer, and it is stopped after `timeout` or when it prints more than `max_output` bytes.
fn run_limited(mut cmd: Command, name: &str, timeout: Duration, max_output: u64) -> Result<String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run {name} ({e}). Is it installed, on PATH, and signed in?"))?;
    // Each stream is read on its own thread: a program blocks once a pipe nobody reads is full.
    fn read(from: Option<impl Read + Send + 'static>, max: u64) -> std::sync::mpsc::Receiver<Vec<u8>> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(from) = from {
                let _ = from.take(max + 1).read_to_end(&mut bytes);
            }
            let _ = tx.send(bytes);
        });
        rx
    }
    let stdout = read(child.stdout.take(), max_output);
    let stderr = read(child.stderr.take(), 1024 * 1024);
    let deadline = Instant::now() + timeout;
    let left = || deadline.saturating_duration_since(Instant::now());
    let stop = |mut child: std::process::Child, why: String| {
        let _ = child.kill();
        let _ = child.wait();
        Err(why)
    };
    let too_slow = || format!("{name} did not finish within {} seconds and was stopped", timeout.as_secs());
    // The output ends when the program does (or when the limit is reached).
    let Ok(out) = stdout.recv_timeout(left()) else { return stop(child, too_slow()) };
    if out.len() as u64 > max_output {
        return stop(child, format!("{name} returned more than {} MB and was stopped", max_output / (1024 * 1024)));
    }
    let status = loop {
        match child.try_wait().map_err(err)? {
            Some(status) => break status,
            None if left().is_zero() => return stop(child, too_slow()),
            None => std::thread::sleep(Duration::from_millis(10)),
        }
    };
    if !status.success() {
        let text = stderr.recv_timeout(Duration::from_secs(1)).unwrap_or_default();
        let text = String::from_utf8_lossy(&text).trim().to_string();
        return Err(if text.is_empty() { format!("{name} failed ({status})") } else { text });
    }
    Ok(String::from_utf8_lossy(&out).to_string())
}

/// The `gcloud` commands that may run, in full. Listed one by one because a command cannot be judged by
/// its words: `gcloud builds submit list` ends in a read verb and still starts a build.
const GCLOUD_READ: &[&str] = &[
    "config get-value project", "projects list", "services list",
    "compute instances list", "compute networks list", "compute networks subnets list", "compute addresses list",
    "compute disks list", "compute firewall-rules list", "compute forwarding-rules list", "compute backend-services list",
    "compute url-maps list", "compute instance-groups list", "compute routers list", "compute vpn-tunnels list",
    "container clusters list", "run services list", "run jobs list", "functions list", "app services list",
    "sql instances list", "spanner instances list", "bigtable instances list", "firestore databases list", "redis instances list",
    "memcache instances list", "filestore instances list", "storage buckets list", "pubsub topics list", "pubsub subscriptions list",
    "tasks queues list", "scheduler jobs list", "workflows list", "eventarc triggers list", "dataflow jobs list",
    "api-gateway gateways list", "api-gateway apis list", "endpoints services list", "artifacts repositories list",
    "dns managed-zones list", "iam service-accounts list",
];

/// The `az` commands that may run, in full. None of them returns keys, passwords or connection strings.
const AZ_READ: &[&str] = &[
    "account show", "account list", "group list", "resource list",
    "vm list", "vmss list", "disk list", "aks list", "acr list", "container list", "containerapp list", "containerapp env list",
    "network vnet list", "network nsg list", "network public-ip list", "network lb list", "network application-gateway list",
    "network private-endpoint list", "network dns zone list", "network front-door list", "network nic list",
    "webapp list", "functionapp list", "appservice plan list", "staticwebapp list", "logicapp list", "apim list",
    "sql server list", "sql mi list", "postgres flexible-server list", "mysql flexible-server list", "cosmosdb list", "redis list",
    "storage account list", "servicebus namespace list", "eventhubs namespace list", "eventgrid topic list", "keyvault list",
    "search service list", "monitor log-analytics workspace list",
];

/// Read-only cloud CLI calls for discovery. `gcloud` and `az` commands and all flags come from
/// allow-lists, AWS operations must be `describe-*` or `list-*`, and every value is restricted to a safe
/// character set, so no plugin or connector can make the user's cloud login change anything.
pub fn cloud_read_only(tool: &str, args: &[String]) -> Result<()> {
    // kubectl takes a comma-separated resource list: `get deployments,services`.
    let resources = |s: &str| !s.is_empty() && s.len() <= 200 && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == ',' || c == '.');
    if tool == "kubectl" {
        return if args.len() == 2 && args[0] == "get" && resources(&args[1]) && !args[1].split(',').any(|r| r.starts_with("secret")) {
            Ok(())
        } else {
            Err(format!("Refusing kubectl {}: only `kubectl get <resources>` (never secrets) is allowed", args.join(" ")))
        };
    }
    let command = args.join(" ");
    let ok = match tool {
        "aws" => args.len() == 2 && aws_read_only(&args[0], &args[1]),
        // Compared word by word: one argument that contains spaces is not a command.
        "gcloud" => GCLOUD_READ.iter().any(|c| c.split(' ').eq(args.iter().map(String::as_str))),
        "az" => AZ_READ.iter().any(|c| c.split(' ').eq(args.iter().map(String::as_str))),
        _ => return Err(format!("Unknown cloud CLI {tool}")),
    };
    if ok { Ok(()) } else { Err(format!("Refusing {tool} {command}: it is not on the list of read-only commands")) }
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
    // Never something the tool would read as another option, and never only spaces.
    let safe = |s: &str| s.len() <= 128 && s.starts_with(|c: char| c.is_ascii_alphanumeric() || "_.".contains(c)) && s.chars().all(|c| c.is_ascii_alphanumeric() || " -_.".contains(c));
    let mut cmd = Command::new(if cfg!(windows) && (tool == "gcloud" || tool == "az") { format!("{tool}.cmd") } else { tool.to_string() });
    cmd.args(args);
    match tool {
        "aws" => cmd.args(["--output", "json", "--no-cli-pager"]),
        "gcloud" => cmd.args(["--format=json", "--quiet"]),
        "kubectl" => {
            if !flags.iter().any(|(n, v)| n == "--namespace" && !v.trim().is_empty()) {
                cmd.arg("--all-namespaces");
            }
            cmd.args(["-o", "json", "--request-timeout=20s"])
        }
        _ => cmd.args(["-o", "json", "--only-show-errors"]),
    };
    for (name, value) in flags {
        let value = value.trim();
        if value.is_empty() {
            continue;
        }
        if !allowed.contains(&name.as_str()) || !safe(value) {
            return Err(format!("Refusing flag {name} for {tool}"));
        }
        cmd.args([name.as_str(), value]);
    }
    run_limited(cmd, tool, CLI_TIMEOUT, CLI_MAX_OUTPUT)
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
        // read verbs at the end of commands that run, submit, clone or destroy something
        for c in [
            &["workflows", "run", "list"][..], &["builds", "submit", "list"], &["source", "repos", "clone", "list"], &["functions", "call", "list"],
            &["kms", "keys", "versions", "destroy", "list"], &["components", "install", "list"], &["compute", "instances", "suspend", "list"],
            &["compute instances", "list"], &["list"], &[],
        ] {
            assert!(cloud_read_only("gcloud", &a(c)).is_err(), "{c:?}");
        }
        for c in [&["vm", "run-command", "show"][..], &["vm", "deallocate", "list"], &["rest", "show"], &["keyvault", "secret", "show"], &["storage", "account", "keys", "list"]] {
            assert!(cloud_read_only("az", &a(c)).is_err(), "{c:?}");
        }
        assert!(cloud_read_only("aws", &a(&["--debug", "list-buckets"])).is_err());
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
        // So does one that could not be put in place (its name is taken by a folder).
        fs::create_dir_all(root.join("views/z.yaml")).unwrap();
        let taken = BTreeMap::from([("vastitecture.yaml".to_string(), "name: Changed\n".to_string()), ("views/z.yaml".to_string(), "id: z\n".to_string())]);
        assert!(apply_changes(&root, &taken, &[]).is_err());
        assert_eq!(fs::read_to_string(root.join("vastitecture.yaml")).unwrap(), "format: 1\nname: Batch\n");
        fs::remove_dir(root.join("views/z.yaml")).unwrap();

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


#[cfg(test)]
mod shell_review_tests {
    use super::*;

    #[test]
    fn git_reports_names_that_are_not_ascii_relative_to_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("modèle");
        fs::create_dir_all(ws.join("views")).unwrap();
        let run = |args: &[&str]| assert!(Command::new("git").arg("-C").arg(dir.path()).args(args).output().unwrap().status.success(), "git {args:?}");
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@example.com"]);
        run(&["config", "user.name", "t"]);
        run(&["config", "commit.gpgsign", "false"]);
        fs::write(ws.join("views/übersicht.yaml"), "id: v\nname: A view with some text\n").unwrap();
        fs::write(ws.join("views/plain.yaml"), "id: p\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "-qm", "first"]);
        let at_head = git_files_at(&ws, "HEAD").unwrap();
        assert_eq!(at_head.keys().collect::<Vec<_>>(), vec!["views/plain.yaml", "views/übersicht.yaml"]);
        assert!(git_status(&ws).files.is_empty());

        run(&["mv", "modèle/views/übersicht.yaml", "modèle/views/größe.yaml"]);
        fs::write(ws.join("views/plain.yaml"), "id: changed\n").unwrap();
        fs::write(ws.join("views/新.yaml"), "id: n\n").unwrap();
        let mut files: Vec<_> = git_status(&ws).files.into_iter().map(|f| (f.status, f.path)).collect();
        files.sort();
        let expected = [("??", "views/新.yaml"), ("M", "views/plain.yaml"), ("R", "views/größe.yaml")];
        assert_eq!(files, expected.map(|(s, p)| (s.to_string(), p.to_string())));
    }

    #[test]
    fn a_damaged_search_index_is_built_again() {
        let dir = tempfile::tempdir().unwrap();
        // SQLite's NOFOLLOW needs a canonical temp parent on macOS.
        let db = dir.path().canonicalize().unwrap().join("i.sqlite");
        let files: BTreeMap<String, String> = (0..400).map(|i| (format!("views/{i}.yaml"), format!("name: Order {i} {}", "word ".repeat(50)))).collect();
        // Not a database at all.
        fs::write(&db, "x".repeat(5000)).unwrap();
        let mut idx = SearchIndex::open(Some(&db)).unwrap();
        idx.sync(&files).unwrap();
        drop(idx);
        // A database with a readable start and damaged pages.
        let mut bytes = fs::read(&db).unwrap();
        let keep = 4096;
        bytes[keep..].fill(0xAB);
        fs::write(&db, bytes).unwrap();
        let mut idx = SearchIndex::open(Some(&db)).unwrap();
        assert_eq!(idx.sync_and_search(&files, "order 17", 10).unwrap()[0].path, "views/17.yaml");
        drop(idx);
        assert!(!SearchIndex::open(Some(&db)).unwrap().search("order", 5).unwrap().is_empty());
    }

    #[test]
    fn logging_from_many_threads_rotates_once() {
        let dir = tempfile::tempdir().unwrap();
        for round in 0..100 {
            let logs = dir.path().join(round.to_string());
            fs::create_dir_all(&logs).unwrap();
            fs::write(logs.join("vastitecture.log"), format!("history{}\n", ".".repeat(5000))).unwrap();
            let start = std::sync::Barrier::new(8);
            std::thread::scope(|s| {
                for _ in 0..8 {
                    s.spawn(|| {
                        start.wait();
                        append_log_with_limit(&logs, "info", "line", 5000).unwrap();
                    });
                }
            });
            assert!(fs::read_to_string(logs.join("vastitecture.log.1")).unwrap().starts_with("history"), "round {round} lost the log");
            assert_eq!(fs::read_to_string(logs.join("vastitecture.log")).unwrap().lines().count(), 8);
        }
    }

    #[test]
    fn cloud_flag_values_are_never_options_or_blank() {
        let list = ["vm".to_string(), "list".to_string()];
        let refused = |v: &str| cloud_cli("az", &list, &[("--subscription".into(), v.into())]).is_err_and(|e| e.starts_with("Refusing flag"));
        assert!(refused("--debug") && refused("-h"));
        // Blank is the same as left out, and an ordinary name with spaces is fine.
        assert!(!refused("   ") && !refused("My Subscription 1"));
    }

    #[cfg(unix)]
    #[test]
    fn a_command_that_hangs_or_floods_is_stopped() {
        let sh = |script: &str, max: u64| {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", script]);
            let began = Instant::now();
            let result = run_limited(cmd, "tool", Duration::from_secs(1), max);
            assert!(began.elapsed() < Duration::from_secs(10), "{script}");
            result
        };
        assert_eq!(sh("echo ok; echo noise >&2", 100).unwrap(), "ok\n");
        assert_eq!(sh("cat", 100).unwrap(), "", "no input to wait for");
        assert_eq!(sh("echo bad >&2; exit 3", 100).unwrap_err(), "bad");
        assert!(sh("exit 3", 100).unwrap_err().contains("failed"));
        assert!(sh("exec sleep 60", 100).unwrap_err().contains("did not finish"));
        assert!(sh("exec >&-; exec sleep 60", 100).unwrap_err().contains("did not finish"));
        assert!(sh("exec yes", 1000).unwrap_err().contains("returned more than"));
        // More than a pipe holds, on both streams.
        assert_eq!(sh("head -c 300000 /dev/zero >&2; head -c 300000 /dev/zero", 1_000_000).unwrap().len(), 300_000);
    }

    #[test]
    fn windows_paths_lose_only_the_prefix_other_programs_do_not_know() {
        assert_eq!(without_verbatim_prefix(r"\\?\C:\models\shop"), r"C:\models\shop");
        assert_eq!(without_verbatim_prefix(r"\\?\UNC\server\share\shop"), r"\\server\share\shop");
        assert_eq!(without_verbatim_prefix(r"\\?\Volume{1}\x"), r"\\?\Volume{1}\x");
        assert_eq!(without_verbatim_prefix("/home/me/shop"), "/home/me/shop");
    }
}
