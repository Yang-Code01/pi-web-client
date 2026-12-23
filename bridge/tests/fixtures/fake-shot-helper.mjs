/**
 * 替身截屏助手（#1111 测试用，不是产品代码）。
 *
 * 模拟真 PowerShell 助手的形状：
 * - 常驻模式：读环境变量里的端口 / token / 首选热键 / 回退候选，往 stdout 打一行
 *   `PWC_SHOT_STATUS {"ready":true,"hotkey":"…"}`，然后一直活着等桥把进程收掉；
 * - `-CaptureNow`：立刻向桥的 `/api/scratch-shot/capture` 提交一张 1×1 PNG 后退出；
 * - `-Rect <x,y,w,h>`：和真助手的非交互真机探针同形，记录参数后提交同一张 PNG。
 *
 * 环境变量：
 * - FAKE_SHOT_LOG：每次启动 / 提交 / 就绪追加一行 JSON；
 * - FAKE_SHOT_FAIL_FILE：文件存在 → 模拟启动失败（打错误状态行并退 2）；
 * - FAKE_SHOT_CONTROL：JSON 里 `{ "occupied": "Ctrl+Shift+U" }` 时，首选被占 → 回传第一个回退键。
 */
import fs from "node:fs";

const args = process.argv.slice(2);
const rectIdx = args.indexOf("-Rect");
const rect = rectIdx >= 0 ? args[rectIdx + 1] ?? "" : "";
const mode = args.includes("-CaptureNow") ? "capture-now" : rect ? "rect" : "resident";
const env = process.env;
const logFile = env.FAKE_SHOT_LOG || "";
const note = (obj) => {
  if (!logFile) return;
  try {
    fs.appendFileSync(logFile, `${JSON.stringify({ at: Date.now(), pid: process.pid, ...obj })}\n`);
  } catch {
    /* 测试里读不到日志时由断言报失败，不在这里抛 */
  }
};
const port = env.PWC_SHOT_PORT || "";
const token = env.PWC_SHOT_TOKEN || "";
const preferred = env.PWC_SHOT_HOTKEY || "";
let fallbacks = [];
try {
  const parsed = JSON.parse(env.PWC_SHOT_FALLBACKS || "[]");
  if (Array.isArray(parsed)) fallbacks = parsed.map(String);
} catch {
  fallbacks = [];
}

note({
  t: "start",
  mode,
  args,
  rect,
  port,
  token,
  hotkey: preferred,
  fallbacks,
  parent: env.PWC_SHOT_PARENT || "",
});

const failFile = env.FAKE_SHOT_FAIL_FILE || "";
if (failFile && fs.existsSync(failFile)) {
  note({ t: "fail-injected", mode });
  process.stdout.write(`PWC_SHOT_STATUS ${JSON.stringify({ ready: false, error: "替身助手：启动失败（测试注入）" })}\n`);
  process.exit(2);
}

let actual = preferred;
const controlFile = env.FAKE_SHOT_CONTROL || "";
if (controlFile && fs.existsSync(controlFile)) {
  try {
    const ctrl = JSON.parse(fs.readFileSync(controlFile, "utf8"));
    if (ctrl?.occupied && String(ctrl.occupied).toLowerCase() === String(preferred).toLowerCase()) {
      actual = fallbacks[0] || preferred;
    }
  } catch {
    /* 坏控制文件当作没占键 */
  }
}

const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function postCapture() {
  const res = await fetch(`http://127.0.0.1:${port}/api/scratch-shot/capture`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-pwc-shot-token": token },
    body: JSON.stringify({ image: { data: TINY_PNG, mimeType: "image/png" } }),
  });
  const text = await res.text();
  note({ t: "post", status: res.status, body: text.slice(0, 200) });
  if (!res.ok) process.exitCode = 1;
}

if (mode === "capture-now" || mode === "rect") {
  await postCapture();
  process.exit(process.exitCode ?? 0);
} else {
  process.stdout.write(`PWC_SHOT_STATUS ${JSON.stringify({ ready: true, hotkey: actual })}\n`);
  note({ t: "ready", hotkey: actual });
  const parent = Number(env.PWC_SHOT_PARENT || 0);
  if (parent) {
    setInterval(() => {
      try {
        process.kill(parent, 0);
      } catch {
        process.exit(0);
      }
    }, 1500).unref?.();
  }
  setInterval(() => {}, 1000);
}
