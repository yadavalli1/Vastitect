//! Tauri shell. Kept thin on purpose: filesystem, file watching, Git status, keychain,
//! search index, plugin folder discovery and a permission-checked HTTP bridge.
//! Every command delegates to `vastitecture-shell` or a platform crate.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use vastitecture_shell as shell;

mod http;
mod watch;

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

fn lock_or_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
struct WindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

fn clamp_window_state(mut ws: WindowState) -> WindowState {
    ws.width = ws.width.clamp(900, 7680);
    ws.height = ws.height.clamp(600, 4320);
    if ws.x < -10_000 || ws.x > 16_000 {
        ws.x = 60;
    }
    if ws.y < -10_000 || ws.y > 16_000 {
        ws.y = 60;
    }
    ws
}

/// The state to remember after the window moved or changed size. While it is maximized or full screen,
/// its position and size are not the ones to go back to, so the last normal ones stay.
fn next_window_state(prev: Option<&WindowState>, now: WindowState) -> WindowState {
    match prev {
        Some(prev) if now.maximized => WindowState { maximized: true, ..prev.clone() },
        _ => clamp_window_state(now),
    }
}

struct AppState {
    watcher: Arc<Mutex<Option<watch::Handle>>>,
    watcher_gen: Arc<AtomicU64>,
    search: Arc<Mutex<Option<(PathBuf, shell::SearchIndex)>>>,
    search_dirty: Arc<AtomicBool>,
    http_client: Result<reqwest::Client, String>,
    /// Folders the user has opened or picked: the only ones the commands below act on.
    folders: Arc<Mutex<shell::FolderGrants>>,
    launch_path: Option<String>,
    config_dir: Arc<Mutex<Option<PathBuf>>>,
    log_dir: Arc<Mutex<Option<PathBuf>>>,
    window_state: Arc<Mutex<Option<WindowState>>>,
    /// Set once the webview has flushed its saves and asked to quit, so the exit is not intercepted again.
    quit_confirmed: Arc<AtomicBool>,
    /// When the webview was last asked to save and quit, while it has not answered yet.
    quit_requested_at: Mutex<Option<std::time::Instant>>,
}

impl Default for AppState {
    fn default() -> Self {
        let launch_path = std::env::args()
            .nth(1)
            .filter(|a| !a.starts_with('-'))
            .and_then(|a| {
                let p = PathBuf::from(&a);
                p.is_dir().then(|| shell::without_verbatim_prefix(&p.canonicalize().unwrap_or(p).to_string_lossy()))
            });
        Self {
            watcher: Arc::new(Mutex::new(None)),
            watcher_gen: Arc::new(AtomicU64::new(0)),
            search: Arc::new(Mutex::new(None)),
            search_dirty: Arc::new(AtomicBool::new(true)),
            http_client: http::client().map_err(|e| shell::error_chain(&e)),
            folders: Arc::new(Mutex::new(shell::FolderGrants::default())),
            launch_path,
            config_dir: Arc::new(Mutex::new(None)),
            log_dir: Arc::new(Mutex::new(None)),
            window_state: Arc::new(Mutex::new(None)),
            quit_confirmed: Arc::new(AtomicBool::new(false)),
            quit_requested_at: Mutex::new(None),
        }
    }
}

/// Ask in a native dialog, which the webview cannot answer, whether a folder may be opened. Needed for a
/// folder the app has no record of the user choosing, such as a recent workspace from an earlier version.
fn confirm_folder(app: &AppHandle, folder: &Path) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let mut dialog = app
        .dialog()
        .message(format!("Allow Vastitecture to read and change the files in this folder?\n\n{}", folder.display()))
        .title("Open folder")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Open".into(), "Cancel".into()));
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.parent(&win);
    }
    dialog.blocking_show()
}

/// Let the user pick a folder in the native dialog, and allow the app to use it. `remember` keeps a
/// workspace allowed after a restart; a folder that is only read once (discovery) is not remembered.
#[tauri::command]
async fn pick_folder(app: AppHandle, state: State<'_, AppState>, remember: bool) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let folders = state.folders.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file();
        if let Some(win) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&win);
        }
        let Some(picked) = dialog.blocking_pick_folder() else { return Ok(None) };
        let path = picked.into_path().map_err(|e| e.to_string())?;
        grant(&folders, &path, remember)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Allow a folder. Failing to remember it only means the user is asked again after a restart.
