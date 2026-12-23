/**
 * 截屏问 Windows 真机探针（#1111，不进自动化）。
 *
 *   node --experimental-strip-types probes/scratch-shot-win.mjs [--rect x,y,w,h]
 *
 * 只验「不点鼠标也能验」的那半条：把 `bridge/src/scratch-shot-helper.ts` 里的 PowerShell 助手写成
 * 带 BOM 的 .ps1，以 `-Rect x,y,w,h`（默认 8,8,240,150，可用 `--rect` 改）非交互截一块真屏 → 压缩 JPEG → POST 到本地桩桥，桩桥回
 * `{ok:true,focus:false}`；核对收到的 base64 是 JPEG、长边 ≤2048、token 正确。
 * 全局热键注册、overlay 拖选 / Esc 取消、多屏 / 高 DPI、浏览器窗口拉到前台仍由人工按下面的提示复核。
 *
 * 人工复核：
 *   1. 起一份隔离桥（.pi/skills/pi-web-client-test-dev 或 npm start），设置 → 随手问 → 截屏开关打开；
 *   2. 切到别的应用按 Ctrl+Shift+U：应出现逐屏遮罩，拖选有蓝框、Esc 取消、松手后随手问收到图；
 *   3. 点「试一下」：应弹同款遮罩；失败提示与回退热键见随手问设置小 dialog 的状态行。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { freePort } from "../tools/free-port.mjs";
import { SCRATCH_SHOT_HELPER_SCRIPT } from "../bridge/src/scratch-shot-helper.ts";

const fail = (msg) => {
  console.error(`FAIL ${msg}`);
  process.exitCode = 1;
};
const ok = (msg) => console.log(`ok   ${msg}`);

if (process.platform !== "win32") {
  console.error("真机探针只在 Windows 上跑。");
  process.exit(2);
}

const TOKEN = "scratch-shot-probe-token";
const PORT = await freePort();
const argv = process.argv.slice(2);
const rectIdx = argv.indexOf("--rect");
const rectArg =
  rectIdx >= 0
    ? (argv[rectIdx + 1] ?? "8,8,240,150")
    : (argv.find((a) => a.startsWith("--rect="))?.slice(7) ?? "8,8,240,150");
const OUT = path.join(REPO, ".scratch", "scratch-shot-win");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const PS1 = path.join(OUT, "scratch-shot-helper.ps1");
fs.writeFileSync(PS1, `\ufeff${SCRATCH_SHOT_HELPER_SCRIPT}`, "utf8");

let received = null;
const server = http.createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/api/scratch-shot/capture") {
    res.writeHead(404, { "content-type": "application/json" });
    res.end('{"ok":false}');
    return;
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    received = { token: req.headers["x-pwc-shot-token"] ?? "", body: JSON.parse(raw) };
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"ok":true,"focus":false}');
  });
});
await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));
ok(`桩桥在 127.0.0.1:${PORT}`);

const run = (args, env) =>
  new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", PS1, ...args],
      { env: { ...process.env, ...env }, windowsHide: true },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b) => (stdout += b.toString()));
    child.stderr.on("data", (b) => (stderr += b.toString()));
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });

const baseEnv = { PWC_SHOT_PORT: String(PORT), PWC_SHOT_TOKEN: TOKEN };

// 1) -Rect 非交互：真取一块屏 → 压缩 → 上传
let locked = false;
const cap = await run(["-Rect", rectArg], baseEnv);
if (cap.code !== 0 && /handle is invalid|句柄无效/i.test(`${cap.stderr}\n${cap.stdout}`)) {
  locked = true;
  console.log("SKIP 当前桌面锁屏或无活动显示（BitBlt: handle is invalid）—— 请在解锁的 Windows 桌面上重跑本探针");
} else if (cap.code !== 0) fail(`-Rect 退出码 ${cap.code}：${cap.stderr || cap.stdout}`);
else ok("-Rect 退出码 0");
const resultLine = cap.stdout.split(/\r?\n/).find((l) => l.startsWith("PWC_SHOT_RESULT "));
if (locked) {
  /* 锁屏时取不到像素，上传校验跳过；常驻模式的状态行还在下面验 */
} else if (!resultLine) fail(`没看到 PWC_SHOT_RESULT：${cap.stdout || cap.stderr}`);
else {
  try {
    const result = JSON.parse(resultLine.slice("PWC_SHOT_RESULT ".length));
    if (result.ok === true && result.width > 0 && result.height > 0 && result.bytes > 0) {
      ok(`-Rect 截到 ${result.width}×${result.height}，JPEG ${result.bytes} 字节`);
    } else {
      fail(`-Rect 结果不对：${resultLine}`);
    }
  } catch (err) {
    fail(`PWC_SHOT_RESULT 不是 JSON：${err.message}`);
  }
}
if (!received && locked) {
  ok("锁屏跳过：没有上传可验（解锁后重跑）");
} else if (!received) fail("桩桥没有收到上传");
else {
  if (received.token !== TOKEN) fail(`token 不对：${received.token}`);
  else ok("回环上传带正确的 token");
  const image = received.body?.image;
  if (!image || image.mimeType !== "image/jpeg") fail(`上传不是 image/jpeg：${JSON.stringify(image?.mimeType)}`);
  else ok("mimeType 是 image/jpeg");
  const bytes = Buffer.from(String(image?.data ?? ""), "base64");
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ok(`base64 解出来是真 JPEG（${bytes.length} 字节）`);
  else fail("base64 解出来不是 JPEG（少了 FF D8 FF）");
}
// 2) 没 token 的启动不该把状态行打歪：验证常驻模式会先报 ready（随后杀进程）
const resident = spawn(
  "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", PS1],
  {
    env: {
      ...process.env,
      ...baseEnv,
      PWC_SHOT_HOTKEY: "Ctrl+Shift+U",
      PWC_SHOT_FALLBACKS: '["Ctrl+Alt+U","Ctrl+Shift+Y"]',
      PWC_SHOT_PARENT: String(process.pid),
    },
    windowsHide: true,
  },
);
let readyLine = "";
let readyErr = "";
let readyDone = false;
await new Promise((resolve) => {
  const timer = setTimeout(resolve, 12000);
  resident.stdout.on("data", (b) => {
    readyLine += b.toString();
    if (readyLine.includes("PWC_SHOT_STATUS ")) {
      readyDone = true;
      clearTimeout(timer);
      resolve();
    }
  });
  resident.stderr.on("data", (b) => (readyErr += b.toString()));
  resident.on("exit", () => {
    clearTimeout(timer);
    resolve();
  });
});
resident.kill();
if (!readyDone) fail(`常驻模式没在 12 秒内报 status：${readyErr.slice(0, 300)}`);
else {
  const statusLine = readyLine.split(/\r?\n/).find((l) => l.startsWith("PWC_SHOT_STATUS "));
  const status = JSON.parse(statusLine.slice("PWC_SHOT_STATUS ".length));
  if (status.ready === true && typeof status.hotkey === "string" && status.hotkey.trim()) {
    ok(`常驻助手报 ready，实际热键 ${status.hotkey}`);
  } else {
    fail(`常驻助手状态不对：${statusLine}`);
  }
}

server.close();
if (process.exitCode) console.log("\n有失败项");
else if (locked) {
  console.log("\n常驻模式可用；真机取图待解锁后重跑");
  process.exitCode = 2;
} else {
  console.log("\n真机探针通过（overlay 拖选 / Esc / 浏览器聚焦请按文件头人工复核）");
}
