mod common;

use common::{run_raw, Sidecar, TempDir};
use fileindex_sidecar::protocol::{volume_of, FileRow, IndexStatus, QueryResult};
use serde_json::{json, Value};

fn db_path(temp: &TempDir) -> std::path::PathBuf {
    temp.join(".idx").join("files-v2.db")
}

#[test]
fn ready_status_query_and_close_roundtrip() {
    let temp = TempDir::new("fip-proto");
    let root = temp.join("root");
    std::fs::create_dir_all(&root).unwrap();
    let roots = vec![root.to_string_lossy().into_owned()];
    let mut sidecar = Sidecar::spawn(&db_path(&temp), &roots, &[], &[]);
    let ready = sidecar.expect_ready();
    assert_eq!(ready["protocol"], 1);
    assert_eq!(ready["version"], env!("CARGO_PKG_VERSION"));
    let status: IndexStatus = serde_json::from_value(ready["status"].clone()).unwrap();
    assert_eq!(status.state, fileindex_sidecar::protocol::IndexState::Off);
    assert_eq!(status.indexed, 0);
    assert_eq!(status.scanned, 0);
    assert_eq!(status.current_path, "");
    assert_eq!(status.volumes.len(), 1);
    assert_eq!(status.volumes[0].id, volume_of(&roots[0]));
    assert_eq!(status.volumes[0].count, 0);
    assert!(status.volumes[0].enabled);
    assert_eq!(status.last_scan_at, 0);
    assert_eq!(status.message, "");
    assert_eq!(status.dir_backfill, None);
    assert!(db_path(&temp).is_file(), "db file should exist");

    let status_resp = sidecar.request(1, "status", Value::Null);
    assert_eq!(status_resp["ok"], true);
    let status2: IndexStatus = serde_json::from_value(status_resp["status"].clone()).unwrap();
    assert_eq!(status2.state, status.state);
    assert_eq!(status2.indexed, 0);

    let query = sidecar.request(2, "query", json!({ "q": "nothing", "limit": 10 }));
    assert_eq!(query["ok"], true);
    assert!(
        query.get("status").is_none(),
        "query response should not carry status: {query}"
    );
    let result: QueryResult = serde_json::from_value(query["result"].clone()).unwrap();
    assert!(result.rows.is_empty());
    assert!(!result.truncated);
    assert!(result.ms >= 0.0);

    let close = sidecar.request(3, "close", Value::Null);
    assert_eq!(close["ok"], true);
    assert_eq!(close["status"]["state"], "off");
    let exit = sidecar.wait_exit(5_000);
    assert_eq!(
        exit.code(),
        Some(0),
        "close should exit 0; stderr:\n{}",
        sidecar.stderr_text()
    );
}

#[test]
fn invalid_json_unknown_command_and_bad_options_are_bad_request() {
    let temp = TempDir::new("fip-proto-bad");
    let root = temp.join("root");
    std::fs::create_dir_all(&root).unwrap();
    let roots = vec![root.to_string_lossy().into_owned()];
    let mut sidecar = Sidecar::spawn(&db_path(&temp), &roots, &[], &[]);
    sidecar.expect_ready();

    sidecar.send_raw("{not json");
    let invalid = sidecar.recv_json(5_000).expect("response to invalid json");
    assert_eq!(invalid["ok"], false);
    assert_eq!(invalid["error"]["code"], "bad_request");
    assert!(invalid["error"]["message"].is_string());

    let unknown = sidecar.request(7, "definitely-not-a-command", Value::Null);
    assert_eq!(unknown["ok"], false);
    assert_eq!(unknown["error"]["code"], "bad_request");
    assert_eq!(unknown["id"], 7);

    let missing_cmd = {
        sidecar.send_value(&json!({ "id": 8 }));
        sidecar.wait_response(&json!(8), 5_000)
    };
    assert_eq!(missing_cmd["ok"], false);
    assert_eq!(missing_cmd["error"]["code"], "bad_request");

    let bad_volumes = sidecar.request(9, "query", json!({ "q": "x", "volumes": "C:" }));
    assert_eq!(bad_volumes["ok"], false);
    assert_eq!(bad_volumes["error"]["code"], "bad_request");

    let bad_sort = sidecar.request(10, "query", json!({ "q": "x", "sort": 42 }));
    assert_eq!(bad_sort["ok"], false);
    assert_eq!(bad_sort["error"]["code"], "bad_request");

    let good = sidecar.request(11, "status", Value::Null);
    assert_eq!(good["ok"], true);

    let bad_volumes_cmd = sidecar.request(12, "volumes", json!({ "volumes": "nope" }));
    assert_eq!(bad_volumes_cmd["ok"], false);
    assert_eq!(bad_volumes_cmd["error"]["code"], "bad_request");

    sidecar.close();
    sidecar.wait_exit(5_000);
}

