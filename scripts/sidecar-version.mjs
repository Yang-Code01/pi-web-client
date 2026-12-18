#!/usr/bin/env node
/**
 * Rust sheet sidecar 的源码版本：Cargo.toml / Cargo.lock / src/** 的内容哈希。
 * CI 发布的预编译包按这个哈希命名，本地构建也用它判断 bridge/dist 里的二进制是否需要更新。
 * 统一把 CRLF 归一成 LF，保证 Windows 与 Linux runner 算出同一个值。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function collect(base, rel) {
  const full = path.join(base, rel);
  const stat = fs.statSync(full);
  if (stat.isDirectory()) {
    return fs
      .readdirSync(full)
      .sort()
      .flatMap((name) => collect(base, path.join(rel, name)));
  }
  return [rel.split(path.sep).join("/")];
}

export function sidecarSourceHash(root) {
  const base = path.join(root, "rust", "sheet-poc");
  const files = ["Cargo.toml", "Cargo.lock", ...collect(base, "src")].sort();
  const hash = crypto.createHash("sha256");
  for (const rel of files) {
    const text = fs.readFileSync(path.join(base, rel), "utf8").replace(/\r\n/g, "\n");
    hash.update(rel);
    hash.update("\0");
    hash.update(text);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(sidecarSourceHash(path.resolve(import.meta.dirname, "..")));
}
