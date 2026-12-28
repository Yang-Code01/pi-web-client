/**
 * WSL 边界收尾（#1169）的桥端回归：
 *   1. 纯函数 / 协议：`wsl.exe -d <发行版> -- sh -c …` 的参数拼装与输出解析、`PI_WSL_EXEC_HELPER` 替身；
 *   2. 真桥 HTTP（fixture 宿主根 + 假 wsl.exe）：WSL 目录里的符号链接按 `wsl.exe` 兜底判定为目录 / 文件，
 *      分页列表、老列表与 `/api/stat` 三处都认；一次目录列表只起一次子进程，没有链接的目录 / stat 不起；
 *   3. 缺环境降级：找不到 `wsl.exe`（替身直接失败）或没有可用发行版时，`/api/dirs?wsl=1` 仍 200 且
 *      `wslDistros` 为空数组（界面据此不画分组、不报错）；
 *   4. Everything 索引根回归：`defaultRoots()` 只按盘符枚举（非 Windows 只 `/`），不会把 WSL 路径算进去。
 *
 * 先 `npm run build:bridge`（HTTP 部分跑 `bridge/dist/index.js`），再 `node bridge/tests/wsl-edge.mjs`。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../../tools/paths.mjs";
import { freePort } from "../../tools/free-port.mjs";
import { buildWslProbeArgs, parseWslProbeOutput, probeWslPaths } from "../src/wsl-probe.ts";
import { clearWslDistroCache, wslExecSpec, wslHostRoot } from "../src/wsl.ts";
import { defaultRoots } from "../src/fileindex.ts";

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
const FAKE_WSL = path.join(REPO, "bridge", "tests", "fixtures", "fake-wsl.mjs");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-wsl-edge-"));
const HOST = path.join(scratch, "host");
const hostOf = (...segs) => path.join(HOST, DISTRO, ...segs);
const logFile = path.join(scratch, "wsl-calls.jsonl");
const FAKE_MAP = JSON.stringify({
  [DISTRO]: {
    "/links/bin": "d",
    "/links/docs": "e",
    "/links/gone": "-",
  },
});

const savedEnv = {
  PI_WSL_DISTROS: process.env.PI_WSL_DISTROS,
  PI_WSL_HOST_ROOT: process.env.PI_WSL_HOST_ROOT,
  PI_WSL_EXEC_HELPER: process.env.PI_WSL_EXEC_HELPER,
  PI_WSL_FAKE_LOG: process.env.PI_WSL_FAKE_LOG,
  PI_WSL_FAKE_MAP: process.env.PI_WSL_FAKE_MAP,
  PI_WSL_FAKE_FAIL: process.env.PI_WSL_FAKE_FAIL,
  PI_WSL_FAKE_DISTROS: process.env.PI_WSL_FAKE_DISTROS,
  PI_WEB_FILEINDEX_ROOTS: process.env.PI_WEB_FILEINDEX_ROOTS,
};
const restoreEnv = () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
};
const calls = () => {
  if (!fs.existsSync(logFile)) return [];
  return fs
    .readFileSync(logFile, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
};
const clearCalls = () => fs.rmSync(logFile, { force: true });

// ---------------------------------------------------------------- fixture 宿主根

// 链接目录：bin 实际指向一个目录（但替身 wsl.exe 判它 d），docs 也实际指向目录（替身判它 e 文件）——
// 若实现退回本机 stat，docs 会被误判成目录，这条用例就会红。
const linksDir = hostOf("links");
fs.mkdirSync(linksDir, { recursive: true });
const realBin = hostOf("real-bin");
const realDocs = hostOf("real-docs");
fs.mkdirSync(realBin, { recursive: true });
fs.mkdirSync(realDocs, { recursive: true });
if (process.platform === "win32") {
  fs.symlinkSync(realBin, path.join(linksDir, "bin"), "junction");
  fs.symlinkSync(realDocs, path.join(linksDir, "docs"), "junction");
} else {
  fs.symlinkSync(realBin, path.join(linksDir, "bin"));
  fs.symlinkSync(realDocs, path.join(linksDir, "docs"));
}
fs.mkdirSync(path.join(linksDir, "regular"), { recursive: true });
fs.writeFileSync(path.join(linksDir, "readme.txt"), "links\n");
fs.mkdirSync(hostOf("etc"), { recursive: true });
fs.writeFileSync(hostOf("etc", "hosts"), "127.0.0.1 localhost\n");

// ---------------------------------------------------------------- 纯函数 / 协议

await check(
  "buildWslProbeArgs：-d <发行版> -- sh -c <脚本> sh <路径...>（路径是独立 argv，不经 shell 拼接）",
  async () => {
    const args = buildWslProbeArgs(DISTRO, ["/bin", "/home/me/a b"]);
    assert.equal(args[0], "-d");
    assert.equal(args[1], DISTRO);
    assert.equal(args[2], "--");
    assert.equal(args[3], "sh");
    assert.equal(args[4], "-c");
    assert.equal(args[6], "sh");
    assert.deepEqual(args.slice(7), ["/bin", "/home/me/a b"]);
  },
);

await check("parseWslProbeOutput：d/e/- 逐行映射；条数不对或输出乱七八糟都返回 null（退回本机 stat）", async () => {
  assert.deepEqual(parseWslProbeOutput("d\ne\n-\n", 3), ["dir", "file", "missing"]);
  assert.deepEqual(parseWslProbeOutput("d\r\ne\r\n", 2), ["dir", "file"]);
  assert.equal(parseWslProbeOutput("d\n", 2), null);
  assert.equal(parseWslProbeOutput("d\n?\n", 2), null);
  assert.equal(parseWslProbeOutput("", 1), null);
});

await check("wslExecSpec：默认真 wsl.exe；PI_WSL_EXEC_HELPER 非空时用 node <脚本> 顶掉", async () => {
  delete process.env.PI_WSL_EXEC_HELPER;
  assert.deepEqual(wslExecSpec(["-l", "-q"]), { cmd: "wsl.exe", args: ["-l", "-q"] });
  process.env.PI_WSL_EXEC_HELPER = FAKE_WSL;
  assert.deepEqual(wslExecSpec(["-l", "-q"]), { cmd: process.execPath, args: [FAKE_WSL, "-l", "-q"] });
});

await check("probeWslPaths：替身按映射回 d/e/-；替身失败回 null；空列表不起进程", async () => {
  process.env.PI_WSL_EXEC_HELPER = FAKE_WSL;
  process.env.PI_WSL_FAKE_MAP = FAKE_MAP;
  process.env.PI_WSL_FAKE_LOG = logFile;
  delete process.env.PI_WSL_FAKE_FAIL;
  clearCalls();
  assert.deepEqual(await probeWslPaths(DISTRO, ["/links/bin", "/links/docs", "/links/gone"]), [
    "dir",
    "file",
    "missing",
  ]);
  assert.equal(calls().length, 1, "一次批量判定只起一次子进程");
  clearCalls();
  assert.deepEqual(await probeWslPaths(DISTRO, []), []);
  assert.equal(calls().length, 0, "空列表不起子进程");
  process.env.PI_WSL_FAKE_FAIL = "1";
  assert.equal(await probeWslPaths(DISTRO, ["/links/bin"]), null);
  delete process.env.PI_WSL_FAKE_FAIL;
});

// ---------------------------------------------------------------- 真桥 HTTP

const BRIDGE_ROOT = path.join(REPO, ".scratch", "wsl-edge");
fs.rmSync(BRIDGE_ROOT, { recursive: true, force: true });

async function startBridge(name, extraEnv) {
  const state = path.join(BRIDGE_ROOT, name, "state");
  const agent = path.join(BRIDGE_ROOT, name, "agent");
  fs.mkdirSync(path.join(agent, "sessions"), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    PI_WEB_PORT: String(port),
    PI_WEB_HOST: "127.0.0.1",
    PI_WEB_STATE: state,
    PI_WEB_TUNNEL: "0",
    PI_AGENT_DIR: agent,
    PI_WSL_HOST_ROOT: HOST,
    ...extraEnv,
  };
  delete env.PI_HOST_LINK;
  delete env.PI_HOST_PID;
  delete env.PI_WEB_LOOPBACK;
  for (const k of Object.keys(extraEnv)) {
    if (extraEnv[k] === undefined) delete env[k];
  }
  const child = spawn(process.execPath, ["bridge/dist/index.js"], {
    cwd: REPO,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out = [];
  child.stdout.on("data", (b) => out.push(b.toString()));
  child.stderr.on("data", (b) => out.push(b.toString()));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms, label) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try {
        const v = await fn();
        if (v) return v;
      } catch {
        /* 还没起来 */
      }
      await sleep(120);
    }
    throw new Error(`timeout waiting for ${label}: ${out.join("").slice(-1500)}`);
  };
  let cookie;
  try {
    await until(() => fs.existsSync(path.join(state, "passphrase.txt")), 15000, "passphrase");
    await until(async () => (await fetch(`${base}/healthz`)).ok, 20000, "bridge up");
    const pass = fs.readFileSync(path.join(state, "passphrase.txt"), "utf8").trim();
    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: pass }),
    });
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  } catch (err) {
    // 启动超时 / 登录失败也要收掉已 spawn 的子进程，否则测试进程会握着管道挂住。
    try {
      child.kill();
    } catch {
      /* already gone */
    }
    throw err;
  }
  const get = async (p) => {
    const res = await fetch(`${base}${p}`, { headers: { cookie } });
    return { status: res.status, body: await res.json() };
  };
  const stop = () => {
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  };
  return { get, stop };
}

