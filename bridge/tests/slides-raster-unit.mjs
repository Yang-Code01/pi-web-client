// .ppt 栅格路单测：kwpsconvert 转样件出 5 页 PNG（2026-12 第二阶段）。
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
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

test("找得到 WPS 的 kwpsconvert.exe", () => {
  if (!fs.existsSync(SAMPLE)) {
    console.log("样件不在，跳过（CI 无 WPS）");
    return;
  }
  assert.ok(findKwpsConvert(), "kwpsconvert.exe 应能被找到");
});

test("ensureRaster 转出 5 页", async (t) => {
  if (!fs.existsSync(SAMPLE)) {
    t.skip("样件不在");
    return;
  }
  const pages = await ensureRaster(SAMPLE, fs.statSync(SAMPLE).mtimeMs);
  assert.equal(pages.length, 5);
  assert.ok(rasterPage(SAMPLE, fs.statSync(SAMPLE).mtimeMs, 3)?.endsWith("page_3.png"));
});
