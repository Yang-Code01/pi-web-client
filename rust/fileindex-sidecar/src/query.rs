use crate::protocol::{
    basename_of, dir_of, escape_like, json_trim, normalize_sort, volume_of, FileRow, QueryResult,
    SortDir, SortKey,
};
use rusqlite::types::Value;
use rusqlite::{Connection, Row};
use std::collections::HashSet;
use std::time::Instant;

const LIMIT_DEFAULT: i64 = 200;
const LIMIT_MAX: i64 = 1000;
const OFFSET_MAX: i64 = 5000;

#[derive(Debug, Default, Clone)]
pub struct QueryOptions {
    pub volumes: Option<Vec<String>>,
    pub sort: Option<String>,
    pub dir: Option<String>,
    pub offset: Option<f64>,
    pub limit: Option<f64>,
}

#[derive(Debug, Clone)]
struct RawRow {
    path: String,
    nlow: String,
    size: i64,
    mtime: i64,
    is_dir: i64,
    vol: String,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS files(
  path TEXT PRIMARY KEY,
  nlow TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL DEFAULT 0,
  is_dir INTEGER NOT NULL DEFAULT 0,
  vol TEXT NOT NULL,
  gen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_nlow ON files(nlow);
CREATE INDEX IF NOT EXISTS idx_files_vol ON files(vol);
CREATE INDEX IF NOT EXISTS idx_files_gen ON files(gen);
CREATE INDEX IF NOT EXISTS idx_files_mtime ON files(mtime);
CREATE INDEX IF NOT EXISTS idx_files_size ON files(size);
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
";

const FTS_SCHEMA: &str = "
CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
  nlow,
  content='files',
  content_rowid='rowid',
  tokenize='trigram case_sensitive 1'
);
CREATE TRIGGER IF NOT EXISTS files_ai AFTER INSERT ON files BEGIN
  INSERT INTO files_fts(rowid, nlow) VALUES (new.rowid, new.nlow);
END;
CREATE TRIGGER IF NOT EXISTS files_ad AFTER DELETE ON files BEGIN
  INSERT INTO files_fts(files_fts, rowid, nlow) VALUES('delete', old.rowid, old.nlow);
END;
CREATE TRIGGER IF NOT EXISTS files_au AFTER UPDATE OF nlow ON files BEGIN
  INSERT INTO files_fts(files_fts, rowid, nlow) VALUES('delete', old.rowid, old.nlow);
  INSERT INTO files_fts(rowid, nlow) VALUES (new.rowid, new.nlow);
END;
";

pub fn init_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(SCHEMA)?;
    let has_fts: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='files_fts'",
        [],
        |r| r.get(0),
    )?;
    let triggers: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('files_ai','files_ad','files_au')",
        [],
        |r| r.get(0),
    )?;
    if has_fts == 0 || triggers < 3 {
        conn.execute_batch(FTS_SCHEMA)?;
        conn.execute("INSERT INTO files_fts(files_fts) VALUES('rebuild')", [])?;
    }
    Ok(())
}

enum VolumeFilter {
    All,
    Empty,
    In(Vec<String>),
}

fn volume_filter(
    roots: &[String],
    enabled: Option<&HashSet<String>>,
    explicit: Option<&Vec<String>>,
) -> VolumeFilter {
    let wanted: Vec<String> = match explicit {
        Some(ids) => ids.clone(),
        None => match enabled {
            None => return VolumeFilter::All,
            Some(set) => set.iter().cloned().collect(),
        },
    };
    let vols: Vec<String> = wanted
        .into_iter()
        .filter(|id| roots.iter().any(|root| volume_of(root) == *id))
        .collect();
    if vols.is_empty() {
        VolumeFilter::Empty
    } else {
        VolumeFilter::In(vols)
    }
}

fn order_sql(sort: SortKey, dir: SortDir) -> &'static str {
    let desc = dir == SortDir::Desc;
    match sort {
        SortKey::Size => {
            if desc {
                "size DESC"
            } else {
                "size ASC"
            }
        }
        SortKey::Mtime => {
            if desc {
                "mtime DESC"
            } else {
                "mtime ASC"
            }
        }
        SortKey::Name => {
            if desc {
                "nlow DESC"
            } else {
                "nlow"
            }
        }
    }
}

fn raw_row(row: &Row<'_>) -> rusqlite::Result<RawRow> {
    Ok(RawRow {
        path: row.get(0)?,
        nlow: row.get(1)?,
        size: row.get(2)?,
        mtime: row.get(3)?,
        is_dir: row.get(4)?,
        vol: row.get(5)?,
    })
}

