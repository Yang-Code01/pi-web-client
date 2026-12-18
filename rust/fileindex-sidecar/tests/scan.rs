mod common;

use common::{Sidecar, TempDir};
use fileindex_sidecar::protocol::{volume_of, FileRow, IndexStatus, QueryResult};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

fn db_path(temp: &TempDir) -> PathBuf {
    temp.join(".idx").join("files-v2.db")
}

fn make_tree(root: &Path, dirs: usize, files_per_dir: usize) {
    fs::create_dir_all(root).unwrap();
    for d in 0..dirs {
        let dir = root.join(format!("dir-{d:04}"));
        fs::create_dir_all(&dir).unwrap();
        for f in 0..files_per_dir {
            fs::write(dir.join(format!("file-{f:03}.txt")), b"x").unwrap();
        }
    }
}

fn query_rows(sidecar: &mut Sidecar, id: u64, body: Value) -> QueryResult {
    let resp = sidecar.request(id, "query", body);
    assert_eq!(resp["ok"], true, "query failed: {resp}");
    serde_json::from_value(resp["result"].clone()).unwrap()
}

fn status_of(sidecar: &mut Sidecar, id: u64) -> IndexStatus {
    let resp = sidecar.request(id, "status", Value::Null);
    assert_eq!(resp["ok"], true, "status failed: {resp}");
    serde_json::from_value(resp["status"].clone()).unwrap()
}

fn poll_query<F: Fn(&QueryResult) -> bool>(
    sidecar: &mut Sidecar,
    body: Value,
    timeout_ms: u64,
    predicate: F,
) -> QueryResult {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut id = 5000;
    loop {
        let result = query_rows(sidecar, id, body.clone());
        id += 1;
        if predicate(&result) {
            return result;
        }
        if Instant::now() >= deadline {
            panic!("timed out polling query; last result={result:?}");
        }
        thread::sleep(Duration::from_millis(150));
    }
}

#[test]
fn scan_populates_index_query_and_persists_across_reopen() {
    let temp = TempDir::new("fip-scan");
    let root = temp.join("root");
    fs::create_dir_all(root.join("sub")).unwrap();
    fs::create_dir_all(root.join("node_modules").join("pkg")).unwrap();
    fs::write(root.join("alpha.txt"), b"needle").unwrap();
    fs::write(root.join("sub").join("Beta-Report.md"), b"betadata").unwrap();
    fs::write(root.join("报告.txt"), b"unicode").unwrap();
    fs::write(
        root.join("node_modules").join("pkg").join("hidden.js"),
        b"skip",
    )
    .unwrap();
    let roots = vec![root.to_string_lossy().into_owned()];
    let db = db_path(&temp);
    let mut sidecar = Sidecar::spawn(&db, &roots, &["--workers", "2"], &[]);
    let ready = sidecar.expect_ready();
    assert_eq!(ready["status"]["state"], "off");

    let started = sidecar.request(1, "start", Value::Null);
    assert_eq!(started["ok"], true);
    let ready_status = sidecar.wait_status_state("ready", 15_000);
    let status: IndexStatus = serde_json::from_value(ready_status["status"].clone()).unwrap();
    assert_eq!(status.indexed, 4, "status={status:?}");

    let all = query_rows(
        &mut sidecar,
        2,
        json!({ "q": "", "sort": "name", "dir": "asc", "limit": 100 }),
    );
    let names: Vec<String> = all.rows.iter().map(|r| r.name.clone()).collect();
    assert_eq!(names.len(), 4, "rows={:?}", all.rows);
    assert!(names.iter().any(|n| n == "alpha.txt"));
    assert!(names.iter().any(|n| n == "Beta-Report.md"));
    assert!(names.iter().any(|n| n == "报告.txt"));
    assert!(names.iter().any(|n| n == "sub"));
    assert!(!names.iter().any(|n| n == "node_modules"));
    assert!(!names.iter().any(|n| n == "hidden.js"));

    let alpha = all.rows.iter().find(|r| r.name == "alpha.txt").unwrap();
    assert_eq!(alpha.size, 6);
    assert!(!alpha.is_dir);
    assert!(alpha.mtime > 0);
    assert_eq!(alpha.dir, root.to_string_lossy());
    assert_eq!(alpha.vol, volume_of(&roots[0]));
    let sub = all.rows.iter().find(|r| r.name == "sub").unwrap();
    assert_eq!(sub.size, 0);
    assert!(sub.is_dir);
    assert!(sub.mtime > 0);

    let beta = query_rows(&mut sidecar, 3, json!({ "q": "beta" }));
    assert_eq!(beta.rows.len(), 1);
    assert_eq!(beta.rows[0].name, "Beta-Report.md");
    let pref = query_rows(&mut sidecar, 4, json!({ "q": "alp" }));
    assert_eq!(pref.rows.len(), 1);
    assert_eq!(pref.rows[0].name, "alpha.txt");

    sidecar.close();
    let exit = sidecar.wait_exit(5_000);
    assert_eq!(exit.code(), Some(0), "stderr:\n{}", sidecar.stderr_text());

    let mut sidecar = Sidecar::spawn(&db, &roots, &["--workers", "2"], &[]);
    let ready = sidecar.expect_ready();
    let persisted: IndexStatus = serde_json::from_value(ready["status"].clone()).unwrap();
    assert_eq!(
        persisted.state,
        fileindex_sidecar::protocol::IndexState::Ready
    );
    assert_eq!(persisted.indexed, 4);
    let rows = query_rows(&mut sidecar, 1, json!({ "q": "", "limit": 100 }));
    assert_eq!(rows.rows.len(), 4);
    sidecar.close();
    sidecar.wait_exit(5_000);
}

