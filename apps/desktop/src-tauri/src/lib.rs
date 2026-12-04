//! Tauri shell. Kept thin on purpose: filesystem, file watching, Git status, keychain,
//! search index, plugin folder discovery and a permission-free HTTP bridge.
//! Every command delegates to `vastitecture-shell` or a platform crate.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use vastitecture_shell as shell;

#[derive(Default)]
struct AppState {
    watcher: Mutex<Option<RecommendedWatcher>>,
    search: Mutex<Option<(PathBuf, shell::SearchIndex)>>,
}

#[tauri::command]
fn ws_read_all(root: String) -> Result<BTreeMap<String, String>, String> {
    shell::read_all(Path::new(&root))
}

#[tauri::command]
fn ws_write(root: String, path: String, content: String) -> Result<(), String> {
    shell::write_file(Path::new(&root), &path, &content)
}

#[tauri::command]
fn ws_remove(root: String, path: String) -> Result<(), String> {
    shell::remove_file(Path::new(&root), &path)
}

/// Watch the workspace folder and emit a debounced "ws-changed" event (git pull, external editors).
#[tauri::command]
fn ws_watch(app: AppHandle, state: State<AppState>, root: String) -> Result<(), String> {
    let pending = Arc::new(AtomicBool::new(false));
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        let relevant = event.paths.iter().any(|p| {
            let s = p.to_string_lossy().replace('\\', "/");
            !s.contains("/.git/") && !s.contains("/.vastitecture/cache") && !s.ends_with(".tmp")
        });
        if !relevant || pending.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = app.clone();
        let pending = pending.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            pending.store(false, Ordering::SeqCst);
            let _ = app.emit("ws-changed", ());
        });
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(Path::new(&root), RecursiveMode::Recursive).map_err(|e| e.to_string())?;
    *state.watcher.lock().unwrap() = Some(watcher);
    Ok(())
}

#[tauri::command]
fn ws_unwatch(state: State<AppState>) {
    *state.watcher.lock().unwrap() = None;
}

#[tauri::command]
fn write_binary(path: String, bytes: Vec<u8>) -> Result<(), String> {
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
fn git_status(root: String) -> shell::GitInfo {
    shell::git_status(Path::new(&root))
}

#[tauri::command]
fn git_diff(root: String, path: String) -> Result<String, String> {
    shell::git_diff(Path::new(&root), &path)
}

#[tauri::command]
async fn git_files_at(root: String, rev: String) -> Result<std::collections::BTreeMap<String, String>, String> {
    shell::git_files_at(Path::new(&root), &rev)
}

#[tauri::command]
async fn read_tree(root: String) -> Result<Vec<shell::TreeFile>, String> {
    shell::read_tree(Path::new(&root), 20_000)
}

#[tauri::command]
fn git_log(root: String) -> Vec<shell::GitCommit> {
    shell::git_log(Path::new(&root), 30)
}

/// Full-text search over the workspace files. The index is a cache in the app's cache folder.
#[tauri::command]
fn search(app: AppHandle, state: State<AppState>, root: String, query: String) -> Result<Vec<shell::SearchHit>, String> {
    let root_path = PathBuf::from(&root);
    let mut guard = state.search.lock().unwrap();
    if guard.as_ref().map(|(r, _)| r != &root_path).unwrap_or(true) {
        // The index lives in the app's own cache folder, keyed by the workspace path, so a workspace
        // cannot ship a prepared database or point the index somewhere else with a link.
        let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("search");
        let db = dir.join(format!("{}.sqlite", shell::path_key(&root_path)));
        *guard = Some((root_path.clone(), shell::SearchIndex::open(Some(&db))?));
    }
    let (_, index) = guard.as_mut().unwrap();
    index.sync(&shell::read_all(&root_path)?)?;
    index.search(&query, 50)
}

/// The AI agent skill, compiled into the app so only these exact files can be installed.
const SKILL_FILES: [(&str, &str); 7] = [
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
fn install_skill(app: AppHandle, target: String) -> Result<String, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let skills = match target.as_str() {
        "claude" => home.join(".claude").join("skills"),
        "codex" => std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".codex")).join("skills"),
        _ => return Err(format!("Unknown agent {target}")),
    };
    let files: BTreeMap<String, String> = SKILL_FILES.iter().map(|(p, t)| (p.to_string(), t.to_string())).collect();
    shell::write_files(&skills.join("vastitecture-modeling"), &files)
}

const KEYCHAIN_SERVICE: &str = "vastitecture";

#[tauri::command]
fn secret_get(name: String) -> Result<Option<String>, String> {
    match keyring::Entry::new(KEYCHAIN_SERVICE, &name).map_err(|e| e.to_string())?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn secret_set(name: String, value: String) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &name).map_err(|e| e.to_string())?;
    if value.is_empty() {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    } else {
        entry.set_password(&value).map_err(|e| e.to_string())
    }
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
async fn http_fetch(url: String, method: Option<String>, headers: Option<HashMap<String, String>>, body: Option<String>, allow_hosts: Option<Vec<String>>) -> Result<HttpResponse, String> {
    let method = reqwest::Method::from_bytes(method.unwrap_or_else(|| "GET".into()).as_bytes()).map_err(|e| e.to_string())?;
    // For plugin calls the webview passes the plugin's approved hosts: every redirect must stay within them.
    let policy = match allow_hosts {
        Some(allowed) => reqwest::redirect::Policy::custom(move |attempt| {
            let ok = attempt.previous().len() < 10 && attempt.url().host_str().map(|h| shell::host_allowed(&allowed, h)).unwrap_or(false);
            if ok { attempt.follow() } else { attempt.stop() }
        }),
        None => reqwest::redirect::Policy::limited(10),
    };
    let client = reqwest::Client::builder().redirect(policy).build().map_err(|e| e.to_string())?;
    let mut req = client.request(method, &url);
    for (k, v) in headers.unwrap_or_default() {
        req = req.header(k, v);
    }
    if let Some(b) = body {
        req = req.body(b);
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let headers = res.headers().iter().map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string())).collect();
    Ok(HttpResponse { status, headers, text: res.text().await.map_err(|e| e.to_string())? })
}

/// Plugin folders from ~/.vastitecture/plugins and <workspace>/.vastitecture/plugins.
#[tauri::command]
fn plugins_list(app: AppHandle, workspace: Option<String>) -> Vec<shell::PluginFolder> {
    let mut out = vec![];
    if let Ok(home) = app.path().home_dir() {
        out.extend(shell::list_plugins(&home.join(".vastitecture").join("plugins"), "user"));
    }
    if let Some(ws) = workspace {
        out.extend(shell::list_plugins(&Path::new(&ws).join(".vastitecture").join("plugins"), "workspace"));
    }
    out
}

#[tauri::command]
fn plugin_read(dir: String, file: String) -> Result<String, String> {
    shell::read_plugin_file(Path::new(&dir), &file)
}

#[tauri::command]
fn reveal_folder(path: String) -> Result<(), String> {
    shell::reveal_folder(Path::new(&path))
}

/// Read-only cloud discovery through the user's own aws, gcloud or az CLI and local login.
#[tauri::command]
async fn cloud_cli(tool: String, args: Vec<String>, flags: Vec<(String, String)>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || shell::cloud_cli(&tool, &args, &flags))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            install_skill,
            ws_read_all,
            ws_write,
            ws_remove,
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
            reveal_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vastitecture");
}
