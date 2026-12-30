use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

use rayon::prelude::*;
use serde::Serialize;

use crate::error::AppError;
use crate::workspace::{resolve_safe_path, DocEntry};

const MAX_SEARCH_RESULTS: usize = 800;
const MAX_SEARCH_FILE_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct SearchMatchItem {
    pub line_no: usize,
    pub heading: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileMatchGroup {
    pub rel_path: String,
    pub name: String,
    pub matches: Vec<SearchMatchItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchResponse {
    pub query: String,
    pub total_matches: usize,
    pub truncated: bool,
    pub groups: Vec<FileMatchGroup>,
}

pub fn execute_search(
    canonical_root: &Path,
    files: &[DocEntry],
    query: &str,
) -> Result<SearchResponse, AppError> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(SearchResponse {
            query: String::new(),
            total_matches: 0,
            truncated: false,
            groups: Vec::new(),
        });
    }

    let needle_lower = trimmed.to_lowercase();

    // Parallel search preserving original sorted file order
    let per_file: Vec<Option<FileMatchGroup>> = files
        .par_iter()
        .map(|entry| search_single_file(canonical_root, entry, &needle_lower))
        .collect();

    let mut total_matches = 0usize;
    let mut truncated = false;
    let mut groups = Vec::new();

    for group_opt in per_file {
        let Some(mut group) = group_opt else {
            continue;
        };
        if total_matches >= MAX_SEARCH_RESULTS {
            truncated = true;
            break;
        }
        let remaining = MAX_SEARCH_RESULTS - total_matches;
        if group.matches.len() > remaining {
            group.matches.truncate(remaining);
            truncated = true;
        }
        total_matches += group.matches.len();
        groups.push(group);
        if truncated {
            break;
        }
    }

    Ok(SearchResponse {
        query: trimmed.to_string(),
        total_matches,
        truncated,
        groups,
    })
}

fn search_single_file(
    canonical_root: &Path,
    entry: &DocEntry,
    needle_lower: &str,
) -> Option<FileMatchGroup> {
    if entry.size > MAX_SEARCH_FILE_BYTES {
        return None;
    }
    let path = resolve_safe_path(canonical_root, &entry.rel_path).ok()?;
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);

    let mut current_heading = String::new();
    let mut file_matches = Vec::new();

    for (idx, line_res) in reader.lines().enumerate() {
        let Ok(line) = line_res else {
            continue;
        };
        if let Some(h) = extract_markdown_heading(&line) {
            current_heading = h;
        }
        if line.to_lowercase().contains(needle_lower) {
            file_matches.push(SearchMatchItem {
                line_no: idx + 1,
                heading: current_heading.clone(),
                snippet: trim_snippet(line.trim(), needle_lower),
            });
            if file_matches.len() >= MAX_SEARCH_RESULTS {
                break;
            }
        }
    }

    if file_matches.is_empty() {
        None
    } else {
        Some(FileMatchGroup {
            rel_path: entry.rel_path.clone(),
            name: entry.name.clone(),
            matches: file_matches,
        })
    }
}

fn extract_markdown_heading(line: &str) -> Option<String> {
    let trimmed = line.trim_start();
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &trimmed[hashes..];
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let title = rest.trim().trim_end_matches('#').trim();
    if title.is_empty() {
        None
    } else {
        Some(title.to_string())
    }
}

fn trim_snippet(line: &str, needle_lower: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    if chars.len() <= 200 {
        return line.to_string();
    }
    let lower = line.to_lowercase();
    let byte_idx = lower.find(needle_lower).unwrap_or(0);
    // Map lowercase byte offset back to the exact char index in `line` so Unicode
    // case-expansion (e.g. 'İ' -> "i\u{307}") neither panics nor skews the window.
    let mut lower_bytes = 0usize;
    let mut char_idx = 0usize;
    for (idx, ch) in chars.iter().enumerate() {
        if lower_bytes >= byte_idx {
            char_idx = idx;
            break;
        }
        lower_bytes += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
        char_idx = idx + 1;
    }
    let start = char_idx.saturating_sub(70);
    let end = (char_idx + 130).min(chars.len());
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.extend(&chars[start..end]);
    if end < chars.len() {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn searches_with_heading_context() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("spec_viewer_search_{nanos}"));
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join("a.md"),
            "# Intro\nhello world\n## Auth\nToken refresh flow\n",
        )
        .unwrap();
        fs::write(root.join("b.md"), "# Second\nanother token line\n").unwrap();

        let canon = fs::canonicalize(&root).unwrap();
        let files = crate::workspace::scan_markdown_files(&canon).unwrap();
        let res = execute_search(&canon, &files, "token").unwrap();

        assert_eq!(res.total_matches, 2);
        assert_eq!(res.groups[0].name, "a.md");
        assert_eq!(res.groups[0].matches[0].line_no, 4);
        assert_eq!(res.groups[0].matches[0].heading, "Auth");
        assert_eq!(res.groups[1].name, "b.md");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn trim_snippet_handles_unicode_case_expansion_without_panic() {
        let prefix = "İ".repeat(160);
        let suffix = "K".repeat(160);
        let line = format!("{prefix}target_word{suffix}");
        let snippet = trim_snippet(&line, "target_word");
        assert!(snippet.contains("target_word"));
        assert!(snippet.starts_with('…'));
        assert!(snippet.ends_with('…'));
    }
}
