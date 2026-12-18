use crate::protocol::{json_trim, volume_of, DirBackfill, IndexState, IndexStatus, VolumeInfo};
use crate::query::{init_schema, run_query, QueryOptions};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub(crate) const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "dist",
    "build",
    "__pycache__",
    ".venv",
    "venv",
    "target",
    "$Recycle.Bin",
    "System Volume Information",
    "WinSxS",
    "Windows.old",
];

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn should_skip_dir_name(name: &str) -> bool {
    SKIP_DIRS.contains(&name)
}

pub(crate) struct StatusFields {
    pub(crate) state: IndexState,
    pub(crate) enabled: Option<HashSet<String>>,
    pub(crate) indexed: u64,
    pub(crate) current_path: String,
    pub(crate) message: String,
    pub(crate) last_scan_at: i64,
    pub(crate) gen: i64,
    pub(crate) scan_gen: i64,
    pub(crate) vol_counts: HashMap<String, u64>,
    pub(crate) dir_backfill: Option<DirBackfill>,
}

pub struct Core {
    pub(crate) db_path: PathBuf,
    pub(crate) roots: Vec<String>,
    pub(crate) workers: usize,
    pub(crate) verbose: bool,
    pub(crate) db: Mutex<Option<Connection>>,
    pub(crate) st: Mutex<StatusFields>,
    pub(crate) scanned: AtomicU64,
    pub(crate) paused: AtomicBool,
    pub(crate) cancelled: AtomicBool,
    pub(crate) scan_active: AtomicBool,
    pub(crate) shutdown: AtomicBool,
    pub(crate) pause_lock: Mutex<()>,
    pub(crate) pause_cv: Condvar,
    pub(crate) out: Mutex<io::Stdout>,
    pub(crate) scan_thread: Mutex<Option<JoinHandle<()>>>,
    pub(crate) watch_tx: Sender<PathBuf>,
    pub(crate) watchers: Mutex<Vec<notify::RecommendedWatcher>>,
    pub(crate) watch_stop: AtomicBool,
    pub(crate) dir_backfill_active: AtomicBool,
    pub(crate) aux_threads: Mutex<Vec<JoinHandle<()>>>,
}

impl Core {
    pub fn log_verbose(&self, message: &str) {
        if self.verbose {
            eprintln!("fileindex-sidecar: {message}");
        }
    }

    pub fn log_error(&self, message: &str) {
        eprintln!("fileindex-sidecar: {message}");
    }

    pub fn emit(&self, value: &Value) {
        let line = match serde_json::to_string(value) {
            Ok(line) => line,
            Err(err) => {
                self.log_error(&format!("failed to serialize protocol value: {err}"));
                return;
            }
        };
        let mut out = lock(&self.out);
        let _ = out.write_all(line.as_bytes());
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }

    pub fn active_roots(&self) -> Vec<String> {
        let st = lock(&self.st);
        self.roots
            .iter()
            .filter(|root| is_enabled(st.enabled.as_ref(), &volume_of(root)))
            .cloned()
            .collect()
    }

    pub fn status(&self) -> IndexStatus {
        let (
            state,
            enabled,
            indexed,
            current_path,
            message,
            last_scan_at,
            vol_counts,
            dir_backfill,
        ) = {
            let st = lock(&self.st);
            (
                st.state,
                st.enabled.clone(),
                st.indexed,
                st.current_path.clone(),
                st.message.clone(),
                st.last_scan_at,
                st.vol_counts.clone(),
                st.dir_backfill.clone(),
            )
        };
        let volumes = self
            .roots
            .iter()
            .map(|root| {
                let id = volume_of(root);
                VolumeInfo {
                    count: vol_counts.get(&id).copied().unwrap_or(0),
                    enabled: is_enabled(enabled.as_ref(), &id),
                    id,
                }
            })
            .collect();
        let db_bytes = fs::metadata(&self.db_path).map(|m| m.len()).unwrap_or(0);
        IndexStatus {
            state,
            indexed,
            scanned: self.scanned.load(Ordering::Relaxed),
            current_path,
            volumes,
            db_bytes,
            last_scan_at,
            message,
            dir_backfill,
        }
    }

    pub fn publish_status(&self) {
        let status = self.status();
        self.emit(&json!({ "event": "status", "status": status }));
    }
}

pub(crate) fn is_enabled(enabled: Option<&HashSet<String>>, id: &str) -> bool {
    match enabled {
        None => true,
        Some(set) => set.contains(id),
    }
}

pub(crate) fn meta_get(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT v FROM meta WHERE k = ?", [key], |row| row.get(0))
        .ok()
}

pub(crate) fn meta_set(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
        [key, value],
    )
    .map(|_| ())
}

