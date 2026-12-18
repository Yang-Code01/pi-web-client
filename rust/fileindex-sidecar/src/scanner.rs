use crate::engine::{lock, meta_get, meta_set, now_ms, refresh_counts, should_skip_dir_name, Core};
use crate::protocol::{basename_of, volume_of, IndexState};
use rusqlite::{params, Connection, TransactionBehavior};
use std::collections::VecDeque;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, UNIX_EPOCH};

const BATCH: usize = 500;
const BACKFILL_BATCH: usize = 200;
const PROGRESS_EVERY: u64 = 5000;
const UPSERT_SQL: &str =
    "INSERT INTO files(path,nlow,size,mtime,is_dir,vol,gen) VALUES(?,?,?,?,?,?,?) \
ON CONFLICT(path) DO UPDATE SET nlow=excluded.nlow, size=excluded.size, mtime=excluded.mtime, \
is_dir=excluded.is_dir, vol=excluded.vol, gen=excluded.gen";

struct Row {
    path: String,
    nlow: String,
    size: i64,
    mtime: i64,
    is_dir: i64,
    vol: String,
}

fn open_writer(db_path: &PathBuf) -> Result<Connection, String> {
    let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_millis(5_000))
        .map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA cache_size=-64000;")
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

pub(crate) fn mtime_ms(meta: &fs::Metadata) -> i64 {
    let Ok(time) = meta.modified() else {
        return 0;
    };
    match time.duration_since(UNIX_EPOCH) {
        Ok(d) => {
            let millis = (d.subsec_nanos() as i64 + 500_000) / 1_000_000;
            (d.as_secs() as i64) * 1000 + millis
        }
        Err(err) => {
            let d = err.duration();
            let millis = (d.subsec_nanos() as i64 + 500_000) / 1_000_000;
            -((d.as_secs() as i64) * 1000 + millis)
        }
    }
}

