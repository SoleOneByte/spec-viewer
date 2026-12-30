use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::RwLock;
use std::time::UNIX_EPOCH;

use ignore::WalkBuilder;
use percent_encoding::percent_decode_str;
use serde::Serialize;

use crate::error::AppError;

#[derive(Debug, Clone, Serialize)]
pub struct DocEntry {
    pub rel_path: String,
    pub name: String,
    pub dir: String,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkspaceSnapshot {
    pub root_name: String,
    pub root_path: String,
    pub files: Vec<DocEntry>,
    pub initial_file: Option<String>,
    pub is_single_file: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DocContent {
    pub rel_path: String,
    pub text: String,
    pub size: u64,
    pub modified_ms: u64,
    pub lossy_utf8: bool,
}

#[derive(Debug, Clone)]
pub struct WorkspaceState {
    pub canonical_root: PathBuf,
    pub single_file: Option<PathBuf>,
    pub files: Vec<DocEntry>,
}

#[derive(Default)]
pub struct WorkspaceRegistry {
    workspaces: RwLock<HashMap<String, WorkspaceState>>,
}

pub fn scan_workspace_snapshot(
    input_path: &Path,
) -> Result<(PathBuf, Option<PathBuf>, WorkspaceSnapshot), AppError> {
    if !input_path.exists() {
        return Err(AppError::PathNotFound(input_path.display().to_string()));
    }

    if input_path.is_file() {
        if !is_markdown_file(input_path) {
            return Err(AppError::InvalidPath(
                "仅支持打开 Markdown 文件 (.md / .markdown)".to_string(),
            ));
        }
        let canonical_file = fs::canonicalize(input_path)
            .map_err(|_| AppError::PathNotFound(input_path.display().to_string()))?;
        let canonical_root = canonical_file
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let name = canonical_file
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| display_path(&canonical_file));
        let (size, modified_ms) = match fs::metadata(&canonical_file) {
            Ok(m) => (m.len(), modified_millis(&m)),
            Err(_) => (0, 0),
        };
        let entry = DocEntry {
            rel_path: name.clone(),
            name: name.clone(),
            dir: String::new(),
            size,
            modified_ms,
        };
        let snapshot = WorkspaceSnapshot {
            root_name: name.clone(),
            root_path: display_path(&canonical_file),
            files: vec![entry],
            initial_file: Some(name),
            is_single_file: true,
        };
        return Ok((canonical_root, Some(canonical_file), snapshot));
    }

    if !input_path.is_dir() {
        return Err(AppError::InvalidPath(input_path.display().to_string()));
    }

    let canonical_root = fs::canonicalize(input_path)
        .map_err(|_| AppError::PathNotFound(input_path.display().to_string()))?;

    let files = scan_markdown_files(&canonical_root)?;

    let root_name = canonical_root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| display_path(&canonical_root));

    let snapshot = WorkspaceSnapshot {
        root_name,
        root_path: display_path(&canonical_root),
        files,
        initial_file: None,
        is_single_file: false,
    };

    Ok((canonical_root, None, snapshot))
}

impl WorkspaceRegistry {
    pub fn open(&self, window_label: &str, input_path: &Path) -> Result<WorkspaceSnapshot, AppError> {
        let (canonical_root, single_file, snapshot) = scan_workspace_snapshot(input_path)?;

        let mut guard = self.workspaces.write().expect("workspace lock poisoned");
        guard.insert(
            window_label.to_string(),
            WorkspaceState {
                canonical_root,
                single_file,
                files: snapshot.files.clone(),
            },
        );

        Ok(snapshot)
    }