fn grant(folders: &Mutex<shell::FolderGrants>, path: &Path, remember: bool) -> Result<(), String> {
    let mut folders = lock_or_recover(folders);
    match folders.grant(path, remember) {
        Err(e) if !folders.allows(path) => Err(e),
        Err(e) => {
            if let Some(dir) = LOG_DIR.get() {
                let _ = shell::append_log(dir, "warn", &format!("Could not remember an opened folder: {e}"));
            }
            Ok(())
        }
        Ok(()) => Ok(()),
    }
}

/// Run `work` on a blocking thread, if `root` is a folder the user has opened.
async fn in_folder<T: Send + 'static>(state: &AppState, root: String, work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let folders = state.folders.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&root);
        lock_or_recover(&folders).check(root)?;
        work(root)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opening a workspace starts here, so this is the one command that asks about an unknown folder.
#[tauri::command]
async fn ws_read_all(app: AppHandle, state: State<'_, AppState>, root: String) -> Result<BTreeMap<String, String>, String> {
    let folders = state.folders.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&root);
        let allowed = lock_or_recover(&folders).check(root);
        if let Err(e) = allowed {
            if !root.is_dir() || !confirm_folder(&app, root) {
                return Err(e);
            }
            grant(&folders, root, true)?;
        }
        shell::read_all(root)
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn apply(state: &AppState, root: String, writes: BTreeMap<String, String>, removes: Vec<String>) -> Result<Vec<String>, String> {
    let dirty = state.search_dirty.clone();
    in_folder(state, root, move |root| {
        let changed = shell::apply_changes(root, &writes, &removes);
        // Also after an error, which can come when part of the files is already in place.
        if !matches!(&changed, Ok(c) if c.is_empty()) {
            dirty.store(true, Ordering::SeqCst);
        }
        changed
    })
    .await
}

#[tauri::command]
async fn ws_write(state: State<'_, AppState>, root: String, path: String, content: String) -> Result<(), String> {
    apply(&state, root, BTreeMap::from([(path, content)]), vec![]).await.map(|_| ())
}

#[tauri::command]
async fn ws_remove(state: State<'_, AppState>, root: String, path: String) -> Result<(), String> {
    apply(&state, root, BTreeMap::new(), vec![path]).await.map(|_| ())
}

#[tauri::command]
async fn ws_apply_changes(state: State<'_, AppState>, root: String, writes: BTreeMap<String, String>, removes: Vec<String>) -> Result<Vec<String>, String> {
    apply(&state, root, writes, removes).await
}

/// Watch the files of the workspace and emit a debounced "ws-changed" event (git pull, external editors).
#[tauri::command]
async fn ws_watch(app: AppHandle, state: State<'_, AppState>, root: String) -> Result<(), String> {
    lock_or_recover(&state.folders).check(Path::new(&root))?;
    let watcher_slot = state.watcher.clone();
    let gen_counter = state.watcher_gen.clone();
    let search_dirty = state.search_dirty.clone();
    let gen = gen_counter.fetch_add(1, Ordering::SeqCst) + 1;
    // Drop any previous watcher before setting up the new one so stale events never overlap.
    *lock_or_recover(&watcher_slot) = None;

    tauri::async_runtime::spawn_blocking(move || {
        let current = gen_counter.clone();
        let handle = watch::start(
            Path::new(&root),
            move || search_dirty.store(true, Ordering::SeqCst),
            move || {
                if current.load(Ordering::SeqCst) == gen {
                    let _ = app.emit("ws-changed", ());
                }
            },
        )?;
        let mut guard = lock_or_recover(&watcher_slot);
        if gen_counter.load(Ordering::SeqCst) == gen {
            *guard = Some(handle);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ws_unwatch(state: State<'_, AppState>) -> Result<(), String> {
    state.watcher_gen.fetch_add(1, Ordering::SeqCst);
    *lock_or_recover(&state.watcher) = None;
    Ok(())
}

fn decode_hex_utf8(hex: &str, what: &str) -> Result<String, String> {
    if hex.is_empty() || !hex.len().is_multiple_of(2) {
        return Err(format!("Invalid {what} header"));
    }
    let mut raw = Vec::with_capacity(hex.len() / 2);
    for i in (0..hex.len()).step_by(2) {
        let byte = u8::from_str_radix(&hex[i..i + 2], 16).map_err(|_| format!("Invalid {what} hex"))?;
        raw.push(byte);
    }
    String::from_utf8(raw).map_err(|_| format!("Invalid UTF-8 in {what}"))
}

/// Only a bare file name is accepted as the suggested name: the folder always comes from the user.
fn suggested_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let clean: String = base.chars().filter(|c| !c.is_control()).take(200).collect();
    if clean.is_empty() || clean == "." || clean == ".." { "export".into() } else { clean }
}

/// Save bytes to a file the user picks in the native save dialog. The webview never supplies the
/// destination path, so a compromised page cannot write anywhere on disk. Returns false if cancelled.
#[tauri::command]
async fn save_binary(app: AppHandle, req: tauri::ipc::Request<'_>) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let tauri::ipc::InvokeBody::Raw(bytes) = req.body() else {
        return Err("save_binary expects raw bytes".into());
    };
    let bytes = bytes.clone();
    let name = req
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|h| decode_hex_utf8(h, "x-file-name"))
        .transpose()?
        .map(|n| suggested_file_name(&n))
        .unwrap_or_else(|| "export".into());
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_file_name(&name);
        if let Some(win) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&win);
        }
        let Some(picked) = dialog.blocking_save_file() else { return Ok(false) };
        let path = picked.into_path().map_err(|e| e.to_string())?;
        shell::write_binary_atomic(&path, &bytes)?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Let the user pick files in the native open dialog and return their names and contents. The