const q = encodeURIComponent;
const main = await startBridge("main", {
  PI_WSL_DISTROS: `${DISTRO},docker-desktop`,
  PI_WSL_EXEC_HELPER: FAKE_WSL,
  PI_WSL_FAKE_MAP: FAKE_MAP,
  PI_WSL_FAKE_LOG: logFile,
  PI_WSL_FAKE_FAIL: undefined,
});
const degradedMissing = await startBridge("missing", {
  PI_WSL_DISTROS: undefined,
  PI_WSL_EXEC_HELPER: path.join(scratch, "no-such-wsl-helper.mjs"),
  PI_WSL_FAKE_LOG: logFile,
});
const degradedEmpty = await startBridge("empty", {
  PI_WSL_DISTROS: "",
  PI_WSL_EXEC_HELPER: FAKE_WSL,
  PI_WSL_FAKE_DISTROS: "",
  PI_WSL_FAKE_LOG: logFile,
});

try {
  await check("分页列目录：WSL 符号链接按 wsl.exe 判定——bin 是目录、docs 是文件；普通目录/文件不受影响", async () => {
    clearCalls();
    const { status, body } = await main.get(`/api/dirs?page=1&path=${q("wsl://Ubuntu-24.04/links")}&wsl=1`);
    assert.equal(status, 200);
    const kindOf = Object.fromEntries(body.entries.map((e) => [e.name, e.kind]));
    assert.deepEqual(kindOf, { bin: "dir", docs: "file", regular: "dir", "readme.txt": "file" });
    const log = calls();
    assert.equal(log.length, 1, "一页链接只起一次 wsl.exe");
    const args = log[0];
    assert.equal(args[args.indexOf("-d") + 1], DISTRO);
    const sep = args.indexOf("--");
    assert.deepEqual([...args.slice(sep + 5)].sort(), ["/links/bin", "/links/docs"]);
  });

  await check("老列表接口 /api/dirs（无 page）同样认符号链接判类，一次列表只起一次子进程", async () => {
    clearCalls();
    const { status, body } = await main.get(`/api/dirs?path=${q("wsl://Ubuntu-24.04/links")}&files=1`);
    assert.equal(status, 200);
    assert.deepEqual([...body.dirs].sort(), ["bin", "regular"]);
    assert.deepEqual([...body.files].sort(), ["docs", "readme.txt"]);
    assert.equal(calls().length, 1);
  });

  await check("/api/stat 落到 WSL 符号链接：bin → dir、docs → file、不存在的 gone → missing", async () => {
    clearCalls();
    const bin = await main.get(`/api/stat?path=${q("wsl://Ubuntu-24.04/links/bin")}`);
    assert.equal(bin.status, 200);
    assert.equal(bin.body.kind, "dir");
    assert.equal(bin.body.path, "wsl://Ubuntu-24.04/links/bin");
    assert.equal(bin.body.parent, "wsl://Ubuntu-24.04/links");
    assert.equal(calls().length, 1, "符号链接 stat 起一次 wsl.exe");

    clearCalls();
    const docs = await main.get(`/api/stat?path=${q("wsl://Ubuntu-24.04/links/docs")}`);
    assert.equal(docs.body.kind, "file");
    assert.equal(calls().length, 1);

    clearCalls();
    const gone = await main.get(`/api/stat?path=${q("wsl://Ubuntu-24.04/links/gone")}`);
    assert.equal(gone.body.kind, "missing");
    assert.equal(calls().length, 0, "真不存在的路径不起 wsl.exe");
  });

  await check("没有符号链接的 WSL 目录 / 普通目录 / 常规 stat 都不起 wsl.exe", async () => {
    clearCalls();
    const etc = await main.get(`/api/dirs?page=1&path=${q("wsl://Ubuntu-24.04/etc")}&wsl=1`);
    assert.equal(etc.status, 200);
    assert.deepEqual(
      etc.body.entries.map((e) => e.name),
      ["hosts"],
    );
    const root = await main.get(`/api/dirs?page=1&path=${q("wsl://Ubuntu-24.04/")}&wsl=1`);
    assert.equal(root.status, 200);
    const stat = await main.get(`/api/stat?path=${q("wsl://Ubuntu-24.04/etc")}`);
    assert.equal(stat.body.kind, "dir");
    assert.equal(calls().length, 0, "没有链接时不 spawn wsl.exe");
  });

  await check("找不到 wsl.exe（替身不可用）：/api/dirs?wsl=1 仍 200，wslDistros 为空数组、无 error", async () => {
    const { status, body } = await degradedMissing.get("/api/dirs?page=1&path=&wsl=1");
    assert.equal(status, 200);
    assert.deepEqual(body.wslDistros, []);
    assert.equal(body.error, undefined);
    assert.ok(Array.isArray(body.entries), "盘符 / 根条目照常返回");
  });

  await check("没有可用发行版（列表为空）：/api/dirs?wsl=1 仍 200，wslDistros 为空数组、无 error", async () => {
    const { status, body } = await degradedEmpty.get("/api/dirs?page=1&path=&wsl=1");
    assert.equal(status, 200);
    assert.deepEqual(body.wslDistros, []);
    assert.equal(body.error, undefined);
    assert.ok(Array.isArray(body.entries), "根条目照常返回");
  });

  await check(
    "Everything 索引根不扫 WSL：defaultRoots 只按盘符（非 Windows 只 /），不读 PI_WSL_HOST_ROOT",
    async () => {
      delete process.env.PI_WEB_FILEINDEX_ROOTS;
      process.env.PI_WSL_HOST_ROOT = HOST;
      const roots = defaultRoots();
      process.env.PI_WSL_HOST_ROOT = path.join(scratch, "other-host");
      const same = defaultRoots();
      assert.deepEqual(same, roots, "索引根不受 PI_WSL_HOST_ROOT 影响");
      if (process.platform === "win32") {
        assert.ok(roots.length > 0, "Windows 至少枚举到一个盘");
        for (const root of roots) assert.match(root, /^[A-Za-z]:\\$/, `只允许盘符根：${root}`);
      } else {
        assert.deepEqual(roots, ["/"]);
      }
      assert.equal(
        roots.some((r) => /wsl/i.test(r) || r.startsWith("\\\\")),
        false,
        "不会出现 wsl:// 或 UNC 宿主根",
      );
      assert.equal(roots.includes(wslHostRoot()), false);
    },
  );
} finally {
  main.stop();
  degradedMissing.stop();
  degradedEmpty.stop();
  try {
    fs.rmSync(BRIDGE_ROOT, { recursive: true, force: true });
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
