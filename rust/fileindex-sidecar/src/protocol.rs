use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IndexState {
    Off,
    Scanning,
    Ready,
    Paused,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VolumeInfo {
    pub id: String,
    pub count: u64,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DirBackfill {
    pub done: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatus {
    pub state: IndexState,
    pub indexed: u64,
    pub scanned: u64,
    pub current_path: String,
    pub volumes: Vec<VolumeInfo>,
    pub db_bytes: u64,
    pub last_scan_at: i64,
    pub message: String,
    pub dir_backfill: Option<DirBackfill>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileRow {
    pub path: String,
    pub name: String,
    pub dir: String,
    pub size: i64,
    pub mtime: i64,
    pub is_dir: bool,
    pub vol: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub rows: Vec<FileRow>,
    pub ms: f64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortKey {
    Name,
    Size,
    Mtime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortDir {
    Asc,
    Desc,
}

pub fn normalize_sort(sort: Option<&str>, dir: Option<&str>) -> (SortKey, SortDir) {
    let col = match sort {
        Some("size") => SortKey::Size,
        Some("mtime") => SortKey::Mtime,
        _ => SortKey::Name,
    };
    let direction = match dir {
        Some("asc") => SortDir::Asc,
        Some("desc") => SortDir::Desc,
        _ if col == SortKey::Name => SortDir::Asc,
        _ => SortDir::Desc,
    };
    (col, direction)
}

pub fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

pub fn volume_of(root: &str) -> String {
    if cfg!(windows)
        && root.len() >= 2
        && root.as_bytes()[0].is_ascii_alphabetic()
        && root.as_bytes()[1] == b':'
    {
        let letter = (root.as_bytes()[0] as char).to_ascii_uppercase();
        format!("{letter}:")
    } else {
        "/".to_string()
    }
}

fn last_separator(abs: &str) -> Option<usize> {
    abs.char_indices()
        .filter(|(_, ch)| *ch == '/' || *ch == '\\')
        .map(|(idx, _)| idx)
        .next_back()
}

pub fn basename_of(abs: &str) -> String {
    match last_separator(abs) {
        Some(idx) => abs[idx + 1..].to_string(),
        None => abs.to_string(),
    }
}

pub fn dir_of(abs: &str) -> String {
    match last_separator(abs) {
        Some(idx) if idx > 0 => abs[..idx].to_string(),
        _ => abs.to_string(),
    }
}

pub fn json_trim(input: &str) -> &str {
    input.trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_sort_with_defaults_and_invalid_values() {
        assert_eq!(normalize_sort(None, None), (SortKey::Name, SortDir::Asc));
        assert_eq!(
            normalize_sort(Some("size"), None),
            (SortKey::Size, SortDir::Desc)
        );
        assert_eq!(
            normalize_sort(Some("mtime"), None),
            (SortKey::Mtime, SortDir::Desc)
        );
        assert_eq!(
            normalize_sort(Some("name"), None),
            (SortKey::Name, SortDir::Asc)
        );
        assert_eq!(
            normalize_sort(Some("bogus"), None),
            (SortKey::Name, SortDir::Asc)
        );
        assert_eq!(
            normalize_sort(Some("size"), Some("asc")),
            (SortKey::Size, SortDir::Asc)
        );
        assert_eq!(
            normalize_sort(None, Some("desc")),
            (SortKey::Name, SortDir::Desc)
        );
        assert_eq!(
            normalize_sort(None, Some("sideways")),
            (SortKey::Name, SortDir::Asc)
        );
    }

    #[test]
    fn escapes_like_wildcards_and_escape_character() {
        assert_eq!(escape_like("100%"), "100\\%");
        assert_eq!(escape_like("a_b"), "a\\_b");
        assert_eq!(escape_like("C:\\temp"), "C:\\\\temp");
        assert_eq!(escape_like("report"), "report");
        assert_eq!(escape_like("%_\\"), "\\%\\_\\\\");
    }

    #[test]
    fn volume_of_matches_typescript_rules() {
        if cfg!(windows) {
            assert_eq!(volume_of("C:\\Users\\x"), "C:");
            assert_eq!(volume_of("d:/work"), "D:");
            assert_eq!(volume_of("\\\\server\\share"), "/");
            assert_eq!(volume_of("relative"), "/");
        } else {
            assert_eq!(volume_of("C:\\Users\\x"), "/");
            assert_eq!(volume_of("/home/x"), "/");
        }
    }

    #[test]
    fn basename_and_dir_match_typescript_edge_cases() {
        assert_eq!(basename_of("C:\\a\\b.txt"), "b.txt");
        assert_eq!(basename_of("/a/b.txt"), "b.txt");
        assert_eq!(basename_of("plain"), "plain");
        assert_eq!(dir_of("C:\\a\\b.txt"), "C:\\a");
        assert_eq!(dir_of("/a/b.txt"), "/a");
        assert_eq!(dir_of("/a"), "/a");
        assert_eq!(dir_of("C:\\a"), "C:");
        assert_eq!(dir_of("plain"), "plain");
    }

    #[test]
    fn trims_like_javascript_trim() {
        assert_eq!(json_trim("  hello \t\n"), "hello");
        assert_eq!(json_trim("\u{feff}foo\u{feff}"), "foo");
    }

    #[test]
    fn serializes_camel_case_status_and_rows() {
        let status = IndexStatus {
            state: IndexState::Off,
            indexed: 0,
            scanned: 0,
            current_path: String::new(),
            volumes: vec![VolumeInfo {
                id: "C:".into(),
                count: 0,
                enabled: true,
            }],
            db_bytes: 0,
            last_scan_at: 0,
            message: String::new(),
            dir_backfill: Some(DirBackfill { done: 1, total: 2 }),
        };
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value["state"], "off");
        assert_eq!(value["currentPath"], "");
        assert_eq!(value["dbBytes"], 0);
        assert_eq!(value["lastScanAt"], 0);
        assert_eq!(value["dirBackfill"]["done"], 1);
        assert!(value.get("current_path").is_none());
        let row = FileRow {
            path: "C:\\a.txt".into(),
            name: "a.txt".into(),
            dir: "C:".into(),
            size: 3,
            mtime: 4,
            is_dir: false,
            vol: "C:".into(),
        };
        let value = serde_json::to_value(&row).unwrap();
        assert_eq!(value["isDir"], false);
        assert!(value.get("is_dir").is_none());
    }
}
