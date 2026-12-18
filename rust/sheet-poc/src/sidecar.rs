//! Rust sheet sidecar：从 stdin 收 JSON-line 请求，从 stdout 回 JSON-line 结果。
//! 只负责「简单工作簿」的元信息与原始窗口读取；复杂特性/水合由 bridge 的 TS 侧处理。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sheet_poc::book::{read_book, read_window_raw, Book, RawRow, WorkbookMeta};
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::Path;
use std::time::UNIX_EPOCH;

const MAX_CACHE_BYTES: usize = 128 * 1024 * 1024;

struct Cached {
    path: String,
    mtime_ms: f64,
    size: u64,
    buf: Vec<u8>,
    book: Book,
}

struct State {
    cache: Vec<Cached>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Req {
    #[serde(default)]
    id: Value,
    op: String,
    path: String,
    #[serde(default)]
    mtime_ms: f64,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    sheet: String,
    #[serde(default)]
    r0: usize,
    #[serde(default)]
    r1: usize,
    #[serde(default)]
    c0: usize,
    #[serde(default)]
    c1: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenResp {
    id: Value,
    ok: bool,
    simple: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    meta: Option<WorkbookMeta>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tab_colors: Option<std::collections::HashMap<String, String>>,
    styles_xml: Option<String>,
    theme_xml: Option<String>,
    date1904: bool,
    mtime_ms: f64,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowResp {
    id: Value,
    ok: bool,
    rows: Vec<RawRow>,
    bytes: u64,
    part_bytes: u64,
}

#[derive(Serialize)]
struct ErrBody<'a> {
    code: &'a str,
    message: &'a str,
}

#[derive(Serialize)]
struct ErrResp<'a> {
    id: Value,
    ok: bool,
    error: ErrBody<'a>,
}

fn stat_file(path: &str) -> Result<(f64, u64), String> {
    let meta = fs::metadata(Path::new(path)).map_err(|e| format!("open_failed: {e}"))?;
    let ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0);
    Ok((ms, meta.len()))
}

fn stamp_ok(req: &Req, stat_ms: f64, stat_size: u64) -> bool {
    if req.size != 0 && req.size != stat_size {
        return false;
    }
    if req.mtime_ms > 0.0 && (req.mtime_ms - stat_ms).abs() > 1.0 {
        return false;
    }
    true
}

fn is_simple(book: &Book) -> std::result::Result<(), String> {
    if book.meta.charts {
        return Err("charts".into());
    }
    for info in &book.meta.sheets {
        if info.tier == "none" {
            continue;
        }
        if let Some(f) = book.features.get(&info.name) {
            if f.filter {
                return Err("filter".into());
            }
            if f.valid {
                return Err("valid".into());
            }
            if f.drawing {
                return Err("drawing".into());
            }
            if f.hyperlink {
                return Err("hyperlink".into());
            }
            if f.notes {
                return Err("notes".into());
            }
            if info.tier == "full" && f.cf {
                return Err("cf".into());
            }
        }
        if info.no_cache.is_some() {
            return Err("noCache".into());
        }
    }
    Ok(())
}

fn total_bytes(state: &State) -> usize {
    state.cache.iter().map(|c| c.buf.len()).sum()
}

/// 取到（必要时打开并缓存）符合 stamp 的文件；返回缓存在 Vec 里的下标。
fn ensure_open(state: &mut State, req: &Req) -> Result<usize, String> {
    if let Some(pos) = state.cache.iter().position(|c| c.path == req.path) {
        let entry = &state.cache[pos];
        if stamp_ok(req, entry.mtime_ms, entry.size)
            && (req.mtime_ms <= 0.0 || (req.mtime_ms - entry.mtime_ms).abs() <= 1.0)
        {
            let item = state.cache.remove(pos);
            state.cache.push(item);
            return Ok(state.cache.len() - 1);
        }
        state.cache.remove(pos);
    }
    let (stat_ms, stat_size) = stat_file(&req.path)?;
    if !stamp_ok(req, stat_ms, stat_size) {
        return Err("stale: 文件已更新".into());
    }
    let buf = fs::read(&req.path).map_err(|e| format!("open_failed: {e}"))?;
    let book = read_book(&buf)?;
    while !state.cache.is_empty() && total_bytes(state) + buf.len() > MAX_CACHE_BYTES {
        state.cache.remove(0);
    }
    state.cache.push(Cached {
        path: req.path.clone(),
        mtime_ms: if req.mtime_ms > 0.0 {
            req.mtime_ms
        } else {
            stat_ms
        },
        size: stat_size,
        buf,
        book,
    });
    Ok(state.cache.len() - 1)
}

fn error_json(id: Value, msg: &str) -> String {
    let (code, message) = match msg.split_once(':') {
        Some((c, m)) => (c, m.trim()),
        None => ("sheet_error", msg.trim()),
    };
    let resp = ErrResp {
        id,
        ok: false,
        error: ErrBody { code, message },
    };
    serde_json::to_string(&resp).unwrap_or_else(|_| "{\"ok\":false}".into())
}

fn handle(state: &mut State, line: &str) -> String {
    let req: Req = match serde_json::from_str(line) {
        Ok(r) => r,
        Err(e) => return error_json(Value::Null, &format!("bad_request: {e}")),
    };
    let id = req.id.clone();
    match req.op.as_str() {
        "open" => match ensure_open(state, &req) {
            Ok(idx) => {
                let entry = &state.cache[idx];
                let simple = is_simple(&entry.book);
                let mut resp = OpenResp {
                    id,
                    ok: true,
                    simple: simple.is_ok(),
                    reason: simple.err(),
                    meta: None,
                    tab_colors: None,
                    styles_xml: None,
                    theme_xml: None,
                    date1904: false,
                    mtime_ms: entry.mtime_ms,
                    size: entry.size,
                };
                if resp.simple {
                    resp.meta = Some(entry.book.meta.clone());
                    resp.tab_colors = Some(entry.book.tab_colors.clone());
                    resp.styles_xml = entry.book.styles_xml.clone();
                    resp.theme_xml = entry.book.theme_xml.clone();
                    resp.date1904 = entry.book.date1904;
                }
                serde_json::to_string(&resp).unwrap_or_else(|e| error_json(Value::Null, &format!("encode: {e}")))
            }
            Err(e) => error_json(id, &e),
        },
        "window" => match ensure_open(state, &req) {
            Ok(idx) => {
                let Cached { buf, book, .. } = &mut state.cache[idx];
                match read_window_raw(book, buf, &req.sheet, req.r0, req.r1, req.c0, req.c1) {
                    Ok(win) => {
                        let resp = WindowResp {
                            id,
                            ok: true,
                            rows: win.rows,
                            bytes: win.bytes,
                            part_bytes: win.part_bytes,
                        };
                        serde_json::to_string(&resp)
                            .unwrap_or_else(|e| error_json(Value::Null, &format!("encode: {e}")))
                    }
                    Err(e) => error_json(id, &e),
                }
            }
            Err(e) => error_json(id, &e),
        },
        _ => error_json(id, "bad_request: unknown op"),
    }
}

fn main() {
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout());
    let mut state = State { cache: Vec::new() };
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let out = handle(&mut state, &line);
        if writeln!(stdout, "{out}").is_err() {
            break;
        }
        let _ = stdout.flush();
    }
}