#[test]
fn volumes_command_persists_enabled_set_and_filters_queries() {
    let temp = TempDir::new("fip-vol");
    let root = temp.join("root");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("one.txt"), b"1").unwrap();
    let roots = vec![root.to_string_lossy().into_owned()];
    let db = db_path(&temp);
    let mut sidecar = Sidecar::spawn(&db, &roots, &[], &[]);
    sidecar.expect_ready();
    sidecar.request(1, "start", Value::Null);
    sidecar.wait_status_state("ready", 10_000);
    let vol = volume_of(&roots[0]);

    let disabled = sidecar.request(2, "volumes", json!({ "volumes": [] }));
    assert_eq!(disabled["ok"], true);
    assert_eq!(disabled["status"]["volumes"][0]["enabled"], false);
    let rows = query_rows(&mut sidecar, 3, json!({ "q": "", "limit": 50 }));
    assert!(rows.rows.is_empty(), "disabled volume should yield no rows");
    let explicit = query_rows(
        &mut sidecar,
        4,
        json!({ "q": "", "volumes": [vol], "limit": 50 }),
    );
    assert_eq!(explicit.rows.len(), 1);

    let unknown = sidecar.request(5, "volumes", json!({ "volumes": ["Z:"] }));
    assert_eq!(unknown["ok"], true);
    assert_eq!(unknown["status"]["volumes"][0]["enabled"], false);
    let rows = query_rows(&mut sidecar, 6, json!({ "q": "", "limit": 50 }));
    assert!(rows.rows.is_empty());

    let restored = sidecar.request(7, "volumes", json!({ "volumes": [vol] }));
    assert_eq!(restored["ok"], true);
    assert_eq!(restored["status"]["volumes"][0]["enabled"], true);
    let rows = query_rows(&mut sidecar, 8, json!({ "q": "" }));
    assert_eq!(rows.rows.len(), 1);

    sidecar.close();
    sidecar.wait_exit(5_000);

    let mut sidecar = Sidecar::spawn(&db, &roots, &[], &[]);
    let ready = sidecar.expect_ready();
    let status: IndexStatus = serde_json::from_value(ready["status"].clone()).unwrap();
    assert_eq!(status.indexed, 1);
    assert!(status.volumes[0].enabled);
    sidecar.close();
    sidecar.wait_exit(5_000);
}