    pub fn read_doc(&self, window_label: &str, rel_path: &str) -> Result<DocContent, AppError> {
        let (canonical_root, single_file) = {
            let guard = self.workspaces.read().expect("workspace lock poisoned");
            let ws = guard.get(window_label).ok_or(AppError::WorkspaceNotOpen)?;
            (ws.canonical_root.clone(), ws.single_file.clone())
        };
        let target = resolve_safe_path(&canonical_root, rel_path)?;
        if let Some(ref sf) = single_file {
            if &target != sf {
                return Err(AppError::InvalidPath(
                    "独立文件模式下仅允许读取当前打开的文件".to_string(),
                ));
            }
        }
        if !target.is_file() {
            return Err(AppError::PathNotFound(rel_path.to_string()));
        }

        let meta = fs::metadata(&target)?;
        let bytes = fs::read(&target)?;
        let (text, lossy_utf8) = match String::from_utf8(bytes) {
            Ok(s) => (s, false),
            Err(e) => (String::from_utf8_lossy(e.as_bytes()).into_owned(), true),
        };

        Ok(DocContent {
            rel_path: normalize_rel_input(rel_path)?,
            text,
            size: meta.len(),
            modified_ms: modified_millis(&meta),
            lossy_utf8,
        })
    }

    pub fn save_doc(
        &self,
        window_label: &str,
        rel_path: &str,
        text: &str,
    ) -> Result<DocContent, AppError> {
        let (canonical_root, single_file) = {
            let guard = self.workspaces.read().expect("workspace lock poisoned");
            let ws = guard.get(window_label).ok_or(AppError::WorkspaceNotOpen)?;
            (ws.canonical_root.clone(), ws.single_file.clone())
        };
        let target = resolve_safe_path(&canonical_root, rel_path)?;
        if let Some(ref sf) = single_file {
            if &target != sf {
                return Err(AppError::InvalidPath(
                    "独立文件模式下仅允许保存当前打开的文件".to_string(),
                ));
            }
        }
        if !target.is_file() || !is_markdown_file(&target) {
            return Err(AppError::InvalidPath(format!(
                "仅允许保存工作区内的 Markdown 文件: {rel_path}"
            )));
        }

        fs::write(&target, text.as_bytes())?;
        let meta = fs::metadata(&target)?;
        let size = meta.len();
        let modified_ms = modified_millis(&meta);
        let normalized = normalize_rel_input(rel_path)?;

        {
            let mut guard = self.workspaces.write().expect("workspace lock poisoned");
            if let Some(ws) = guard.get_mut(window_label) {
                if let Some(entry) = ws.files.iter_mut().find(|f| f.rel_path == normalized) {
                    entry.size = size;
                    entry.modified_ms = modified_ms;
                }
            }
        }

        Ok(DocContent {
            rel_path: normalized,
            text: text.to_string(),
            size,
            modified_ms,
            lossy_utf8: false,
        })
    }

    pub fn snapshot_for_search(&self, window_label: &str) -> Result<(PathBuf, Vec<DocEntry>), AppError> {
        let guard = self.workspaces.read().expect("workspace lock poisoned");
        let ws = guard.get(window_label).ok_or(AppError::WorkspaceNotOpen)?;
        Ok((ws.canonical_root.clone(), ws.files.clone()))
    }

    pub fn canonical_root(&self, window_label: &str) -> Result<PathBuf, AppError> {
        let guard = self.workspaces.read().expect("workspace lock poisoned");
        guard
            .get(window_label)
            .map(|w| w.canonical_root.clone())
            .ok_or(AppError::WorkspaceNotOpen)
    }

    pub fn single_file(&self, window_label: &str) -> Option<PathBuf> {
        let guard = self.workspaces.read().expect("workspace lock poisoned");
        guard.get(window_label).and_then(|w| w.single_file.clone())
    }

