//! Tauri shell. Kept thin on purpose: filesystem, file watching, Git status, keychain,
//! search index, plugin folder discovery and a permission-checked HTTP bridge.
//! Every command delegates to `vastitecture-shell` or a platform crate.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use vastitecture_shell as shell;

const MAX_HTTP_BYTES: usize = 25 * 1024 * 1024;
static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

fn lock_or_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

struct WatcherHandle {
    _watcher: RecommendedWatcher,
    stop: Arc<AtomicBool>,
}

impl Drop for WatcherHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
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

struct AppState {
    watcher: Arc<Mutex<Option<WatcherHandle>>>,
    watcher_gen: Arc<AtomicU64>,
    search: Arc<Mutex<Option<(PathBuf, shell::SearchIndex)>>>,
    search_dirty: Arc<AtomicBool>,
    http_client: reqwest::Client,
    launch_path: Option<String>,
    config_dir: Arc<Mutex<Option<PathBuf>>>,
    log_dir: Arc<Mutex<Option<PathBuf>>>,
    window_state: Arc<Mutex<Option<WindowState>>>,
}

impl Default for AppState {
    fn default() -> Self {
        let http_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::limited(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let launch_path = std::env::args()
            .nth(1)
            .filter(|a| !a.starts_with('-'))
            .and_then(|a| {
                let p = PathBuf::from(&a);
                p.is_dir().then(|| p.canonicalize().unwrap_or(p).to_string_lossy().to_string())
            });
        Self {
            watcher: Arc::new(Mutex::new(None)),
            watcher_gen: Arc::new(AtomicU64::new(0)),
            search: Arc::new(Mutex::new(None)),
            search_dirty: Arc::new(AtomicBool::new(true)),
            http_client,
            launch_path,
            config_dir: Arc::new(Mutex::new(None)),
            log_dir: Arc::new(Mutex::new(None)),
            window_state: Arc::new(Mutex::new(None)),
        }
    }
}

#[tauri::command]
async fn ws_read_all(root: String) -> Result<BTreeMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || shell::read_all(Path::new(&root)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ws_write(state: State<'_, AppState>, root: String, path: String, content: String) -> Result<(), String> {
    let dirty = state.search_dirty.clone();
    tauri::async_runtime::spawn_blocking(move || {
        shell::write_file(Path::new(&root), &path, &content)?;
        dirty.store(true, Ordering::SeqCst);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ws_remove(state: State<'_, AppState>, root: String, path: String) -> Result<(), String> {
    let dirty = state.search_dirty.clone();
    tauri::async_runtime::spawn_blocking(move || {
        shell::remove_file(Path::new(&root), &path)?;
        dirty.store(true, Ordering::SeqCst);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ws_apply_changes(state: State<'_, AppState>, root: String, writes: BTreeMap<String, String>, removes: Vec<String>) -> Result<Vec<String>, String> {
    let dirty = state.search_dirty.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let changed = shell::apply_changes(Path::new(&root), &writes, &removes)?;
        if !changed.is_empty() {
            dirty.store(true, Ordering::SeqCst);
        }
        Ok(changed)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Watch the workspace folder and emit a trailing-debounced "ws-changed" event (git pull, external editors).
#[tauri::command]
async fn ws_watch(app: AppHandle, state: State<'_, AppState>, root: String) -> Result<(), String> {
    let watcher_slot = state.watcher.clone();
    let gen_counter = state.watcher_gen.clone();
    let search_dirty = state.search_dirty.clone();
    let gen = gen_counter.fetch_add(1, Ordering::SeqCst) + 1;
    // Drop any previous watcher before setting up the new one so stale events never overlap.
    *lock_or_recover(&watcher_slot) = None;

    tauri::async_runtime::spawn_blocking(move || {
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let tx_watcher = tx.clone();
        let stop_watcher = stop.clone();
        let dirty_watcher = search_dirty.clone();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if stop_watcher.load(Ordering::SeqCst) {
                return;
            }
            let Ok(event) = res else { return };
            let relevant = event.paths.iter().any(|p| {
                let s = p.to_string_lossy().replace('\\', "/");
                !s.contains("/.git/") && !s.contains("/.vastitecture/cache") && !s.ends_with(".tmp")
            });
            if relevant {
                dirty_watcher.store(true, Ordering::SeqCst);
                let _ = tx_watcher.send(());
            }
        })
        .map_err(|e| e.to_string())?;
        watcher.watch(Path::new(&root), RecursiveMode::Recursive).map_err(|e| e.to_string())?;

        let stop_thread = stop.clone();
        let gen_thread = gen_counter.clone();
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                if stop_thread.load(Ordering::SeqCst) {
                    return;
                }
                while rx.recv_timeout(Duration::from_millis(300)).is_ok() {
                    if stop_thread.load(Ordering::SeqCst) {
                        return;
                    }
                }
                if stop_thread.load(Ordering::SeqCst) || gen_thread.load(Ordering::SeqCst) != gen {
                    return;
                }
                let _ = app.emit("ws-changed", ());
            }
        });

        let mut guard = lock_or_recover(&watcher_slot);
        if gen_counter.load(Ordering::SeqCst) == gen {
            *guard = Some(WatcherHandle { _watcher: watcher, stop });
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

fn decode_hex_path(hex: &str) -> Result<PathBuf, String> {
    if hex.is_empty() || !hex.len().is_multiple_of(2) {
        return Err("Invalid x-file-path header".into());
    }
    let mut raw = Vec::with_capacity(hex.len() / 2);
    for i in (0..hex.len()).step_by(2) {
        let byte = u8::from_str_radix(&hex[i..i + 2], 16).map_err(|_| "Invalid x-file-path hex".to_string())?;
        raw.push(byte);
    }
    let s = String::from_utf8(raw).map_err(|_| "Invalid UTF-8 file path".to_string())?;
    Ok(PathBuf::from(s))
}

#[derive(Deserialize)]
struct JsonBinaryPayload {
    path: String,
    bytes: Vec<u8>,
}

#[tauri::command]
async fn write_binary(req: tauri::ipc::Request<'_>) -> Result<(), String> {
    let (path, bytes) = match req.body() {
        tauri::ipc::InvokeBody::Raw(b) => {
            let hex = req
                .headers()
                .get("x-file-path")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "Missing x-file-path header".to_string())?;
            (decode_hex_path(hex)?, b.clone())
        }
        tauri::ipc::InvokeBody::Json(val) => {
            let parsed: JsonBinaryPayload = serde_json::from_value(val.clone()).map_err(|e| e.to_string())?;
            (PathBuf::from(parsed.path), parsed.bytes)
        }
    };
    tauri::async_runtime::spawn_blocking(move || shell::write_binary_atomic(&path, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_status(root: String) -> shell::GitInfo {
    tauri::async_runtime::spawn_blocking(move || shell::git_status(Path::new(&root)))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn git_diff(root: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || shell::git_diff(Path::new(&root), &path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_files_at(root: String, rev: String) -> Result<BTreeMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || shell::git_files_at(Path::new(&root), &rev))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_tree(root: String) -> Result<Vec<shell::TreeFile>, String> {
    tauri::async_runtime::spawn_blocking(move || shell::read_tree(Path::new(&root), 20_000))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_log(root: String) -> Vec<shell::GitCommit> {
    tauri::async_runtime::spawn_blocking(move || shell::git_log(Path::new(&root), 30))
        .await
        .unwrap_or_default()
}

/// Full-text search over the workspace files. The index is a cache in the app's cache folder
/// and re-syncs only when the workspace changed or switched.
#[tauri::command]
async fn search(app: AppHandle, state: State<'_, AppState>, root: String, query: String) -> Result<Vec<shell::SearchHit>, String> {
    let search_arc = state.search.clone();
    let dirty_flag = state.search_dirty.clone();
    let cache_dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("search");
    tauri::async_runtime::spawn_blocking(move || {
        let root_path = PathBuf::from(&root);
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
        if switched || dirty {
            index.sync(&shell::read_all(&root_path)?)?;
        }
        index.search(&query, 50)
    })
    .await
    .map_err(|e| e.to_string())?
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
            "codex" => std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".codex")).join("skills"),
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

#[derive(Serialize)]
struct HttpResponse {
    status: u16,
    headers: HashMap<String, String>,
    text: String,
}

/// HTTP bridge for connectors, plugins and the AI assistant. The webview checks plugin
/// permissions before calling; the app itself never calls this unless the user runs one of those.
#[tauri::command]
async fn http_fetch(
    state: State<'_, AppState>,
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    allow_hosts: Option<Vec<String>>,
) -> Result<HttpResponse, String> {
    shell::validate_http_url(&url)?;
    let method = reqwest::Method::from_bytes(method.unwrap_or_else(|| "GET".into()).as_bytes()).map_err(|e| e.to_string())?;
    // For plugin calls the webview passes the plugin's approved hosts: every redirect must stay within them.
    let client = match allow_hosts {
        Some(allowed) => {
            let policy = reqwest::redirect::Policy::custom(move |attempt| {
                let ok = attempt.previous().len() < 10 && attempt.url().host_str().map(|h| shell::host_allowed(&allowed, h)).unwrap_or(false);
                if ok { attempt.follow() } else { attempt.stop() }
            });
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(60))
                .redirect(policy)
                .build()
                .map_err(|e| e.to_string())?
        }
        None => state.http_client.clone(),
    };
    let mut req = client.request(method, &url);
    for (k, v) in headers.unwrap_or_default() {
        req = req.header(k, v);
    }
    if let Some(b) = body {
        req = req.body(b);
    }
    let mut res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let headers = res.headers().iter().map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string())).collect();
    let mut buf = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        if buf.len().saturating_add(chunk.len()) > MAX_HTTP_BYTES {
            return Err(format!("Response exceeded {MAX_HTTP_BYTES} byte limit"));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(HttpResponse { status, headers, text: String::from_utf8_lossy(&buf).into_owned() })
}

/// Plugin folders from ~/.vastitecture/plugins and <workspace>/.vastitecture/plugins.
#[tauri::command]
async fn plugins_list(app: AppHandle, workspace: Option<String>) -> Vec<shell::PluginFolder> {
    let home = app.path().home_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = vec![];
        if let Some(h) = home {
            out.extend(shell::list_plugins(&h.join(".vastitecture").join("plugins"), "user"));
        }
        if let Some(ws) = workspace {
            out.extend(shell::list_plugins(&Path::new(&ws).join(".vastitecture").join("plugins"), "workspace"));
        }
        out
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn plugin_read(dir: String, file: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || shell::read_plugin_file(Path::new(&dir), &file))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reveal_folder(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || shell::reveal_folder(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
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

#[cfg(desktop)]
fn build_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
    let file = SubmenuBuilder::new(app, "File")
        .item(&MenuItemBuilder::with_id("menu:new-workspace", "New or open workspace…").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:save", "Save now").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("menu:import", "Import files…").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:paste-import", "Import from pasted text…").build(app)?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, None)?)
        .build()?;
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
    let help = SubmenuBuilder::new(app, "Help")
        .item(&MenuItemBuilder::with_id("menu:page:settings", "Settings").build(app)?)
        .item(&MenuItemBuilder::with_id("menu:diagnostics", "Copy diagnostics").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("menu:about", "About Vastitecture").build(app)?)
        .build()?;
    MenuBuilder::new(app).items(&[&file, &edit, &view, &help]).build()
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

    tauri::Builder::default()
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
                if let Some(ws) = load_window_state(&cfg) {
                    *lock_or_recover(&state.window_state) = Some(ws.clone());
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.set_size(tauri::Size::Physical(tauri::PhysicalSize { width: ws.width, height: ws.height }));
                        let _ = win.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x: ws.x, y: ws.y }));
                        if ws.maximized {
                            let _ = win.maximize();
                        }
                    }
                }
            }
            #[cfg(desktop)]
            {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
                if let Ok(menu) = build_menu(app.handle()) {
                    let _ = app.set_menu(menu);
                    app.on_menu_event(|handle, event| {
                        let _ = handle.emit("menu-action", event.id().as_ref());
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
                    let maximized = win.is_maximized().unwrap_or(false);
                    if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
                        let next = clamp_window_state(WindowState { x: pos.x, y: pos.y, width: size.width, height: size.height, maximized });
                        *lock_or_recover(&win_slot) = Some(next);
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
            ws_read_all,
            ws_write,
            ws_remove,
            ws_apply_changes,
            ws_watch,
            ws_unwatch,
            write_binary,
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
            get_diagnostics
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vastitecture");
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn decode_hex_path_handles_unicode_and_rejects_bad_input() {
        let orig = "/tmp/arch/Übersicht model.png";
        let hex: String = orig.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(decode_hex_path(&hex).unwrap(), PathBuf::from(orig));
        assert!(decode_hex_path("").is_err());
        assert!(decode_hex_path("abc").is_err());
        assert!(decode_hex_path("zzzz").is_err());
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
    fn http_fetch_url_validation_blocks_non_http_schemes() {
        assert!(shell::validate_http_url("https://api.example.com/v1").is_ok());
        assert!(shell::validate_http_url("file:///etc/passwd").is_err());
        assert!(shell::validate_http_url("javascript:alert(1)").is_err());
    }
}