#[test]
fn fatal_event_on_missing_db_argument_and_unusable_db() {
    let out = run_raw(&[]);
    assert!(!out.status.success(), "missing --db should exit non-zero");
    let stdout = String::from_utf8_lossy(&out.stdout);
    let line = stdout.lines().next().expect("fatal json line on stdout");
    let fatal: Value = serde_json::from_str(line).expect("fatal event is json");
    assert_eq!(fatal["event"], "fatal");
    assert!(fatal["error"]["code"].is_string());
    assert!(fatal["error"]["message"].is_string());

    let temp = TempDir::new("fip-proto-fatal");
    let dir_as_db = temp.join("not-a-db");
    std::fs::create_dir_all(&dir_as_db).unwrap();
    let db_arg = dir_as_db.to_string_lossy().into_owned();
    let root = temp.join("root");
    std::fs::create_dir_all(&root).unwrap();
    let root_arg = root.to_string_lossy().into_owned();
    let out = run_raw(&["--db", &db_arg, "--root", &root_arg]);
    assert!(!out.status.success(), "unusable db should exit non-zero");
    let stdout = String::from_utf8_lossy(&out.stdout);
    let line = stdout.lines().next().expect("fatal json line on stdout");
    let fatal: Value = serde_json::from_str(line).expect("fatal event is json");
    assert_eq!(fatal["event"], "fatal");
    assert!(fatal["error"]["code"].is_string());
    assert!(fatal["error"]["message"].is_string());
}

#[test]
fn query_response_rows_have_expected_shape() {
    let temp = TempDir::new("fip-proto-query");
    let root = temp.join("root");
    std::fs::create_dir_all(&root).unwrap();
    let roots = vec![root.to_string_lossy().into_owned()];
    let db = db_path(&temp);
    std::fs::create_dir_all(db.parent().unwrap()).unwrap();
    {
        let conn = rusqlite::Connection::open(&db).unwrap();
        fileindex_sidecar::query::init_schema(&conn).unwrap();
        let path = root.join("sample.txt").to_string_lossy().into_owned();
        let vol = volume_of(&roots[0]);
        conn.execute(
            "INSERT INTO files(path,nlow,size,mtime,is_dir,vol,gen) VALUES(?,?,?,?,?,?,?)",
            rusqlite::params![path, "sample.txt", 12, 3456, 0, vol, 1],
        )
        .unwrap();
    }
    let mut sidecar = Sidecar::spawn(&db, &roots, &[], &[]);
    let ready = sidecar.expect_ready();
    assert_eq!(ready["status"]["state"], "ready");
    assert_eq!(ready["status"]["indexed"], 1);

    let resp = sidecar.request(
        1,
        "query",
        json!({ "q": "sample", "sort": "name", "dir": "asc" }),
    );
    assert_eq!(resp["ok"], true);
    let result: QueryResult = serde_json::from_value(resp["result"].clone()).unwrap();
    assert_eq!(result.rows.len(), 1);
    let row: &FileRow = &result.rows[0];
    assert_eq!(row.name, "sample.txt");
    assert_eq!(row.dir, root.to_string_lossy());
    assert_eq!(row.size, 12);
    assert_eq!(row.mtime, 3456);
    assert!(!row.is_dir);
    assert_eq!(row.vol, volume_of(&roots[0]));

    let resp2 = sidecar.request(
        2,
        "query",
        json!({ "q": "sample", "volumes": [], "limit": 1, "offset": 0 }),
    );
    assert_eq!(resp2["ok"], true);
    let empty: QueryResult = serde_json::from_value(resp2["result"].clone()).unwrap();
    assert!(
        empty.rows.is_empty(),
        "empty explicit volumes yields no rows"
    );

    sidecar.close();
    sidecar.wait_exit(5_000);
}
