// 生成 Rust sheet-poc 需要的压测/校验夹具（放 .scratch/rust-sheet-poc/fixtures，不入库）。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { buildStressXlsx } from "../../bridge/tests/fixtures/make-xlsx.mjs";
import { buildFilterXlsx } from "../../bridge/tests/fixtures/filter-xlsx.mjs";
import {
  buildConditionalXlsx,
  buildFormulaXlsx,
  buildReportXlsx,
  buildStyledXlsx,
  buildXlsx,
} from "../../bridge/tests/fixtures/make-xlsx.mjs";
import { buildCalcXlsx } from "../../bridge/tests/fixtures/calc-xlsx.mjs";
import { buildRefsXlsx } from "../../bridge/tests/fixtures/refs-xlsx.mjs";
import { buildValidXlsx } from "../../bridge/tests/fixtures/valid-xlsx.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const FIXTURE_DIR = path.join(ROOT, ".scratch/rust-sheet-poc/fixtures");
const STRESS = [
  { name: "stress-2w.xlsx", rows: 200, cols: 100 },
  { name: "stress-10w.xlsx", rows: 1_000, cols: 100 },
  { name: "stress-40w.xlsx", rows: 4_000, cols: 100 },
  { name: "stress-100w.xlsx", rows: 10_000, cols: 100 },
];
const RICH = {
  "rich.xlsx": buildXlsx,
  "report.xlsx": buildReportXlsx,
  "cond.xlsx": buildConditionalXlsx,
  "formula.xlsx": buildFormulaXlsx,
  "styled.xlsx": buildStyledXlsx,
  "calc.xlsx": buildCalcXlsx,
  "valid.xlsx": buildValidXlsx,
  "filter.xlsx": buildFilterXlsx,
  "refs.xlsx": buildRefsXlsx,
};

export function isLean(file) {
  return path.basename(file).startsWith("lean-");
}

export function stressFixtures() {
  return STRESS.flatMap((t) => [
    { file: path.join(FIXTURE_DIR, t.name), lean: false, rows: t.rows, cols: t.cols },
    { file: path.join(FIXTURE_DIR, `lean-${t.name.replace("stress-", "")}`), lean: true, rows: t.rows, cols: t.cols },
  ]);
}

export async function ensureFixtures() {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  for (const t of STRESS) {
    const file = path.join(FIXTURE_DIR, t.name);
    if (!fs.existsSync(file)) {
      console.error(`生成 ${t.name} …`);
      await buildStressXlsx(file, t);
    }
    const lean = path.join(FIXTURE_DIR, t.name.replace("stress-", "lean-"));
    if (!fs.existsSync(lean)) stripConditionalFormatting(file, lean);
  }
  for (const [name, build] of Object.entries(RICH)) {
    const file = path.join(FIXTURE_DIR, name);
    if (!fs.existsSync(file)) fs.writeFileSync(file, build());
  }
  return FIXTURE_DIR;
}

// 去掉整表色阶 CF：TS 和 Rust 都不做 CF 时才能比 core（Rust 未实现 CF，公平对比用 lean）。
function stripConditionalFormatting(src, dst) {
  const require = createRequire(path.join(ROOT, "bridge/package.json"));
  const { unzipSync, zipSync } = require("fflate");
  const files = unzipSync(new Uint8Array(fs.readFileSync(src)));
  for (const [name, data] of Object.entries(files)) {
    if (!name.startsWith("xl/worksheets/")) continue;
    const xml = new TextDecoder().decode(data).replace(/<conditionalFormatting[\s\S]*?<\/conditionalFormatting>/g, "");
    files[name] = new TextEncoder().encode(xml);
  }
  fs.writeFileSync(dst, zipSync(files, { level: 1 }));
}
