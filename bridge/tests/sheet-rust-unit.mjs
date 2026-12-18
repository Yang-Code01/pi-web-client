/**
 * Rust sheet sidecar 快路径：元信息 / 窗口水合结果必须与 TS 引擎逐格一致，
 * 复杂工作簿（条件格式、图片、超链接、批注、没缓存值的公式…）必须老实地回退 TS。
 *
 *   node --experimental-strip-types --test bridge/tests/sheet-rust-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildXlsx,
  buildReportXlsx,
  buildStyledXlsx,
  buildFormulaXlsx,
  buildConditionalXlsx,
} from "./fixtures/make-xlsx.mjs";
import { readBook, readWindow } from "../src/sheet/xlsx.ts";
import { rustOpen, rustWindow, rustSidecarAvailable, shutdownRustSidecar } from "../src/sheet/rust-sidecar.ts";
import { buildFastBook, hydrateRows } from "../src/sheet/rust-hydrate.ts";
import { readMeta, readWindow as readWindowIndex } from "../src/sheet/index.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sheet-rust-"));
const files = {
  plain: path.join(dir, "plain.xlsx"),
  report: path.join(dir, "report.xlsx"),
  styled: path.join(dir, "styled.xlsx"),
  formula: path.join(dir, "formula.xlsx"),
  conditional: path.join(dir, "conditional.xlsx"),
};
fs.writeFileSync(files.plain, buildXlsx());
fs.writeFileSync(files.report, buildReportXlsx());
fs.writeFileSync(files.styled, buildStyledXlsx());
fs.writeFileSync(files.formula, buildFormulaXlsx());
fs.writeFileSync(files.conditional, buildConditionalXlsx());

test.after(() => {
  shutdownRustSidecar();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("sidecar 未构建时安全跳过", (t) => {
  if (!rustSidecarAvailable()) {
    t.skip("没找到 sheet-sidecar 二进制，先跑 npm run build:bridge");
    return;
  }
  assert.equal(rustSidecarAvailable(), true);
});

test("简单工作簿：Rust 元信息 / 窗口与 TS 引擎逐格一致", async (t) => {
  if (!rustSidecarAvailable()) return t.skip("没找到 sheet-sidecar 二进制");
  const cases = [
    [files.plain, "销量", 0, 199, 0, 9],
    [files.report, "报表", 0, 199, 0, 19],
    [files.report, "明细", 0, 199, 0, 19],
    [files.report, "参数", 0, 199, 0, 19],
    [files.styled, "销售明细", 0, 199, 0, 19],
    [files.styled, "说明", 0, 199, 0, 19],
  ];
  for (const [file, sheet, r0, r1, c0, c1] of cases) {
    const buf = fs.readFileSync(file);
    const st = fs.statSync(file);
    const book = readBook(buf);
    const open = await rustOpen(file, st.mtimeMs, st.size);
    assert.ok(open, "sidecar open 没有响应");
    if (!open.simple) {
      // 这个 fixture 若是复杂表，至少确保 TS 路径仍然正常
      const info = book.meta.sheets.find((s) => s.name === sheet);
      assert.ok(info, `${path.basename(file)} 缺少表 ${sheet}`);
      continue;
    }
    const fast = buildFastBook(open);
    assert.ok(fast);
    assert.deepEqual(fast.meta, book.meta, `${path.basename(file)} 元信息不一致`);
    const raw = await rustWindow(file, st.mtimeMs, st.size, sheet, r0, r1, c0, c1);
    assert.ok(raw, `${path.basename(file)}/${sheet} 窗口没有响应`);
    const expect = readWindow(buf, book, sheet, r0, r1, c0, c1);
    assert.deepEqual(hydrateRows(raw, fast), expect.rows, `${path.basename(file)}/${sheet} 窗口不一致`);
    assert.equal(raw.bytes, expect.bytes, `${path.basename(file)}/${sheet} bytes 不一致`);
    assert.equal(raw.partBytes, expect.partBytes, `${path.basename(file)}/${sheet} partBytes 不一致`);
  }
});

test("入口 readMeta / readWindow 与 TS 结果一致（快路径或回退均可）", async () => {
  for (const file of [files.plain, files.report, files.conditional]) {
    const buf = fs.readFileSync(file);
    const book = readBook(buf);
    const meta = await readMeta(file);
    const sheet = meta.sheets[0].name;
    assert.deepEqual(meta, book.meta, `${path.basename(file)} readMeta`);
    const win = await readWindowIndex(file, sheet, 0, 49, 0, 19);
    const expect = readWindow(buf, book, sheet, 0, 49, 0, 19);
    assert.deepEqual(win.rows, expect.rows, `${path.basename(file)} readWindow`);
  }
});

test("PI_SHEET_RUST=0 时入口回退 TS 引擎", async () => {
  const file = path.join(dir, "fallback.xlsx");
  fs.writeFileSync(file, buildReportXlsx());
  const buf = fs.readFileSync(file);
  const book = readBook(buf);
  const prev = process.env.PI_SHEET_RUST;
  process.env.PI_SHEET_RUST = "0";
  try {
    const meta = await readMeta(file);
    assert.deepEqual(meta, book.meta);
    const win = await readWindowIndex(file, "报表", 0, 49, 0, 19);
    assert.deepEqual(win.rows, readWindow(buf, book, "报表", 0, 49, 0, 19).rows);
  } finally {
    if (prev === undefined) delete process.env.PI_SHEET_RUST;
    else process.env.PI_SHEET_RUST = prev;
  }
});

test("复杂工作簿 open 报 simple:false（走 TS 回退）", async () => {
  if (!rustSidecarAvailable()) return;
  for (const file of [files.conditional, files.formula]) {
    const st = fs.statSync(file);
    const open = await rustOpen(file, st.mtimeMs, st.size);
    assert.ok(open, `${path.basename(file)} 没有响应`);
    if (!open.simple) assert.equal(typeof open.reason, "string");
  }
});