    pub fn apply_single_file_update(
        &self,
        window_label: &str,
        canonical_file: &Path,
        next_entry: Option<DocEntry>,
    ) -> Option<RescanDiff> {
        let mut guard = self.workspaces.write().expect("workspace lock poisoned");
        let ws = guard.get_mut(window_label)?;
        if ws.single_file.as_deref() != Some(canonical_file) {
            return None;
        }

        let old_entry = ws.files.first().cloned();
        let mut modified_paths = HashSet::new();
        let mut added_paths = HashSet::new();
        let mut tree_changed = false;

        let new_files = match (old_entry, next_entry) {
            (Some(old), Some(new)) => {
                if old.modified_ms != new.modified_ms || old.size != new.size {
                    modified_paths.insert(new.rel_path.clone());
                }
                vec![new]
            }
            (None, Some(new)) => {
                tree_changed = true;
                added_paths.insert(new.rel_path.clone());
                vec![new]
            }
            (Some(_), None) => {
                tree_changed = true;
                Vec::new()
            }
            (None, None) => Vec::new(),
        };

        ws.files = new_files.clone();
        Some(RescanDiff {
            tree_changed,
            files: new_files,
            added_paths,
            modified_paths,
        })
    }

    pub fn has_workspace(&self, window_label: &str) -> bool {
        let guard = self.workspaces.read().expect("workspace lock poisoned");
        guard.contains_key(window_label)
    }

    pub fn remove(&self, window_label: &str) {
        let mut guard = self.workspaces.write().expect("workspace lock poisoned");
        guard.remove(window_label);
    }

    pub fn apply_rescan(
        &self,
        window_label: &str,
        canonical_root: &Path,
        new_files: Vec<DocEntry>,
    ) -> Option<RescanDiff> {
        let mut guard = self.workspaces.write().expect("workspace lock poisoned");
        let ws = guard.get_mut(window_label)?;
        if ws.single_file.is_some() || ws.canonical_root != canonical_root {
            return None;
        }

        let old_map: HashMap<&str, (u64, u64)> = ws
            .files
            .iter()
            .map(|f| (f.rel_path.as_str(), (f.modified_ms, f.size)))
            .collect();
        let new_set: HashSet<&str> = new_files.iter().map(|f| f.rel_path.as_str()).collect();

        let mut added_paths = HashSet::new();
        let mut modified_paths = HashSet::new();
        let mut tree_changed = old_map.len() != new_files.len();

        for f in &new_files {
            match old_map.get(f.rel_path.as_str()) {
                None => {
                    tree_changed = true;
                    added_paths.insert(f.rel_path.clone());
                }
                Some(&(old_ms, old_size)) => {
                    if old_ms != f.modified_ms || old_size != f.size {
                        modified_paths.insert(f.rel_path.clone());
                    }
                }
            }
        }

        if !tree_changed {
            for old_path in old_map.keys() {
                if !new_set.contains(old_path) {
                    tree_changed = true;
                    break;
                }
            }
        }

        ws.files = new_files.clone();
        Some(RescanDiff {
            tree_changed,
            files: new_files,
            added_paths,
            modified_paths,
        })
    }
}

pub struct RescanDiff {
    pub tree_changed: bool,
    pub files: Vec<DocEntry>,
    pub added_paths: HashSet<String>,
    pub modified_paths: HashSet<String>,
}

pub fn parse_asset_uri_path(raw_path: &str) -> Option<(String, String)> {
    let trimmed = raw_path.strip_prefix('/').unwrap_or(raw_path);
    let (raw_label, raw_rel) = trimmed.split_once('/')?;
    if raw_label.is_empty() || raw_rel.is_empty() {
        return None;
    }
    let label = percent_decode_str(raw_label).decode_utf8().ok()?.into_owned();
    let rel = percent_decode_str(raw_rel).decode_utf8().ok()?.into_owned();
    Some((label, rel))
}

pub fn image_mime_for_path(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        _ => None,
    }
}

pub fn stat_single_doc(canonical_file: &Path) -> Option<DocEntry> {
    if !canonical_file.is_file() {
        return None;
    }
    let name = canonical_file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())?;
    let meta = fs::metadata(canonical_file).ok()?;
    Some(DocEntry {
        rel_path: name.clone(),
        name,
        dir: String::new(),
        size: meta.len(),
        modified_ms: modified_millis(&meta),
    })
}

