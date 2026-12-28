/**
 * WSL 虚拟路径与发行版发现（#1165）的桥端回归：
 *   1. 纯函数：`wsl://` 解析 / 格式化 / UNC 归一、宿主路径翻译（`PI_WSL_HOST_ROOT`）、
 *      UTF-16LE 的 `wsl.exe -l -q` 输出解码与 `docker-*` 过滤、`PI_WSL_DISTROS` 覆盖。
 *   2. 真桥 HTTP：`/api/dirs` 只在带 `wsl=1` 时返回发行版（不带时零开销、无字段）；
 *      `docker-*` 被过滤；`wsl://<发行版>/` 翻到 fixture 宿主根并对外仍是虚拟路径；
 *      `/api/stat` 对虚拟路径判目录 / 文件 / 不存在。
 *
 * 先 `npm run build:bridge`（HTTP 部分跑 `bridge/dist/index.js`），再 `node bridge/tests/wsl-dirs.mjs`。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../../tools/paths.mjs";
import { freePort } from "../../tools/free-port.mjs";
import {
  clearWslDistroCache,
  filterDistros,
  formatWslPath,
  listWslDistros,
  normalizeWslInput,
  parseWslOutput,
  parseWslPath,
  wslHostRoot,
  wslParent,
  wslToHost,
} from "../src/wsl.ts";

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

const savedEnv = {
  PI_WSL_DISTROS: process.env.PI_WSL_DISTROS,
  PI_WSL_HOST_ROOT: process.env.PI_WSL_HOST_ROOT,
};
const restoreEnv = () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
};
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-wsl-dirs-"));
const host = path.join(scratch, "host");
process.env.PI_WSL_HOST_ROOT = host;
delete process.env.PI_WSL_DISTROS;
clearWslDistroCache();

// ---------------------------------------------------------------- 纯函数：虚拟路径

await check("解析 wsl://：根、深层目录、编码过的发行版名", async () => {
  assert.deepEqual(parseWslPath("wsl://Ubuntu-24.04/"), { distro: "Ubuntu-24.04", linuxPath: "/" });
  assert.deepEqual(parseWslPath("wsl://Ubuntu-24.04/home/me"), {
    distro: "Ubuntu-24.04",
    linuxPath: "/home/me",
  });
  assert.deepEqual(parseWslPath("wsl://Debian%2012/etc/hosts"), { distro: "Debian 12", linuxPath: "/etc/hosts" });
  assert.equal(parseWslPath("C:\\work"), null);
  assert.equal(parseWslPath(""), null);
});

await check("格式化 wsl://：根保留末尾斜杠，发行版名 URL 编码", async () => {
  assert.equal(formatWslPath("Ubuntu-24.04", "/"), "wsl://Ubuntu-24.04/");
  assert.equal(formatWslPath("Debian 12", "/home/me"), "wsl://Debian%2012/home/me");
  assert.equal(formatWslPath("Ubuntu-24.04", ""), "wsl://Ubuntu-24.04/");
});

await check("UNC → wsl:// 归一：wsl.localhost 与旧的 wsl$ 都认", async () => {
  assert.equal(normalizeWslInput("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me"), "wsl://Ubuntu-24.04/home/me");
  assert.equal(normalizeWslInput("\\\\wsl$\\Ubuntu-24.04\\"), "wsl://Ubuntu-24.04/");
  assert.equal(normalizeWslInput("wsl://Ubuntu-24.04/home/me"), "wsl://Ubuntu-24.04/home/me");
  assert.equal(normalizeWslInput("C:\\work"), null);
});

await check("宿主路径翻译走 PI_WSL_HOST_ROOT，父级是虚拟路径、根回此电脑", async () => {
  assert.equal(wslHostRoot(), host);
  assert.equal(wslToHost("Ubuntu-24.04", "/"), path.join(host, "Ubuntu-24.04"));
  assert.equal(wslToHost("Ubuntu-24.04", "/home/me"), path.join(host, "Ubuntu-24.04", "home", "me"));
  assert.equal(wslParent("Ubuntu-24.04", "/home/me"), "wsl://Ubuntu-24.04/home");
  assert.equal(wslParent("Ubuntu-24.04", "/home"), "wsl://Ubuntu-24.04/");
  assert.equal(wslParent("Ubuntu-24.04", "/"), "");
});

await check("wsl.exe -l -q 的 UTF-16LE 输出（带 BOM / CRLF）解码并过滤 docker-*", async () => {
  const text = "Ubuntu-24.04\r\ndocker-desktop\r\nDocker-Desktop-Data\r\nDebian 12\r\n";
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
  assert.deepEqual(parseWslOutput(bytes), ["Ubuntu-24.04", "docker-desktop", "Docker-Desktop-Data", "Debian 12"]);
  assert.deepEqual(filterDistros(parseWslOutput(bytes)), ["Ubuntu-24.04", "Debian 12"]);
});

await check("PI_WSL_DISTROS 覆盖列表：跳过 wsl.exe，仍过滤 docker-* 并去重", async () => {
  process.env.PI_WSL_DISTROS = "Ubuntu-24.04, docker-desktop ,Debian 12,,Ubuntu-24.04,docker-desktop-data";
  clearWslDistroCache();
  assert.deepEqual(await listWslDistros(), ["Ubuntu-24.04", "Debian 12"]);
});

// ---------------------------------------------------------------- 真桥 HTTP

fs.mkdirSync(path.join(host, "Ubuntu-24.04", "home", "me", "proj", "sub"), { recursive: true });
fs.mkdirSync(path.join(host, "Ubuntu-24.04", "etc"), { recursive: true });
fs.mkdirSync(path.join(host, "Debian 12", "root"), { recursive: true });
fs.writeFileSync(path.join(host, "Ubuntu-24.04", "version.txt"), "24.04\n");
fs.writeFileSync(path.join(host, "Ubuntu-24.04", "home", "me", "proj", "file.txt"), "hello wsl\n");
fs.writeFileSync(path.join(host, "Ubuntu-24.04", "etc", "hosts"), "127.0.0.1 localhost\n");

process.env.PI_WSL_DISTROS = "Ubuntu-24.04,docker-desktop,Debian 12,docker-desktop-data";

const ROOT = path.join(REPO, ".scratch", "wsl-dirs");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(path.join(AGENT, "sessions"), { recursive: true });
fs.mkdirSync(STATE, { recursive: true });

const port = await freePort();
const BASE = `http://127.0.0.1:${port}`;
const bridgeEnv = {
  ...process.env,
  PI_WEB_PORT: String(port),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_AGENT_DIR: AGENT,
  PI_WSL_DISTROS: "Ubuntu-24.04,docker-desktop,Debian 12,docker-desktop-data",
  PI_WSL_HOST_ROOT: host,
};
// 从正在跑的 pi 会话里起测试时，父进程会带着壳的连接缝；不剥掉就会去连正式壳而不是自己听端口。
delete bridgeEnv.PI_HOST_LINK;
delete bridgeEnv.PI_HOST_PID;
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
      /* 还没起来 */
    }
    await sleep(150);
  }
  console.error(bridgeOut.join("").slice(-3000));
  throw new Error(`timeout waiting for ${label}`);
}