pub(crate) fn refresh_counts(conn: &Connection) -> (HashMap<String, u64>, u64) {
    let mut counts = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT vol, COUNT(*) FROM files GROUP BY vol") {
        if let Ok(rows) = stmt.query_map([], |row| {
            let vol: String = row.get(0)?;
            let count: i64 = row.get(1)?;
            Ok((vol, count.max(0) as u64))
        }) {
            for row in rows.flatten() {
                counts.insert(row.0, row.1);
            }
        }
    }
    let indexed = conn
        .query_row("SELECT COUNT(*) FROM files", [], |row| row.get::<_, i64>(0))
        .map(|n| n.max(0) as u64)
        .unwrap_or(0);
    (counts, indexed)
}

fn load_enabled(conn: &Connection) -> Option<HashSet<String>> {
    let stored = meta_get(conn, "volumes")?;
    let parsed: Value = serde_json::from_str(&stored).ok()?;
    let array = parsed.as_array()?;
    Some(
        array
            .iter()
            .filter_map(|value| value.as_str().map(str::to_string))
            .collect(),
    )
}

fn open_database(db_path: &PathBuf) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| format!("创建索引目录失败：{err}"))?;
        }
    }
    let conn = Connection::open(db_path).map_err(|err| format!("打开索引库失败：{err}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-64000;",
    )
    .map_err(|err| format!("初始化索引库失败：{err}"))?;
    let _ = conn.busy_timeout(Duration::from_millis(5_000));
    init_schema(&conn).map_err(|err| format!("建表失败：{err}"))?;
    Ok(conn)
}

pub fn startup(
    db_path: PathBuf,
    roots: Vec<String>,
    workers: usize,
    verbose: bool,
) -> Result<Arc<Core>, (String, String)> {
    let conn = open_database(&db_path).map_err(|msg| ("internal".to_string(), msg))?;
    let gen: i64 = conn
        .query_row("SELECT COALESCE(MAX(gen), 0) FROM files", [], |row| {
            row.get(0)
        })
        .unwrap_or(0);
    let enabled = load_enabled(&conn);
    let last_scan_at = meta_get(&conn, "lastScanAt")
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0);
    let interrupted = meta_get(&conn, "scanStartedAt").is_some();
    let (vol_counts, indexed) = refresh_counts(&conn);
    let state = if indexed > 0 && !interrupted {
        IndexState::Ready
    } else {
        IndexState::Off
    };
    let message = if interrupted {
        "上次扫描没扫完，重新扫一遍".to_string()
    } else {
        String::new()
    };
    let (watch_tx, watch_rx) = std::sync::mpsc::channel();
    let core = Arc::new(Core {
        db_path,
        roots,
        workers,
        verbose,
        db: Mutex::new(Some(conn)),
        st: Mutex::new(StatusFields {
            state,
            enabled,
            indexed,
            current_path: String::new(),
            message,
            last_scan_at,
            gen,
            scan_gen: gen,
            vol_counts,
            dir_backfill: None,
        }),
        scanned: AtomicU64::new(0),
        paused: AtomicBool::new(false),
        cancelled: AtomicBool::new(false),
        scan_active: AtomicBool::new(false),
        shutdown: AtomicBool::new(false),
        pause_lock: Mutex::new(()),
        pause_cv: Condvar::new(),
        out: Mutex::new(io::stdout()),
        scan_thread: Mutex::new(None),
        watch_tx,
        watchers: Mutex::new(Vec::new()),
        watch_stop: AtomicBool::new(false),
        dir_backfill_active: AtomicBool::new(false),
        aux_threads: Mutex::new(Vec::new()),
    });
    let status = core.status();
    core.emit(&json!({
        "event": "ready",
        "protocol": 1,
        "version": env!("CARGO_PKG_VERSION"),
        "status": status,
    }));
    crate::watch::start_watch_loop(&core, watch_rx);
    crate::watch::rebuild_watchers(&core);
    crate::scanner::maybe_spawn_backfill(&core);
    Ok(core)
}

pub fn shutdown(core: &Arc<Core>) {
    core.shutdown.store(true, Ordering::SeqCst);
    core.watch_stop.store(true, Ordering::SeqCst);
    {
        let _guard = lock(&core.pause_lock);
        core.paused.store(false, Ordering::SeqCst);
        core.cancelled.store(true, Ordering::SeqCst);
        core.pause_cv.notify_all();
    }
    let handle = lock(&core.scan_thread).take();
    if let Some(handle) = handle {
        let _ = handle.join();
    }
    lock(&core.watchers).clear();
    let handles: Vec<JoinHandle<()>> = {
        let mut aux = lock(&core.aux_threads);
        aux.drain(..).collect()
    };
    for handle in handles {
        let _ = handle.join();
    }
    let mut db_guard = lock(&core.db);
    *db_guard = None;
}

