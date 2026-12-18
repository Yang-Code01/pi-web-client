use crate::engine::{lock, should_skip_dir_name, Core};
use crate::protocol::IndexState;
use crate::protocol::{basename_of, dir_of, volume_of};
use crate::scanner::mtime_ms;
use notify::{RecursiveMode, Watcher};
use rusqlite::{params, Connection};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

const DEBOUNCE: Duration = Duration::from_millis(800);
const UPSERT_SQL: &str =
    "INSERT INTO files(path,nlow,size,mtime,is_dir,vol,gen) VALUES(?,?,?,?,?,?,?) \
ON CONFLICT(path) DO UPDATE SET nlow=excluded.nlow, size=excluded.size, mtime=excluded.mtime, \
is_dir=excluded.is_dir, vol=excluded.vol, gen=excluded.gen";

fn open_writer(db_path: &PathBuf) -> Result<Connection, String> {
    let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_millis(5_000))
        .map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA cache_size=-64000;")
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

pub(crate) fn rebuild_watchers(core: &Arc<Core>) {
    {
        let mut watchers = lock(&core.watchers);
        watchers.clear();
    }
    if core.shutdown.load(Ordering::SeqCst) {
        return;
    }
    let roots: Vec<String> = {
        let st = lock(&core.st);
        core.roots
            .iter()
            .filter(|root| crate::engine::is_enabled(st.enabled.as_ref(), &volume_of(root)))
            .cloned()
            .collect()
    };
    for root in roots {
        let tx = core.watch_tx.clone();
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(event) = res {
                for path in event.paths {
                    let _ = tx.send(path);
                }
            }
        });
        let Ok(mut watcher) = watcher else {
            continue;
        };
        if watcher
            .watch(Path::new(&root), RecursiveMode::Recursive)
            .is_ok()
        {
            lock(&core.watchers).push(watcher);
        }
    }
}

pub(crate) fn start_watch_loop(core: &Arc<Core>, rx: Receiver<PathBuf>) {
    let core_ref = Arc::clone(core);
    let handle = thread::Builder::new()
        .name("fileindex-watch".to_string())
        .spawn(move || watch_loop(&core_ref, rx))
        .ok();
    if let Some(handle) = handle {
        lock(&core.aux_threads).push(handle);
    }
}

fn watch_loop(core: &Arc<Core>, rx: Receiver<PathBuf>) {
    let conn = match open_writer(&core.db_path) {
        Ok(conn) => conn,
        Err(msg) => {
            core.log_error(&format!("watch db open failed: {msg}"));
            return;
        }
    };
    let mut pending: HashMap<PathBuf, Instant> = HashMap::new();
    loop {
        if core.watch_stop.load(Ordering::SeqCst) || core.shutdown.load(Ordering::SeqCst) {
            break;
        }
        let next_deadline = pending.values().min().copied();
        let wait = next_deadline
            .map(|deadline| deadline.saturating_duration_since(Instant::now()))
            .unwrap_or(Duration::from_millis(100))
            .min(Duration::from_millis(100));
        match rx.recv_timeout(wait) {
            Ok(path) => {
                pending.insert(path, Instant::now() + DEBOUNCE);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        let now = Instant::now();
        let due: Vec<PathBuf> = pending
            .iter()
            .filter(|(_, deadline)| **deadline <= now)
            .map(|(path, _)| path.clone())
            .collect();
        if !due.is_empty() {
            core.log_verbose(&format!("watch sync {} paths", due.len()));
        }
        for path in due {
            pending.remove(&path);
            let abs = path.to_string_lossy().into_owned();
            sync_path(core, &conn, &abs);
            refresh_parent(core, &conn, &abs);
        }
    }
}

fn sync_path(core: &Arc<Core>, conn: &Connection, abs: &str) {
    let name = basename_of(abs);
    if should_skip_dir_name(&name) {
        return;
    }
    let (state, gen) = {
        let st = lock(&core.st);
        (st.state, st.gen)
    };
    if state == IndexState::Scanning || state == IndexState::Paused {
        return;
    }
    let path = PathBuf::from(abs);
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            let is_dir = meta.is_dir();
            let size = if is_dir { 0 } else { meta.len() as i64 };
            let mtime = mtime_ms(&meta);
            let _ = conn.execute(
                UPSERT_SQL,
                params![
                    abs,
                    name.to_lowercase(),
                    size,
                    mtime,
                    if is_dir { 1 } else { 0 },
                    volume_of(abs),
                    gen
                ],
            );
        }
        Err(_) => {
            let _ = conn.execute("DELETE FROM files WHERE path = ?", params![abs]);
        }
    }
    core.publish_status();
}

fn refresh_parent(core: &Arc<Core>, conn: &Connection, abs: &str) {
    let parent = dir_of(abs);
    if parent.is_empty() || parent == abs {
        return;
    }
    let known: bool = conn
        .query_row(
            "SELECT 1 FROM files WHERE path = ? LIMIT 1",
            params![parent],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if known {
        sync_path(core, conn, &parent);
    }
}
