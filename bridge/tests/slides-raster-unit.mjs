// .ppt 栅格路单测：kwpsconvert 转样件出 5 页 PNG（2026-12 第二阶段）。
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mainCheckout } from "../../tools/paths.mjs";
import { ensureRaster, findKwpsConvert, rasterPage } from "../src/slides-raster.ts";

// 样件在 gitignore 的 .scratch 里，各机器位置不同：env > 本检出 > 主检出；都不在则各用例自跳。
const REL = path.join(".scratch", "wps-ppt-preview", "samples", "sample-16x9-v2.ppt");
const SAMPLE = (() => {
  if (process.env.WPS_PPT_SAMPLE) return process.env.WPS_PPT_SAMPLE;
  const here = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), REL);
  if (fs.existsSync(here)) return here;
  try {
    const main = path.join(mainCheckout(), REL);
    if (fs.existsSync(main)) return main;
  } catch {
    /* 非常规检出没有主检出 */
  }
  return here;
})();

test("找得到 WPS 的 kwpsconvert.exe", { skip: !fs.existsSync(SAMPLE) }, () => {
  assert.ok(findKwpsConvert(), "kwpsconvert.exe 应能被找到");
});

test("ensureRaster 转出 5 页", async (t) => {
  if (!fs.existsSync(SAMPLE)) {
    t.skip("样件不在");
    return;
  }
  // 样件拷一份到全新临时路径再转：缓存按 (abs, mtime) 键，固定路径第二次起命中旧缓存，
  // kwpsconvert 不再跑，转换参数/输出目录处理回归时用例仍会通过
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wps-raster-unit-"));
  const copy = path.join(dir, path.basename(SAMPLE));
  fs.copyFileSync(SAMPLE, copy);
  const mtime = fs.statSync(copy).mtimeMs;
  try {
    const pages = await ensureRaster(copy, mtime);
    assert.equal(pages.length, 5);
    assert.ok(rasterPage(copy, mtime, 3)?.endsWith("page_3.png"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