#[test]
fn watch_refreshes_added_modified_and_removed_paths() {
    let temp = TempDir::new("fip-watch");
    let root = temp.join("root");
    fs::create_dir_all(root.join("inner")).unwrap();
    let roots = vec![root.to_string_lossy().into_owned()];
    let db = db_path(&temp);
    let mut sidecar = Sidecar::spawn(&db, &roots, &[], &[]);
    sidecar.expect_ready();
    sidecar.request(1, "start", Value::Null);
    sidecar.wait_status_state("ready", 10_000);

    let watched = root.join("watched.txt");
    fs::write(&watched, b"v1").unwrap();
    let found = poll_query(&mut sidecar, json!({ "q": "watched" }), 10_000, |r| {
        r.rows.iter().any(|row| row.name == "watched.txt")
    });
    let row = found.rows.iter().find(|r| r.name == "watched.txt").unwrap();
    assert_eq!(row.size, 2);

    fs::write(&watched, b"version-two").unwrap();
    poll_query(&mut sidecar, json!({ "q": "watched" }), 10_000, |r| {
        r.rows
            .iter()
            .any(|row| row.name == "watched.txt" && row.size == 11)
    });

    let nested = root.join("inner").join("nested.txt");
    fs::write(&nested, b"nested").unwrap();
    poll_query(&mut sidecar, json!({ "q": "nested" }), 10_000, |r| {
        r.rows.iter().any(|row| row.name == "nested.txt")
    });

    fs::remove_file(&watched).unwrap();
    poll_query(&mut sidecar, json!({ "q": "watched" }), 10_000, |r| {
        !r.rows.iter().any(|row| row.name == "watched.txt")
    });
    fs::remove_file(&nested).unwrap();
    poll_query(&mut sidecar, json!({ "q": "nested" }), 10_000, |r| {
        !r.rows.iter().any(|row| row.name == "nested.txt")
    });

    sidecar.close();
    sidecar.wait_exit(5_000);
}

#[test]
fn pause_resume_cancel_keeps_rows_and_sets_expected_states() {
    let temp = TempDir::new("fip-pause");
    let root = temp.join("root");
    make_tree(&root, 320, 14);
    let roots = vec![root.to_string_lossy().into_owned()];
    let db = db_path(&temp);
    let mut sidecar = Sidecar::spawn(&db, &roots, &["--workers", "2"], &[]);
    sidecar.expect_ready();

    sidecar.request(1, "start", Value::Null);
    let paused = sidecar.request(2, "pause", Value::Null);
    assert_eq!(paused["ok"], true, "pause failed: {paused}");
    let paused_status: IndexStatus = serde_json::from_value(paused["status"].clone()).unwrap();
    assert_eq!(
        paused_status.state,
        fileindex_sidecar::protocol::IndexState::Paused,
        "scan finished before pause; test fixture too small"
    );
    thread::sleep(Duration::from_millis(150));
    let still = status_of(&mut sidecar, 3);
    assert_eq!(still.state, fileindex_sidecar::protocol::IndexState::Paused);

    let resumed = sidecar.request(4, "resume", Value::Null);
    assert_eq!(resumed["ok"], true);
    let ready = sidecar.wait_status_state("ready", 30_000);
    let status: IndexStatus = serde_json::from_value(ready["status"].clone()).unwrap();
    assert_eq!(status.indexed, 320 * 15);
    let rows = query_rows(&mut sidecar, 5, json!({ "q": "file-000", "limit": 5 }));
    assert!(!rows.rows.is_empty());
    assert!(rows.rows.iter().all(|r| r.name == "file-000.txt"));

    // Cancel a second scan while paused after observing some progress.
    let started = sidecar.request(6, "start", Value::Null);
    assert_eq!(started["ok"], true);
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut saw_progress = false;
    let mut next_id = 7;
    while Instant::now() < deadline {
        let st = status_of(&mut sidecar, next_id);
        next_id += 1;
        if st.scanned > 0 {
            saw_progress = true;
            break;
        }
        if st.state != fileindex_sidecar::protocol::IndexState::Scanning {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert!(saw_progress, "did not observe scan progress before pause");
    let paused = sidecar.request(next_id, "pause", Value::Null);
    next_id += 1;
    assert_eq!(paused["ok"], true);
    let paused_status: IndexStatus = serde_json::from_value(paused["status"].clone()).unwrap();
    assert_eq!(
        paused_status.state,
        fileindex_sidecar::protocol::IndexState::Paused
    );
    let cancelled = sidecar.request(next_id, "cancel", Value::Null);
    assert_eq!(cancelled["ok"], true);
    let cancelled_status: IndexStatus =
        serde_json::from_value(cancelled["status"].clone()).unwrap();
    assert_eq!(
        cancelled_status.state,
        fileindex_sidecar::protocol::IndexState::Off
    );
    assert_eq!(cancelled_status.message, "扫描已取消");
    let preserved = query_rows(&mut sidecar, next_id + 1, json!({ "q": "file-000" }));
    assert!(
        !preserved.rows.is_empty(),
        "cancel should keep already flushed rows"
    );

    sidecar.close();
    sidecar.wait_exit(5_000);
}

#[test]
fn interrupted_scan_marks_index_off_and_clears_after_rescan() {
    let temp = TempDir::new("fip-interrupted");
    let root = temp.join("root");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("partial.txt"), b"partial").unwrap();
    let roots = vec![root.to_string_lossy().into_owned()];
    let db = db_path(&temp);
    fs::create_dir_all(db.parent().unwrap()).unwrap();
    {
        let conn = rusqlite::Connection::open(&db).unwrap();
        fileindex_sidecar::query::init_schema(&conn).unwrap();
        let vol = volume_of(&roots[0]);
        let path = root.join("partial.txt").to_string_lossy().into_owned();
        conn.execute(
            "INSERT INTO files(path,nlow,size,mtime,is_dir,vol,gen) VALUES(?,?,?,?,?,?,?)",
            rusqlite::params![path, "partial.txt", 7, 1, 0, vol, 1],
        )
        .unwrap();
        conn.execute("INSERT INTO meta(k,v) VALUES('scanStartedAt','1')", [])
            .unwrap();
    }
    let mut sidecar = Sidecar::spawn(&db, &roots, &[], &[]);
    let ready = sidecar.expect_ready();
    let status: IndexStatus = serde_json::from_value(ready["status"].clone()).unwrap();
    assert_eq!(status.state, fileindex_sidecar::protocol::IndexState::Off);
    assert_eq!(status.message, "上次扫描没扫完，重新扫一遍");
    assert_eq!(status.indexed, 1);

    let rows = query_rows(&mut sidecar, 1, json!({ "q": "partial" }));
    assert_eq!(rows.rows.len(), 1);
    sidecar.request(2, "start", Value::Null);
    let ready = sidecar.wait_status_state("ready", 10_000);
    let status: IndexStatus = serde_json::from_value(ready["status"].clone()).unwrap();
    assert_eq!(status.indexed, 1);
    assert_eq!(status.message, "");
    let conn = rusqlite::Connection::open(&db).unwrap();
    let marker: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM meta WHERE k = 'scanStartedAt'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        marker, 0,
        "scanStartedAt must be cleared after a completed scan"
    );
    sidecar.close();
    sidecar.wait_exit(5_000);
}