/// native dialog is used instead of an <input type="file"> because WebKit can drop that input's
/// change event, so clicking Open sometimes did nothing (#41). The webview never names a path to
/// read. Framing, per file: name length (u32 LE), UTF-8 name, content length (u32 LE), content.
#[tauri::command]
async fn pick_files(app: AppHandle, extensions: Vec<String>, multiple: bool) -> Result<tauri::ipc::Response, String> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        let exts: Vec<&str> = extensions
            .iter()
            .map(|e| e.trim().trim_start_matches('.'))
            .filter(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_alphanumeric()))
            .collect();
        let mut dialog = app.dialog().file();
        // macOS's open panel sometimes grays out a file it should allow, typically one just saved by
        // another app, until the panel is opened again (#46). There the panel shows every file and the
        // extension is checked here instead; elsewhere the dialog's own filter is reliable.
        if !exts.is_empty() && !cfg!(target_os = "macos") {
            dialog = dialog.add_filter("Supported files", &exts);
        }
        if let Some(win) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&win);
        }
        let picked = if multiple {
            dialog.blocking_pick_files().unwrap_or_default()
        } else {
            dialog.blocking_pick_file().map(|f| vec![f]).unwrap_or_default()
        };
        let mut paths = Vec::new();
        for f in picked {
            paths.push(f.into_path().map_err(|e| e.to_string())?);
        }
        let unsupported: Vec<String> = paths
            .iter()
            .filter(|p| !extension_allowed(p, &exts))
            .map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
            .collect();
        if !unsupported.is_empty() {
            let list = exts.iter().map(|e| format!(".{e}")).collect::<Vec<_>>().join(", ");
            return Err(format!("Not a supported file type: {} (choose {list})", unsupported.join(", ")));
        }
        let mut out = Vec::new();
        for path in paths {
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let bytes = std::fs::read(&path).map_err(|e| format!("Could not read {name}: {e}"))?;
            let len = u32::try_from(bytes.len()).map_err(|_| format!("{name} is too large to import"))?;
            out.extend_from_slice(&(name.len() as u32).to_le_bytes());
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(&len.to_le_bytes());
            out.extend_from_slice(&bytes);
        }
        Ok(tauri::ipc::Response::new(out))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Whether a picked file has one of the allowed extensions (any file when none are given).
