use std::fs;
use std::path::PathBuf;
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::AppError;

const MAX_RECENT_WORKSPACES: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentWorkspace {
    pub path: String,
    pub name: String,
    pub last_file: Option<String>,
    pub last_opened_ms: u64,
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
            *guard = next;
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
        let snapshot = {
            let mut guard = self.prefs.write().expect("config lock poisoned");
            guard.recent_workspaces.retain(|w| w.path != path);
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
}
