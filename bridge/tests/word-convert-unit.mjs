// word-convert 单测：COM 转 docx 出产物 + 缓存命中不重转（无 WPS 装机时跳过）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findKwpsConvert } from "../src/slides-raster.ts";
import { ensureWordDocx } from "../src/word-convert.ts";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/tests/fixtures/probe-word.docx");

test(
  "ensureWordDocx：COM 转出非空 docx，二次调用命中缓存",
  { skip: !findKwpsConvert() || !fs.existsSync(FIXTURE) },
  async () => {
    const mtime = fs.statSync(FIXTURE).mtimeMs;
    const out = await ensureWordDocx(FIXTURE, mtime);
    assert.ok(fs.statSync(out).size > 0, "产物应非空");
    // 缓存命中不重转：二次调用返回同一路径，且产物没被重写（重转会 SaveAs2 覆盖、mtime 必变）
    const before = fs.statSync(out).mtimeMs;
    const again = await ensureWordDocx(FIXTURE, mtime);
    assert.equal(again, out);
    assert.equal(fs.statSync(out).mtimeMs, before, "缓存命中不应重转覆盖产物");
  },
);