pub fn scan_markdown_files(canonical_root: &Path) -> Result<Vec<DocEntry>, AppError> {
    let mut entries = Vec::new();
    let walker = WalkBuilder::new(canonical_root)
        .standard_filters(true)
        .follow_links(false)
        .build();

    for result in walker {
        let Ok(entry) = result else { continue };
        let Some(ft) = entry.file_type() else { continue };
        if !ft.is_file() {
            continue;
        }
        let path = entry.path();
        if !is_markdown_file(path) {
            continue;
        }
        let Ok(rel) = path.strip_prefix(canonical_root) else {
            continue;
        };
        let rel_path = to_posix_rel(rel);
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let dir = match rel_path.rfind('/') {
            Some(idx) => rel_path[..idx].to_string(),
            None => String::new(),
        };
        let (size, modified_ms) = match entry.metadata() {
            Ok(m) => (m.len(), modified_millis(&m)),
            Err(_) => (0, 0),
        };
        entries.push(DocEntry {
            rel_path,
            name,
            dir,
            size,
            modified_ms,
        });
    }

    entries.sort_by(|a, b| natord::compare(&a.rel_path, &b.rel_path));
    Ok(entries)
}

pub fn resolve_safe_path(canonical_root: &Path, rel_path: &str) -> Result<PathBuf, AppError> {
    let normalized = normalize_rel_input(rel_path)?;
    let mut candidate = canonical_root.to_path_buf();
    for seg in normalized.split('/') {
        candidate.push(seg);
    }

    let canonical_target = fs::canonicalize(&candidate)
        .map_err(|_| AppError::PathNotFound(normalized.clone()))?;

    if !canonical_target.starts_with(canonical_root) {
        return Err(AppError::InvalidPath(
            "目标路径超出当前工作区安全范围".to_string(),
        ));
    }

    Ok(canonical_target)
}

fn normalize_rel_input(rel_path: &str) -> Result<String, AppError> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidPath("路径不能为空".to_string()));
    }
    let replaced = trimmed.replace('\\', "/");
    let p = Path::new(&replaced);
    let mut parts = Vec::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => parts.push(seg.to_string_lossy().into_owned()),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::InvalidPath(format!("不允许的路径片段: {rel_path}")));
            }
        }
    }
    if parts.is_empty() {
        return Err(AppError::InvalidPath(rel_path.to_string()));
    }
    Ok(parts.join("/"))
}

fn is_markdown_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
        .unwrap_or(false)
}

