mod book;
mod zip;

use book::{read_book, read_window};
use serde_json::json;
use std::env;
use std::fs;
use std::time::Instant;

fn usage() -> ! {
    eprintln!(
        "用法:\n  sheet-poc window <file> <sheet> <r0> <r1> <c0> <c1>\n  sheet-poc bench <file> <r0> <r1> <c0> <c1>\n  sheet-poc meta <file>"
    );
    std::process::exit(2);
}

fn num(s: Option<&String>) -> usize {
    match s.and_then(|x| x.parse::<usize>().ok()) {
        Some(v) => v,
        None => usage(),
    }
}

fn round3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

#[cfg(windows)]
fn peak_rss_mb() -> f64 {
    use std::ffi::c_void;
    #[repr(C)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }
    unsafe extern "system" {
        fn K32GetProcessMemoryInfo(
            process: *mut c_void,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
        fn GetCurrentProcess() -> *mut c_void;
    }
    let mut c = ProcessMemoryCounters {
        cb: std::mem::size_of::<ProcessMemoryCounters>() as u32,
        page_fault_count: 0,
        peak_working_set_size: 0,
        working_set_size: 0,
        quota_peak_paged_pool_usage: 0,
        quota_paged_pool_usage: 0,
        quota_peak_non_paged_pool_usage: 0,
        quota_non_paged_pool_usage: 0,
        pagefile_usage: 0,
        peak_pagefile_usage: 0,
    };
    unsafe {
        K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, c.cb);
    }
    c.peak_working_set_size as f64 / (1024.0 * 1024.0)
}

#[cfg(not(windows))]
fn peak_rss_mb() -> f64 {
    if let Ok(s) = fs::read_to_string("/proc/self/status") {
        for line in s.lines() {
            if let Some(v) = line.strip_prefix("VmHWM:") {
                if let Some(kb) = v
                    .split_whitespace()
                    .next()
                    .and_then(|x| x.parse::<f64>().ok())
                {
                    return kb / 1024.0;
                }
            }
        }
    }
    0.0
}

fn run() -> Result<(), String> {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.get(0).map(String::as_str) {
        Some("meta") if args.len() == 2 => {
            let buf = fs::read(&args[1]).map_err(|e| format!("读不了 {}：{e}", args[1]))?;
            let t = Instant::now();
            let book = read_book(&buf)?;
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            println!(
                "{}",
                serde_json::to_string(&json!({"meta": book.meta, "msBook": round3(ms)}))
                    .map_err(|e| e.to_string())?
            );
        }
        Some("window") if args.len() == 7 => {
            let buf = fs::read(&args[1]).map_err(|e| format!("读不了 {}：{e}", args[1]))?;
            let mut book = read_book(&buf)?;
            let r0 = num(args.get(3));
            let r1 = num(args.get(4));
            let c0 = num(args.get(5));
            let c1 = num(args.get(6));
            let win = read_window(&buf, &mut book, &args[2], r0, r1, c0, c1)?;
            println!(
                "{}",
                serde_json::to_string(&win).map_err(|e| e.to_string())?
            );
        }
        Some("bench") if args.len() == 6 => {
            let path = &args[1];
            let t = Instant::now();
            let buf = fs::read(path).map_err(|e| format!("读不了 {path}：{e}"))?;
            let ms_file = t.elapsed().as_secs_f64() * 1000.0;

            let t = Instant::now();
            let mut book = read_book(&buf)?;
            let ms_book = t.elapsed().as_secs_f64() * 1000.0;
            let sheet = book.meta.sheets[0].name.clone();
            let tier = *book.tiers.get(&sheet).unwrap_or(&"none");
            let rows = book.meta.sheets[0].rows;
            let cols = book.meta.sheets[0].cols;

            let r0 = num(args.get(2));
            let r1 = num(args.get(3));
            let c0 = num(args.get(4));
            let c1 = num(args.get(5));

            let t = Instant::now();
            let win = read_window(&buf, &mut book, &sheet, r0, r1, c0, c1)?;
            let ms_window = t.elapsed().as_secs_f64() * 1000.0;
            let cells: usize = win.rows.iter().map(|r| r.cells.len()).sum();

            let t = Instant::now();
            let text = serde_json::to_string(&win).map_err(|e| e.to_string())?;
            let ms_json = t.elapsed().as_secs_f64() * 1000.0;
            let json_kb = text.len() as f64 / 1024.0;

            let t = Instant::now();
            let _scroll = read_window(&buf, &mut book, &sheet, 400, 487, 0, 99)?;
            let ms_scroll = t.elapsed().as_secs_f64() * 1000.0;

            let peak = peak_rss_mb();
            println!(
                "{}",
                serde_json::to_string(&json!({
                    "file": path,
                    "sheet": sheet,
                    "tier": tier,
                    "rows": rows,
                    "cols": cols,
                    "msReadFile": round3(ms_file),
                    "msBook": round3(ms_book),
                    "msWindow": round3(ms_window),
                    "msScroll": round3(ms_scroll),
                    "msJson": round3(ms_json),
                    "jsonKB": round1(json_kb),
                    "peakRssMB": round1(peak),
                    "cells": cells,
                }))
                .map_err(|e| e.to_string())?
            );
        }
        _ => usage(),
    }
    Ok(())
}

fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1);
    }
}
