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
 * build-id 在**全部成功后**才写。`id` / `sha` 只描述 **bridge 的产物**（见 build-record.mjs 抬头）：
 * 只编 web / peer 时也可能前进（那一轮的改动没碰 bridge），但改动里带了 `bridge/` 就原地不动 ——
 * 否则脑会拿着几周前的 JS 报一个最新提交的 id，热部署从此再也不重编 bridge（#917）。
 */
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { shouldAdvanceBridgeId } from "./build-record.mjs";
import { discardStage, promoteDist } from "../web/scripts/promote-dist.mjs";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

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

/** git 的输出；失败返回 null（跟「成功但没输出」的 "" 分开）。 */
function gitOut(args) {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/** `<sha>..HEAD` 的改动清单；查不到（没有基线 / 不是祖先 / git 出错）返回 null。 */
function changedSince(sha) {
  if (!sha) return null;
  if (gitOut(["merge-base", "--is-ancestor", sha, "HEAD"]) === null) return null;
  // 重命名默认只报新路径：一个文件从 bridge/ 搬到 web/，bridge 那一侧的变化就被吞了，
  // 只编 web 时会据此把 id 推到新提交。--no-renames 让两侧路径都出现在清单里。
  const out = gitOut(["diff", "--no-renames", "--name-only", `${sha}..HEAD`]);
  if (out === null) return null;
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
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
// 只编 web/peer 时也要写（热部署靠它知道「正在跑的是哪个提交」），但 id/sha 只在
// bridge / peer 的源码自上次编译以来没动过时才前进 —— 判据与代价见 build-record.mjs。
// `webId` 单独记：web 的 id 是 vite 编译时嵌进 bundle 的，这次没编 web 就还是上一份的。
// 桥把它当 `webBuildId` 发给页面，页面拿它和自己的 `__BUILD_ID__` 比——拿 `id` 比的话，
// 只编 bridge 之后两边永远对不上，「服务已更新，刷新后生效」刷新也消不掉。
const idFile = path.join(root, "bridge", "dist", "build-id.json");

/** 上一份记录；没有就全空。旧格式没有 webId，用 id 当猜测（那时三包总是一起编）。 */
function previousRecord() {
  try {
    const prev = JSON.parse(fs.readFileSync(idFile, "utf8")) ?? {};
    const str = (v) => (typeof v === "string" ? v : "");
    const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    return { id: str(prev.id), sha: str(prev.sha), webId: str(prev.webId), shellApi: num(prev.shellApi) };
  } catch {
    return { id: "", sha: "", webId: "", shellApi: null };
  }
}

/**
 * 壳的契约版本（`bridge/src/host/api.ts` 的 `SHELL_API`，D541）。
 *
 * 热部署靠它判断「刚编出来这个壳，正在跑的那个还能不能接着用」：只有它变了才要整组重启。
 * 从**编好的** dist 里读，不解析源码：tsc 刚写过那份，它才是这次真要被 node 加载的东西。
 */
async function shellApiOf(built) {
  if (!built) return null;
  try {
    const mod = await import(pathToFileURL(path.join(root, "bridge", "dist", "host", "api.js")).href);
    return Number.isInteger(mod.SHELL_API) ? mod.SHELL_API : null;
  } catch {
    return null;
  }
}

const previous = previousRecord();
const verdict = shouldAdvanceBridgeId({
  built: targets,
  previousSha: previous.sha,
  // 自己编了 bridge 并不代表 peer 也是新的：这一行要的是「上一份产物之后改过什么」，两包分开放。
  changed: changedSince(previous.sha),
});
const recordId = verdict.advance ? id : previous.id;
const recordSha = verdict.advance ? sha : previous.sha;
const webId = targets.includes("web") ? id : previous.webId || previous.id;
// 这次没编 bridge 就沿用上一份：`--only web` 不该把壳的契约版本抹掉。
const shellApi = (await shellApiOf(targets.includes("bridge"))) ?? previous.shellApi;
// 没有基线时 `id`/`sha` 留空（脑会读到版本号），但 webId 单独记：
// web 的 id 是 vite 编译时嵌进 bundle 的，这次就算没编 bridge 也得让它和页面比得上（D497）。
const record = {
  ...(recordId ? { id: recordId, sha: recordSha } : {}),
  ...(webId ? { webId } : {}),
  ...(typeof shellApi === "number" ? { shellApi } : {}),
  at: new Date().toISOString(),
};
if (fs.existsSync(path.join(root, "bridge", "dist"))) {
  if (!recordId && !webId && typeof shellApi !== "number") {
    // 什么都没编：写个空对象只会让脑读到 undefined。
    // （只编了 bridge、又没有基线时，`shellApi` 仍然要落盘：壳靠它判断“这次编出来的壳还能不能
    // 接着用旧的”，没有这个字段就只能退回代码指纹保守地要求整组重启，D541。）
    console.log(`不写 bridge/dist/build-id.json：${verdict.why}`);
  } else {
    if (!verdict.advance && recordId) console.log(`build-id 不前进（仍是 ${recordId}）：${verdict.why}`);
    try {
      fs.writeFileSync(idFile, JSON.stringify(record, null, 2) + "\n");
    } catch (e) {
      console.error(`写 bridge/dist/build-id.json 失败：${e.message}`);
      process.exit(1);
    }
  }
}