fn fetch_stage(conn: &Connection, sql: &str, args: &[Value]) -> rusqlite::Result<Vec<RawRow>> {
    let mut stmt = conn.prepare(sql)?;
    let mapped = stmt.query_map(rusqlite::params_from_iter(args.iter()), raw_row)?;
    mapped.collect()
}

fn clamp_round(value: Option<f64>, default: f64, min: i64, max: i64) -> i64 {
    let raw = value.unwrap_or(default);
    let rounded = if raw.is_nan() {
        default.round()
    } else {
        raw.round()
    };
    rounded.clamp(min as f64, max as f64) as i64
}

fn fts_query_text(low: &str) -> String {
    let escaped = low.replace('"', "\"\"");
    format!("\"{escaped}\"")
}

fn trim_query(rawq: &str) -> &str {
    json_trim(rawq)
}

struct Plan {
    limit: i64,
    offset: i64,
    sort: SortKey,
    dir: SortDir,
    prefix_sql: String,
    prefix_args: Vec<Value>,
    substring_sql: String,
    substring_args: Vec<Value>,
    substring_fts_sql: Option<String>,
    substring_fts_args: Option<Vec<Value>>,
    path_sql: Option<String>,
    path_args: Option<Vec<Value>>,
}

fn build_plan(
    roots: &[String],
    enabled: Option<&HashSet<String>>,
    rawq: &str,
    opts: &QueryOptions,
) -> Option<Plan> {
    let limit = clamp_round(opts.limit, LIMIT_DEFAULT as f64, 1, LIMIT_MAX);
    let offset = clamp_round(opts.offset, 0.0, 0, OFFSET_MAX);
    let (sort, dir) = normalize_sort(opts.sort.as_deref(), opts.dir.as_deref());
    let (vol_sql, vol_args) = match volume_filter(roots, enabled, opts.volumes.as_ref()) {
        VolumeFilter::Empty => return None,
        VolumeFilter::All => (String::new(), Vec::new()),
        VolumeFilter::In(vols) => {
            let placeholders = vec!["?"; vols.len()].join(",");
            let args = vols.into_iter().map(Value::Text).collect();
            (format!(" AND +vol IN ({placeholders})"), args)
        }
    };
    let cols = "SELECT path, nlow, size, mtime, is_dir, vol FROM files";
    let q = trim_query(rawq);
    let order = order_sql(sort, dir);
    let fetch = Value::Integer(limit + offset + 1);

    if q.is_empty() {
        let sql = format!("{cols} WHERE 1=1{vol_sql} ORDER BY {order} LIMIT ?");
        let mut args = vol_args.clone();
        args.push(fetch);
        let empty_sub = format!("{cols} WHERE 0");
        return Some(Plan {
            limit,
            offset,
            sort,
            dir,
            prefix_sql: sql,
            prefix_args: args,
            substring_sql: empty_sub,
            substring_args: Vec::new(),
            substring_fts_sql: None,
            substring_fts_args: None,
            path_sql: None,
            path_args: None,
        });
    }

    let low = q.to_lowercase();
    let glob = escape_like(&low);
    let mut prefix_args = vec![
        Value::Text(low.clone()),
        Value::Text(format!("{low}\u{10FFFF}")),
    ];
    prefix_args.extend(vol_args.iter().cloned());
    prefix_args.push(fetch.clone());
    let prefix_sql =
        format!("{cols} WHERE nlow >= ? AND nlow < ?{vol_sql} ORDER BY {order} LIMIT ?");
    let mut substring_args = vec![Value::Text(format!("%{glob}%"))];
    substring_args.extend(vol_args.iter().cloned());
    substring_args.push(fetch.clone());
    let substring_sql = format!(
        "{cols} WHERE rowid IN (SELECT rowid FROM files INDEXED BY idx_files_nlow WHERE nlow LIKE ? ESCAPE '\\'){vol_sql} ORDER BY {order} LIMIT ?"
    );
    let use_fts = q.chars().count() >= 3;
    let mut substring_fts_sql = None;
    let mut substring_fts_args = None;
    if use_fts {
        let mut fts_args = vec![Value::Text(fts_query_text(&low))];
        fts_args.extend(vol_args.iter().cloned());
        fts_args.push(fetch.clone());
        let sql = format!(
            "{cols} WHERE rowid IN (SELECT rowid FROM files_fts WHERE files_fts MATCH ?){vol_sql} ORDER BY {order} LIMIT ?"
        );
        substring_fts_sql = Some(sql);
        substring_fts_args = Some(fts_args);
    }
    let (path_sql, path_args) = if q.contains('/') || q.contains('\\') {
        let normalized = if cfg!(windows) {
            q.replace('/', "\\")
        } else {
            q.to_string()
        };
        let path_glob = escape_like(&normalized);
        let mut args = vec![Value::Text(format!("%{path_glob}%"))];
        args.extend(vol_args.iter().cloned());
        args.push(fetch);
        let sql = format!(
            "{cols} NOT INDEXED WHERE path LIKE ? ESCAPE '\\'{vol_sql} ORDER BY {order} LIMIT ?"
        );
        (Some(sql), Some(args))
    } else {
        (None, None)
    };
    Some(Plan {
        limit,
        offset,
        sort,
        dir,
        prefix_sql,
        prefix_args,
        substring_sql,
        substring_args,
        substring_fts_sql,
        substring_fts_args,
        path_sql,
        path_args,
    })
}

