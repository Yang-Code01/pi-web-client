use fileindex_sidecar::engine::{handle_line, shutdown, startup, Outcome};
use serde_json::json;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;

struct Cli {
    db: PathBuf,
    roots: Vec<String>,
    workers: usize,
    verbose: bool,
}

fn default_workers() -> usize {
    std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(2)
        .clamp(2, 4)
}

fn parse_cli(args: impl Iterator<Item = String>) -> Result<Cli, String> {
    let mut db: Option<PathBuf> = None;
    let mut roots = Vec::new();
    let mut workers: Option<usize> = None;
    let mut verbose = std::env::var("PI_WEB_FILEINDEX_VERBOSE").as_deref() == Ok("1");
    let mut iter = args.peekable();
    while let Some(arg) = iter.next() {
        if arg == "--verbose" {
            verbose = true;
        } else if let Some(value) = arg.strip_prefix("--db=") {
            db = Some(PathBuf::from(value));
        } else if arg == "--db" {
            let value = iter
                .next()
                .ok_or_else(|| "--db requires a value".to_string())?;
            db = Some(PathBuf::from(value));
        } else if let Some(value) = arg.strip_prefix("--root=") {
            roots.push(value.to_string());
        } else if arg == "--root" {
            let value = iter
                .next()
                .ok_or_else(|| "--root requires a value".to_string())?;
            roots.push(value);
        } else if let Some(value) = arg.strip_prefix("--workers=") {
            workers = Some(parse_workers(value)?);
        } else if arg == "--workers" {
            let value = iter
                .next()
                .ok_or_else(|| "--workers requires a value".to_string())?;
            workers = Some(parse_workers(&value)?);
        } else {
            return Err(format!("unknown argument: {arg}"));
        }
    }
    let db = db.ok_or_else(|| "missing --db <path>".to_string())?;
    Ok(Cli {
        db,
        roots,
        workers: workers.unwrap_or_else(default_workers),
        verbose,
    })
}

fn parse_workers(value: &str) -> Result<usize, String> {
    let parsed = value
        .parse::<usize>()
        .map_err(|_| format!("invalid --workers value: {value}"))?;
    Ok(parsed.max(1))
}

fn emit_fatal(code: &str, message: &str) -> ExitCode {
    let value = json!({ "event": "fatal", "error": { "code": code, "message": message } });
    let mut out = io::stdout();
    let _ = out.write_all(value.to_string().as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
    ExitCode::from(2)
}

fn main() -> ExitCode {
    std::panic::set_hook(Box::new(|info| {
        eprintln!("fileindex-sidecar panic: {info}");
    }));
    let cli = match parse_cli(std::env::args().skip(1)) {
        Ok(cli) => cli,
        Err(message) => return emit_fatal("bad_request", &message),
    };
    let core = match startup(cli.db, cli.roots, cli.workers, cli.verbose) {
        Ok(core) => core,
        Err((code, message)) => return emit_fatal(&code, &message),
    };
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(_) => break,
        };
        if let Outcome::Close = handle_line(&core, &line) {
            return ExitCode::SUCCESS;
        }
    }
    shutdown(&core);
    ExitCode::SUCCESS
}
