/**
 * WSL 文件读写出口（#1168）的桥端回归：
 *   1. 单元缝：`resolvePreviewPath` 把 `wsl://` 翻到宿主路径；`openPreview` 对外仍给虚拟
 *      `abs` / `root` / `rel`；表格与桌面出口的 grant 指向宿主文件；`readAttachableImage`
 *      与 reveal / open 的计划都把 `wsl://` 翻成宿主路径（不真拉起程序）。
 *   2. 真桥 HTTP：`/api/preview` + `/raw`（文本 / md / html 相对资源 / 图片 / 代码 / xlsx）、
 *      保存写回 fixture 文件、409 冲突与另存副本、表格端点、二进制下载与不可写、`/api/reveal`
 *      错误文案、`/api/image`、`/api/open` 对宿主路径的判定。
 *   3. 真桥 WS：`mkdir` / `mkfile` 落在 WSL 目录的 fixture 里，对外回虚拟路径。
 *
 * 先 `npm run build:bridge`（HTTP/WS 部分跑 `bridge/dist/index.js`），再 `node bridge/tests/wsl-io.mjs`。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { freePort } from "../../tools/free-port.mjs";
import { buildXlsx } from "./fixtures/make-xlsx.mjs";

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`FAIL ${name} — ${err?.message ?? err}`);
  }
};

const DISTRO = "Ubuntu-24.04";
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-wsl-io-"));
const HOST = path.join(scratch, "host");
const ROOT = path.join(REPO, ".scratch", "wsl-io");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const WORK = path.join(ROOT, "work");
const SID = "zz-wsl-io";
const DISTROS = `${DISTRO},docker-desktop,Debian 12,docker-desktop-data`;

const savedEnv = { PI_WSL_DISTROS: process.env.PI_WSL_DISTROS, PI_WSL_HOST_ROOT: process.env.PI_WSL_HOST_ROOT };
process.env.PI_WSL_HOST_ROOT = HOST;
process.env.PI_WSL_DISTROS = DISTROS;

const hostOf = (...segs) => path.join(HOST, DISTRO, ...segs);
const vpath = (...segs) => `wsl://${DISTRO}/${segs.join("/")}`;
const PROJ = ["home", "me", "proj"];
const V_PROJ = vpath(...PROJ);

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(path.join(SESSIONS, `--${SID}--`), { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(hostOf(...PROJ), { recursive: true });
fs.mkdirSync(path.join(HOST, "Debian 12", "root"), { recursive: true });

const at = new Date().toISOString();
const sessionRows = [
  { type: "session", version: 3, id: SID, timestamp: at, cwd: WORK },
  {
    type: "message",
    id: "m1",
    parentId: null,
    timestamp: at,
    message: { role: "user", content: [{ type: "text", text: "WSL 读写出口" }] },
  },
];
fs.writeFileSync(
  path.join(SESSIONS, `--${SID}--`, `${SID}.jsonl`),
  `${sessionRows.map((r) => JSON.stringify(r)).join("\n")}\n`,
);

// ---- fixture：WSL 宿主根下的 Ubuntu-24.04 文件树
const NOTES = vpath(...PROJ, "notes.md");
const PAGE = vpath(...PROJ, "page.html");
const SHOT = vpath(...PROJ, "shot.png");
const CODE = vpath(...PROJ, "code.ts");
const BOOK = vpath(...PROJ, "book.xlsx");
const BLOB = vpath(...PROJ, "blob.bin");
const LEGACY = vpath(...PROJ, "legacy.xls");
const NOTES_HOST = hostOf(...PROJ, "notes.md");
const BOOK_HOST = hostOf(...PROJ, "book.xlsx");
const LEGACY_HOST = hostOf(...PROJ, "legacy.xls");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const BLOB_BYTES = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00, 0x41, 0x42]);
fs.writeFileSync(NOTES_HOST, "# WSL 笔记\n\n第一行。\n", "utf8");
fs.writeFileSync(
  hostOf(...PROJ, "page.html"),
  '<!doctype html><link rel="stylesheet" href="style.css"><h1>WSL 页</h1>',
  "utf8",
);
fs.writeFileSync(hostOf(...PROJ, "style.css"), "body { background: rgb(1, 2, 3); }\n", "utf8");
fs.writeFileSync(hostOf(...PROJ, "pic.png"), PNG);
fs.writeFileSync(hostOf(...PROJ, "shot.png"), PNG);
fs.writeFileSync(hostOf(...PROJ, "code.ts"), "export const answer = 42;\n", "utf8");
fs.writeFileSync(BOOK_HOST, buildXlsx());
fs.writeFileSync(hostOf(...PROJ, "blob.bin"), BLOB_BYTES);
fs.writeFileSync(LEGACY_HOST, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]));
fs.writeFileSync(path.join(HOST, "Debian 12", "root", ".bashrc"), "export X=1\n", "utf8");

// ---------------------------------------------------------------- 单元缝

const { wslHostToVirtual, wslToHost } = await import("../src/wsl.ts");
const { openPreview, readAttachableImage, resolvePreviewPath } = await import("../src/preview.ts");
const { fileGrant } = await import("../src/sheet/index.ts");
const session = { cwd: WORK, file: null };

await check("resolvePreviewPath：wsl:// 在入口翻到宿主路径（含编码过的发行版名）", async () => {
  assert.equal(resolvePreviewPath(session, NOTES), NOTES_HOST);
  assert.equal(
    resolvePreviewPath(session, "wsl://Debian%2012/root/.bashrc"),
    path.join(HOST, "Debian 12", "root", ".bashrc"),
  );
});

await check("wslHostToVirtual：宿主路径 → 虚拟路径（根 / 深层 / 非 WSL 目录返回 null）", async () => {
  assert.equal(wslHostToVirtual(NOTES_HOST), NOTES);
  assert.equal(wslHostToVirtual(hostOf(...PROJ)), V_PROJ);
  assert.equal(wslHostToVirtual(path.join(HOST, DISTRO)), `wsl://${DISTRO}/`);
  assert.equal(wslHostToVirtual(path.join(WORK, "notes.md")), null);
  assert.equal(wslToHost(DISTRO, "/home/me/proj"), hostOf("home", "me", "proj"));
});

await check("openPreview：WSL md 对外给虚拟 abs/root/rel，token 仍可读 raw", async () => {
  const info = openPreview(session, NOTES);
  assert.equal(info.kind, "markdown");
  assert.equal(info.abs, NOTES);
  assert.equal(info.root, V_PROJ);
  assert.equal(info.rel, "notes.md");
  assert.equal(info.name, "notes.md");
  assert.equal(info.abs.includes(HOST), false, "对外 abs 不泄漏宿主路径");
  assert.equal(info.root.includes(HOST), false, "对外 root 不泄漏宿主路径");
  assert.ok(info.token);
});

await check("表格与桌面出口的 grant 指向宿主 fixture 文件（不是 wsl://）", async () => {
  const book = openPreview(session, BOOK);
  assert.equal(book.kind, "sheet");
  const bg = fileGrant(book.token);
  assert.ok(bg, "xlsx 应登记 grant");
  assert.equal(bg.abs, BOOK_HOST);
  const legacy = openPreview(session, LEGACY);
  assert.equal(legacy.kind, "binary");
  const lg = fileGrant(legacy.token);
  assert.ok(lg, "xls 应登记 /api/open 的 grant");
  assert.equal(lg.abs, LEGACY_HOST);
});

await check("readAttachableImage：WSL 图片翻到宿主路径读出字节", async () => {
  const img = readAttachableImage(SHOT);
  assert.equal(img.mime, "image/png");
  assert.deepEqual(img.data, PNG);
});

await check("revealPlan / openPlan：把 wsl:// 翻成宿主路径（不真拉起程序）", async () => {
  const { openPlan, revealPlan } = await import("../src/desktop-open.ts");
  const notesHost = NOTES_HOST;
  const projHost = hostOf(...PROJ);
  const rp = revealPlan(NOTES);
  assert.equal(rp.ok, true);
  if (process.platform === "win32") {
    assert.equal(rp.cmd, "explorer.exe");
    assert.deepEqual(rp.args, [`/select,${notesHost}`]);
  } else if (process.platform === "darwin") {
    assert.equal(rp.cmd, "open");
    assert.deepEqual(rp.args, ["-R", notesHost]);
  } else {
    assert.equal(rp.cmd, "xdg-open");
    assert.deepEqual(rp.args, [projHost]);
  }
  assert.match(rp.message, /wsl:\/\/Ubuntu-24\.04\/home\/me\/proj/);
  assert.equal(rp.message.includes(HOST), false, "提示文案不泄漏宿主路径");

  const miss = revealPlan(vpath(...PROJ, "missing.bin"));
  assert.equal(miss.ok, false);
  assert.match(miss.message, /文件不存在：wsl:\/\/Ubuntu-24\.04\/home\/me\/proj\/missing\.bin/);

  const op = openPlan(LEGACY);
  assert.equal(op.ok, true);
  assert.equal(op.args[0], LEGACY_HOST);
  assert.match(op.message, /wsl:\/\/Ubuntu-24\.04\/home\/me\/proj\/legacy\.xls/);
  assert.equal(op.message.includes(HOST), false, "提示文案不泄漏宿主路径");

  const opMiss = openPlan(vpath(...PROJ, "missing.xls"));
  assert.equal(opMiss.ok, false);
  assert.match(opMiss.message, /文件不存在：wsl:\/\/Ubuntu-24\.04\/home\/me\/proj\/missing\.xls/);
});

// ---------------------------------------------------------------- 真桥 HTTP + WS

const port = await freePort();
const BASE = `http://127.0.0.1:${port}`;
const bridgeEnv = {
  ...process.env,
  PI_WEB_PORT: String(port),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_AGENT_DIR: AGENT,
  PI_WSL_DISTROS: DISTROS,
  PI_WSL_HOST_ROOT: HOST,
};
delete bridgeEnv.PI_HOST_LINK;
delete bridgeEnv.PI_HOST_PID;
delete bridgeEnv.PI_WEB_LOOPBACK;
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], {
  cwd: REPO,
  env: bridgeEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not yet */
    }
    await sleep(150);
  }
  console.error(bridgeOut.join("").slice(-3000));
  throw new Error(`timeout waiting for ${label}`);
}

