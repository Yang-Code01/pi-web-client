/**
 * 截屏问 Windows 真机探针（#1111，不进 CI：要真实桌面显示，不点鼠标）。
 *
 *   npm run build:bridge && node --experimental-strip-types probes/scratch-shot-win.mjs [--rect x,y,w,h]
 *
 * 跑的是**真桥 + 真 PowerShell 助手 + 桩 pi**（隔离临时状态目录，不碰 `~/.pi/agent`、不碰正式桥）：
 *   1. 桥拉起常驻 PowerShell 助手 → 等 `scratch.shot` 快照 `status.state === "running"`；
 *   2. 另起 `powershell -File <桥写的 .ps1> -Rect x,y,w,h` 非交互截一块真屏 → 压缩 JPEG → POST 回**同一个真桥**；
 *   3. 核对 `PWC_SHOT_RESULT` 长边 ≤ 2048、JPEG 实际 SOF 尺寸与字节数一致、桥的随手问（桩 pi）收到带 `image/jpeg` 的 prompt。
 *
 * 锁屏 / 无活动显示时 `BitBlt` 会报 `handle is invalid` / `句柄无效`：脚本如实打印 SKIP（退出码 2），
 * 不把它伪装成通过。overlay 拖选 / Esc、全局热键撞键、浏览器窗口拉到前台仍按下面清单人工复核：
 *   1. 起隔离桥（.pi/skills/pi-web-client-test-dev），随手问 → 截屏开关打开；
 *   2. 切到别的应用按 Ctrl+Shift+U：逐屏遮罩出现、拖选有蓝框、Esc 取消、松手后随手问收到图；
 *   3. 点「试一下」：弹同款遮罩；状态胶囊与失败提示见截屏问设置小浮层。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { WebSocket } from "ws";
import { REPO } from "../tools/paths.mjs";
import { freePort } from "../tools/free-port.mjs";

if (process.platform !== "win32") {
  console.error("真机探针只在 Windows 上跑。");
  process.exit(2);
}
const DIST = path.join(REPO, "bridge", "dist", "index.js");
if (!fs.existsSync(DIST)) {
  console.error("缺少 bridge/dist/index.js，先跑 `npm run build:bridge`。");
  process.exit(2);
}

const argv = process.argv.slice(2);
const rectIdx = argv.indexOf("--rect");
const rectArg =
  rectIdx >= 0
    ? (argv[rectIdx + 1] ?? "8,8,240,150")
    : (argv.find((a) => a.startsWith("--rect="))?.slice(7) ?? "8,8,240,150");
if (!/^\d+,\d+,\d+,\d+$/.test(rectArg)) {
  console.error(`--rect 格式应为 x,y,w,h：${rectArg}`);
  process.exit(2);
}

const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-shot-probe-"));
const STATE = path.join(OUT, "state");
const AGENT = path.join(OUT, "agent");
const PI_LOG = path.join(OUT, "fake-pi.jsonl");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const PASS = "scratch-shot-probe-pass";
const TOKEN = "scratch-shot-probe-token";
const PROMPT = `真机探针提示词 ${Date.now()}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => !k.startsWith("PI_") && !k.startsWith("PWC_SHOT_") && !k.startsWith("FAKE_PI_"),
  ),
);

const fail = (msg) => {
  console.error(`FAIL ${msg}`);
  process.exitCode = 1;
};
const ok = (msg) => console.log(`ok   ${msg}`);

/** 解析 JPEG SOF0/1/2/… 里的实际像素宽高（不信助手自报的数字）。 */
function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

