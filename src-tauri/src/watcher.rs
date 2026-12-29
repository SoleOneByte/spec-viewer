use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify::RecursiveMode;
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::AppError;
use crate::workspace::{scan_markdown_files, DocEntry, WorkspaceRegistry};

type DebouncedWatcher = Debouncer<notify::RecommendedWatcher>;

#[derive(Default)]
pub struct WatcherRegistry {
    watchers: Mutex<HashMap<String, DebouncedWatcher>>,
}

#[derive(Debug, Clone, Serialize)]
struct TreeChangedPayload {
    files: Vec<DocEntry>,
}

#[derive(Debug, Clone, Serialize)]
struct FileModifiedPayload {
    rel_path: String,
    modified_ms: u64,
    size: u64,
}

impl WatcherRegistry {
    pub fn watch(
        &self,
        app: AppHandle,
        window_label: String,
        canonical_root: PathBuf,
    ) -> Result<(), AppError> {
        self.stop(&window_label);

        let app_for_cb = app.clone();
        let label_for_cb = window_label.clone();
        let root_for_cb = canonical_root.clone();

        let mut debouncer = new_debouncer(
            Duration::from_millis(250),
            move |res: DebounceEventResult| {
                let Ok(events) = res else { return };
                let has_relevant = events.iter().any(|ev| is_relevant_path(&ev.path));
                if !has_relevant {
                    return;
                }
                handle_workspace_fs_change(&app_for_cb, &label_for_cb, &root_for_cb, &events);
            },
        )
        .map_err(|e| AppError::InvalidPath(format!("启动目录监听失败: {e}")))?;

        debouncer
            .watcher()
            .watch(&canonical_root, RecursiveMode::Recursive)
            .map_err(|e| AppError::InvalidPath(format!("监听目录失败: {e}")))?;

        let mut guard = self.watchers.lock().expect("watcher lock poisoned");
        guard.insert(window_label, debouncer);
        Ok(())
    }

    pub fn stop(&self, window_label: &str) {
        let mut guard = self.watchers.lock().expect("watcher lock poisoned");
        guard.remove(window_label);
    }
}

fn is_relevant_path(path: &Path) -> bool {
    for comp in path.components() {
        if let Component::Normal(s) = comp {
            let name = s.to_string_lossy();
            if name == ".git" || name == "node_modules" || name == "target" {
                return false;
            }
        }
    }
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) => ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"),
        // Directory changes / renames / deletions without extension also matter
        None => true,
    }
}

fn handle_workspace_fs_change(
    app: &AppHandle,
    window_label: &str,
    canonical_root: &Path,
    events: &[notify_debouncer_mini::DebouncedEvent],
) {
    let Some(registry) = app.try_state::<WorkspaceRegistry>() else {
        return;
    };

    let Ok(new_files) = scan_markdown_files(canonical_root) else {
        return;
    };

    let Some(diff) = registry.apply_rescan(window_label, canonical_root, new_files) else {
        return;
    };

    if diff.tree_changed {
        let _ = app.emit_to(
            window_label,
            "workspace://tree-changed",
            TreeChangedPayload {
                files: diff.files.clone(),
            },
        );
    }

    // Collect directly notified paths to catch same-millisecond / same-size edits
    let touched_paths: HashSet<PathBuf> = events.iter().map(|e| e.path.clone()).collect();
    for entry in &diff.files {
        let abs = canonical_root.join(&entry.rel_path);
        let was_modified = diff.modified_paths.contains(&entry.rel_path)
            || (!diff.added_paths.contains(&entry.rel_path) && touched_paths.contains(&abs));
        if was_modified {
            let _ = app.emit_to(
                window_label,
                "workspace://file-modified",
                FileModifiedPayload {
                    rel_path: entry.rel_path.clone(),
                    modified_ms: entry.modified_ms,
                    size: entry.size,
                },
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_ignored_dirs_and_accepts_markdown_paths() {
        assert!(is_relevant_path(Path::new("/repo/docs/spec.md")));
        assert!(is_relevant_path(Path::new("/repo/docs/README.MARKDOWN")));
        assert!(is_relevant_path(Path::new("/repo/docs/subdir")));
        assert!(!is_relevant_path(Path::new("/repo/.git/HEAD")));
        assert!(!is_relevant_path(Path::new("/repo/node_modules/pkg/README.md")));
        assert!(!is_relevant_path(Path::new("/repo/target/debug/spec.md")));
        assert!(!is_relevant_path(Path::new("/repo/docs/image.png")));
    }
}
