#![allow(dead_code)]

use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

pub struct TempDir {
    pub path: PathBuf,
}

impl TempDir {
    pub fn new(prefix: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let seq = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("{prefix}-{}-{nanos}-{seq}", std::process::id()));
        std::fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    pub fn join(&self, rel: &str) -> PathBuf {
        self.path.join(rel)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

pub struct Sidecar {
    child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<String>,
    stderr: Arc<Mutex<String>>,
    pub events: Vec<Value>,
}

impl Sidecar {
    pub fn spawn(db: &Path, roots: &[String], extra: &[&str], envs: &[(&str, &str)]) -> Self {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_fileindex-sidecar"));
        cmd.arg("--db").arg(db);
        for root in roots {
            cmd.arg("--root").arg(root);
        }
        for arg in extra {
            cmd.arg(arg);
        }
        cmd.env_remove("PI_WEB_FILEINDEX_VERBOSE");
        for (key, value) in envs {
            cmd.env(key, value);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().expect("spawn fileindex-sidecar");
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().expect("stdout");
        let stderr_pipe = child.stderr.take().expect("stderr");
        let (tx, rx) = mpsc::channel::<String>();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        if tx.send(line).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });
        let stderr_buf = Arc::new(Mutex::new(String::new()));
        let stderr_clone = Arc::clone(&stderr_buf);
        thread::spawn(move || {
            let reader = BufReader::new(stderr_pipe);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        let mut guard = stderr_clone.lock().unwrap_or_else(|e| e.into_inner());
                        guard.push_str(&line);
                        guard.push('\n');
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            child,
            stdin,
            rx,
            stderr: stderr_buf,
            events: Vec::new(),
        }
    }

    pub fn send_raw(&mut self, line: &str) {
        let stdin = self.stdin.as_mut().expect("stdin open");
        stdin.write_all(line.as_bytes()).expect("write line");
        stdin.write_all(b"\n").expect("write newline");
        stdin.flush().expect("flush stdin");
    }

    pub fn send_value(&mut self, value: &Value) {
        self.send_raw(&value.to_string());
    }

    pub fn recv_json(&mut self, timeout_ms: u64) -> Option<Value> {
        let timeout = Duration::from_millis(timeout_ms);
        match self.rx.recv_timeout(timeout) {
            Ok(line) => match serde_json::from_str::<Value>(&line) {
                Ok(value) => Some(value),
                Err(err) => panic!("invalid json line from sidecar: {err}: {line}"),
            },
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => None,
        }
    }

    pub fn expect_ready(&mut self) -> Value {
        let value = self
            .recv_json(10_000)
            .unwrap_or_else(|| panic!("no ready line; stderr:\n{}", self.stderr_text()));
        assert_eq!(
            value["event"], "ready",
            "first stdout line must be ready: {value}"
        );
        value
    }

    pub fn wait_response(&mut self, id: &Value, timeout_ms: u64) -> Value {
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                panic!(
                    "timed out waiting for response id={id}; events={:?}; stderr:\n{}",
                    self.events,
                    self.stderr_text()
                );
            }
            let value = self
                .recv_json(remaining.as_millis() as u64)
                .unwrap_or_else(|| {
                    panic!(
                        "sidecar closed before response id={id}; events={:?}; stderr:\n{}",
                        self.events,
                        self.stderr_text()
                    )
                });
            if value.get("id") == Some(id) {
                return value;
            }
            self.events.push(value);
        }
    }

    pub fn request(&mut self, id: u64, cmd: &str, extra: Value) -> Value {
        let mut map = serde_json::Map::new();
        map.insert("id".into(), Value::from(id));
        map.insert("cmd".into(), Value::from(cmd));
        if let Value::Object(extra) = extra {
            for (k, v) in extra {
                map.insert(k, v);
            }
        }
        self.send_value(&Value::Object(map));
        self.wait_response(&Value::from(id), 15_000)
    }

    pub fn wait_event<F: Fn(&Value) -> bool>(&mut self, predicate: F, timeout_ms: u64) -> Value {
        if let Some(pos) = self.events.iter().position(&predicate) {
            return self.events.remove(pos);
        }
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                panic!(
                    "timed out waiting for event; buffered events={:?}; stderr:\n{}",
                    self.events,
                    self.stderr_text()
                );
            }
            let value = self
                .recv_json(remaining.as_millis() as u64)
                .unwrap_or_else(|| {
                    panic!(
                        "sidecar closed while waiting for event; buffered={:?}; stderr:\n{}",
                        self.events,
                        self.stderr_text()
                    )
                });
            if predicate(&value) {
                return value;
            }
            self.events.push(value);
        }
    }

    pub fn wait_status_state(&mut self, wanted: &str, timeout_ms: u64) -> Value {
        let found = self.events.iter().position(|v| {
            v.get("event") == Some(&Value::from("status"))
                && v.pointer("/status/state") == Some(&Value::from(wanted))
        });
        if let Some(pos) = found {
            return self.events.remove(pos);
        }
        self.wait_event(
            |v| {
                v.get("event") == Some(&Value::from("status"))
                    && v.pointer("/status/state") == Some(&Value::from(wanted))
            },
            timeout_ms,
        )
    }

    pub fn close(&mut self) -> Value {
        let response = self.request(999, "close", Value::Null);
        assert_eq!(response["ok"], true, "close failed: {response}");
        response
    }

    pub fn wait_exit(&mut self, timeout_ms: u64) -> std::process::ExitStatus {
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            if let Some(status) = self.child.try_wait().expect("try_wait") {
                return status;
            }
            if Instant::now() >= deadline {
                panic!("sidecar did not exit; stderr:\n{}", self.stderr_text());
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    pub fn stderr_text(&self) -> String {
        self.stderr
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn run_raw(args: &[&str]) -> std::process::Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_fileindex-sidecar"));
    cmd.args(args);
    cmd.env_remove("PI_WEB_FILEINDEX_VERBOSE");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.output().expect("run fileindex-sidecar")
}

pub fn wait_until<F: FnMut() -> bool>(mut predicate: F, timeout_ms: u64, label: &str) {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        if predicate() {
            return;
        }
        if Instant::now() >= deadline {
            panic!("timed out waiting for {label}");
        }
        thread::sleep(Duration::from_millis(20));
    }
}
