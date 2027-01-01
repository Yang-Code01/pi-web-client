/**
 * 问卷作答带图：答案清洗 + 附图落盘（`bridge/src/ask-answers.ts`）。
 *
 * 钉住的是用户看到的那件事：输入框里「文字 + 图片」作答，答案要算数（不能因为带了图就被当成没答），
 * 图片要落盘，答案文字里要有路径，工具结果与 WS 帧里不能再带 base64。
 *
 * Run: node --experimental-strip-types --test bridge/tests/ask-answers-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askImagesOf, cleanAskAnswers, stashAskImages } from "../src/ask-answers.ts";

// 1x1 透明 PNG
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const single = [{ id: "q1", prompt: "怎么办？", options: [{ value: "a", label: "甲" }], allowOther: true }];
const multi = [
  {
    id: "q1",
    prompt: "选哪些？",
    multiSelect: true,
    options: [
      { value: "a", label: "甲" },
      { value: "b", label: "乙" },
    ],
    allowOther: true,
  },
];

test("纯文字自由作答照常算数，不带 images 字段", () => {
  const out = cleanAskAnswers(single, [{ id: "q1", value: "随便写", label: "随便写" }]);
  assert.ok(out);
  assert.equal(out[0].wasCustom, true);
  assert.equal("images" in out[0], false);
});

test("文字 + 图片作答仍然算数（不会因为带图被当成没答）", () => {
  const out = cleanAskAnswers(single, [
    { id: "q1", value: "看这张", label: "看这张", images: [{ data: PNG_B64, mimeType: "image/png" }] },
  ]);
  assert.ok(out, "带图的答案必须通过清洗");
  assert.equal(out[0].value, "看这张");
  assert.equal(out[0].images?.length, 1);
});

test("只有图片、没有文字也算作答", () => {
  const out = cleanAskAnswers(single, [
    { id: "q1", value: "", label: "", images: [{ data: PNG_B64, mimeType: "image/png" }] },
  ]);
  assert.ok(out);
  assert.equal(out[0].images?.length, 1);
});

test("单选：答案值恰好等于某选项 value，且带了图 → 按自写算，图片不丢", () => {
  const out = cleanAskAnswers(single, [
    { id: "q1", value: "a", label: "a", images: [{ data: PNG_B64, mimeType: "image/png" }] },
  ]);
  assert.ok(out);
  assert.equal(out[0].wasCustom, true);
  assert.equal(out[0].value, "a");
  assert.equal(out[0].images?.length, 1);
});

test("多选题：只有图片也算答", () => {
  const out = cleanAskAnswers(multi, [
    { id: "q1", value: "", label: "", picks: [], images: [{ data: PNG_B64, mimeType: "image/png" }] },
  ]);
  assert.ok(out);
  assert.equal(out[0].images?.length, 1);
});

test("多选空答案不算答，缺题返回 null", () => {
  assert.equal(cleanAskAnswers(multi, [{ id: "q1", value: "", label: "", picks: [] }]), null);
  assert.equal(cleanAskAnswers(single, []), null);
});

test("不认识的图片类型整张丢掉（不把任意二进制写盘）", () => {
  assert.deepEqual(askImagesOf([{ data: "AAAA", mimeType: "application/octet-stream" }]), []);
  assert.deepEqual(askImagesOf([{ data: "", mimeType: "image/png" }]), []);
  assert.equal(askImagesOf([{ data: PNG_B64, mimeType: "IMAGE/PNG" }]).length, 1);
});

test("落盘：文件写进目录、内容一致、路径进答案文字、不再带 base64", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-img-"));
  const answers = [
    {
      id: "q1",
      value: "看这张",
      label: "看这张",
      wasCustom: true,
      images: [{ data: `data:image/png;base64,${PNG_B64}`, mimeType: "image/png" }],
    },
  ];
  const out = stashAskImages(answers, { sessionId: "s/1", askId: "ask:2", dir });
  const file = path.join(dir, "s_1", "ask_2", "q1-1.png");
  assert.ok(fs.existsSync(file), "图片应落在 <dir>/<会话>/<问卷>/<题id>-<序号>.png");
  assert.deepEqual(fs.readFileSync(file), Buffer.from(PNG_B64, "base64"));
  assert.match(out[0].value, /^看这张\n\n\[附图\] /);
  assert.ok(out[0].value.includes(file));
  assert.equal(out[0].label, out[0].value);
  assert.equal("images" in out[0], false);
  assert.equal(JSON.stringify(out).includes(PNG_B64), false, "WS 帧与工具结果里不能再有 base64");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("只有图片时答案文字就是路径", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-img-"));
  const out = stashAskImages(
    [{ id: "q1", value: "", label: "附图 1 张", images: [{ data: PNG_B64, mimeType: "image/png" }] }],
    { sessionId: "s", askId: "a", dir },
  );
  assert.ok(out[0].value.startsWith("[附图] "));
  assert.equal(out[0].label, out[0].value);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("没有图片的答案原样通过，不落盘", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-img-"));
  const out = stashAskImages([{ id: "q1", value: "甲", label: "甲", wasCustom: false, index: 1 }], {
    sessionId: "s",
    askId: "a",
    dir,
  });
  assert.deepEqual(out, [{ id: "q1", value: "甲", label: "甲", wasCustom: false, index: 1 }]);
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});