const piLines = () =>
  fs.existsSync(PI_LOG)
    ? fs
        .readFileSync(PI_LOG, "utf8")
        .split("\n")
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line)];
          } catch {
            return [];
          }
        })
    : [];

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  let last = "";
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      last = String(err?.message ?? err);
    }
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${what}${last ? ` (${last})` : ""}`);
}

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
let bridgeLog = "";
// 先用桥的 `--passphrase` 子命令给隔离状态目录设一个已知口令（不碰 `~/.pi`）。
await new Promise((resolve, reject) => {
  const p = spawn(process.execPath, [DIST, "--passphrase", PASS], {
    cwd: REPO,
    windowsHide: true,
    stdio: "ignore",
    env: { ...cleanEnv, PI_WEB_STATE: STATE },
  });
  p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`--passphrase 退出码 ${code}`))));
  p.on("error", reject);
});

const bridge = spawn(process.execPath, [DIST], {
  cwd: REPO,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...cleanEnv,
    PI_WEB_STATE: STATE,
    PI_WEB_PORT: String(PORT),
    PI_WEB_HOST: "127.0.0.1",
    PI_WEB_TUNNEL: "0",
    PI_WEB_WHATS_NEW: "0",
    PI_PEER: "0",
    PI_WEB_ROOT: path.join(REPO, "web", "dist"),
    PI_AGENT_DIR: AGENT,
    PI_BIN: FAKE_PI,
    FAKE_PI_LOG: PI_LOG,
    FAKE_PI_IMAGE_BYTES: "1",
    PI_WEB_SCRATCH_SHOT_TOKEN: TOKEN,
    PI_WEB_SCRATCH_SHOT_OPEN: "0",
  },
});
bridge.stdout.on("data", (b) => (bridgeLog += b.toString()));
bridge.stderr.on("data", (b) => (bridgeLog += b.toString()));

let ws = null;
const seen = [];
async function stopBridge() {
  try {
    ws?.close();
  } catch {
    /* already closed */
  }
  if (bridge.exitCode === null) {
    const exited = new Promise((r) => bridge.once("exit", r));
    bridge.kill();
    await Promise.race([exited, sleep(8000)]);
    if (bridge.exitCode === null) bridge.kill("SIGKILL");
  }
}

try {
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "真桥 healthz");
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  if (!login.ok || !cookie) throw new Error(`登录失败：HTTP ${login.status}`);

  ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } });
  ws.on("message", (buf) => seen.push(JSON.parse(buf.toString())));
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  await until(() => seen.some((m) => m.type === "hello"), 10000, "hello");
  const send = (obj) => ws.send(JSON.stringify(obj));
  const snapshot = () => {
    const mark = seen.length;
    send({ type: "scratch.shot.get" });
    return until(() => seen.slice(mark).find((m) => m.type === "scratch.shot"), 5000, "scratch.shot 快照");
  };
  const setShot = (patch) =>
    new Promise((resolve, reject) => {
      const mark = seen.length;
      const timer = setTimeout(() => reject(new Error("scratch.shot.set 超时")), 15000);
      const tick = setInterval(() => {
        const hit = seen
          .slice(mark)
          .find(
            (m) =>
              m.type === "scratch.shot" && m.config?.enabled === patch.enabled && m.config?.prompt === patch.prompt,
          );
        const err = seen.slice(mark).find((m) => m.type === "scratch.shot.error");
        if (hit || err) {
          clearInterval(tick);
          clearTimeout(timer);
          if (err) reject(new Error(`set 被拒：${JSON.stringify(err)}`));
          else resolve(hit);
        }
      }, 50);
      send({ type: "scratch.shot.set", patch });
    });

  const enabledSnap = await setShot({ enabled: true, prompt: PROMPT });
  ok("配置已写入真桥并开启截屏问");
  const running =
    enabledSnap.status?.state === "running"
      ? enabledSnap
      : await until(
          async () => {
            const s = await snapshot();
            return s.status?.state === "running" ? s : null;
          },
          20000,
          "常驻 PowerShell 助手 running",
        );
  ok(`真 PowerShell 常驻助手 running（热键 ${running.status.actualHotkey}）`);

  // -Rect 是一次性进程，与常驻助手互不干扰；-Rect 上传要求 config.enabled === true，所以保持开启。
  const ps1 = path.join(STATE, "scratch-shot-helper.ps1");
  await until(() => fs.existsSync(ps1), 5000, "桥写出的 .ps1");
  const beforePi = piLines().length;
  const cap = await new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", ps1, "-Rect", rectArg],
      {
        windowsHide: true,
        env: {
          ...cleanEnv,
          PWC_SHOT_PORT: String(PORT),
          PWC_SHOT_TOKEN: TOKEN,
          PWC_SHOT_PARENT: String(process.pid),
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b) => (stdout += b.toString()));
    child.stderr.on("data", (b) => (stderr += b.toString()));
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });

  const capText = `${cap.stderr}\n${cap.stdout}`;
  if (cap.code !== 0 && /handle is invalid|句柄无效/i.test(capText)) {
    console.log(
      `SKIP 当前桌面锁屏或无活动显示（${cap.stderr.trim().split("\n")[0] || cap.stdout.trim().split("\n")[0]}）—— 请在解锁的 Windows 桌面上重跑`,
    );
    process.exitCode = 2;
  } else {
    if (cap.code !== 0) throw new Error(`-Rect 退出码 ${cap.code}：${cap.stderr || cap.stdout}`);
    const resultLine = cap.stdout.split(/\r?\n/).find((l) => l.startsWith("PWC_SHOT_RESULT "));
    if (!resultLine) throw new Error(`没看到 PWC_SHOT_RESULT：${cap.stdout || cap.stderr}`);
    const result = JSON.parse(resultLine.slice("PWC_SHOT_RESULT ".length));
    if (
      result.ok !== true ||
      !(result.width > 0) ||
      !(result.height > 0) ||
      Math.max(result.width, result.height) > 2048
    ) {
      fail(`PWC_SHOT_RESULT 长边超标或字段不对：${resultLine}`);
    } else {
      ok(`PWC_SHOT_RESULT 尺寸 ${result.width}×${result.height}（长边 ≤ 2048），JPEG ${result.bytes} 字节`);
    }

    const promptHit = await until(
      () =>
        piLines()
          .slice(beforePi)
          .find(
            (l) => l.t === "prompt" && l.text === PROMPT && Array.isArray(l.images) && l.images.includes("image/jpeg"),
          ),
      15000,
      "随手问（桩 pi）收到带 image/jpeg 的提示词",
    );
    const b64 = promptHit.imagesData?.[0] ?? "";
    const bytes = Buffer.from(b64, "base64");
    const dim = jpegSize(bytes);
    if (dim && dim.width === result.width && dim.height === result.height && bytes.length === result.bytes) {
      ok(
        `随手问收到真 JPEG：解码 ${dim.width}×${dim.height}、${bytes.length} 字节，与 PWC_SHOT_RESULT 一致且带 image/jpeg`,
      );
    } else {
      fail(`随手问收到的 JPEG 与上报不一致：SOF=${JSON.stringify(dim)} bytes=${bytes.length} result=${resultLine}`);
    }
  }

  await setShot({ enabled: false, prompt: PROMPT });
} catch (err) {
  fail(err?.stack || String(err));
  const tail = bridgeLog.split("\n").slice(-15).join("\n");
  if (tail.trim()) console.error(`桥日志末尾：\n${tail}`);
} finally {
  await stopBridge();
  fs.rmSync(OUT, { recursive: true, force: true });
}