let cookie = "";
let ws = null;
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 15000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  const post = async (url, body) => {
    const res = await fetch(`${BASE}${url}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data };
  };
  const get = async (url) => {
    const res = await fetch(`${BASE}${url}`, { headers: { cookie } });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data };
  };
  const preview = (p) => post("/api/preview", { sessionId: SID, path: p });
  const rawUrl = (info) => `/raw/${info.token}/${info.rel}`;

  await check("预览 md：返回虚拟 abs/root/rel，/raw 给出正文且带 CSP sandbox", async () => {
    const p = await preview(NOTES);
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.equal(p.data.kind, "markdown");
    assert.equal(p.data.abs, NOTES);
    assert.equal(p.data.root, V_PROJ);
    assert.equal(p.data.rel, "notes.md");
    const raw = await fetch(`${BASE}${rawUrl(p.data)}`);
    assert.equal(raw.status, 200);
    assert.match(raw.headers.get("content-type") ?? "", /text\/plain/);
    assert.match(raw.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.equal(await raw.text(), "# WSL 笔记\n\n第一行。\n");
  });

  await check("预览 html + 相对资源：/raw 注入 navScript，相对 css/png 也能取到", async () => {
    const p = await preview(PAGE);
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.equal(p.data.kind, "html");
    assert.equal(p.data.navScript, true);
    const html = await fetch(`${BASE}${rawUrl(p.data)}`);
    assert.equal(html.status, 200);
    assert.match(await html.text(), /data-pi-nav/);
    const css = await fetch(`${BASE}/raw/${p.data.token}/style.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /text\/css/);
    assert.equal(await css.text(), "body { background: rgb(1, 2, 3); }\n");
    const img = await fetch(`${BASE}/raw/${p.data.token}/pic.png`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);
  });

  await check("预览图片 / 代码：kind 与 raw 字节 / 文本都对", async () => {
    const img = await preview(SHOT);
    assert.equal(img.status, 200);
    assert.equal(img.data.kind, "image");
    assert.equal(img.data.abs, SHOT);
    const raw = await fetch(`${BASE}${rawUrl(img.data)}`);
    assert.equal(raw.status, 200);
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), PNG);
    const code = await preview(CODE);
    assert.equal(code.status, 200);
    assert.equal(code.data.kind, "text");
    assert.equal(await (await fetch(`${BASE}${rawUrl(code.data)}`)).text(), "export const answer = 42;\n");
  });

  await check("预览 xlsx：kind sheet，/api/sheet/meta|window|edit 走 grant 的宿主路径并能写回", async () => {
    const before = fs.statSync(BOOK_HOST).mtimeMs;
    const p = await preview(BOOK);
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.equal(p.data.kind, "sheet");
    assert.equal(p.data.abs, BOOK);
    const meta = await post("/api/sheet/meta", { token: p.data.token });
    assert.equal(meta.status, 200, JSON.stringify(meta.data));
    assert.equal(meta.data.name, "销量");
    assert.equal(meta.data.sheets[0].name, "销量");
    const win = await post("/api/sheet/window", {
      token: p.data.token,
      sheet: "销量",
      r0: 0,
      r1: 5,
      c0: 0,
      c1: 3,
    });
    assert.equal(win.status, 200, JSON.stringify(win.data));
    const cellAt = (w, r, c) => w.rows.find((row) => row.r === r)?.cells.find((cell) => cell.c === c)?.t;
    assert.equal(cellAt(win.data, 0, 0), "地区");
    const edit = await post("/api/sheet/edit", {
      token: p.data.token,
      sheet: "销量",
      ops: [{ r: 1, c: 0, cell: { k: "s", t: "改过" } }],
    });
    assert.equal(edit.status, 200, JSON.stringify(edit.data));
    const win2 = await post("/api/sheet/window", {
      token: p.data.token,
      sheet: "销量",
      r0: 0,
      r1: 5,
      c0: 0,
      c1: 3,
    });
    assert.equal(win2.status, 200, JSON.stringify(win2.data));
    assert.equal(cellAt(win2.data, 1, 0), "改过");
    assert.ok(fs.statSync(BOOK_HOST).mtimeMs >= before, "宿主 fixture 文件被写回");
  });

  await check("保存：Ctrl+S 的 /api/save 写回宿主 fixture，响应 path 仍是虚拟路径", async () => {
    const p = await preview(NOTES);
    assert.equal(p.status, 200);
    const text = "# WSL 笔记\n\n改过了\n";
    const r = await post("/api/save", {
      sessionId: SID,
      path: p.data.abs,
      text,
      mtime: p.data.mtime,
      size: p.data.size,
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.path, NOTES, "响应路径是对外虚拟路径");
    assert.equal(fs.readFileSync(NOTES_HOST, "utf8"), text);
    assert.equal(typeof r.data.mtime, "number");
    const raw = await fetch(`${BASE}${rawUrl(p.data)}`);
    assert.equal(await raw.text(), text);
  });

  await check("保存冲突 409 与另存副本：原文件不动，副本落宿主 fixture 且能重新预览", async () => {
    const p = await preview(NOTES);
    assert.equal(p.status, 200);
    fs.writeFileSync(NOTES_HOST, "# WSL 笔记\n\npi 在我编辑时改的。\n", "utf8");
    const conflict = await post("/api/save", {
      sessionId: SID,
      path: p.data.abs,
      text: "我的版本\n",
      mtime: p.data.mtime,
      size: p.data.size,
    });
    assert.equal(conflict.status, 409, JSON.stringify(conflict.data));
    assert.match(conflict.data.error, /被改过了/);
    assert.equal(fs.readFileSync(NOTES_HOST, "utf8"), "# WSL 笔记\n\npi 在我编辑时改的。\n");
    const copy = await post("/api/save", {
      sessionId: SID,
      path: p.data.abs,
      text: "我的版本\n",
      mtime: p.data.mtime,
      size: p.data.size,
      copy: true,
    });
    assert.equal(copy.status, 200, JSON.stringify(copy.data));
    const copyVirtual = vpath(...PROJ, "notes.copy.md");
    assert.equal(copy.data.path, copyVirtual);
    assert.equal(fs.readFileSync(hostOf(...PROJ, "notes.copy.md"), "utf8"), "我的版本\n");
    assert.equal(fs.readFileSync(NOTES_HOST, "utf8"), "# WSL 笔记\n\npi 在我编辑时改的。\n");
    const cp = await preview(copy.data.path);
    assert.equal(cp.status, 200, JSON.stringify(cp.data));
    assert.equal(cp.data.abs, copyVirtual);
    assert.equal(cp.data.kind, "markdown");
  });

  await check("二进制文件：raw 可下载，/api/save 拒绝", async () => {
    const p = await preview(BLOB);
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.equal(p.data.kind, "binary");
    assert.equal(p.data.abs, BLOB);
    const raw = await fetch(`${BASE}${rawUrl(p.data)}`);
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get("content-type"), "application/octet-stream");
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), BLOB_BYTES);
    const save = await post("/api/save", {
      sessionId: SID,
      path: p.data.abs,
      text: "x",
      mtime: p.data.mtime,
      size: p.data.size,
    });
    assert.equal(save.status, 403);
  });

  await check("预览/保存的错误文案用虚拟路径，不泄漏宿主路径", async () => {
    const missing = await preview(vpath(...PROJ, "missing.md"));
    assert.equal(missing.status, 400);
    assert.match(missing.data.error, /文件不存在：wsl:\/\/Ubuntu-24\.04\/home\/me\/proj\/missing\.md/);
    assert.equal(missing.data.error.includes(HOST), false);
    const never = await post("/api/save", {
      sessionId: SID,
      path: vpath(...PROJ, "never-opened.md"),
      text: "x",
      mtime: 0,
      size: 0,
    });
    assert.equal(never.status, 403);
  });

  await check("/api/reveal 接受 wsl:// 并翻译（缺文件时错误文案是虚拟路径）", async () => {
    const r = await post("/api/reveal", { path: vpath(...PROJ, "missing.bin") });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /文件不存在：wsl:\/\/Ubuntu-24\.04\/home\/me\/proj\/missing\.bin/);
    assert.equal(r.data.error.includes(HOST), false);
  });

  await check("/api/image 接受 wsl://（附件弹层里的图片）", async () => {
    const res = await fetch(`${BASE}/api/image?path=${encodeURIComponent(SHOT)}`, { headers: { cookie } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
  });

  await check("/api/open：凭据指向宿主路径（把 host 文件换成同名目录后判「不是文件」而非「已不在原处」）", async () => {
    const p = await preview(LEGACY);
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.equal(p.data.kind, "binary");
    const oldMtime = fs.statSync(LEGACY_HOST).mtimeMs;
    fs.unlinkSync(LEGACY_HOST);
    fs.mkdirSync(LEGACY_HOST);
    fs.utimesSync(LEGACY_HOST, oldMtime / 1000, oldMtime / 1000);
    const r = await post("/api/open", { token: p.data.token });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.match(r.data.error, /不是文件：wsl:\/\/Ubuntu-24\.04\/home\/me\/proj\/legacy\.xls/);
    assert.equal(r.data.error.includes(HOST), false);
    const bad = await post("/api/open", { token: "forged-token" });
    assert.equal(bad.status, 403);
  });

  await check("WS mkdir / mkfile：在 WSL 目录下新建落到宿主 fixture，回虚拟路径", async () => {
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
    await new Promise((resolve, reject) => {
      ws.on("open", resolve);
      ws.on("error", reject);
    });
    const waitFrame = (type, reqId, ms = 8000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting ${type}`)), ms);
        const onMsg = (raw) => {
          let m;
          try {
            m = JSON.parse(String(raw));
          } catch {
            return;
          }
          if (m.type !== type || m.reqId !== reqId) return;
          clearTimeout(timer);
          ws.off("message", onMsg);
          resolve(m);
        };
        ws.on("message", onMsg);
      });
    const dirId = "mk-dir-1";
    const dirWait = waitFrame("mkdir.result", dirId);
    ws.send(JSON.stringify({ type: "mkdir", reqId: dirId, parent: V_PROJ, name: "新目录" }));
    const dirRes = await dirWait;
    assert.equal(dirRes.error, undefined, JSON.stringify(dirRes));
    assert.equal(dirRes.path, vpath(...PROJ, "新目录"));
    assert.ok(fs.statSync(hostOf(...PROJ, "新目录")).isDirectory());

    const fileId = "mk-file-1";
    const fileWait = waitFrame("mkfile.result", fileId);
    ws.send(JSON.stringify({ type: "mkfile", reqId: fileId, parent: V_PROJ, name: "new file.txt" }));
    const fileRes = await fileWait;
    assert.equal(fileRes.error, undefined, JSON.stringify(fileRes));
    assert.equal(fileRes.path, vpath(...PROJ, "new file.txt"));
    assert.equal(fs.statSync(hostOf(...PROJ, "new file.txt")).size, 0);

    const dupId = "mk-dir-2";
    const dupWait = waitFrame("mkdir.result", dupId);
    ws.send(JSON.stringify({ type: "mkdir", reqId: dupId, parent: V_PROJ, name: "新目录" }));
    const dupRes = await dupWait;
    assert.match(dupRes.error, /已经存在：wsl:\/\/Ubuntu-24\.04\/home\/me\/proj\/新目录/);
    assert.equal(dupRes.error.includes(HOST), false);

    const missId = "mk-dir-3";
    const missWait = waitFrame("mkdir.result", missId);
    ws.send(JSON.stringify({ type: "mkdir", reqId: missId, parent: vpath(...PROJ, "nope"), name: "a" }));
    const missRes = await missWait;
    assert.match(missRes.error, /上级目录不存在：wsl:\/\/Ubuntu-24\.04\/home\/me\/proj\/nope/);
    assert.equal(missRes.error.includes(HOST), false);
  });

  await check("/api/dirs 与 /api/stat 对 wsl:// 仍返回虚拟路径（回归）", async () => {
    const dirs = await get(`/api/dirs?page=1&path=${encodeURIComponent(V_PROJ)}&wsl=1`);
    assert.equal(dirs.status, 200);
    assert.equal(dirs.data.path, V_PROJ);
    assert.ok(dirs.data.entries.some((e) => e.name === "notes.md"));
    const stat = await get(`/api/stat?path=${encodeURIComponent(NOTES)}`);
    assert.equal(stat.data.kind, "file");
    assert.equal(stat.data.path, NOTES);
  });
} finally {
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  bridge.kill();
  try {
    fs.rmSync(ROOT, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch {
    /* Windows 偶尔占着文件 */
  }
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