let cookie = "";
const get = async (p) => {
  const res = await fetch(`${BASE}${p}`, { headers: { cookie } });
  return { status: res.status, body: await res.json() };
};
const q = encodeURIComponent;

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

  await check("不带 wsl=1：根列表不返回 wslDistros（开关默认关，零开销）", async () => {
    const { status, body } = await get("/api/dirs?page=1&path=");
    assert.equal(status, 200);
    assert.equal("wslDistros" in body, false, "wslDistros must be absent when the flag is off");
  });

  await check("带 wsl=1：根列表返回过滤后的发行版，docker-* 不出现", async () => {
    const { status, body } = await get("/api/dirs?page=1&path=&wsl=1");
    assert.equal(status, 200);
    assert.deepEqual(body.wslDistros, ["Ubuntu-24.04", "Debian 12"]);
    assert.ok(Array.isArray(body.entries), "entries still present");
    if (process.platform === "win32") {
      assert.ok(Array.isArray(body.volumes), "drive volumes still present on Windows");
    }
  });

  await check("wsl:// 根目录：翻到 fixture 宿主根，对外仍是虚拟路径", async () => {
    const { status, body } = await get(`/api/dirs?page=1&path=${q("wsl://Ubuntu-24.04/")}&wsl=1`);
    assert.equal(status, 200);
    assert.equal(body.path, "wsl://Ubuntu-24.04/");
    assert.equal(body.parent, "");
    const names = body.entries.map((e) => e.name).sort();
    assert.deepEqual(names, ["etc", "home", "version.txt"]);
    assert.equal(body.entries.find((e) => e.name === "version.txt").kind, "file");
  });

  await check("wsl:// 子目录：分页列表、相对虚拟路径、父级是虚拟路径", async () => {
    const deep = "wsl://Ubuntu-24.04/home/me/proj";
    const { status, body } = await get(`/api/dirs?page=1&path=${q(deep)}&wsl=1`);
    assert.equal(status, 200);
    assert.equal(body.path, deep);
    assert.equal(body.parent, "wsl://Ubuntu-24.04/home/me");
    assert.equal(body.total, 2);
    assert.deepEqual(
      body.entries.map((e) => e.name),
      ["sub", "file.txt"],
    );
    const file = body.entries.find((e) => e.name === "file.txt");
    assert.equal(file.kind, "file");
    assert.equal(typeof file.size, "number");
  });

  await check("编码过的发行版名（含空格）也能进入其根目录", async () => {
    const { status, body } = await get(`/api/dirs?page=1&path=${q("wsl://Debian 12/")}&wsl=1`);
    assert.equal(status, 200);
    assert.equal(body.path, "wsl://Debian%2012/");
    assert.equal(body.parent, "");
    assert.deepEqual(
      body.entries.map((e) => e.name),
      ["root"],
    );
  });

  await check("不存在的 WSL 路径报 dirs_missing，路径仍是虚拟路径", async () => {
    const { status, body } = await get(`/api/dirs?page=1&path=${q("wsl://Ubuntu-24.04/home/nope")}&wsl=1`);
    assert.equal(status, 200);
    assert.equal(body.errCode, "dirs_missing");
    assert.equal(body.path, "wsl://Ubuntu-24.04/home/nope");
    assert.equal(body.parent, "wsl://Ubuntu-24.04/home");
  });

  await check("/api/stat：wsl:// 路径判目录 / 文件 / 不存在，路径与父级是虚拟路径", async () => {
    const dir = await get(`/api/stat?path=${q("wsl://Ubuntu-24.04/home/me")}`);
    assert.equal(dir.body.kind, "dir");
    assert.equal(dir.body.path, "wsl://Ubuntu-24.04/home/me");
    assert.equal(dir.body.parent, "wsl://Ubuntu-24.04/home");

    const file = await get(`/api/stat?path=${q("wsl://Ubuntu-24.04/home/me/proj/file.txt")}`);
    assert.equal(file.body.kind, "file");
    assert.equal(file.body.parent, "wsl://Ubuntu-24.04/home/me/proj");

    const root = await get(`/api/stat?path=${q("wsl://Ubuntu-24.04/")}`);
    assert.equal(root.body.kind, "dir");
    assert.equal(root.body.parent, "");

    const missing = await get(`/api/stat?path=${q("wsl://Ubuntu-24.04/missing")}`);
    assert.equal(missing.body.kind, "missing");
    assert.equal(missing.body.path, "wsl://Ubuntu-24.04/missing");
  });

  await check("旧 /api/dirs（不分页）也支持 wsl:// 根目录并返回虚拟路径", async () => {
    const { status, body } = await get(`/api/dirs?path=${q("wsl://Ubuntu-24.04/")}&files=1`);
    assert.equal(status, 200);
    assert.equal(body.path, "wsl://Ubuntu-24.04/");
    assert.equal(body.parent, "");
    assert.deepEqual(body.dirs.sort(), ["etc", "home"]);
    assert.deepEqual(body.files, ["version.txt"]);
  });
} finally {
  bridge.kill();
  try {
    fs.rmSync(ROOT, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch {
    /* Windows 偶尔会占着文件，留给系统清 */
  }
  restoreEnv();
  clearWslDistroCache();
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