fn flush_batch(conn: &mut Connection, batch: &mut Vec<Row>, scan_gen: i64) -> Result<(), String> {
    if batch.is_empty() {
        return Ok(());
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    {
        let mut stmt = tx.prepare(UPSERT_SQL).map_err(|e| e.to_string())?;
        for row in batch.drain(..) {
            stmt.execute(params![
                row.path, row.nlow, row.size, row.mtime, row.is_dir, row.vol, scan_gen
            ])
            .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn wait_if_paused(core: &Arc<Core>) -> bool {
    loop {
        if core.cancelled.load(Ordering::SeqCst) || core.shutdown.load(Ordering::SeqCst) {
            return false;
        }
        if !core.paused.load(Ordering::SeqCst) {
            return true;
        }
        let guard = lock(&core.pause_lock);
        drop(core.pause_cv.wait_timeout(guard, Duration::from_millis(50)));
    }
}

struct QueueState {
    dirs: VecDeque<String>,
    pending: usize,
}

fn pop_dir(
    core: &Arc<Core>,
    queue: &Mutex<QueueState>,
    cv: &Condvar,
    failed: &AtomicBool,
) -> Option<String> {
    let mut guard = lock(queue);
    loop {
        if core.cancelled.load(Ordering::SeqCst)
            || core.shutdown.load(Ordering::SeqCst)
            || failed.load(Ordering::SeqCst)
        {
            cv.notify_all();
            return None;
        }
        if let Some(dir) = guard.dirs.pop_front() {
            guard.pending += 1;
            return Some(dir);
        }
        if guard.pending == 0 {
            cv.notify_all();
            return None;
        }
        let (next, _) = cv
            .wait_timeout(guard, Duration::from_millis(50))
            .unwrap_or_else(|e| e.into_inner());
        guard = next;
    }
}

fn finish_dir(queue: &Mutex<QueueState>, cv: &Condvar) {
    let mut guard = lock(queue);
    guard.pending = guard.pending.saturating_sub(1);
    cv.notify_all();
}

fn publish_progress(core: &Arc<Core>, scanned: u64) {
    {
        let mut st = lock(&core.st);
        st.indexed = scanned;
    }
    core.publish_status();
}

struct WorkerCtx<'a> {
    core: &'a Arc<Core>,
    scan_gen: i64,
    conn: &'a mut Connection,
    batch: Vec<Row>,
    subdirs: Vec<String>,
    since_publish: u64,
    dir_stat_failed: bool,
}

impl WorkerCtx<'_> {
    fn process_entry(
        &mut self,
        dir: &str,
        abs_path: &PathBuf,
        name: &str,
        entry_is_dir: bool,
    ) -> Result<(), String> {
        let abs = abs_path.to_string_lossy().into_owned();
        let mut is_dir = entry_is_dir;
        let mut size = 0i64;
        let mut mtime = 0i64;
        match fs::symlink_metadata(abs_path) {
            Ok(meta) => {
                is_dir = meta.is_dir();
                size = if is_dir { 0 } else { meta.len() as i64 };
                mtime = mtime_ms(&meta);
            }
            Err(_) => {
                if !is_dir {
                    return Ok(());
                }
                self.dir_stat_failed = true;
            }
        }
        if is_dir {
            self.subdirs.push(abs.clone());
        }
        self.batch.push(Row {
            path: abs,
            nlow: name.to_lowercase(),
            size,
            mtime,
            is_dir: if is_dir { 1 } else { 0 },
            vol: volume_of(dir),
        });
        let total_scanned = self.core.scanned.fetch_add(1, Ordering::Relaxed) + 1;
        if self.batch.len() >= BATCH {
            flush_batch(self.conn, &mut self.batch, self.scan_gen)?;
            self.since_publish += BATCH as u64;
            if self.since_publish >= PROGRESS_EVERY {
                self.since_publish = 0;
                publish_progress(self.core, total_scanned);
            }
        }
        Ok(())
    }

    fn finish(&mut self, failed: &AtomicBool) {
        if flush_batch(self.conn, &mut self.batch, self.scan_gen).is_err() {
            failed.store(true, Ordering::SeqCst);
        }
    }
}

fn worker_loop(
    core: &Arc<Core>,
    scan_gen: i64,
    queue: &Mutex<QueueState>,
    cv: &Condvar,
    failed: &AtomicBool,
    fail_msg: &Mutex<Option<String>>,
    dir_stat_failed: &AtomicBool,
) {
    let mut conn = match open_writer(&core.db_path) {
        Ok(conn) => conn,
        Err(msg) => {
            failed.store(true, Ordering::SeqCst);
            {
                let mut slot = lock(fail_msg);
                if slot.is_none() {
                    *slot = Some(msg);
                }
            }
            cv.notify_all();
            return;
        }
    };

    let mut ctx = WorkerCtx {
        core,
        scan_gen,
        conn: &mut conn,
        batch: Vec::new(),
        subdirs: Vec::new(),
        since_publish: 0,
        dir_stat_failed: false,
    };

    loop {
        if !wait_if_paused(core) || failed.load(Ordering::SeqCst) {
            break;
        }
        let Some(dir) = pop_dir(core, queue, cv, failed) else {
            break;
        };
        {
            let mut st = lock(&core.st);
            st.current_path = dir.clone();
        }
        let read_dir = match fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(_) => {
                finish_dir(queue, cv);
                continue;
            }
        };
        let mut stop_dir = false;
        for entry in read_dir {
            if !wait_if_paused(core) || failed.load(Ordering::SeqCst) {
                stop_dir = true;
                break;
            }
            let Ok(entry) = entry else {
                continue;
            };
            let name_os = entry.file_name();
            let name = name_os.to_string_lossy().into_owned();
            let entry_type = entry.file_type().ok();
            let entry_is_dir = entry_type.map(|t| t.is_dir()).unwrap_or(false);
            if entry_is_dir && should_skip_dir_name(&name) {
                continue;
            }
            let abs_path = entry.path();
            if let Err(msg) = ctx.process_entry(&dir, &abs_path, &name, entry_is_dir) {
                failed.store(true, Ordering::SeqCst);
                let mut slot = lock(fail_msg);
                if slot.is_none() {
                    *slot = Some(msg);
                }
                cv.notify_all();
                stop_dir = true;
                break;
            }
        }
        if !ctx.subdirs.is_empty() {
            {
                let mut guard = lock(queue);
                guard.dirs.extend(ctx.subdirs.drain(..));
            }
            cv.notify_all();
        }
        finish_dir(queue, cv);
        if stop_dir && (core.cancelled.load(Ordering::SeqCst) || failed.load(Ordering::SeqCst)) {
            break;
        }
    }
    ctx.finish(failed);
    if ctx.dir_stat_failed {
        dir_stat_failed.store(true, Ordering::SeqCst);
    }
}

enum ScanOutcome {
    Cancelled,
    Done { dir_stat_failed: bool },
}

fn run_scan_inner(core: &Arc<Core>, scan_gen: i64) -> Result<ScanOutcome, String> {
    let queue = Mutex::new(QueueState {
        dirs: core.roots.iter().cloned().collect(),
        pending: 0,
    });
    let cv = Condvar::new();
    let failed = AtomicBool::new(false);
    let fail_msg: Mutex<Option<String>> = Mutex::new(None);
    let dir_stat_failed = AtomicBool::new(false);
    let workers = core.workers.max(1);
    thread::scope(|scope| {
        for _ in 0..workers {
            let core_ref = Arc::clone(core);
            let queue_ref = &queue;
            let cv_ref = &cv;
            let failed_ref = &failed;
            let fail_msg_ref = &fail_msg;
            let dir_failed_ref = &dir_stat_failed;
            scope.spawn(move || {
                worker_loop(
                    &core_ref,
                    scan_gen,
                    queue_ref,
                    cv_ref,
                    failed_ref,
                    fail_msg_ref,
                    dir_failed_ref,
                );
            });
        }
    });
    if let Some(msg) = lock(&fail_msg).clone() {
        return Err(msg);
    }
    if core.shutdown.load(Ordering::SeqCst) {
        return Ok(ScanOutcome::Cancelled);
    }
    if core.cancelled.load(Ordering::SeqCst) {
        return Ok(ScanOutcome::Cancelled);
    }
    Ok(ScanOutcome::Done {
        dir_stat_failed: dir_stat_failed.load(Ordering::SeqCst),
    })
}

fn finalize_scan(core: &Arc<Core>, scan_gen: i64, dir_stat_failed: bool) -> Result<(), String> {
    let conn = open_writer(&core.db_path)?;
    conn.execute("DELETE FROM files WHERE gen < ?", [scan_gen])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM meta WHERE k = 'scanStartedAt'", [])
        .map_err(|e| e.to_string())?;
    let now = now_ms();
    meta_set(&conn, "lastScanAt", &now.to_string()).map_err(|e| e.to_string())?;
    if !dir_stat_failed {
        meta_set(&conn, "dir_mtime_v1", &now.to_string()).map_err(|e| e.to_string())?;
    }
    let (vol_counts, indexed) = refresh_counts(&conn);
    let mut st = lock(&core.st);
    st.last_scan_at = now;
    st.vol_counts = vol_counts;
    st.indexed = indexed;
    st.state = IndexState::Ready;
    st.message.clear();
    st.current_path.clear();
    drop(st);
    if core.verbose {
        core.log_verbose(&format!("scanned {indexed} entries"));
    }
    core.publish_status();
    maybe_spawn_backfill(core);
    Ok(())
}

pub(crate) fn run_scan(core: &Arc<Core>, scan_gen: i64) {
    let result = run_scan_inner(core, scan_gen);
    match result {
        Ok(ScanOutcome::Done { dir_stat_failed }) => {
            match finalize_scan(core, scan_gen, dir_stat_failed) {
                Ok(()) => {}
                Err(msg) => set_error(core, &msg),
            }
        }
        Ok(ScanOutcome::Cancelled) => {
            if !core.shutdown.load(Ordering::SeqCst) {
                let mut st = lock(&core.st);
                st.state = IndexState::Off;
                st.message = "扫描已取消".to_string();
                st.current_path.clear();
                drop(st);
                core.publish_status();
            }
        }
        Err(msg) => set_error(core, &msg),
    }
    core.scan_active.store(false, Ordering::SeqCst);
}

fn set_error(core: &Arc<Core>, msg: &str) {
    let mut st = lock(&core.st);
    st.state = IndexState::Error;
    st.message = format!("扫描失败：{msg}");
    st.current_path.clear();
    drop(st);
    core.publish_status();
}

pub(crate) fn start_scan(core: &Arc<Core>) {
    let st = lock(&core.st);
    if core.scan_active.load(Ordering::SeqCst) || st.state == IndexState::Error {
        return;
    }
    drop(st);
    if let Some(handle) = lock(&core.scan_thread).take() {
        let _ = handle.join();
    }
    let mut st = lock(&core.st);
    let db_guard = lock(&core.db);
    let Some(conn) = db_guard.as_ref() else {
        return;
    };
    let scan_gen = st.gen + 1;
    if let Err(err) = meta_set(conn, "scanStartedAt", &now_ms().to_string()) {
        st.state = IndexState::Error;
        st.message = format!("扫描失败：{err}");
        drop(st);
        core.publish_status();
        return;
    }
    st.gen = scan_gen;
    st.scan_gen = scan_gen;
    st.state = IndexState::Scanning;
    st.message.clear();
    st.current_path.clear();
    drop(db_guard);
    drop(st);
    core.scanned.store(0, Ordering::SeqCst);
    core.cancelled.store(false, Ordering::SeqCst);
    core.paused.store(false, Ordering::SeqCst);
    core.scan_active.store(true, Ordering::SeqCst);
    core.publish_status();
    let core_ref = Arc::clone(core);
    let handle = thread::Builder::new()
        .name("fileindex-scan".to_string())
        .spawn(move || run_scan(&core_ref, scan_gen))
        .ok();
    *lock(&core.scan_thread) = handle;
}

pub(crate) fn pause_scan(core: &Arc<Core>) {
    let mut st = lock(&core.st);
    if st.state != IndexState::Scanning || !core.scan_active.load(Ordering::SeqCst) {
        return;
    }
    core.paused.store(true, Ordering::SeqCst);
    st.state = IndexState::Paused;
    drop(st);
    core.publish_status();
}

pub(crate) fn resume_scan(core: &Arc<Core>) {
    let mut st = lock(&core.st);
    if !core.paused.load(Ordering::SeqCst) {
        return;
    }
    core.paused.store(false, Ordering::SeqCst);
    if core.scan_active.load(Ordering::SeqCst) {
        st.state = IndexState::Scanning;
    }
    drop(st);
    core.publish_status();
    let _guard = lock(&core.pause_lock);
    core.pause_cv.notify_all();
}

pub(crate) fn cancel_scan(core: &Arc<Core>) {
    if !core.scan_active.load(Ordering::SeqCst) {
        return;
    }
    core.cancelled.store(true, Ordering::SeqCst);
    core.paused.store(false, Ordering::SeqCst);
    {
        let _guard = lock(&core.pause_lock);
        core.pause_cv.notify_all();
    }
    let handle = lock(&core.scan_thread).take();
    if let Some(handle) = handle {
        let _ = handle.join();
    }
    let mut st = lock(&core.st);
    st.state = IndexState::Off;
    st.message = "扫描已取消".to_string();
    st.current_path.clear();
    drop(st);
    core.cancelled.store(false, Ordering::SeqCst);
    core.publish_status();
}

pub(crate) fn set_volumes(core: &Arc<Core>, ids: Vec<String>) {
    let known: std::collections::HashSet<String> =
        core.roots.iter().map(|r| volume_of(r)).collect();
    let enabled: std::collections::HashSet<String> =
        ids.into_iter().filter(|id| known.contains(id)).collect();
    let serialized = serde_json::to_string(&enabled.iter().cloned().collect::<Vec<_>>())
        .unwrap_or_else(|_| "[]".into());
    {
        let db_guard = lock(&core.db);
        if let Some(conn) = db_guard.as_ref() {
            let _ = conn.execute(
                "INSERT INTO meta(k, v) VALUES('volumes', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
                params![serialized],
            );
        }
    }
    lock(&core.st).enabled = Some(enabled);
    crate::watch::rebuild_watchers(core);
    core.publish_status();
}

pub(crate) fn maybe_spawn_backfill(core: &Arc<Core>) {
    if core.shutdown.load(Ordering::SeqCst) {
        return;
    }
    {
        let st = lock(&core.st);
        if st.state != IndexState::Ready {
            return;
        }
    }
    if core.dir_backfill_active.swap(true, Ordering::SeqCst) {
        return;
    }
    let total: i64 = {
        let db_guard = lock(&core.db);
        let Some(conn) = db_guard.as_ref() else {
            core.dir_backfill_active.store(false, Ordering::SeqCst);
            return;
        };
        let computed: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM files WHERE is_dir = 1 AND mtime = 0",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if computed <= 0 {
            if meta_get(conn, "dir_mtime_v1").is_none() {
                let _ = meta_set(conn, "dir_mtime_v1", &now_ms().to_string());
            }
            core.dir_backfill_active.store(false, Ordering::SeqCst);
            return;
        }
        computed
    };
    let total = total.max(0) as u64;
    {
        let mut st = lock(&core.st);
        st.dir_backfill = Some(crate::protocol::DirBackfill { done: 0, total });
    }
    core.publish_status();
    let core_ref = Arc::clone(core);
    let handle = thread::Builder::new()
        .name("fileindex-backfill".to_string())
        .spawn(move || run_backfill(&core_ref, total))
        .ok();
    if let Some(handle) = handle {
        lock(&core.aux_threads).push(handle);
    } else {
        core.dir_backfill_active.store(false, Ordering::SeqCst);
    }
}