fn to_posix_rel(rel: &Path) -> String {
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn modified_millis(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn display_path(path: &Path) -> String {
    let s = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return stripped.to_string();
        }
    }
    s.into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("spec_viewer_test_{label}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rejects_path_traversal_and_absolute_paths() {
        let root = make_temp_dir("jail");
        fs::write(root.join("readme.md"), "# hi").unwrap();
        let canon_root = fs::canonicalize(&root).unwrap();

        assert!(resolve_safe_path(&canon_root, "../secret.md").is_err());
        assert!(resolve_safe_path(&canon_root, "/etc/passwd").is_err());
        assert!(resolve_safe_path(&canon_root, "a/../../etc/passwd").is_err());
        assert!(resolve_safe_path(&canon_root, "").is_err());

        let ok = resolve_safe_path(&canon_root, "./readme.md").unwrap();
        assert_eq!(ok, fs::canonicalize(root.join("readme.md")).unwrap());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scans_markdown_only_with_natural_sort() {
        let root = make_temp_dir("scan");
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::write(root.join("docs/10-ten.md"), "# 10").unwrap();
        fs::write(root.join("docs/2-two.md"), "# 2").unwrap();
        fs::write(root.join("README.md"), "# root").unwrap();
        fs::write(root.join("ignore.txt"), "not md").unwrap();

        let canon = fs::canonicalize(&root).unwrap();
        let files = scan_markdown_files(&canon).unwrap();
        let rels: Vec<_> = files.iter().map(|f| f.rel_path.as_str()).collect();
        assert_eq!(rels, vec!["README.md", "docs/2-two.md", "docs/10-ten.md"]);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn opens_single_file_without_loading_parent_folder() {
        let root = make_temp_dir("single");
        fs::create_dir_all(root.join("sub")).unwrap();
        let file = root.join("spec.md");
        fs::write(&file, "# Spec").unwrap();
        fs::write(root.join("other.md"), "# Other").unwrap();
        fs::write(root.join("sub/nested.md"), "# Nested").unwrap();
        fs::write(root.join("plain.txt"), "plain").unwrap();

        let reg = WorkspaceRegistry::default();
        assert!(reg.open("main", &root.join("plain.txt")).is_err());

        let snap = reg.open("main", &file).unwrap();
        assert!(snap.is_single_file);
        assert_eq!(snap.root_name, "spec.md");
        assert_eq!(
            snap.root_path,
            display_path(&fs::canonicalize(&file).unwrap())
        );
        assert_eq!(snap.initial_file.as_deref(), Some("spec.md"));
        assert_eq!(snap.files.len(), 1);
        assert_eq!(snap.files[0].rel_path, "spec.md");

        let doc = reg.read_doc("main", "spec.md").unwrap();
        assert_eq!(doc.text, "# Spec");
        assert!(reg.read_doc("main", "other.md").is_err());
        assert!(reg.save_doc("main", "other.md", "# Hacked").is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_asset_uri_and_validates_image_mime() {
        let (label, rel) = parse_asset_uri_path("/main/assets/%E6%9E%B6%E6%9E%84%20diagram.png").unwrap();
        assert_eq!(label, "main");
        assert_eq!(rel, "assets/架构 diagram.png");

        assert!(parse_asset_uri_path("/main/").is_none());
        assert_eq!(image_mime_for_path(Path::new("a.PNG")), Some("image/png"));
        assert_eq!(image_mime_for_path(Path::new("a.svg")), Some("image/svg+xml"));
        assert_eq!(image_mime_for_path(Path::new("a.md")), None);
    }

    #[test]
    fn detects_tree_and_file_modifications_on_rescan() {
        let root = make_temp_dir("rescan");
        fs::write(root.join("a.md"), "# A").unwrap();
        let reg = WorkspaceRegistry::default();
        reg.open("main", &root).unwrap();
        let canon = reg.canonical_root("main").unwrap();

        fs::write(root.join("a.md"), "# A updated content").unwrap();
        fs::write(root.join("b.md"), "# B").unwrap();
        let new_files = scan_markdown_files(&canon).unwrap();
        let diff = reg.apply_rescan("main", &canon, new_files).unwrap();

        assert!(diff.tree_changed);
        assert!(diff.added_paths.contains("b.md"));
        assert!(diff.modified_paths.contains("a.md"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn saves_markdown_doc_safely_and_rejects_invalid_targets() {
        let root = make_temp_dir("save");
        fs::write(root.join("doc.md"), "# Old").unwrap();
        fs::write(root.join("note.txt"), "plain").unwrap();

        let reg = WorkspaceRegistry::default();
        reg.open("main", &root).unwrap();

        let saved = reg.save_doc("main", "doc.md", "# New Content").unwrap();
        assert_eq!(saved.text, "# New Content");
        assert_eq!(reg.read_doc("main", "doc.md").unwrap().text, "# New Content");

        assert!(reg.save_doc("main", "../outside.md", "bad").is_err());
        assert!(reg.save_doc("main", "note.txt", "bad").is_err());

        let _ = fs::remove_dir_all(&root);
    }
}
