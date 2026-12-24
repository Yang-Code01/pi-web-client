/**
 * 自动呼出的 Windows 一次性置前模块（#1118）单测。
 *
 * 只从公开接口断言：标题匹配纯函数、实例前缀解析、focusBrowserWindow 的跨平台门控与
 * spawn 参数 / 超时 / 错误兜底（用注入的假 spawnFn，不碰真 PowerShell 与真实桌面）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const modUrl = pathToFileURL(path.join(ROOT, "bridge", "src", "auto-open-focus.ts")).href;
const { parseWindowTitlePrefix, matchPiWindowTitle, stripBrowserSuffix } = await import(modUrl);

test("parseWindowTitlePrefix：读 PI_WEB_WINDOW_TITLE 并去空白，未设置返回空串", () => {
  assert.equal(parseWindowTitlePrefix({}), "");
  assert.equal(parseWindowTitlePrefix({ PI_WEB_WINDOW_TITLE: "  测试 t1  " }), "测试 t1");
  assert.equal(parseWindowTitlePrefix({ PI_WEB_WINDOW_TITLE: "" }), "");
});

test("stripBrowserSuffix：剥常见浏览器后缀，不剥普通应用后缀", () => {
  assert.equal(stripBrowserSuffix("支付重构 · pi - Google Chrome"), "支付重构 · pi");
  assert.equal(stripBrowserSuffix("pi - Microsoft Edge"), "pi");
  assert.equal(stripBrowserSuffix("(2) 测试 t1 · 重构 — Mozilla Firefox"), "(2) 测试 t1 · 重构");
  assert.equal(stripBrowserSuffix("pi - Notepad"), "pi - Notepad");
});

test("matchPiWindowTitle：正式实例识别 pi / 会话 · pi / (n) 前缀 / 紧凑间隔，拒绝其它标题", () => {
  const cases = [
    ["pi", true],
    ["pi - Google Chrome", true],
    ["支付重构 · pi", true],
    ["支付重构 · pi - Google Chrome", true],
    ["(2) 支付重构 · pi - Google Chrome", true],
    ["(12) pi - Microsoft Edge", true],
    ["支付重构· pi - Microsoft Edge", true],
    ["pi - Notepad", false],
    ["pi · 测试", false],
    ["测试 t1 · 支付重构 - Google Chrome", false],
    ["我的 pi - Google Chrome", false],
    ["", false],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(matchPiWindowTitle(raw), expected, `raw=${JSON.stringify(raw)}`);
    assert.equal(matchPiWindowTitle(raw, false, "pi"), expected, `prefix=pi raw=${JSON.stringify(raw)}`);
  }
});

test("matchPiWindowTitle：测试实例前缀只认 <prefix> 或 <prefix> · …，不拉正式实例或别的实例", () => {
  assert.equal(matchPiWindowTitle("测试 t1 - Google Chrome", false, "测试 t1"), true);
  assert.equal(matchPiWindowTitle("(3) 测试 t1 · 支付重构 - Google Chrome", false, "测试 t1"), true);
  assert.equal(matchPiWindowTitle("支付重构 · pi - Google Chrome", false, "测试 t1"), false);
  assert.equal(matchPiWindowTitle("pi - Google Chrome", false, "测试 t1"), false);
  assert.equal(matchPiWindowTitle("测试 t2 · 支付重构 - Google Chrome", false, "测试 t1"), false);
  assert.equal(matchPiWindowTitle("测试 t1 其它 - Google Chrome", false, "测试 t1"), false);
  assert.equal(matchPiWindowTitle("测试 t1 · 支付重构 - Google Chrome", true, "测试 t1"), true);
});

import fs from "node:fs";
import os from "node:os";
import { EventEmitter } from "node:events";
import { focusBrowserWindow } from "../src/auto-open-focus.ts";

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

function withPlatform(platform, fn) {
  const desc = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: platform });
  return Promise.resolve()
    .then(fn)
    .finally(() => Object.defineProperty(process, "platform", desc));
}

test("focusBrowserWindow：非 Windows 且未传 spawnFn 直接返回 false，不拉起 PowerShell", async () => {
  await withPlatform("darwin", async () => {
    assert.equal(await focusBrowserWindow({ timeoutMs: 50 }), false);
  });
  await withPlatform("linux", async () => {
    assert.equal(await focusBrowserWindow(), false);
  });
});

test("focusBrowserWindow：Windows 下写带 BOM 的 ps1，传对参数/env，退出码 0 且输出 OK 返回 true", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ao-test-"));
  try {
    await withPlatform("win32", async () => {
      let seenCmd = "";
      let seenArgs = [];
      let seenOpts = null;
      const child = fakeChild();
      const spawnFn = (cmd, args, opts) => {
        seenCmd = cmd;
        seenArgs = args;
        seenOpts = opts;
        setImmediate(() => {
          child.emit("exit", 0, null);
          setImmediate(() => {
            child.stdout.emit("data", Buffer.from("OK\r\n"));
            child.emit("close", 0, null);
          });
        });
        return child;
      };
      const ok = await focusBrowserWindow({
        windowTitlePrefix: "测试 t1",
        timeoutMs: 1800,
        spawnFn,
        stateDir: dir,
      });
      assert.equal(ok, true);
      assert.equal(seenCmd, "powershell.exe");
      assert.deepEqual(seenArgs.slice(0, 4), ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]);
      const scriptFile = seenArgs[4];
      assert.equal(path.dirname(scriptFile), dir);
      assert.ok(scriptFile.endsWith(".ps1"));
      const content = fs.readFileSync(scriptFile, "utf8");
      assert.equal(content.charCodeAt(0), 0xfeff);
      assert.ok(content.includes("AttachThreadInput"));
      assert.ok(content.includes("GetForegroundWindow"));
      assert.equal(seenOpts.windowsHide, true);
      assert.notEqual(seenOpts.detached, true);
      assert.deepEqual(seenOpts.stdio, ["ignore", "pipe", "pipe"]);
      assert.equal(seenOpts.env.PWC_AO_TITLE_PREFIX, "测试 t1");
      assert.equal(seenOpts.env.PWC_AO_TIMEOUT_MS, "1800");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("focusBrowserWindow：默认前缀取自 process.env.PI_WEB_WINDOW_TITLE，找不到窗口（退出码 2）返回 false", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ao-test-"));
  const prev = process.env.PI_WEB_WINDOW_TITLE;
  process.env.PI_WEB_WINDOW_TITLE = " 测试 default ";
  try {
    const child = fakeChild();
    let seenOpts = null;
    const spawnFn = (_cmd, _args, opts) => {
      seenOpts = opts;
      setImmediate(() => {
        child.stdout.emit("data", Buffer.from("NOT_FOREGROUND\n"));
        child.emit("exit", 2, null);
        child.emit("close", 2, null);
      });
      return child;
    };
    const ok = await focusBrowserWindow({ spawnFn, stateDir: dir, timeoutMs: 100 });
    assert.equal(ok, false);
    assert.equal(seenOpts.env.PWC_AO_TITLE_PREFIX, "测试 default");
  } finally {
    if (prev === undefined) delete process.env.PI_WEB_WINDOW_TITLE;
    else process.env.PI_WEB_WINDOW_TITLE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("focusBrowserWindow：spawn 触发 error、同步抛错、或卡死超预算都安全 resolve(false) 不 reject", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ao-test-"));
  try {
    const errChild = fakeChild();
    const onError = focusBrowserWindow({
      stateDir: dir,
      timeoutMs: 50,
      spawnFn: () => {
        setImmediate(() => errChild.emit("error", new Error("spawn ENOENT")));
        return errChild;
      },
    });
    assert.equal(await onError, false);

    assert.equal(
      await focusBrowserWindow({
        stateDir: dir,
        timeoutMs: 50,
        spawnFn: () => {
          throw new Error("sync boom");
        },
      }),
      false,
    );

    const hungChild = fakeChild();
    const t0 = Date.now();
    const hung = await focusBrowserWindow({
      stateDir: dir,
      timeoutMs: 80,
      spawnFn: () => hungChild,
    });
    assert.equal(hung, false);
    assert.equal(hungChild.killed, true);
    assert.ok(Date.now() - t0 < 5000, "应在 timeoutMs + 3s 护栏内收尾");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
