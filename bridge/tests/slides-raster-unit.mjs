// .ppt 栅格路单测：kwpsconvert 转样件出 5 页 PNG（2026-12 第二阶段）。
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { ensureRaster, findKwpsConvert, rasterPage } from "../src/slides-raster.ts";

const SAMPLE = process.env.WPS_PPT_SAMPLE ?? "F:/pi-web-client/.scratch/wps-ppt-preview/samples/sample-16x9-v2.ppt";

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
