//! Watches the files of a workspace for changes made by other programs (git pull, an editor).
//! Only what belongs to the workspace is watched: its folder may be a whole source repository, and
//! watching `node_modules` or `.git/objects` can use up the watches Linux allows a user.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use notify::{RecommendedWatcher, RecursiveMode, Watcher};

/// The folders of a workspace that hold its files, next to `vastitecture.yaml`.
const CONTENT_DIRS: [&str; 4] = ["model", "views", "adrs", "comments"];
/// Changes are reported once nothing has changed for this long…
const QUIET: Duration = Duration::from_millis(300);
/// …or after this long, when they keep coming.
const MAX_WAIT: Duration = Duration::from_secs(2);

/// Stops watching when dropped.
pub struct Handle {
    stop: Arc<AtomicBool>,
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

enum Seen {
    /// A file of the workspace changed.
    File,
    /// One of the content folders itself appeared, went away or was replaced.
    Folder,
}

/// What a change to `path` means for the workspace; None when it is not part of it.
fn classify(roots: &[PathBuf], path: &Path) -> Option<Seen> {
    // Some systems report resolved paths (macOS: /private/var for /var), so both forms are tried.
    let rel = roots.iter().find_map(|r| path.strip_prefix(r).ok())?;
    let parts: Vec<_> = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect();
    let first = parts.first()?;
    if parts.iter().any(|p| p.starts_with('.') || p.ends_with(".tmp")) {
        return None;
    }
    if CONTENT_DIRS.contains(&first.as_ref()) {
        return Some(if parts.len() == 1 { Seen::Folder } else { Seen::File });
    }
    (parts.len() == 1 && first == "vastitecture.yaml").then_some(Seen::File)
}

/// (Re)watch the content folders that exist. A symbolic link is left out: its files are not read either.
fn watch_content(watcher: &mut RecommendedWatcher, root: &Path) -> notify::Result<()> {
    for dir in CONTENT_DIRS {
        let path = root.join(dir);
        // A folder that was removed and made again needs a new watch.
        let _ = watcher.unwatch(&path);
        if std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir()) {
            match watcher.watch(&path, RecursiveMode::Recursive) {
                // Removed again just now: the event for that is on its way.
                Err(_) if !path.exists() => {}
                other => other?,
            }
        }
    }
    Ok(())
}

/// After a first event, wait until events pause, but no longer than `max_wait`. False when the sender is gone.
fn settle(rx: &Receiver<Seen>, quiet: Duration, max_wait: Duration, mut on_event: impl FnMut(Seen)) -> bool {
    let deadline = Instant::now() + max_wait;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return true;
        }
        match rx.recv_timeout(quiet.min(left)) {
            Ok(seen) => on_event(seen),
            Err(RecvTimeoutError::Timeout) => return true,
            Err(RecvTimeoutError::Disconnected) => return false,
        }
    }
}

/// Watch the workspace in `root`. `on_event` runs at once for every change, `on_change` after a burst of
/// them. Neither is called once the handle is dropped.
pub fn start(root: &Path, on_event: impl Fn() + Send + 'static, on_change: impl Fn() + Send + 'static) -> Result<Handle, String> {
    let root = root.to_path_buf();
    let mut roots = vec![root.clone()];
    roots.extend(root.canonicalize().ok().filter(|r| r != &root));
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, rx) = std::sync::mpsc::channel::<Seen>();
    let stopped = stop.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        // Reading the files is not a change, and the app reads them after every change.
        if event.kind.is_access() || stopped.load(Ordering::SeqCst) {
            return;
        }
        for seen in event.paths.iter().filter_map(|p| classify(&roots, p)) {
            on_event();
            let _ = tx.send(seen);
        }
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(&root, RecursiveMode::NonRecursive).map_err(|e| e.to_string())?;
    watch_content(&mut watcher, &root).map_err(|e| e.to_string())?;

    let stopped = stop.clone();
    std::thread::spawn(move || loop {
        // Wakes up now and then to notice that the handle was dropped, and then ends the watcher.
        let first = match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(seen) => Some(seen),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        if stopped.load(Ordering::SeqCst) {
            return;
        }
        let Some(first) = first else { continue };
        let mut on = |seen: Seen| {
            if matches!(seen, Seen::Folder) {
                let _ = watch_content(&mut watcher, &root);
            }
        };
        on(first);
        if !settle(&rx, QUIET, MAX_WAIT, on) || stopped.load(Ordering::SeqCst) {
            return;
        }
        on_change();
    });
    Ok(Handle { stop })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc::channel;

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("vast-watch-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn only_workspace_files_count_as_changes() {
        let roots = [PathBuf::from("/w/shop"), PathBuf::from("/private/w/shop")];
        let file = |p: &str| matches!(classify(&roots, Path::new(p)), Some(Seen::File));
        for p in ["/w/shop/vastitecture.yaml", "/w/shop/model/elements/c4/a.yaml", "/private/w/shop/views/v.yaml", "/w/shop/adrs/0001-a.md"] {
            assert!(file(p), "{p}");
        }
        assert!(matches!(classify(&roots, Path::new("/w/shop/views")), Some(Seen::Folder)));
        for p in ["/w/shop/.git", "/w/shop/.git/index", "/w/shop/node_modules/a.js", "/w/shop", "/w/shop/README.md", "/w/shop/views/.v.yaml.1.2.tmp", "/elsewhere/views/v.yaml"] {
            assert!(classify(&roots, Path::new(p)).is_none(), "{p}");
        }
    }

    #[test]
    fn a_steady_stream_of_changes_is_still_reported() {
        let (tx, rx) = channel();
        let sender = std::thread::spawn(move || {
            for _ in 0..200 {
                if tx.send(Seen::File).is_err() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        let began = Instant::now();
        assert!(settle(&rx, Duration::from_millis(100), Duration::from_millis(300), |_| {}));
        assert!(began.elapsed() < Duration::from_millis(1500));
        drop(rx);
        sender.join().unwrap();
    }

    #[test]
    fn folders_made_later_are_watched_and_unrelated_ones_are_not() {
        let dir = Dir::new("later");
        let root = &dir.0;
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        let (tx, rx) = channel();
        let handle = start(root, || {}, move || tx.send(()).unwrap_or_default()).unwrap();
        let changed = |wait: u64| {
            let seen = rx.recv_timeout(Duration::from_millis(wait)).is_ok();
            while rx.recv_timeout(Duration::from_millis(700)).is_ok() {}
            seen
        };
        fs::write(root.join("node_modules/pkg/index.js"), "x").unwrap();
        fs::write(root.join("notes.txt"), "x").unwrap();
        assert!(!changed(1000));
        fs::create_dir_all(root.join("views/c4")).unwrap();
        assert!(changed(5000));
        fs::write(root.join("views/c4/v.yaml"), "id: v\n").unwrap();
        assert!(changed(5000), "a file in a folder made after the start");
        // Git replaces folders when it switches branches.
        fs::remove_dir_all(root.join("views")).unwrap();
        assert!(changed(5000));
        fs::create_dir_all(root.join("views/ddd")).unwrap();
        assert!(changed(5000));
        fs::write(root.join("views/ddd/v.yaml"), "id: v\n").unwrap();
        assert!(changed(5000), "a file in a folder that was replaced");
        // Reading is not a change.
        fs::read_to_string(root.join("views/ddd/v.yaml")).unwrap();
        assert!(!changed(1000));
        drop(handle);
        fs::write(root.join("views/ddd/v.yaml"), "id: w\n").unwrap();
        assert!(!changed(1000), "after it was stopped");
    }
}
