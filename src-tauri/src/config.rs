use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::AppError;

const MAX_RECENT_WORKSPACES: usize = 20;
const MAX_RECENT_FILES: usize = 30;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RecentWorkspace {
    pub path: String,
    pub name: String,
    pub last_file: Option<String>,
    pub last_opened_ms: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct RecentFile {
    pub path: String,
    pub name: String,
    pub last_opened_ms: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PinnedDirectory {
    pub kind: String,
    pub ws_path: String,
    pub dir_path: String,
}

fn default_sidebar_width() -> u32 {
    250
}

fn default_outline_width() -> u32 {
    218
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct UserPreferences {
    pub theme: String,
    pub doc_width: String,
    pub outline_visible: bool,
    #[serde(default = "default_sidebar_width")]
    pub sidebar_width: u32,
    #[serde(default = "default_outline_width")]
    pub outline_width: u32,
    pub recent_workspaces: Vec<RecentWorkspace>,
    #[serde(default)]
    pub open_files: Vec<RecentFile>,
    #[serde(default)]
    pub recent_files: Vec<RecentFile>,
    #[serde(default)]
    pub folder_orders: HashMap<String, Vec<String>>,
    #[serde(default)]
    pub pinned_dirs: Vec<PinnedDirectory>,
}

impl Default for UserPreferences {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            doc_width: "980".to_string(),
            outline_visible: true,
            sidebar_width: default_sidebar_width(),
            outline_width: default_outline_width(),
            recent_workspaces: Vec::new(),
            open_files: Vec::new(),
            recent_files: Vec::new(),
            folder_orders: HashMap::new(),
            pinned_dirs: Vec::new(),
        }
    }
}

pub struct ConfigStore {
    config_path: PathBuf,
    prefs: RwLock<UserPreferences>,
}

impl ConfigStore {
    pub fn load_or_default(config_dir: PathBuf) -> Self {
        let config_path = config_dir.join("config.json");
        let prefs = fs::read_to_string(&config_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<UserPreferences>(&raw).ok())
            .unwrap_or_default();
        Self {
            config_path,
            prefs: RwLock::new(prefs),
        }
    }

    pub fn get(&self) -> UserPreferences {
        self.prefs.read().expect("config lock poisoned").clone()
    }

    pub fn save(&self, next: UserPreferences) -> Result<(), AppError> {
        {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            guard.theme = next.theme;
            guard.doc_width = next.doc_width;
            guard.outline_visible = next.outline_visible;
            guard.sidebar_width = next.sidebar_width;
            guard.outline_width = next.outline_width;
        }
        self.persist()
    }

    pub fn record_recent_workspace(&self, path: &str, name: &str) -> Result<(), AppError> {
        let now = now_millis();
        {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            if let Some(existing) = guard.recent_workspaces.iter_mut().find(|w| w.path == path) {
                existing.name = name.to_string();
                existing.last_opened_ms = now;
            } else {
                guard.recent_workspaces.insert(
                    0,
                    RecentWorkspace {
                        path: path.to_string(),
                        name: name.to_string(),
                        last_file: None,
                        last_opened_ms: now,
                    },
                );
                guard.recent_workspaces.truncate(MAX_RECENT_WORKSPACES);
            }
        }
        self.persist()
    }

    pub fn remove_recent_workspace(&self, path: &str) -> Result<UserPreferences, AppError> {
        let prefix = format!("{path}::");
        let snapshot = {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            guard.recent_workspaces.retain(|w| w.path != path);
            guard.folder_orders.retain(|k, _| !k.starts_with(&prefix));
            guard.pinned_dirs.retain(|p| p.ws_path != path);
            guard.clone()
        };
        self.persist()?;
        Ok(snapshot)
    }

    pub fn record_recent_file(&self, path: &str, name: &str) -> Result<(), AppError> {
        let now = now_millis();
        {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            // Keep open_files order stable if already present in sidebar; prepend if newly added
            if let Some(existing) = guard.open_files.iter_mut().find(|f| f.path == path) {
                existing.name = name.to_string();
                existing.last_opened_ms = now;
            } else {
                guard.open_files.insert(
                    0,
                    RecentFile {
                        path: path.to_string(),
                        name: name.to_string(),
                        last_opened_ms: now,
                    },
                );
                guard.open_files.truncate(MAX_RECENT_FILES);
            }

            // Always move to top of recent_files history for the welcome screen
            guard.recent_files.retain(|f| f.path != path);
            guard.recent_files.insert(
                0,
                RecentFile {
                    path: path.to_string(),
                    name: name.to_string(),
                    last_opened_ms: now,
                },
            );
            guard.recent_files.truncate(MAX_RECENT_FILES);
        }
        self.persist()
    }

    pub fn remove_recent_file(&self, path: &str) -> Result<UserPreferences, AppError> {
        // Only remove from sidebar's open_files list; keep home page recent_files history intact
        let snapshot = {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            guard.open_files.retain(|f| f.path != path);
            guard.clone()
        };
        self.persist()?;
        Ok(snapshot)
    }

    pub fn clear_recent_files(&self) -> Result<UserPreferences, AppError> {
        let snapshot = {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            guard.recent_files.clear();
            guard.clone()
        };
        self.persist()?;
        Ok(snapshot)
    }

    pub fn clear_recent_workspaces(&self) -> Result<UserPreferences, AppError> {
        let snapshot = {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            guard.recent_workspaces.clear();
            guard.folder_orders.clear();
            guard.pinned_dirs.clear();
            guard.clone()
        };
        self.persist()?;
        Ok(snapshot)
    }

    pub fn reorder_recent_workspaces(
        &self,
        ordered_paths: &[String],
    ) -> Result<UserPreferences, AppError> {
        let snapshot = {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            let mut remaining = std::mem::take(&mut guard.recent_workspaces);
            let mut reordered = Vec::with_capacity(remaining.len());
            for path in ordered_paths {
                if let Some(pos) = remaining.iter().position(|w| &w.path == path) {
                    reordered.push(remaining.remove(pos));
                }
            }
            reordered.extend(remaining);
            guard.recent_workspaces = reordered;
            guard.clone()
        };
        self.persist()?;
        Ok(snapshot)
    }

    pub fn save_folder_order(
        &self,
        key: String,
        ordered_dirs: Vec<String>,
    ) -> Result<UserPreferences, AppError> {
        let snapshot = {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            if ordered_dirs.is_empty() {
                guard.folder_orders.remove(&key);
            } else {
                guard.folder_orders.insert(key, ordered_dirs);
            }
            guard.clone()
        };
        self.persist()?;
        Ok(snapshot)
    }

    pub fn toggle_pinned_dir(&self, mut entry: PinnedDirectory) -> Result<UserPreferences, AppError> {
        if entry.kind == "ws" {
            entry.dir_path.clear();
        }
        let snapshot = {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            if let Some(pos) = guard.pinned_dirs.iter().position(|p| {
                p.kind == entry.kind && p.ws_path == entry.ws_path && p.dir_path == entry.dir_path
            }) {
                guard.pinned_dirs.remove(pos);
            } else {
                guard.pinned_dirs.push(entry);
            }
            guard.clone()
        };
        self.persist()?;
        Ok(snapshot)
    }

    pub fn reorder_pinned_dirs(
        &self,
        ordered: &[PinnedDirectory],
    ) -> Result<UserPreferences, AppError> {
        let snapshot = {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            let mut remaining = std::mem::take(&mut guard.pinned_dirs);
            let mut reordered = Vec::with_capacity(remaining.len());
            for item in ordered {
                let norm_dir = if item.kind == "ws" {
                    ""
                } else {
                    item.dir_path.as_str()
                };
                if let Some(pos) = remaining.iter().position(|p| {
                    p.kind == item.kind && p.ws_path == item.ws_path && p.dir_path == norm_dir
                }) {
                    reordered.push(remaining.remove(pos));
                }
            }
            reordered.extend(remaining);
            guard.pinned_dirs = reordered;
            guard.clone()
        };
        self.persist()?;
        Ok(snapshot)
    }

    pub fn update_last_file(&self, workspace_path: &str, rel_path: &str) -> Result<(), AppError> {
        {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            if let Some(ws) = guard
                .recent_workspaces
                .iter_mut()
                .find(|w| w.path == workspace_path)
            {
                ws.last_file = Some(rel_path.to_string());
            }
        }
        self.persist()
    }

    pub fn last_file_for(&self, workspace_path: &str) -> Option<String> {
        let guard = self.prefs.read().expect("config lock poisoned");
        guard
            .recent_workspaces
            .iter()
            .find(|w| w.path == workspace_path)
            .and_then(|w| w.last_file.clone())
    }

    fn persist(&self) -> Result<(), AppError> {
        if let Some(parent) = self.config_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let guard = self.prefs.read().expect("config lock poisoned");
        let json = serde_json::to_string_pretty(&*guard)?;
        fs::write(&self.config_path, json)?;
        Ok(())
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_preferences_and_recent_workspaces() {
        let dir = std::env::temp_dir().join(format!("spec_viewer_cfg_{}", now_millis()));
        let store = ConfigStore::load_or_default(dir.clone());
        store.record_recent_workspace("/tmp/docs", "docs").unwrap();
        store.update_last_file("/tmp/docs", "DESIGN.md").unwrap();

        let reloaded = ConfigStore::load_or_default(dir.clone());
        assert_eq!(reloaded.last_file_for("/tmp/docs").as_deref(), Some("DESIGN.md"));
        assert_eq!(reloaded.get().recent_workspaces.len(), 1);

        let updated = reloaded.remove_recent_workspace("/tmp/docs").unwrap();
        assert!(updated.recent_workspaces.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reorders_workspaces_and_persists_folder_orders() {
        let dir = std::env::temp_dir().join(format!("spec_viewer_order_{}", now_millis()));
        let store = ConfigStore::load_or_default(dir.clone());
        store.record_recent_workspace("/tmp/ws_a", "ws_a").unwrap();
        store.record_recent_workspace("/tmp/ws_b", "ws_b").unwrap();
        store.record_recent_workspace("/tmp/ws_c", "ws_c").unwrap();
        store.update_last_file("/tmp/ws_a", "a.md").unwrap();

        let reordered = store
            .reorder_recent_workspaces(&[
                "/tmp/ws_a".to_string(),
                "/tmp/ws_c".to_string(),
                "/tmp/ws_b".to_string(),
            ])
            .unwrap();
        let paths: Vec<&str> = reordered
            .recent_workspaces
            .iter()
            .map(|w| w.path.as_str())
            .collect();
        assert_eq!(paths, vec!["/tmp/ws_a", "/tmp/ws_c", "/tmp/ws_b"]);
        assert_eq!(
            reordered.recent_workspaces[0].last_file.as_deref(),
            Some("a.md")
        );

        store
            .save_folder_order(
                "/tmp/ws_a::".to_string(),
                vec!["guides".to_string(), "api".to_string()],
            )
            .unwrap();

        let reloaded = ConfigStore::load_or_default(dir.clone());
        assert_eq!(
            reloaded.get().folder_orders.get("/tmp/ws_a::"),
            Some(&vec!["guides".to_string(), "api".to_string()])
        );

        let after_rm = reloaded.remove_recent_workspace("/tmp/ws_a").unwrap();
        assert!(!after_rm.folder_orders.contains_key("/tmp/ws_a::"));

        let pin_ws = PinnedDirectory {
            kind: "ws".to_string(),
            ws_path: "/tmp/ws_b".to_string(),
            dir_path: String::new(),
        };
        let pin_sub = PinnedDirectory {
            kind: "dir".to_string(),
            ws_path: "/tmp/ws_c".to_string(),
            dir_path: "docs/rfcs".to_string(),
        };
        let after_pin1 = reloaded.toggle_pinned_dir(pin_ws.clone()).unwrap();
        assert_eq!(after_pin1.pinned_dirs, vec![pin_ws.clone()]);
        let after_pin2 = reloaded.toggle_pinned_dir(pin_sub.clone()).unwrap();
        assert_eq!(after_pin2.pinned_dirs, vec![pin_ws.clone(), pin_sub.clone()]);

        let reordered_pins = reloaded
            .reorder_pinned_dirs(&[pin_sub.clone(), pin_ws.clone()])
            .unwrap();
        assert_eq!(reordered_pins.pinned_dirs, vec![pin_sub.clone(), pin_ws.clone()]);

        let after_unpin = reloaded.toggle_pinned_dir(pin_ws.clone()).unwrap();
        assert_eq!(after_unpin.pinned_dirs, vec![pin_sub]);

        let after_rm_c = reloaded.remove_recent_workspace("/tmp/ws_c").unwrap();
        assert!(after_rm_c.pinned_dirs.is_empty());

        reloaded
            .record_recent_file("/tmp/dir_a/README.md", "README.md")
            .unwrap();
        reloaded
            .record_recent_file("/tmp/dir_b/README.md", "README.md")
            .unwrap();
        assert_eq!(reloaded.get().open_files.len(), 2);
        assert_eq!(reloaded.get().recent_files.len(), 2);
        let after_rm_file = reloaded
            .remove_recent_file("/tmp/dir_a/README.md")
            .unwrap();
        assert_eq!(after_rm_file.open_files.len(), 1);
        assert_eq!(after_rm_file.open_files[0].path, "/tmp/dir_b/README.md");
        // Removing from sidebar keeps welcome recent_files history intact
        assert_eq!(after_rm_file.recent_files.len(), 2);

        let after_clear_files = reloaded.clear_recent_files().unwrap();
        assert!(after_clear_files.recent_files.is_empty());
        assert_eq!(after_clear_files.open_files.len(), 1);

        let after_clear_ws = reloaded.clear_recent_workspaces().unwrap();
        assert!(after_clear_ws.recent_workspaces.is_empty());
        assert!(after_clear_ws.folder_orders.is_empty());
        assert!(after_clear_ws.pinned_dirs.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