fn extension_allowed(path: &Path, exts: &[&str]) -> bool {
    exts.is_empty()
        || path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| exts.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

#[tauri::command]
async fn git_status(state: State<'_, AppState>, root: String) -> Result<shell::GitInfo, String> {
    in_folder(&state, root, |root| Ok(shell::git_status(root))).await
}

#[tauri::command]
async fn git_diff(state: State<'_, AppState>, root: String, path: String) -> Result<String, String> {
    in_folder(&state, root, move |root| shell::git_diff(root, &path)).await
}

#[tauri::command]
async fn git_files_at(state: State<'_, AppState>, root: String, rev: String) -> Result<BTreeMap<String, String>, String> {
    in_folder(&state, root, move |root| shell::git_files_at(root, &rev)).await
}

#[tauri::command]
async fn read_tree(state: State<'_, AppState>, root: String) -> Result<Vec<shell::TreeFile>, String> {
    in_folder(&state, root, |root| shell::read_tree(root, 20_000)).await
}

#[tauri::command]
async fn git_log(state: State<'_, AppState>, root: String) -> Result<Vec<shell::GitCommit>, String> {
    in_folder(&state, root, |root| Ok(shell::git_log(root, 30))).await
}

/// Full-text search over the workspace files. The index is a cache in the app's cache folder
/// and re-syncs only when the workspace changed or switched.
#[tauri::command]
async fn search(app: AppHandle, state: State<'_, AppState>, root: String, query: String) -> Result<Vec<shell::SearchHit>, String> {
    let search_arc = state.search.clone();
    let dirty_flag = state.search_dirty.clone();
    let cache_dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("search");
    in_folder(&state, root, move |root| {
        let root_path = root.to_path_buf();
        let mut guard = lock_or_recover(&search_arc);
        let switched = guard.as_ref().map(|(r, _)| r != &root_path).unwrap_or(true);
        if switched {
            // The index lives in the app's own cache folder, keyed by the workspace path, so a workspace
            // cannot ship a prepared database or point the index somewhere else with a link.
            let db = cache_dir.join(format!("{}.sqlite", shell::path_key(&root_path)));
            *guard = Some((root_path.clone(), shell::SearchIndex::open(Some(&db))?));
        }
        let dirty = dirty_flag.swap(false, Ordering::SeqCst);
        let (_, index) = guard.as_mut().ok_or("Search index unavailable")?;
        if !switched && !dirty {
            if let Ok(hits) = index.search(&query, 50) {
                return Ok(hits);
            }
        }
        // Keep the index marked stale if this fails, so the next search tries again.
        shell::read_all(&root_path).and_then(|files| index.sync_and_search(&files, &query, 50)).inspect_err(|_| dirty_flag.store(true, Ordering::SeqCst))
    })
    .await
}

/// The AI agent skill, compiled into the app so only these exact files can be installed.
const SKILL_FILES: [(&str, &str); 8] = [
    ("SKILL.md", include_str!("../../../../skills/vastitecture-modeling/SKILL.md")),
    ("examples/archimate-capabilities.yaml", include_str!("../../../../skills/vastitecture-modeling/examples/archimate-capabilities.yaml")),
    ("examples/c4-system.yaml", include_str!("../../../../skills/vastitecture-modeling/examples/c4-system.yaml")),
    ("examples/ddd-context-map.yaml", include_str!("../../../../skills/vastitecture-modeling/examples/ddd-context-map.yaml")),
    ("examples/orbit-strategy.yaml", include_str!("../../../../skills/vastitecture-modeling/examples/orbit-strategy.yaml")),
    ("reference/modeling-guide.md", include_str!("../../../../skills/vastitecture-modeling/reference/modeling-guide.md")),
    ("reference/notations.md", include_str!("../../../../skills/vastitecture-modeling/reference/notations.md")),
    ("reference/spec-format.md", include_str!("../../../../skills/vastitecture-modeling/reference/spec-format.md")),
];

/// Install the agent skill where Claude Code (~/.claude/skills) or Codex ($CODEX_HOME/skills) finds it.
/// Returns the folder written.
#[tauri::command]
async fn install_skill(app: AppHandle, target: String) -> Result<String, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let skills = match target.as_str() {
            "claude" => home.join(".claude").join("skills"),
            "codex" => std::env::var_os("CODEX_HOME").filter(|d| !d.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".codex")).join("skills"),
            _ => return Err(format!("Unknown agent {target}")),
        };
        let files: BTreeMap<String, String> = SKILL_FILES.iter().map(|(p, t)| (p.to_string(), t.to_string())).collect();
        shell::write_files(&skills.join("vastitecture-modeling"), &files)
    })
    .await
    .map_err(|e| e.to_string())?
}

const KEYCHAIN_SERVICE: &str = "vastitecture";

#[tauri::command]
async fn secret_get(name: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || match keyring::Entry::new(KEYCHAIN_SERVICE, &name).map_err(|e| e.to_string())?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn secret_set(name: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &name).map_err(|e| e.to_string())?;
        if value.is_empty() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(e.to_string()),
            }
        } else {
            entry.set_password(&value).map_err(|e| e.to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// HTTP bridge for connectors, plugins and the AI assistant. The webview checks plugin
/// permissions and passes the plugin's approved hosts, which are checked again here for the first
/// address and every redirect; the app itself never calls this unless the user runs one of those.
#[tauri::command]
async fn http_fetch(
    state: State<'_, AppState>,
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    allow_hosts: Option<Vec<String>>,
) -> Result<http::HttpResponse, String> {
    // Never fall back to a default client: it would follow redirects by itself.
    let client = state.http_client.clone()?;
    http::fetch(&client, &url, method, headers.unwrap_or_default(), body, allow_hosts.as_deref()).await
}

/// Plugin folders from ~/.vastitecture/plugins and <workspace>/.vastitecture/plugins.
#[tauri::command]
async fn plugins_list(app: AppHandle, state: State<'_, AppState>, workspace: Option<String>) -> Result<Vec<shell::PluginFolder>, String> {
    let home = app.path().home_dir().ok();
    let folders = state.folders.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = home.map(|h| shell::user_plugins(&h)).unwrap_or_default();
        if let Some(ws) = workspace.map(PathBuf::from).filter(|ws| lock_or_recover(&folders).allows(ws)) {
            out.extend(shell::workspace_plugins(&ws));
        }
        out
    })
    .await
    .map_err(|e| e.to_string())
}

