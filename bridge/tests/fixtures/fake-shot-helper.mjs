/**
 * 替身截屏助手（#1111 测试用，不是产品代码）。
 *
 * 模拟真 PowerShell 助手的形状：
 * - 常驻模式：读环境变量里的端口 / token / 首选热键 / 回退候选，往 stdout 打一行
 *   `PWC_SHOT_STATUS {"ready":true,"hotkey":"…"}`，然后一直活着等桥把进程收掉；
 * - `-CaptureNow`：向桥的 `/api/scratch-shot/capture` 提交一张 1×1 PNG 后退出；
 * - `-Rect <x,y,w,h>`：和真助手的非交互真机探针同形，记录参数后提交同一张 PNG。
 *
 * 环境变量：
 * - FAKE_SHOT_LOG：每次启动 / 提交 / 就绪追加一行 JSON；
 * - FAKE_SHOT_FAIL_FILE：文件存在 → 模拟启动失败（打错误状态行并退 2）；
 * - FAKE_SHOT_CONTROL：JSON 控制行为（每次触发前重读，测试中途改文件即时生效）：
 *   - `occupied`：字符串，等于首选热键时模拟首选被占 → 回传第一个回退键；
 *   - `occupiedAll`：true → 所有候选热键被占，打 ready:false 并退出（仅常驻）；
 *   - `pipeTrigger`：true → 常驻助手监听 `PWC_SHOT_PIPE` 命名管道，收到 `capture` 就 POST 一张截图并回 `ok`；
 *   - `captureDelayMs`：数字，`-CaptureNow` 延迟多少毫秒再 POST（测「框选途中关开关」）；
 *   - `sendJpeg`：true → 改发 1×1 JPEG（测 mimeType 为 image/jpeg）。
 */
import fs from "node:fs";
import net from "node:net";

const args = process.argv.slice(2);
const rectIdx = args.indexOf("-Rect");
const rect = rectIdx >= 0 ? args[rectIdx + 1] ?? "" : "";
const mode = args.includes("-CaptureNow") ? "capture-now" : rect ? "rect" : "resident";
const env = process.env;
const logFile = env.FAKE_SHOT_LOG || "";
const controlFile = env.FAKE_SHOT_CONTROL || "";

const readControl = () => {
  if (!controlFile || !fs.existsSync(controlFile)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(controlFile, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

const note = (obj) => {
  if (!logFile) return;
  try {
    fs.appendFileSync(logFile, `${JSON.stringify({ at: Date.now(), pid: process.pid, ...obj })}\n`);
  } catch {
    /* 测试里读不到日志时由断言报失败，不在这里抛 */
  }
};
process.on("exit", (code) => note({ t: "exit", mode, code }));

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

const initialCtrl = readControl();
if (mode === "resident" && initialCtrl.occupiedAll === true) {
  note({ t: "all-occupied", mode });
  process.stdout.write(
    `PWC_SHOT_STATUS ${JSON.stringify({ ready: false, error: "热键注册失败：所有候选键都被占用" })}\n`,
  );
  process.exit(1);
}

let actual = preferred;
if (initialCtrl.occupied && String(initialCtrl.occupied).toLowerCase() === String(preferred).toLowerCase()) {
  actual = fallbacks[0] || preferred;
}

const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const TINY_JPEG =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

let uploading = false;
async function postCapture(source = "direct") {
  if (uploading) return;
  uploading = true;
  try {
    const ctrl = readControl();
    const image =
      ctrl.sendJpeg === true ? { data: TINY_JPEG, mimeType: "image/jpeg" } : { data: TINY_PNG, mimeType: "image/png" };
    if (ctrl.captureFailMessage) {
      const message = String(ctrl.captureFailMessage);
      note({ t: "capture-fail-injected", message });
      process.stdout.write(
        `PWC_SHOT_EVENT ${JSON.stringify({ type: "capture-error", message })}\n`,
      );
      if (source === "direct") {
        process.exitCode = 1;
        process.exit(1);
      }
      return;
    }
    const res = await fetch(`http://127.0.0.1:${port}/api/scratch-shot/capture`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pwc-shot-token": token },
      body: JSON.stringify({ image }),
    });
    const text = await res.text();
    note({ t: "post", source, status: res.status, body: text.slice(0, 200) });
    if (!res.ok) {
      let detail = "";
      try {
        detail = String(JSON.parse(text)?.text ?? "");
      } catch {
        /* 非 JSON 响应正文 */
      }
      process.stdout.write(
        `PWC_SHOT_EVENT ${JSON.stringify({ type: "capture-error", message: `上传被拒绝（HTTP ${res.status}）${detail ? `：${detail}` : ""}` })}\n`,
      );
      if (source === "direct") {
        process.exitCode = 1;
        process.exit(1);
      }
    }
  } catch (err) {
    note({ t: "post-error", source, error: String(err?.message ?? err) });
    if (source === "direct") process.exitCode = 1;
  } finally {
    uploading = false;
  }
}

if (mode === "capture-now" || mode === "rect") {
  const delay = Number(readControl().captureDelayMs || 0);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  await postCapture("direct");
  process.exit(process.exitCode ?? 0);
} else {
  process.stdout.write(`PWC_SHOT_STATUS ${JSON.stringify({ ready: true, hotkey: actual })}\n`);
  note({ t: "ready", hotkey: actual });
  const pipePath = env.PWC_SHOT_PIPE || "";
  if (pipePath && readControl().pipeTrigger === true) {
    try {
      if (!pipePath.startsWith("\\\\.\\pipe\\")) fs.rmSync(pipePath, { force: true });
      const server = net.createServer((socket) => {
        socket.on("error", () => {});
        let buf = "";
        socket.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          if (!buf.includes("\n")) return;
          note({ t: "pipe-trigger", mode });
          try {
            socket.end("ok");
          } catch {
            /* 客户端不等回包 */
          }
          void postCapture("pipe");
        });
      });
      server.on("error", (err) => note({ t: "pipe-error", error: String(err?.message ?? err) }));
      server.listen(pipePath, () => note({ t: "pipe-listening", pipe: pipePath }));
    } catch (err) {
      note({ t: "pipe-error", error: String(err?.message ?? err) });
    }
  }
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
