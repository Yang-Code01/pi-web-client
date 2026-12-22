/**
 * 评审面板的 gh 探测不能因为一次失败就无限重问。
 *
 * 现场：`gh` 起不来时桥回 `gh.setup.status {ok:false}`（没有 setup）。旧实现 `ensure()` 只看
 * `setup || loading`，失败后 setup 仍为 null，每次重画都再发一帧；失败帧又触发重画 → 每秒几十帧
 * 的 WS 循环，右栏整块卡死。
 *
 * 用假 send 钉住：自动探测只发一次；失败后 `ensure()` 不再发；「重新检测」仍能显式重试。
 *
 * Run: node --experimental-strip-types --test web/tests/gh-setup-probe-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { GhSetupStore, showGhCardInPanel } = await import("../src/gh-setup.ts");

const setup = {
  installed: true,
  path: "C:\\Program Files\\GitHub CLI\\gh.exe",
  version: "2.100.0",
  loggedIn: true,
  accounts: [],
  error: "",
  platform: "win32",
  plan: { manager: "", text: "", run: null, elevated: false, url: "https://cli.github.com/" },
};

function makeStore() {
  const sent = [];
  const store = new GhSetupStore(
    (frame) => sent.push(frame),
    () => {},
    () => {},
  );
  const statuses = () => sent.filter((frame) => frame?.type === "gh.setup.status").length;
  return { store, sent, statuses };
}

test("自动探测只发一次；失败帧不会让它重发", () => {
  const { store, statuses } = makeStore();
  store.ensure();
  assert.equal(statuses(), 1);

  store.handle({ type: "gh.setup.status", ok: false, error: "spawn EINVAL" });
  assert.equal(store.loading, false);
  assert.equal(store.setup, null);
  assert.equal(store.error, "spawn EINVAL");

  // 失败后每次重画都会走 ensure()：这里连叫三次，仍不能变成 WS 风暴。
  store.ensure();
  store.ensure();
  store.ensure();
  assert.equal(statuses(), 1, "失败后自动探测不应重发");
});

test("显式 refresh 仍然能重试（卡片的「重新检测」）", () => {
  const { store, statuses } = makeStore();
  store.ensure();
  store.handle({ type: "gh.setup.status", ok: false, error: "spawn EINVAL" });
  assert.equal(statuses(), 1);

  store.refresh();
  assert.equal(statuses(), 2);
});

test("成功拿到 setup 后再 ensure 也不发", () => {
  const { store, statuses } = makeStore();
  store.ensure();
  store.handle({ type: "gh.setup.status", ok: true, setup });
  assert.equal(store.setup, setup);

  store.ensure();
  store.ensure();
  assert.equal(statuses(), 1);
});

test("showGhCardInPanel：就绪的一行「gh x.y · 已登录 z」不再画，降级态与进行中的态照画", () => {
  const base = {
    mode: "line",
    installed: true,
    loggedIn: true,
    version: "2.102.0",
    plan: { manager: "winget", text: "", run: null, elevated: false, url: "" },
    accounts: ["alice"],
    log: [],
    code: "",
    url: "",
    op: "",
    error: "",
    patOpen: false,
    patBusy: false,
    patError: "",
    patDraft: "",
  };
  assert.equal(showGhCardInPanel(base), false, "装好且登录后头部已有账号 chip，一行卡是重复");
  assert.equal(showGhCardInPanel({ ...base, mode: "full" }), true, "还不可用时整块卡要画");
  assert.equal(showGhCardInPanel({ ...base, installed: false }), true, "没装 gh 的降级提示要画");
  assert.equal(showGhCardInPanel({ ...base, loggedIn: false }), true, "没登录的降级提示要画");
  assert.equal(showGhCardInPanel({ ...base, op: "login" }), true, "正在登录 / 安装的进度要画");
  assert.equal(showGhCardInPanel({ ...base, code: "1234-ABCD" }), true, "设备码要画");
  assert.equal(showGhCardInPanel({ ...base, error: "boom" }), true, "报错要画");
  assert.equal(showGhCardInPanel({ ...base, patOpen: true }), true, "PAT 表单要画");
});