fn parse_query_options(value: &Value) -> Result<QueryOptions, String> {
    let mut opts = QueryOptions::default();
    if let Some(volumes) = value.get("volumes") {
        if !volumes.is_null() {
            let array = volumes
                .as_array()
                .ok_or_else(|| "volumes must be an array of strings".to_string())?;
            let mut ids = Vec::with_capacity(array.len());
            for item in array {
                let id = item
                    .as_str()
                    .ok_or_else(|| "volumes must be an array of strings".to_string())?;
                ids.push(id.to_string());
            }
            opts.volumes = Some(ids);
        }
    }
    if let Some(sort) = value.get("sort") {
        if !sort.is_null() {
            let text = sort
                .as_str()
                .ok_or_else(|| "sort must be a string".to_string())?;
            opts.sort = Some(text.to_string());
        }
    }
    if let Some(dir) = value.get("dir") {
        if !dir.is_null() {
            let text = dir
                .as_str()
                .ok_or_else(|| "dir must be a string".to_string())?;
            opts.dir = Some(text.to_string());
        }
    }
    if let Some(limit) = value.get("limit") {
        if !limit.is_null() {
            let number = limit
                .as_f64()
                .ok_or_else(|| "limit must be a number".to_string())?;
            opts.limit = Some(number);
        }
    }
    if let Some(offset) = value.get("offset") {
        if !offset.is_null() {
            let number = offset
                .as_f64()
                .ok_or_else(|| "offset must be a number".to_string())?;
            opts.offset = Some(number);
        }
    }
    Ok(opts)
}

fn error_response(id: &Value, code: &str, message: impl Into<String>) -> Value {
    json!({
        "id": id,
        "ok": false,
        "error": { "code": code, "message": message.into() }
    })
}

fn ok_status_response(id: &Value, core: &Core) -> Value {
    let status = core.status();
    json!({ "id": id, "ok": true, "status": status })
}

pub enum Outcome {
    Continue,
    Close,
}

pub fn handle_line(core: &Arc<Core>, line: &str) -> Outcome {
    let value: Value = match serde_json::from_str(line) {
        Ok(value) => value,
        Err(err) => {
            core.emit(&error_response(
                &Value::Null,
                "bad_request",
                format!("invalid json: {err}"),
            ));
            return Outcome::Continue;
        }
    };
    let Some(obj) = value.as_object() else {
        core.emit(&error_response(
            &Value::Null,
            "bad_request",
            "command must be a JSON object",
        ));
        return Outcome::Continue;
    };
    let id = obj.get("id").cloned().unwrap_or(Value::Null);
    let cmd = match obj.get("cmd").and_then(Value::as_str) {
        Some(cmd) => cmd,
        None => {
            core.emit(&error_response(&id, "bad_request", "missing cmd"));
            return Outcome::Continue;
        }
    };
    let rawq = match obj.get("q") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) => text.clone(),
        Some(_) => {
            core.emit(&error_response(&id, "bad_request", "q must be a string"));
            return Outcome::Continue;
        }
    };
    match cmd {
        "status" => {
            core.emit(&ok_status_response(&id, core));
            Outcome::Continue
        }
        "query" => {
            let options = match parse_query_options(&value) {
                Ok(options) => options,
                Err(message) => {
                    core.emit(&error_response(&id, "bad_request", message));
                    return Outcome::Continue;
                }
            };
            let db_guard = lock(&core.db);
            let Some(conn) = db_guard.as_ref() else {
                core.emit(&error_response(&id, "not_ready", "database is closed"));
                return Outcome::Continue;
            };
            let enabled = lock(&core.st).enabled.clone();
            let q = json_trim(&rawq);
            match run_query(conn, &core.roots, enabled.as_ref(), q, &options) {
                Ok(result) => {
                    core.emit(&json!({ "id": id, "ok": true, "result": result }));
                }
                Err(err) => {
                    core.emit(&error_response(
                        &id,
                        "internal",
                        format!("query failed: {err}"),
                    ));
                }
            }
            Outcome::Continue
        }
        "start" => {
            crate::scanner::start_scan(core);
            core.emit(&ok_status_response(&id, core));
            Outcome::Continue
        }
        "pause" => {
            crate::scanner::pause_scan(core);
            core.emit(&ok_status_response(&id, core));
            Outcome::Continue
        }
        "resume" => {
            crate::scanner::resume_scan(core);
            core.emit(&ok_status_response(&id, core));
            Outcome::Continue
        }
        "cancel" => {
            crate::scanner::cancel_scan(core);
            core.emit(&ok_status_response(&id, core));
            Outcome::Continue
        }
        "volumes" => {
            let Some(ids) = obj
                .get("volumes")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter()
                        .map(|v| v.as_str().map(str::to_string))
                        .collect::<Option<Vec<_>>>()
                })
            else {
                core.emit(&error_response(
                    &id,
                    "bad_request",
                    "volumes must be an array of strings",
                ));
                return Outcome::Continue;
            };
            crate::scanner::set_volumes(core, ids);
            core.emit(&ok_status_response(&id, core));
            Outcome::Continue
        }
        "close" => {
            core.emit(&ok_status_response(&id, core));
            shutdown(core);
            Outcome::Close
        }
        _ => {
            core.emit(&error_response(
                &id,
                "bad_request",
                format!("unknown command: {cmd}"),
            ));
            Outcome::Continue
        }
    }
}