/// One file of a plugin listed by `plugins_list`; no other folder can be read.
#[tauri::command]
async fn plugin_read(app: AppHandle, state: State<'_, AppState>, dir: String, file: String) -> Result<String, String> {
    let home = app.path().home_dir().ok();
    let folders = state.folders.clone();
    tauri::async_runtime::spawn_blocking(move || shell::read_plugin_file(Path::new(&dir), &file, home.as_deref(), |ws| lock_or_recover(&folders).allows(ws)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reveal_folder(state: State<'_, AppState>, path: String) -> Result<(), String> {
    in_folder(&state, path, shell::reveal_folder).await
}

/// Read-only cloud discovery through the user's own aws, gcloud or az CLI and local login.
#[tauri::command]
async fn cloud_cli(tool: String, args: Vec<String>, flags: Vec<(String, String)>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || shell::cloud_cli(&tool, &args, &flags))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn launch_path(state: State<'_, AppState>) -> Option<String> {
    state.launch_path.clone()
}

#[tauri::command]
async fn log_event(state: State<'_, AppState>, level: String, message: String) -> Result<(), String> {
    let dir = lock_or_recover(&state.log_dir).clone();
    let Some(dir) = dir else { return Ok(()) };
    let level = match level.as_str() {
        "debug" | "info" | "warn" | "error" => level,
        _ => "info".to_string(),
    };
    tauri::async_runtime::spawn_blocking(move || shell::append_log(&dir, &level, &message))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct NativeDiagnostics {
    os: &'static str,
    arch: &'static str,
    version: String,
    log_tail: String,
}

#[tauri::command]
async fn get_diagnostics(app: AppHandle, state: State<'_, AppState>) -> Result<NativeDiagnostics, String> {
    let dir = lock_or_recover(&state.log_dir).clone();
    let version = app.package_info().version.to_string();
    let log_tail = match dir {
        Some(d) => tauri::async_runtime::spawn_blocking(move || shell::read_recent_logs(&d, 32_768))
            .await
            .unwrap_or_default(),
        None => String::new(),
    };
    Ok(NativeDiagnostics { os: std::env::consts::OS, arch: std::env::consts::ARCH, version, log_tail })
}

fn save_window_state(config_dir: &Path, ws: &WindowState) {
    let Ok(json) = serde_json::to_string_pretty(&clamp_window_state(ws.clone())) else { return };
    let _ = shell::write_binary_atomic(&config_dir.join("window-state.json"), json.as_bytes());
}

fn load_window_state(config_dir: &Path) -> Option<WindowState> {
    let raw = std::fs::read_to_string(config_dir.join("window-state.json")).ok()?;
    serde_json::from_str::<WindowState>(&raw).ok().map(clamp_window_state)
}

const MENU_QUIT: &str = "menu:quit";
const QUIT_EVENT: &str = "app-quit-requested";

fn persist_window_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    let cfg = lock_or_recover(&state.config_dir).clone();
    let ws = lock_or_recover(&state.window_state).clone();
    if let (Some(cfg), Some(ws)) = (cfg, ws) {
        save_window_state(&cfg, &ws);
    }
}

/// If the webview has not answered a quit request in this long, it is presumed hung and the next quit goes through.
const QUIT_UNANSWERED: Duration = Duration::from_secs(15);

/// Ask the webview to flush its saves before quitting. It answers with `app_quit`, or with
/// `app_quit_cancelled` when it keeps the app open to ask the user. Returns false when the exit
/// should simply go ahead: already confirmed, no window to flush, or a webview that never answered.
fn request_quit(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    if state.quit_confirmed.load(Ordering::SeqCst) || app.get_webview_window("main").is_none() {
        return false;
    }
    {
        let mut pending = lock_or_recover(&state.quit_requested_at);
        match *pending {
            Some(at) if at.elapsed() > QUIT_UNANSWERED => return false,
            Some(_) => {}
            None => *pending = Some(std::time::Instant::now()),
        }
    }
    app.emit(QUIT_EVENT, ()).is_ok()
}

/// The webview kept the app open (a save failed and it is asking the user what to do).
#[tauri::command]
fn app_quit_cancelled(state: State<'_, AppState>) {
    *lock_or_recover(&state.quit_requested_at) = None;
}

/// Called by the webview once every edit is saved (or the user chose to discard them).
#[tauri::command]
fn app_quit(app: AppHandle, state: State<'_, AppState>) {
    state.quit_confirmed.store(true, Ordering::SeqCst);
    persist_window_state(&app);
    app.exit(0);
}

/// True if at least a usable strip (title bar sized) of the window is on one of the monitors.
fn visible_on_monitors(ws: &WindowState, monitors: &[(i32, i32, u32, u32)]) -> bool {
    monitors.iter().any(|&(mx, my, mw, mh)| {
        let left = ws.x.max(mx);
        let right = (ws.x.saturating_add(ws.width as i32)).min(mx.saturating_add(mw as i32));
        let top = ws.y.max(my);
        let bottom = (ws.y.saturating_add(40)).min(my.saturating_add(mh as i32));
        right - left >= 100 && bottom - top >= 20
    })
}

#[cfg(desktop)]
fn build_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
    // Quit is our own item, not the predefined one: the predefined Quit ends the process without a
    // close event, so the webview would never get to flush its last autosave.
    let quit = MenuItemBuilder::with_id(MENU_QUIT, "Quit Vastitecture").accelerator("CmdOrCtrl+Q").build(app)?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&MenuItemBuilder::with_id("menu:new-workspace", "New or open workspace…").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:save", "Save now").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:versions", "Compare saved versions…").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("menu:import", "Import files…").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:paste-import", "Import from pasted text…").build(app)?);
    #[cfg(not(target_os = "macos"))]
    let file = file.separator().item(&quit);
    let file = file.build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&MenuItemBuilder::with_id("menu:page:diagram", "Diagrams").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:command-palette", "Command palette").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:search", "Search").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("menu:code", "Toggle diagram as code").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:problems", "Toggle problems panel").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:theme", "Toggle theme").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:present", "Presentation mode").build(app)?)
        .build()?;
    #[cfg(target_os = "macos")]
    {
        // On macOS the first submenu is always shown as the application menu, so it must be one.
        let app_menu = SubmenuBuilder::new(app, "Vastitecture")
            .item(&MenuItemBuilder::with_id("menu:about", "About Vastitecture").build(app)?)
            .separator()
            .item(&MenuItemBuilder::with_id("menu:page:settings", "Settings…").accelerator("Cmd+,").build(app)?)
            .separator()
            .item(&PredefinedMenuItem::services(app, None)?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, None)?)
            .item(&PredefinedMenuItem::hide_others(app, None)?)
            .item(&PredefinedMenuItem::show_all(app, None)?)
            .separator()
            .item(&quit)
            .build()?;
        let window = SubmenuBuilder::new(app, "Window")
            .item(&PredefinedMenuItem::minimize(app, None)?)
            .item(&PredefinedMenuItem::maximize(app, None)?)
            .separator()
            .item(&PredefinedMenuItem::close_window(app, None)?)
            .build()?;
        let help = SubmenuBuilder::new(app, "Help")
            .item(&MenuItemBuilder::with_id("menu:diagnostics", "Copy diagnostics").build(app)?)
            .build()?;
        MenuBuilder::new(app).items(&[&app_menu, &file, &edit, &view, &window, &help]).build()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let help = SubmenuBuilder::new(app, "Help")
            .item(&MenuItemBuilder::with_id("menu:page:settings", "Settings").build(app)?)
            .item(&MenuItemBuilder::with_id("menu:diagnostics", "Copy diagnostics").build(app)?)
            .separator()
            .item(&MenuItemBuilder::with_id("menu:about", "About Vastitecture").build(app)?)
            .build()?;
        MenuBuilder::new(app).items(&[&file, &edit, &view, &help]).build()
    }
}