fn sort_rows(rows: &mut [RawRow], sort: SortKey, dir: SortDir) {
    rows.sort_by(|a, b| {
        let primary = match sort {
            SortKey::Name => a.nlow.cmp(&b.nlow),
            SortKey::Size => a.size.cmp(&b.size),
            SortKey::Mtime => a.mtime.cmp(&b.mtime),
        };
        let primary = if dir == SortDir::Desc {
            primary.reverse()
        } else {
            primary
        };
        primary.then_with(|| a.path.cmp(&b.path))
    });
}

pub fn run_query(
    conn: &Connection,
    roots: &[String],
    enabled: Option<&HashSet<String>>,
    rawq: &str,
    opts: &QueryOptions,
) -> rusqlite::Result<QueryResult> {
    let started = Instant::now();
    let Some(plan) = build_plan(roots, enabled, rawq, opts) else {
        return Ok(finish_result(Vec::new(), false, started));
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let collect = |rows: Vec<RawRow>, out: &mut Vec<RawRow>, seen: &mut HashSet<String>| {
        for row in rows {
            if seen.insert(row.path.clone()) {
                out.push(row);
            }
        }
    };
    if trim_query(rawq).is_empty() {
        let rows = fetch_stage(conn, &plan.prefix_sql, &plan.prefix_args)?;
        collect(rows, &mut out, &mut seen);
    } else {
        let prefix_rows = fetch_stage(conn, &plan.prefix_sql, &plan.prefix_args)?;
        collect(prefix_rows, &mut out, &mut seen);
        let substring_rows =
            if let (Some(sql), Some(args)) = (&plan.substring_fts_sql, &plan.substring_fts_args) {
                match fetch_stage(conn, sql, args) {
                    Ok(rows) => Ok(rows),
                    Err(_) => fetch_stage(conn, &plan.substring_sql, &plan.substring_args),
                }
            } else {
                fetch_stage(conn, &plan.substring_sql, &plan.substring_args)
            };
        collect(substring_rows?, &mut out, &mut seen);
        if let (Some(sql), Some(args)) = (&plan.path_sql, &plan.path_args) {
            let path_rows = fetch_stage(conn, sql, args)?;
            collect(path_rows, &mut out, &mut seen);
        }
    }
    sort_rows(&mut out, plan.sort, plan.dir);
    let offset = plan.offset as usize;
    let limit = plan.limit as usize;
    let truncated = out.len() > offset + limit;
    let page: Vec<RawRow> = out.into_iter().skip(offset).take(limit).collect();
    Ok(finish_result(page, truncated, started))
}

fn finish_result(rows: Vec<RawRow>, truncated: bool, started: Instant) -> QueryResult {
    let elapsed = started.elapsed();
    let raw_ms = elapsed.as_secs_f64() * 1000.0;
    let ms = ((raw_ms * 10.0).round() / 10.0).max(0.0);
    QueryResult {
        rows: rows
            .into_iter()
            .map(|row| FileRow {
                name: basename_of(&row.path),
                dir: dir_of(&row.path),
                path: row.path,
                size: row.size,
                mtime: row.mtime,
                is_dir: row.is_dir == 1,
                vol: row.vol,
            })
            .collect(),
        ms,
        truncated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::volume_of;

    fn test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        conn
    }

    fn insert(conn: &Connection, path: &str, size: i64, mtime: i64, is_dir: bool, gen: i64) {
        let name = basename_of(path);
        conn.execute(
            "INSERT INTO files(path,nlow,size,mtime,is_dir,vol,gen) VALUES(?,?,?,?,?,?,?)",
            rusqlite::params![
                path,
                name.to_lowercase(),
                size,
                mtime,
                if is_dir { 1 } else { 0 },
                volume_of(path),
                gen
            ],
        )
        .unwrap();
    }

    fn q(conn: &Connection, rawq: &str, opts: QueryOptions) -> QueryResult {
        run_query(conn, &["C:\\".to_string()], None, rawq, &opts).unwrap()
    }

    fn names(res: &QueryResult) -> Vec<String> {
        res.rows.iter().map(|r| r.name.clone()).collect()
    }

    fn join_path(parts: &[&str]) -> String {
        let sep = if cfg!(windows) { '\\' } else { '/' };
        if cfg!(windows) {
            let mut out = String::from(parts[0]);
            for part in &parts[1..] {
                out.push(sep);
                out.push_str(part);
            }
            out
        } else {
            let mut out = String::new();
            for part in parts {
                out.push(sep);
                out.push_str(part);
            }
            out
        }
    }

    #[test]
    fn schema_creates_tables_indexes_fts_and_triggers() {
        let conn = test_db();
        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        for expected in ["files", "files_fts", "files_fts_config", "meta"] {
            assert!(
                tables.iter().any(|t| t == expected),
                "missing table {expected}: {tables:?}"
            );
        }
        let indexes: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_files_%' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        for expected in [
            "idx_files_gen",
            "idx_files_mtime",
            "idx_files_nlow",
            "idx_files_size",
            "idx_files_vol",
        ] {
            assert!(
                indexes.iter().any(|t| t == expected),
                "missing index {expected}: {indexes:?}"
            );
        }
        for trigger in ["files_ai", "files_ad", "files_au"] {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name=?",
                    [trigger],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(count, 1, "missing trigger {trigger}");
        }
    }

    #[test]
    fn schema_rebuilds_fts_for_existing_rows_when_missing() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE files(path TEXT PRIMARY KEY, nlow TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0,
               mtime INTEGER NOT NULL DEFAULT 0, is_dir INTEGER NOT NULL DEFAULT 0, vol TEXT NOT NULL, gen INTEGER NOT NULL);
             CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);",
        )
        .unwrap();
        insert(
            &conn,
            join_path(&["C:", "legacy", "report-final.txt"]).as_str(),
            5,
            10,
            false,
            1,
        );
        init_schema(&conn).unwrap();
        let res = q(&conn, "report", QueryOptions::default());
        assert_eq!(names(&res), vec!["report-final.txt"]);
        // Trigger maintenance after schema rebuild.
        conn.execute(
            "UPDATE files SET path=?, nlow=? WHERE path=?",
            rusqlite::params![
                join_path(&["C:", "legacy", "renamed-final.txt"]),
                "renamed-final.txt",
                join_path(&["C:", "legacy", "report-final.txt"])
            ],
        )
        .unwrap();
        assert_eq!(q(&conn, "report", QueryOptions::default()).rows.len(), 0);
        assert_eq!(
            names(&q(&conn, "renamed", QueryOptions::default())),
            vec!["renamed-final.txt"]
        );
    }

    #[test]
    fn triggers_maintain_fts_on_insert_update_delete() {
        let conn = test_db();
        insert(
            &conn,
            join_path(&["C:", "a", "needle-one.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        assert_eq!(
            names(&q(&conn, "needle", QueryOptions::default())),
            vec!["needle-one.txt"]
        );
        conn.execute("DELETE FROM files WHERE path='C:\\a\\needle-one.txt'", [])
            .unwrap();
        assert_eq!(q(&conn, "needle", QueryOptions::default()).rows.len(), 0);
        let fts_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM files_fts", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fts_count, 0);
    }

    #[test]
    fn empty_query_returns_all_rows_ordered_by_name() {
        let conn = test_db();
        insert(
            &conn,
            join_path(&["C:", "a", "Bravo.txt"]).as_str(),
            2,
            20,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "alpha.txt"]).as_str(),
            3,
            30,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "zulu"]).as_str(),
            1,
            10,
            false,
            1,
        );
        let res = q(&conn, "   ", QueryOptions::default());
        assert_eq!(names(&res), vec!["alpha.txt", "Bravo.txt", "zulu"]);
        assert!(!res.truncated);
        assert!(res.ms >= 0.0);
    }

    #[test]
    fn prefix_and_substring_stages_merge_and_sort_globally() {
        let conn = test_db();
        insert(
            &conn,
            join_path(&["C:", "a", "report-old.txt"]).as_str(),
            10,
            100,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "report-mid.txt"]).as_str(),
            20,
            200,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "my-report-new.txt"]).as_str(),
            5,
            300,
            false,
            1,
        );
        let desc = q(
            &conn,
            "report",
            QueryOptions {
                sort: Some("mtime".into()),
                dir: Some("desc".into()),
                ..Default::default()
            },
        );
        assert_eq!(
            names(&desc),
            vec!["my-report-new.txt", "report-mid.txt", "report-old.txt"]
        );
        let asc = q(
            &conn,
            "REPORT",
            QueryOptions {
                sort: Some("size".into()),
                dir: Some("asc".into()),
                ..Default::default()
            },
        );
        assert_eq!(
            names(&asc),
            vec!["my-report-new.txt", "report-old.txt", "report-mid.txt"]
        );
    }

    #[test]
    fn short_query_falls_back_to_like_and_special_chars_are_literal() {
        let conn = test_db();
        insert(
            &conn,
            join_path(&["C:", "a", "ab.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "100% done.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "a_b.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "axb.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        assert_eq!(
            names(&q(&conn, "ab", QueryOptions::default())),
            vec!["ab.txt"]
        );
        assert_eq!(
            names(&q(&conn, "100%", QueryOptions::default())),
            vec!["100% done.txt"]
        );
        assert_eq!(
            names(&q(&conn, "a_b", QueryOptions::default())),
            vec!["a_b.txt"]
        );
        assert_eq!(
            names(&q(&conn, "0%", QueryOptions::default())),
            vec!["100% done.txt"]
        );
        assert_eq!(
            names(&q(&conn, "a/100%", QueryOptions::default())),
            vec!["100% done.txt"]
        );
        assert_eq!(q(&conn, "nope\\zzz", QueryOptions::default()).rows.len(), 0);
    }

    #[test]
    fn fts_queries_escape_quotes_and_special_syntax() {
        let conn = test_db();
        insert(
            &conn,
            join_path(&["C:", "a", "say \"hi\" now.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "star*word.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "AND OR NOT.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        assert_eq!(
            names(&q(&conn, "\"hi\"", QueryOptions::default())),
            vec!["say \"hi\" now.txt"]
        );
        assert_eq!(
            names(&q(&conn, "ar*w", QueryOptions::default())),
            vec!["star*word.txt"]
        );
        assert_eq!(
            names(&q(&conn, "AND", QueryOptions::default())),
            vec!["AND OR NOT.txt"]
        );
    }

    #[test]
    fn path_stage_only_when_query_has_separator() {
        let conn = test_db();
        insert(
            &conn,
            join_path(&["C:", "docs", "guide", "install.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "docs", "guide"]).as_str(),
            0,
            1,
            true,
            1,
        );
        assert_eq!(
            names(&q(&conn, "guide", QueryOptions::default())),
            vec!["guide"]
        );
        let by_slash = q(&conn, "guide/inst", QueryOptions::default());
        assert_eq!(names(&by_slash), vec!["install.txt"]);
        if cfg!(windows) {
            assert_eq!(
                names(&q(&conn, "guide\\inst", QueryOptions::default())),
                vec!["install.txt"]
            );
        } else {
            // Non-Windows paths keep '/' literally; backslash is not normalized.
            assert_eq!(
                q(&conn, "guide\\inst", QueryOptions::default()).rows.len(),
                0
            );
        }
    }

    #[test]
    fn volume_filters_explicit_enabled_and_empty_sets() {
        let conn = test_db();
        insert(&conn, join_path(&["C:", "c.txt"]).as_str(), 1, 1, false, 1);
        insert(&conn, join_path(&["D:", "d.txt"]).as_str(), 1, 1, false, 1);
        let roots = vec!["C:\\".to_string(), "D:\\".to_string()];
        let res = run_query(
            &conn,
            &roots,
            None,
            "",
            &QueryOptions {
                volumes: Some(vec!["D:".into()]),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(names(&res), vec!["d.txt"]);
        let empty = run_query(
            &conn,
            &roots,
            None,
            "",
            &QueryOptions {
                volumes: Some(vec![]),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(empty.rows.is_empty());
        let unknown = run_query(
            &conn,
            &roots,
            None,
            "",
            &QueryOptions {
                volumes: Some(vec!["Z:".into()]),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(unknown.rows.is_empty());
        let mut enabled = HashSet::new();
        enabled.insert("D:".to_string());
        let from_enabled =
            run_query(&conn, &roots, Some(&enabled), "", &QueryOptions::default()).unwrap();
        assert_eq!(names(&from_enabled), vec!["d.txt"]);
        let empty_enabled = run_query(
            &conn,
            &roots,
            Some(&HashSet::new()),
            "",
            &QueryOptions::default(),
        )
        .unwrap();
        assert!(empty_enabled.rows.is_empty());
    }

    #[test]
    fn limit_offset_clamp_round_and_truncated() {
        let conn = test_db();
        for i in 1..=5 {
            insert(
                &conn,
                &format!("{}\\hit-{i}.txt", join_path(&["C:"])),
                i * 100,
                i,
                false,
                1,
            );
        }
        let opts = QueryOptions {
            sort: Some("size".into()),
            dir: Some("asc".into()),
            limit: Some(2.4),
            offset: Some(1.6),
            ..Default::default()
        };
        let res = q(&conn, "hit", opts);
        // round(2.4)=2, round(1.6)=2 -> slice [2..4), and out has 5 rows > 4 -> truncated
        assert_eq!(names(&res), vec!["hit-3.txt", "hit-4.txt"]);
        assert!(res.truncated);
        let clamped = q(
            &conn,
            "hit",
            QueryOptions {
                limit: Some(0.0),
                offset: Some(-5.0),
                ..Default::default()
            },
        );
        assert_eq!(clamped.rows.len(), 1);
        assert!(clamped.truncated);
        let beyond = q(
            &conn,
            "hit",
            QueryOptions {
                offset: Some(9.0),
                limit: Some(2.0),
                ..Default::default()
            },
        );
        assert!(beyond.rows.is_empty());
        assert!(!beyond.truncated);
    }

    #[test]
    fn equal_sort_values_tie_break_by_path_ascending() {
        let conn = test_db();
        insert(
            &conn,
            join_path(&["C:", "z", "dup-z.txt"]).as_str(),
            4,
            1,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "dup-a.txt"]).as_str(),
            4,
            1,
            false,
            1,
        );
        let res = q(
            &conn,
            "dup",
            QueryOptions {
                sort: Some("size".into()),
                dir: Some("desc".into()),
                ..Default::default()
            },
        );
        assert_eq!(names(&res), vec!["dup-a.txt", "dup-z.txt"]);
        let res2 = q(
            &conn,
            "dup",
            QueryOptions {
                sort: Some("size".into()),
                dir: Some("desc".into()),
                ..Default::default()
            },
        );
        assert_eq!(res2.rows, res.rows);
    }

    #[test]
    fn name_sort_uses_unicode_code_point_order() {
        let conn = test_db();
        // U+E000 is above emoji's high surrogate in UTF-16, but below U+1F600 in code point order.
        insert(
            &conn,
            join_path(&["C:", "a", "\u{e000}.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "a", "\u{1f600}.txt"]).as_str(),
            1,
            1,
            false,
            1,
        );
        let res = q(&conn, "", QueryOptions::default());
        let names = names(&res);
        assert_eq!(names, vec!["\u{e000}.txt", "\u{1f600}.txt"]);
    }

    #[test]
    fn row_fields_match_typescript_shape() {
        let conn = test_db();
        insert(
            &conn,
            join_path(&["C:", "docs", "guide", "install.txt"]).as_str(),
            42,
            1234,
            false,
            1,
        );
        insert(
            &conn,
            join_path(&["C:", "docs", "guide"]).as_str(),
            0,
            99,
            true,
            1,
        );
        let res = q(&conn, "install", QueryOptions::default());
        assert_eq!(res.rows.len(), 1);
        assert_eq!(
            res.rows[0],
            FileRow {
                path: join_path(&["C:", "docs", "guide", "install.txt"])
                    .as_str()
                    .into(),
                name: "install.txt".into(),
                dir: join_path(&["C:", "docs", "guide"]).as_str().into(),
                size: 42,
                mtime: 1234,
                is_dir: false,
                vol: volume_of(join_path(&["C:", "docs", "guide", "install.txt"]).as_str()),
            }
        );
    }

    #[test]
    fn fts_failure_falls_back_to_like_scan() {
        let conn = test_db();
        insert(&conn, "C:\\a\\needle.txt", 1, 1, false, 1);
        conn.execute("DROP TABLE files_fts", []).unwrap();
        assert_eq!(
            names(&q(&conn, "needle", QueryOptions::default())),
            vec!["needle.txt"]
        );
    }
}