#[test]
fn backfill_repairs_directory_mtimes_without_scan() {
    let temp = TempDir::new("fip-backfill");
    let root = temp.join("root");
    let sub = root.join("sub");
    fs::create_dir_all(&sub).unwrap();
    let roots = vec![root.to_string_lossy().into_owned()];
    let db = db_path(&temp);
    fs::create_dir_all(db.parent().unwrap()).unwrap();
    let sub_abs = sub.to_string_lossy().into_owned();
    {
        let conn = rusqlite::Connection::open(&db).unwrap();
        fileindex_sidecar::query::init_schema(&conn).unwrap();
        let vol = volume_of(&roots[0]);
        conn.execute(
            "INSERT INTO files(path,nlow,size,mtime,is_dir,vol,gen) VALUES(?,?,?,?,?,?,?)",
            rusqlite::params![sub_abs, "sub", 0, 0, 1, vol, 1],
        )
        .unwrap();
    }
    let mut sidecar = Sidecar::spawn(&db, &roots, &[], &[]);
    let ready = sidecar.expect_ready();
    assert_eq!(ready["status"]["state"], "ready");
    let result = poll_query(&mut sidecar, json!({ "q": "sub" }), 10_000, |r| {
        r.rows.iter().any(|row| row.name == "sub" && row.mtime > 0)
    });
    let row: &FileRow = result.rows.iter().find(|r| r.name == "sub").unwrap();
    assert!(row.is_dir);
    assert_eq!(row.size, 0);
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut id = 900;
    loop {
        let st = status_of(&mut sidecar, id);
        id += 1;
        if st.dir_backfill.is_none() {
            break;
        }
        assert!(Instant::now() < deadline, "backfill never cleared: {st:?}");
        thread::sleep(Duration::from_millis(50));
    }
    sidecar.close();
    sidecar.wait_exit(5_000);
}