/// Whether this build carries the public key that updates are checked against. The repository holds a
/// placeholder; the release workflow puts the real key in (docs/RELEASE-SIGNING.md).
fn updater_configured(config: &tauri::Config) -> bool {
    let key = config.plugins.0.get("updater").and_then(|u| u.get("pubkey")).and_then(|k| k.as_str()).unwrap_or_default();
    !key.trim().is_empty() && !key.starts_with("REPLACE_WITH")
}

#[tauri::command]
fn updates_available(app: AppHandle) -> bool {
    updater_configured(app.config())
}

fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(dir) = LOG_DIR.get() {
            let _ = shell::append_log(dir, "panic", &format!("{info}"));
        }
        prev(info);
    }));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_panic_hook();
    let state = AppState::default();
    let config_slot = state.config_dir.clone();
    let win_slot = state.window_state.clone();

    let builder = tauri::Builder::default();
    // v1 defaults to port 4445; only start the test driver with an explicit valid port.
    #[cfg(feature = "gui-test")]
    let builder = if std::env::var("TAURI_WEBDRIVER_PORT")
        .ok()
        .and_then(|port| port.parse::<u16>().ok())
        .is_some_and(|port| port != 0)
    { builder.plugin(tauri_plugin_wdio_webdriver::init()) } else { builder };
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .setup(|app| {
            let state = app.state::<AppState>();
            if let Ok(dir) = app.path().app_log_dir().or_else(|_| app.path().app_cache_dir().map(|c| c.join("logs"))) {
                let _ = LOG_DIR.set(dir.clone());
                *lock_or_recover(&state.log_dir) = Some(dir);
            }
            if let Ok(cfg) = app.path().app_config_dir() {
                *lock_or_recover(&state.config_dir) = Some(cfg.clone());
                *lock_or_recover(&state.folders) = shell::FolderGrants::open(cfg.join("opened-folders"));
                if let Some(ws) = load_window_state(&cfg) {
                    *lock_or_recover(&state.window_state) = Some(ws.clone());
                    if let Some(win) = app.get_webview_window("main") {
                        let monitors: Vec<(i32, i32, u32, u32)> = win
                            .available_monitors()
                            .unwrap_or_default()
                            .iter()
                            .map(|m| (m.position().x, m.position().y, m.size().width, m.size().height))
                            .collect();
                        let _ = win.set_size(tauri::Size::Physical(tauri::PhysicalSize { width: ws.width, height: ws.height }));
                        // A monitor may have been unplugged since: only restore a position that is still on screen.
                        if monitors.is_empty() || visible_on_monitors(&ws, &monitors) {
                            let _ = win.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x: ws.x, y: ws.y }));
                        } else {
                            let _ = win.center();
                        }
                        if ws.maximized {
                            let _ = win.maximize();
                        }
                    }
                }
            }
            // A folder named on the command line was chosen by the user.
            if let Some(path) = &state.launch_path {
                let _ = grant(&state.folders, Path::new(path), true);
            }
            #[cfg(desktop)]
            {
                if updater_configured(app.config()) {
                    app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
                }
                if let Ok(menu) = build_menu(app.handle()) {
                    let _ = app.set_menu(menu);
                    app.on_menu_event(|handle, event| {
                        if event.id().as_ref() == MENU_QUIT {
                            if !request_quit(handle) {
                                handle.exit(0);
                            }
                        } else {
                            let _ = handle.emit("menu-action", event.id().as_ref());
                        }
                    });
                }
            }
            Ok(())
        })
        .on_window_event(move |win, event| {
            if win.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    if win.is_minimized().unwrap_or(false) {
                        return;
                    }
                    let maximized = win.is_maximized().unwrap_or(false) || win.is_fullscreen().unwrap_or(false);
                    // The inner size, because that is what `set_size` sets: the outer one includes the title
                    // bar and borders, so the window would grow by them at every start.
                    if let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size()) {
                        let mut slot = lock_or_recover(&win_slot);
                        let next = next_window_state(slot.as_ref(), WindowState { x: pos.x, y: pos.y, width: size.width, height: size.height, maximized });
                        *slot = Some(next);
                    }
                }
                WindowEvent::CloseRequested { .. } => {
                    if let (Some(cfg), Some(ws)) = (lock_or_recover(&config_slot).clone(), lock_or_recover(&win_slot).clone()) {
                        save_window_state(&cfg, &ws);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            install_skill,
            pick_folder,
            ws_read_all,
            ws_write,
            ws_remove,
            ws_apply_changes,
            ws_watch,
            ws_unwatch,
            save_binary,
            pick_files,
            app_quit,
            app_quit_cancelled,
            git_files_at,
            read_tree,
            git_log,
            git_status,
            git_diff,
            search,
            secret_get,
            secret_set,
            http_fetch,
            plugins_list,
            plugin_read,
            cloud_cli,
            reveal_folder,
            launch_path,
            log_event,
            get_diagnostics,
            updates_available
        ])
        .build(tauri::generate_context!())
        .expect("error while building Vastitecture")
        .run(|handle, event| match event {
            // An exit that did not come from us (Dock > Quit on macOS, OS shutdown prompts): hold it
            // until the webview has saved. Exits with a code come from app_quit, restart or the updater.
            RunEvent::ExitRequested { code: None, api, .. } => {
                if request_quit(handle) {
                    api.prevent_exit();
                }
            }
            RunEvent::Exit => persist_window_state(handle),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picked_files_are_checked_against_the_allowed_extensions() {
        let exts = ["yaml", "yml", "json"];
        assert!(extension_allowed(Path::new("/tmp/openapi copy 3.yaml"), &exts));
        assert!(extension_allowed(Path::new("/tmp/API.YML"), &exts));
        assert!(!extension_allowed(Path::new("/tmp/notes.txt"), &exts));
        assert!(!extension_allowed(Path::new("/tmp/yaml"), &exts));
        assert!(extension_allowed(Path::new("/tmp/anything"), &[]));
    }

    #[test]
    fn lock_or_recover_survives_poisoned_mutex() {
        let m = Arc::new(Mutex::new(41));
        let m2 = m.clone();
        let _ = std::thread::spawn(move || {
            let _g = m2.lock().unwrap();
            panic!("poison intentionally");
        })
        .join();
        assert!(m.is_poisoned());
        let mut guard = lock_or_recover(&m);
        *guard += 1;
        assert_eq!(*guard, 42);
    }

    #[test]
    fn decode_hex_handles_unicode_and_rejects_bad_input() {
        let orig = "Übersicht model.png";
        let hex: String = orig.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(decode_hex_utf8(&hex, "x-file-name").unwrap(), orig);
        assert!(decode_hex_utf8("", "x").is_err());
        assert!(decode_hex_utf8("abc", "x").is_err());
        assert!(decode_hex_utf8("zzzz", "x").is_err());
    }

    #[test]
    fn suggested_file_name_drops_folders() {
        assert_eq!(suggested_file_name("view.png"), "view.png");
        assert_eq!(suggested_file_name("/etc/passwd"), "passwd");
        assert_eq!(suggested_file_name("..\\..\\evil.exe"), "evil.exe");
        assert_eq!(suggested_file_name(".."), "export");
        assert_eq!(suggested_file_name(""), "export");
    }

    #[test]
    fn window_state_round_trips_and_clamps_bounds() {
        let dir = std::env::temp_dir().join(format!("vast-win-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let raw = WindowState { x: -32000, y: -32000, width: 200, height: 100, maximized: true };
        save_window_state(&dir, &raw);
        let loaded = load_window_state(&dir).unwrap();
        assert_eq!(loaded, WindowState { x: 60, y: 60, width: 900, height: 600, maximized: true });
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn maximizing_keeps_the_size_to_go_back_to() {
        let normal = WindowState { x: 100, y: 80, width: 1200, height: 800, maximized: false };
        let full = WindowState { x: 0, y: 0, width: 2560, height: 1400, maximized: true };
        let after = next_window_state(Some(&normal), full.clone());
        assert_eq!(after, WindowState { maximized: true, ..normal.clone() });
        assert_eq!(next_window_state(Some(&after), full.clone()), after);
        assert_eq!(next_window_state(Some(&after), normal.clone()), normal);
        assert_eq!(next_window_state(None, full.clone()), full);
    }

    #[test]
    fn updates_need_a_real_public_key() {
        let config = |key: &str| -> tauri::Config { serde_json::from_value(serde_json::json!({ "identifier": "x", "plugins": { "updater": { "pubkey": key } } })).unwrap() };
        assert!(!updater_configured(&config("REPLACE_WITH_TAURI_UPDATER_PUBLIC_KEY")));
        assert!(!updater_configured(&config("")));
        assert!(updater_configured(&config("dW50cnVzdGVkIGNvbW1lbnQ")));
        let shipped: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert!(shipped["plugins"]["updater"]["pubkey"].is_string(), "the release workflow replaces this value");
    }

    #[test]
    fn restored_window_must_overlap_a_monitor() {
        let ws = WindowState { x: 100, y: 100, width: 1200, height: 800, maximized: false };
        let primary = (0, 0, 1920, 1080);
        assert!(visible_on_monitors(&ws, &[primary]));
        // Was on a second monitor to the right that has been unplugged.
        let gone = WindowState { x: 2500, y: 200, ..ws.clone() };
        assert!(!visible_on_monitors(&gone, &[primary]));
        assert!(visible_on_monitors(&gone, &[primary, (1920, 0, 2560, 1440)]));
        // Title bar above the top of the screen is not reachable.
        let above = WindowState { x: 100, y: -500, ..ws };
        assert!(!visible_on_monitors(&above, &[primary]));
    }

    #[test]
    fn http_fetch_url_validation_blocks_non_http_schemes() {
        assert!(shell::validate_http_url("https://api.example.com/v1").is_ok());
        assert!(shell::validate_http_url("file:///etc/passwd").is_err());
        assert!(shell::validate_http_url("javascript:alert(1)").is_err());
    }
}
