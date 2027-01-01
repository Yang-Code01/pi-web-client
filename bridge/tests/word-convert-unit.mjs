// word-convert 单测：COM 转 docx 出产物 + 缓存命中不重转（无 WPS 装机时跳过）。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findKwpsConvert } from "../src/slides-raster.ts";
import { ensureWordDocx, WordConvertError } from "../src/word-convert.ts";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/tests/fixtures/probe-word.docx");
// 老格式样件（WPS COM 转出，.scratch/make-legacy-doc.ps1 生成；本地专用 gitignored）
const LEGACY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../web/tests/fixtures/probe-word-legacy.doc",
);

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

test(
  "ensureWordDocx：老格式 .doc 走 COM 转出非空 docx，二次调用命中缓存",
  { skip: !findKwpsConvert() || !fs.existsSync(LEGACY) },
  async () => {
    const mtime = fs.statSync(LEGACY).mtimeMs;
    const out = await ensureWordDocx(LEGACY, mtime);
    assert.ok(fs.statSync(out).size > 0, "老格式产物应非空");
    const before = fs.statSync(out).mtimeMs;
    assert.equal(await ensureWordDocx(LEGACY, mtime), out);
    assert.equal(fs.statSync(out).mtimeMs, before, "缓存命中不应重转覆盖产物");
  },
);

test(
  "ensureWordDocx：COM 打不开的文件（不存在路径）走 word_convert_failed，message 不泄露服务端路径",
  { skip: !findKwpsConvert() },
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "word-conv-fail-"));
    // 不写文件：不存在的路径 COM Open 必报错（WPS 对垃圾内容反而宽容，会「成功」出产物）
    const bad = path.join(dir, "never-exists.doc");
    try {
      await assert.rejects(ensureWordDocx(bad, 1), (err) => {
        assert.ok(err instanceof WordConvertError);
        assert.equal(err.code, "word_convert_failed");
        assert.ok(!String(err.message).includes(dir), "message 不应含服务端路径");
        return true;
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
