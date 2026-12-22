/**
 * 模型目录跟着 `models.json` 走（`bridge/src/models-watch.ts`）：
 *
 *  - 文件还不存在时就开始盯，创建出来也要回调（`models.json` 是可选文件）；
 *  - 内容变了回调；连写几笔只回调一次（一次刷新要起两个 pi 子进程，不能连着起两轮）；
 *  - 字节没变的重写（编辑器空保存、`git checkout` 回同一份）不回调；
 *  - `stop()` 之后不再回调。
 *
 *   node bridge/tests/models-watch-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { watchModelsFile } from "../src/models-watch.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-models-watch-"));
const file = path.join(tmp, "models.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;

const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`FAIL ${name} — ${err.message}`);
  }
};

/** 等一个条件成立；超时返回最后一次判断的结果，由断言负责说清是哪条。 */
const until = async (fn, ms = 4000) => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (fn()) return true;
    await sleep(25);
  }
  return Boolean(fn());
};

let changes = 0;
const stop = watchModelsFile(
  file,
  () => {
    changes += 1;
  },
  { intervalMs: 80, debounceMs: 60 },
);

await check("文件还不存在时也能盯上，创建后回调一次", async () => {
  fs.writeFileSync(file, '{"providers":{}}\n');
  assert.ok(await until(() => changes === 1), `期望 1 次回调，实际 ${changes}`);
  await sleep(250); // 让这一轮彻底静下来，再数后面的
  assert.equal(changes, 1);
});

await check("内容改了回调", async () => {
  const before = changes;
  fs.writeFileSync(file, '{"providers":{"a":{}}}\n');
  assert.ok(await until(() => changes > before), "内容变了却没有回调");
  await sleep(250);
});

await check("连写几笔只回调一次", async () => {
  await sleep(250); // 等上一轮的静默期彻底过去，免得把它的尾巴算进来
  const before = changes;
  fs.writeFileSync(file, '{"providers":{"a":{"models":[]}}}\n');
  fs.writeFileSync(file, '{"providers":{"a":{"models":[1]}}}\n');
  fs.writeFileSync(file, '{"providers":{"a":{"models":[1,2]}}}\n');
  assert.ok(await until(() => changes > before), "第一笔写完之后没有任何回调");
  await sleep(400);
  assert.equal(changes, before + 1, `期望合并成 1 次回调，实际 ${changes - before} 次`);
});

await check("同一份字节重写不回调", async () => {
  const before = changes;
  fs.writeFileSync(file, '{"providers":{"a":{"models":[1,2]}}}\n');
  await sleep(500);
  assert.equal(changes, before, `字节没变不该回调，实际多了 ${changes - before} 次`);
});

await check("长度不变、只改一个字符也要回调", async () => {
  // 踩过的坑：先用 mtime + size 短路的话，这两笔的 size 一样，长度补不上，改动就静默丢了。
  const before = changes;
  fs.writeFileSync(file, '{"providers":{"a":{"models":[1,3]}}}\n');
  assert.equal(
    fs.statSync(file).size,
    Buffer.byteLength('{"providers":{"a":{"models":[1,2]}}}\n'),
    "两笔的内容长度必须一样",
  );
  assert.ok(await until(() => changes > before), "同长度的改动没有回调");
  await sleep(250);
});

await check("sync() 同步基线后不触发重复回调，随后外部修改仍回调", async () => {
  const before = changes;
  fs.writeFileSync(file, '{"providers":{"a":{"models":[1,4]}}}\n');
  stop.sync();
  await sleep(450);
  assert.equal(changes, before, `sync 后不该回调，实际多了 ${changes - before} 次`);
  fs.writeFileSync(file, '{"providers":{"a":{"models":[1,5]}}}\n');
  assert.ok(await until(() => changes > before), "sync 后的外部改动没有回调");
  await sleep(250);
});

await check("stop() 之后不再回调", async () => {
  stop();
  const before = changes;
  fs.writeFileSync(file, '{"providers":{}}\n');
  await sleep(500);
  assert.equal(changes, before, "停掉之后还在回调");
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : "\nall ok");
process.exit(failures ? 1 : 0);
