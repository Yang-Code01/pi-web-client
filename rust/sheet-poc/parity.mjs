// TS 引擎 vs Rust sheet-poc 的逐格/元信息对比。
// 用法：node --experimental-strip-types rust/sheet-poc/parity.mjs
// 已实现的 core 字段应当一致；report/styled/formula/calc 上剩下的差异是 README 列明的未移植能力。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { readBook, readWindow } from "../../bridge/src/sheet/xlsx.ts";
import { ensureFixtures, FIXTURE_DIR, ROOT } from "./fixtures.mjs";

const BIN = path.join(
  ROOT,
  "rust/sheet-poc/target/release",
  process.platform === "win32" ? "sheet-poc.exe" : "sheet-poc",
);
const FILES = [
  "rich.xlsx",
  "report.xlsx",
  "cond.xlsx",
  "formula.xlsx",
  "styled.xlsx",
  "calc.xlsx",
  "valid.xlsx",
  "filter.xlsx",
  "refs.xlsx",
];
const META_KEYS = [
  "name",
  "rows",
  "cols",
  "cells",
  "tier",
  "hidden",
  "merges",
  "colWidths",
  "defaultRowH",
  "rowH",
  "hiddenRows",
  "hiddenCols",
  "gridLines",
  "freeze",
  "noCache",
];

function rust(argv) {
  const res = spawnSync(BIN, argv, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) return { error: (res.stderr || "").trim() };
  return JSON.parse(res.stdout);
}
function coreCell(c) {
  const o = { r: c.r, c: c.c, k: c.k, t: c.t };
  if (c.v !== undefined) o.v = c.v;
  if (c.f !== undefined) o.f = c.f;
  if (c.noCache !== undefined) o.noCache = c.noCache;
  return o;
}
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
    return o;
  }
  return v;
}
function eq(a, b) {
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

await ensureFixtures();
let totalDiffs = 0;
for (const file of FILES) {
  const filePath = path.join(FIXTURE_DIR, file);
  const buf = fs.readFileSync(filePath);
  const book = readBook(buf);
  const rm = rust(["meta", filePath]);
  if (rm.error) {
    console.log(file, "RUST META ERR", rm.error);
    continue;
  }
  for (const tsSheet of book.meta.sheets) {
    const rsSheet = rm.meta.sheets.find((s) => s.name === tsSheet.name);
    if (!rsSheet) {
      console.log(file, tsSheet.name, "MISSING sheet in rust");
      continue;
    }
    const metaDiffs = [];
    for (const k of META_KEYS) {
      if (!eq(tsSheet[k], rsSheet[k])) {
        metaDiffs.push(
          `${k}: ts=${JSON.stringify(tsSheet[k])?.slice(0, 180)} rust=${JSON.stringify(rsSheet[k])?.slice(0, 180)}`,
        );
      }
    }
    for (const [r0, r1, c0, c1] of [
      [0, 87, 0, 99],
      [0, 9999, 0, 9999],
    ]) {
      const tw = readWindow(buf, book, tsSheet.name, r0, r1, c0, c1);
      const rw = rust(["window", filePath, tsSheet.name, String(r0), String(r1), String(c0), String(c1)]);
      if (rw.error) {
        console.log(file, tsSheet.name, "RUST WIN ERR", rw.error);
        continue;
      }
      let cellDiffs = 0;
      let extraTs = 0;
      let extraRust = 0;
      const sample = [];
      const rowMap = new Map(rw.rows.map((r) => [r.r, r]));
      for (const tr of tw.rows) {
        const rr = rowMap.get(tr.r);
        if (!rr) {
          cellDiffs += tr.cells.length;
          if (sample.length < 3) sample.push(`missing row ${tr.r}`);
          continue;
        }
        const m = new Map(rr.cells.map((c) => [c.c, c]));
        for (const tc of tr.cells) {
          const rc = m.get(tc.c);
          if (!rc) {
            extraTs++;
            if (sample.length < 4) sample.push(`ts-only r${tc.r}c${tc.c} ${JSON.stringify(coreCell(tc))}`);
            continue;
          }
          m.delete(tc.c);
          if (!eq(coreCell(tc), rc)) {
            cellDiffs++;
            if (sample.length < 4)
              sample.push(`r${tc.r}c${tc.c} ts=${JSON.stringify(coreCell(tc))} rust=${JSON.stringify(rc)}`);
          }
        }
        extraRust += m.size;
      }
      const tsRowSet = new Set(tw.rows.map((r) => r.r));
      for (const rr of rw.rows) if (!tsRowSet.has(rr.r)) extraRust += rr.cells.length;
      if (metaDiffs.length || cellDiffs || extraTs || extraRust) {
        totalDiffs++;
        console.log(`\n[${file} / ${tsSheet.name}] range ${r0}-${r1} x ${c0}-${c1}`);
        if (r0 === 0 && metaDiffs.length) metaDiffs.forEach((d) => console.log("  meta", d));
        if (cellDiffs) console.log(`  cellDiffs=${cellDiffs} extraTs=${extraTs} extraRust=${extraRust}`);
        else if (extraTs || extraRust) console.log(`  extraTs=${extraTs} extraRust=${extraRust}`);
        sample.forEach((s) => console.log("   ", s));
      } else if (r0 === 0) {
        console.log(`[${file} / ${tsSheet.name}] OK (${tw.rows.length} rows)`);
      }
    }
  }
}
console.log(totalDiffs ? `\n${totalDiffs} 组差异（见 README 的未移植清单）` : "\nALL EQUAL");
