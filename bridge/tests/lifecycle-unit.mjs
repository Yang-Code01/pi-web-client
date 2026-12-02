/**
 * 自动评审的运行时豁免开关（D462）。
 *
 * 这个键只做两件事：默认开、关掉就回到改动前的行为。它不属于「回收阈值」那三个数字，
 * 但和它们一起落在 lifecycle.json —— 桥重启后仍要记得用户关过。
 *
 *   node --experimental-strip-types bridge/tests/lifecycle-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.PI_WEB_STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-life-"));
delete process.env.PI_WEB_AUTO_REVIEW_EXEMPT;
delete process.env.PI_WEB_IDLE_MS;
delete process.env.PI_WEB_ARCHIVE_IDLE_MS;
delete process.env.PI_WEB_WATERMARK_BYTES;

const { lifecycle, writeLifecycle } = await import("../src/lifecycle.ts");

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`FAIL ${name}\n     ${err?.message ?? err}`);
  }
};

check("默认开：没写过这个键时自动评审不会被后台规则回收", () => {
  assert.equal(lifecycle().autoReviewExempt, true);
});

check("写 false 后读回 false，且不碰其它阈值", () => {
  const out = writeLifecycle({ autoReviewExempt: false, idleMs: 90 * 60_000 });
  assert.ok(out);
  assert.equal(out.autoReviewExempt, false);
  assert.equal(out.idleMs, 90 * 60_000);
  const again = lifecycle();
  assert.equal(again.autoReviewExempt, false);
  assert.equal(again.idleMs, 90 * 60_000);
});

check("值不认识就整条拒绝，盘上仍是上一个值", () => {
  assert.equal(writeLifecycle({ autoReviewExempt: "maybe" }), null);
  assert.equal(lifecycle().autoReviewExempt, false);
});

check("环境变量优先：文件 true、env 0 时以 env 为准（测试接缝）", () => {
  writeLifecycle({ autoReviewExempt: true });
  process.env.PI_WEB_AUTO_REVIEW_EXEMPT = "0";
  assert.equal(lifecycle().autoReviewExempt, false);
  process.env.PI_WEB_AUTO_REVIEW_EXEMPT = "on";
  assert.equal(lifecycle().autoReviewExempt, true);
  delete process.env.PI_WEB_AUTO_REVIEW_EXEMPT;
});

check("阈值对象带着这个开关，页面能读到", () => {
  const out = lifecycle();
  assert.deepEqual(
    Object.keys(out).sort(),
    ["abortGraceMs", "archiveIdleMs", "autoReviewExempt", "idleMs", "scratchIdleMs", "watermarkBytes"].sort(),
  );
});

if (failures) {
  console.error(`\n${failures} 项失败`);
  process.exit(1);
}
console.log("\n全部通过");
