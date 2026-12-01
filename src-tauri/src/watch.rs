//! 可见页签仓库的文件变更监听。
//!
//! 只监听前端显式传入、且当前显示在页签栏的仓库；不缓存 Repository，也不读取文件内容。
//! 事件经过防抖后再通知前端，由前端重新读取轻量状态摘要。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::git;

pub const REPO_CHANGED_EVENT: &str = "repo-changed";

/// 编辑器保存 / Git 写操作通常连续产生多个事件，等安静 400ms 再通知。
const DEBOUNCE: Duration = Duration::from_millis(400);
/// 持续写入（构建输出等）时保证最多每 2 秒通知一次，避免一直推迟。
const MAX_DELAY: Duration = Duration::from_secs(2);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoChanged {
    pub path: String,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchSync {
    pub watched: Vec<String>,
    pub fallback: Vec<String>,
}

#[derive(Default)]
struct WatchRegistry {
    entries: HashMap<String, WatchEntry>,
}

/// 只保存 watcher 句柄；事件回调把变化交给防抖线程，不在全局保存仓库状态或读取结果。
#[derive(Default, Clone)]
pub struct WatchManager {
    inner: Arc<Mutex<WatchRegistry>>,
}

struct WatchEntry {
    _watcher: RecommendedWatcher,
}

/// 前端把“当前可见页签”的仓库路径整体同步给后端：新增路径开始监听，移除路径停止监听。
#[tauri::command]
pub async fn set_repo_watchers(
    app: AppHandle,
    manager: State<'_, WatchManager>,
    paths: Vec<String>,
) -> Result<WatchSync, String> {
    let inner = manager.inner.clone();
    let sync = tauri::async_runtime::spawn_blocking(move || sync_watchers(app, inner, paths))
        .await
        .map_err(|error| format!("watch scheduler failed: {error}"))?;
    Ok(sync)
}

fn sync_watchers(
    app: AppHandle,
    registry: Arc<Mutex<WatchRegistry>>,
    paths: Vec<String>,
) -> WatchSync {
    let wanted: Vec<String> = paths
        .into_iter()
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
        .collect();
    let wanted_set: HashSet<&str> = wanted.iter().map(String::as_str).collect();

    {
        let mut registry = registry.lock().unwrap_or_else(|error| error.into_inner());
        registry
            .entries
            .retain(|path, _| wanted_set.contains(path.as_str()));
    }

    let mut fallback = Vec::new();
    for path in wanted {
        let already_watched = {
            let registry = registry.lock().unwrap_or_else(|error| error.into_inner());
            registry.entries.contains_key(&path)
        };
        if already_watched {
            continue;
        }
        match start_watcher(&app, &path) {
            Ok(entry) => {
                let mut registry = registry.lock().unwrap_or_else(|error| error.into_inner());
                registry.entries.insert(path, entry);
            }
            Err(error) => {
                // 网络盘、inotify 上限、权限不足等：让前端退回轮询该仓库。
                eprintln!("watch repository {path} failed: {error}");
                fallback.push(path);
            }
        }
    }

    let registry = registry.lock().unwrap_or_else(|error| error.into_inner());
    WatchSync {
        watched: registry.entries.keys().cloned().collect(),
        fallback,
    }
}

fn start_watcher(app: &AppHandle, path: &str) -> Result<WatchEntry, String> {
    let repo = git::open(path).map_err(|error| error.to_string())?;
    let workdir = repo.workdir().map(Path::to_path_buf);
    let gitdir = repo.path().to_path_buf();
    let commondir = repo.commondir().to_path_buf();

    let (sender, receiver) = mpsc::channel::<()>();
    let gitdir_filter = gitdir.clone();
    let commondir_filter = commondir.clone();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let Ok(event) = result else { return };
        if !event
            .paths
            .iter()
            .any(|event_path| event_is_relevant(event_path, &gitdir_filter, &commondir_filter))
        {
            return;
        }
        let _ = sender.send(());
    })
    .map_err(|error| error.to_string())?;

    // 父目录先加入：普通仓库的工作区递归监听已包含 .git；linked worktree 再补
    // gitdir / commondir，避免重复监听同一棵子树。
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(workdir) = workdir {
        roots.push(workdir);
    }
    roots.push(commondir);
    roots.push(gitdir);
    let mut watched: Vec<PathBuf> = Vec::new();
    for root in roots {
        if watched.iter().any(|existing| root.starts_with(existing)) {
            continue;
        }
        watcher
            .watch(&root, RecursiveMode::Recursive)
            .map_err(|error| format!("{}: {error}", root.display()))?;
        watched.push(root);
    }

    spawn_debounce(app.clone(), path.to_string(), receiver);
    Ok(WatchEntry { _watcher: watcher })
}

/// 忽略只会高频变化、但不改变工作区状态的 Git 内部目录与锁文件。
fn event_is_relevant(path: &Path, gitdir: &Path, commondir: &Path) -> bool {
    let in_git_metadata = path.starts_with(gitdir) || path.starts_with(commondir);
    if in_git_metadata
        && path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("lock"))
    {
        return false;
    }
    for dir in [gitdir, commondir] {
        if path.starts_with(dir.join("objects"))
            || path.starts_with(dir.join("logs"))
            || path.starts_with(dir.join("lfs"))
        {
            return false;
        }
    }
    true
}

fn spawn_debounce(app: AppHandle, path: String, receiver: mpsc::Receiver<()>) {
    thread::spawn(move || {
        let mut pending = false;
        let mut first_event = Instant::now();
        loop {
            if !pending {
                if receiver.recv().is_err() {
                    break;
                }
                pending = true;
                first_event = Instant::now();
                continue;
            }
            match receiver.recv_timeout(DEBOUNCE) {
                Ok(()) => {
                    if first_event.elapsed() >= MAX_DELAY {
                        emit_changed(&app, &path);
                        pending = false;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    emit_changed(&app, &path);
                    pending = false;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    emit_changed(&app, &path);
                    break;
                }
            }
        }
    });
}

fn emit_changed(app: &AppHandle, path: &str) {
    if let Err(error) = app.emit(
        REPO_CHANGED_EVENT,
        RepoChanged {
            path: path.to_string(),
        },
    ) {
        eprintln!("emit {REPO_CHANGED_EVENT} failed: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_git_internal_churn_and_lock_files() {
        let root = std::env::temp_dir().join("ge-watch-relevance");
        let worktree = root.join("repo");
        let gitdir = worktree.join(".git");
        assert!(!event_is_relevant(
            &gitdir.join("objects").join("ab").join("cdef"),
            &gitdir,
            &gitdir,
        ));
        assert!(!event_is_relevant(
            &gitdir.join("logs").join("HEAD"),
            &gitdir,
            &gitdir,
        ));
        assert!(!event_is_relevant(
            &gitdir.join("index.lock"),
            &gitdir,
            &gitdir,
        ));
        assert!(event_is_relevant(&gitdir.join("index"), &gitdir, &gitdir,));
        assert!(event_is_relevant(
            &worktree.join("src").join("main.rs"),
            &gitdir,
            &gitdir,
        ));
        // 工作区里用户自己的 *.lock 文件仍是普通文件，不能被当成 Git 锁忽略。
        assert!(event_is_relevant(
            &worktree.join("tracked.lock"),
            &gitdir,
            &gitdir,
        ));
    }
}
