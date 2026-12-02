#!/usr/bin/env node
/**
 * D154：一次 `npm run build` 只发一个 build id。
 *
 * bridge 的 `/healthz` 与 WS `hello` 带上它，web 把自己那份内联进 JS；前端重连时一比，
 * 就知道页面里跑的是不是重启前的老 JS（不一致就提示刷新，不自动 reload）。
 *
 * 三个包分开构建时没人能保证它们拿到同一个 id，所以 id 在这里生成、通过 `PI_BUILD_ID`
 * 传给 web（vite define），并在编译完写进 `bridge/dist/build-id.json`。
 *
 *   node scripts/build.mjs                     # 三个包，共用一个 id
 *   node scripts/build.mjs --only bridge       # 只编一个（`npm run build:bridge` 走这里）
 *   node scripts/build.mjs --only bridge,web   # 只编这两个（热部署按改动范围传）
 *
 * 三个包互不依赖（bridge 只被 node 跑、peer 自己一个 tsc、web 只读自己的 src），
 * 串行纯粹是历史写法：实测全量 49s 里有 20s 是排队。现在并行 spawn，等最慢的那个。
 *
 * build-id 在**全部成功后**才写：只编 web 时也写，否则热部署拿不到新 sha，
 * 「目标提交已经在跑」这个快路径永远走不上。
 */
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { discardStage, promoteDist } from "../web/scripts/promote-dist.mjs";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const PACKAGES = ["bridge", "peer", "web"];

/** `--only a,b` 与多次 `--only a --only b` 都认。 */
function onlyTargets() {
  const picked = [];
  process.argv.forEach((arg, i) => {
    if (arg !== "--only") return;
    const v = process.argv[i + 1];
    if (!v || v.startsWith("--")) return;
    for (const name of v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean))
      picked.push(name);
  });
  const bad = picked.filter((name) => !PACKAGES.includes(name));
  if (bad.length) {
    console.error(`--only 只认 ${PACKAGES.join(" / ")}，收到 ${bad.join(" / ")}`);
    process.exit(2);
  }
  // 保持固定顺序：同一个 --only 集合输出的顺序一致，日志好比对。
  return picked.length ? PACKAGES.filter((pkg) => picked.includes(pkg)) : [...PACKAGES];
}

const targets = onlyTargets();

function npm(pkg, env) {
  // Node 在 Windows 上不允许直接 spawn .cmd（EINVAL，CVE-2024-27980 之后），只能过 shell；
  // 整条命令当一个字符串传，避免 DEP0190 的「args 不转义」。
  return new Promise((done) => {
    const win = process.platform === "win32";
    const args = ["--prefix", pkg, "run", "build"];
    const opts = { cwd: root, stdio: "inherit", env, windowsHide: true };
    const child = win ? spawn(`npm ${args.join(" ")}`, { ...opts, shell: true }) : spawn("npm", args, opts);
    child.on("error", (e) => {
      console.error(`✗ ${pkg} 起不来：${e.message}`);
      done(1);
    });
    child.on("exit", (code, signal) => done(code ?? (signal ? 1 : 0)));
  });
}

function shortSha() {
  try {
    return execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      windowsHide: true,
    }).trim();
  } catch {
    return "nogit";
  }
}

const sha = shortSha();
const id = `${sha}-${Date.now().toString(36)}`;
// web 只编到 dist.next，等所有包都过了才在下面换上（见 web/scripts/promote-dist.mjs）。
const env = { ...process.env, PI_BUILD_ID: id, PI_WEB_DEFER_PROMOTE: "1" };

/**
 * pull 之后子包的依赖变了、但没跑 `npm install`：不挡的话 tsc / vite 只会报一句
 * `Cannot find module …`，看不出该做什么。这里拿仓库里的 `package-lock.json` 跟 npm 装完留下的
 * `node_modules/.package-lock.json` 比一遍：锁文件里的每个包都要以同一版本在场。
 * 可选依赖（`optional: true`，比如别的平台的 esbuild 二进制）本来就可能没装，不算。
 * 返回问题描述；没问题是 null。没有锁文件的包不查。
 */
function staleDeps(pkg) {
  const readLock = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")).packages ?? {};
    } catch {
      return null;
    }
  };
  const want = readLock(path.join(root, pkg, "package-lock.json"));
  if (!want) return null;
  const have = readLock(path.join(root, pkg, "node_modules", ".package-lock.json"));
  if (!have) return "还没装过依赖";
  const off = [];
  for (const [key, meta] of Object.entries(want)) {
    if (!key.startsWith("node_modules/") || meta.optional || meta.link) continue;
    const got = have[key]?.version;
    if (got !== meta.version) off.push(`${key.slice("node_modules/".length)} ${got ?? "没装"} → ${meta.version}`);
  }
  if (!off.length) return null;
  return `${off.length} 个依赖跟锁文件对不上：${off.slice(0, 3).join("；")}${off.length > 3 ? "；…" : ""}`;
}

const stale = targets.map((pkg) => [pkg, staleDeps(pkg)]).filter(([, why]) => why);
if (stale.length) {
  for (const [pkg, why] of stale) console.error(`✗ ${pkg}：${why}`);
  console.error("依赖有变化（多半是刚 pull 过），先在仓库根目录跑一次 npm install，再 npm start。");
  process.exit(1);
}

if (targets.length < PACKAGES.length) console.log(`只编 ${targets.join(" / ")}（--only）`);
const codes = await Promise.all(targets.map((pkg) => npm(pkg, env)));
const failed = targets.filter((_, i) => codes[i] !== 0);
if (failed.length) {
  // 并行时别的包挂了，web 可能已经编好：别换上去，旧脑会直接从磁盘把新页面发出去。
  if (targets.includes("web")) discardStage();
  console.error(`✗ 构建失败：${failed.join(" / ")}`);
  process.exit(codes.find((code) => code) ?? 1);
}
if (targets.includes("web")) promoteDist();

// 写在 tsc 之后：tsc 不清理 dist，但 build-id 必须描述这次产物。
// 只编 web/peer 时也要写：热部署靠它知道「正在跑的是哪个提交」。
// `webId` 单独记：web 的 id 是 vite 编译时嵌进 bundle 的，这次没编 web 就还是上一份的。
// 桥把它当 `webBuildId` 发给页面，页面拿它和自己的 `__BUILD_ID__` 比——拿 `id` 比的话，
// 只编 bridge 之后两边永远对不上，「服务已更新，刷新后生效」刷新也消不掉。
const idFile = path.join(root, "bridge", "dist", "build-id.json");
function previousWebId() {
  try {
    const prev = JSON.parse(fs.readFileSync(idFile, "utf8"));
    // 旧格式没有 webId：那时候每次都是三包一起编（或只编 bridge 做测试），`id` 是最接近的猜测。
    const v = typeof prev.webId === "string" && prev.webId ? prev.webId : prev.id;
    return typeof v === "string" && v ? v : undefined;
  } catch {
    return undefined;
  }
}
const webId = targets.includes("web") ? id : previousWebId();
if (fs.existsSync(path.join(root, "bridge", "dist"))) {
  try {
    fs.writeFileSync(
      idFile,
      JSON.stringify({ id, sha, ...(webId ? { webId } : {}), at: new Date().toISOString() }, null, 2) + "\n",
    );
  } catch (e) {
    console.error(`写 bridge/dist/build-id.json 失败：${e.message}`);
    process.exit(1);
  }
}