fn run_backfill(core: &Arc<Core>, total: u64) {
    let aborted = matches!(backfill_inner(core, total), Ok(BackfillOutcome::Aborted));
    let mut st = lock(&core.st);
    st.dir_backfill = None;
    drop(st);
    core.dir_backfill_active.store(false, Ordering::SeqCst);
    core.publish_status();
    if aborted {
        maybe_spawn_backfill(core);
    }
}

enum BackfillOutcome {
    Completed,
    Aborted,
}

fn backfill_inner(core: &Arc<Core>, total: u64) -> Result<BackfillOutcome, String> {
    let mut conn = open_writer(&core.db_path)?;
    let gen = lock(&core.st).gen;
    let mut floor = String::new();
    let mut done = 0u64;
    let mut retry = false;
    loop {
        if core.shutdown.load(Ordering::SeqCst) || core.cancelled.load(Ordering::SeqCst) {
            return Ok(BackfillOutcome::Aborted);
        }
        {
            let st = lock(&core.st);
            if st.state != IndexState::Ready || st.gen != gen {
                return Ok(BackfillOutcome::Aborted);
            }
        }
        let rows: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT path FROM files WHERE is_dir = 1 AND mtime = 0 AND path > ? ORDER BY path LIMIT ?")
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![floor, BACKFILL_BATCH as i64], |r| {
                    r.get::<_, String>(0)
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in iter {
                out.push(row.map_err(|e| e.to_string())?);
            }
            out
        };
        if rows.is_empty() {
            break;
        }
        floor = rows.last().cloned().unwrap_or(floor);
        let stats: Vec<Result<fs::Metadata, std::io::Error>> =
            rows.iter().map(fs::symlink_metadata).collect();
        {
            let st = lock(&core.st);
            if st.state != IndexState::Ready || st.gen != gen {
                return Ok(BackfillOutcome::Aborted);
            }
        }
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        {
            let mut upsert = tx.prepare(UPSERT_SQL).map_err(|e| e.to_string())?;
            let mut remove = tx
                .prepare("DELETE FROM files WHERE path = ?")
                .map_err(|e| e.to_string())?;
            for (abs, got) in rows.iter().zip(stats.iter()) {
                match got {
                    Ok(meta) => {
                        let is_dir = meta.is_dir();
                        let size = if is_dir { 0 } else { meta.len() as i64 };
                        let mtime = mtime_ms(meta);
                        upsert
                            .execute(params![
                                abs,
                                basename_of(abs).to_lowercase(),
                                size,
                                mtime,
                                if is_dir { 1 } else { 0 },
                                volume_of(abs),
                                gen
                            ])
                            .map_err(|e| e.to_string())?;
                        done += 1;
                    }
                    Err(err) => {
                        let kind = err.kind();
                        if kind == std::io::ErrorKind::NotFound
                            || kind == std::io::ErrorKind::NotADirectory
                        {
                            remove.execute(params![abs]).map_err(|e| e.to_string())?;
                        } else {
                            retry = true;
                        }
                    }
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        {
            let mut st = lock(&core.st);
            if let Some(progress) = st.dir_backfill.as_mut() {
                progress.done = done;
                progress.total = progress.total.max(total);
            }
        }
        core.publish_status();
    }
    {
        let st = lock(&core.st);
        if retry {
            return Ok(BackfillOutcome::Completed);
        }
        if st.state != IndexState::Ready || st.gen != gen || core.shutdown.load(Ordering::SeqCst) {
            return Ok(BackfillOutcome::Aborted);
        }
    }
    meta_set(&conn, "dir_mtime_v1", &now_ms().to_string()).map_err(|e| e.to_string())?;
    Ok(BackfillOutcome::Completed)
}
