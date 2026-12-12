/**
 * 热部署：桥端纯函数的单测 —— 不跑 git、不碰真进程。
 *
 *   node bridge/tests/hotdeploy-unit.mjs
 *
 * 和 sysmanage-unit 一样靠类型擦除直跑 src/*.ts，不加 --experimental-transform-types。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildBranchRows,
  failureReasonFromRun,
  parseRefLines,
  parseTrack,
  parseWorktrees,
  pickRun,
  tailLines,
} from "../src/hotdeploy.ts";
import {
  directTimeout,
  FETCH_ATTEMPTS,
  FETCH_DIRECT_TIMEOUT_MS,
  FETCH_DIRECT_TIMEOUT_SLOW_MS,
  FETCH_PROXY_TIMEOUT_MS,
  FETCH_RETRY_DELAY_MS,
  FETCH_SSH_TIMEOUT_MS,
  FETCH_TOTAL_BUDGET_MS,
  orderCandidates,
  parseScutilProxy,
  parseWindowsProxyServer,
  proxyCandidates,
  readRoute,
  SSH_443_INSTEADOF,
  ssh443InsteadOf,
  writeRoute,
} from "../../scripts/hotdeploy-git.mjs";
import { buildSha, changedPackages, noChangeHit } from "../../scripts/hotdeploy-plan.mjs";
import { failureLines, readSince } from "../../scripts/hotdeploy-log.mjs";
import { isShellEntry } from "../../scripts/bridge-entry.mjs";
import { packageFor, shouldAdvanceBridgeId } from "../../scripts/build-record.mjs";

const TAB = String.fromCharCode(9);

// ------------------------------------------------- ① worktree 列表

const porcelain = [
  "worktree F:/repo",
  "HEAD abc1234",
  "branch refs/heads/main",
  "",
  "worktree F:/repo-wt/feat-a",
  "HEAD aaa1111",
  "branch refs/heads/feat/a",
  "",
  "worktree F:/repo-wt/detached",
  "HEAD ddd2222",
  "detached",
  "",
].join("\n");

const wts = parseWorktrees(porcelain);
assert.equal(wts.length, 3, "三块 worktree");
assert.deepEqual(wts[0], { path: "F:/repo", branch: "main", detached: false });
assert.equal(wts[1].branch, "feat/a", "refs/heads/ 前缀要去掉");
assert.equal(wts[2].branch, null);
assert.equal(wts[2].detached, true, "detached 要认出来");

// ------------------------------------------------- ② upstream track

assert.deepEqual(parseTrack("[ahead 2, behind 3]"), { ahead: 2, behind: 3, gone: false });
assert.deepEqual(parseTrack("[ahead 1]"), { ahead: 1, behind: 0, gone: false });
assert.deepEqual(parseTrack("[behind 7]"), { ahead: 0, behind: 7, gone: false });
assert.equal(parseTrack("[gone]").gone, true, "上游被删了要标 gone");
assert.deepEqual(parseTrack(""), { ahead: 0, behind: 0, gone: false });

// ------------------------------------------------- ③ for-each-ref 行

const refsOut = [
  [`refs/heads/main`, "abc1234", "", "2026-01-01T00:00:00+08:00"].join(TAB),
  [`refs/heads/feat/a`, "aaa1111", "[ahead 2]", "2026-02-01T00:00:00+08:00"].join(TAB),
  [`refs/remotes/origin/HEAD`, "abc1234", "", "2026-01-01T00:00:00+08:00"].join(TAB),
  [`refs/remotes/origin/main`, "abc1234", "", "2026-01-01T00:00:00+08:00"].join(TAB),
  [`refs/remotes/origin/feat/only`, "bbb2222", "", "2025-12-01T00:00:00+08:00"].join(TAB),
  "",
].join("\n");

const refs = parseRefLines(refsOut);
assert.equal(refs.length, 4, "origin/HEAD 不算一条分支");
assert.deepEqual(
  refs.map((r) => `${r.remote ? "R" : "L"}:${r.name}`),
  ["L:main", "L:feat/a", "R:main", "R:feat/only"],
  "refs/heads 与 refs/remotes/origin 都要去掉前缀",
);

// ------------------------------------------------- ④ 分支行：本地在前、占用的标出来

const rows = buildBranchRows(refs, wts, "main", "F:/repo");
assert.deepEqual(
  rows.map((r) => r.name),
  ["main", "feat/a", "feat/only"],
  "本地在前、当前分支排最前、只在远端的补在后面",
);
const main = rows[0];
assert.equal(main.current, true);
assert.equal(main.occupiedBy, null, "自己所在的 worktree 不算占用");
const featA = rows[1];
assert.equal(featA.occupiedBy, "F:/repo-wt/feat-a", "被别的 worktree 检出要带上路径");
assert.equal(featA.ahead, 2);
assert.equal(featA.remoteOnly, false);
const only = rows[2];
assert.equal(only.remoteOnly, true);
assert.equal(only.sha, "bbb2222");

// 路径大小写 / 分隔符不同也算同一份主检出
const winRows = buildBranchRows(
  parseRefLines(refsOut),
  parseWorktrees(porcelain.replace("F:/repo-wt/feat-a", "f:\\repo-wt\\feat-a")),
  "main",
  "F:/repo",
);
assert.equal(winRows[1].occupiedBy, "f:\\repo-wt\\feat-a");

// ------------------------------------------------- ⑤ 日志尾

const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hotdeploy-")), "worker.log");
fs.writeFileSync(log, "one\ntwo\nthree\nfour\n");
assert.deepEqual(tailLines(log, 2), ["three", "four"], "只要末尾 N 行");
assert.deepEqual(tailLines(path.join(path.dirname(log), "nope.log"), 5), [], "没有日志就是空的，不炸");

// ------------------------------------------------- ⑥ 热部署 fetch 的代理候选

assert.deepEqual(
  proxyCandidates({ BILLION_CONTEXT_PROXY: "http://127.0.0.1:7899", HTTPS_PROXY: "http://127.0.0.1:7899" }),
  ["http://127.0.0.1:7899"],
  "显式代理去重；BILLION_CONTEXT_PROXY 是网关占位主机名，不当出口代理",
);
assert.deepEqual(
  proxyCandidates({ HTTPS_PROXY: " http://127.0.0.1:7899 ", HTTP_PROXY: "http://127.0.0.1:7899" }),
  ["http://127.0.0.1:7899"],
  "环境代理去空白后去重",
);
assert.deepEqual(
  proxyCandidates({ HTTPS_PROXY: "HTTP://127.0.0.1:7899/", HTTP_PROXY: "http://127.0.0.1:7899" }),
  ["http://127.0.0.1:7899"],
  "代理 URL 正规化后去重",
);
assert.deepEqual(proxyCandidates({}), [], "没有环境代理、也没选设置/系统代理时就是空：不留写死的端口兜底");
assert.deepEqual(
  proxyCandidates({ BILLION_CONTEXT_PROXY: "http://127.0.0.1:7899", ALL_PROXY: "socks5://127.0.0.1:1080" }),
  ["socks5://127.0.0.1:1080"],
  "ALL_PROXY 排在 HTTP(S)_PROXY 之后，网关占位不算候选",
);

// D376：只看 env 常常等于没有候选 —— bridge 是手起的，env 里常常什么都没有。
assert.deepEqual(
  proxyCandidates({}, { httpProxy: "127.0.0.1:7899", system: ["http://127.0.0.1:7899"] }),
  ["http://127.0.0.1:7899"],
  "pi 设置排在最前，同一代理只留一次",
);
assert.deepEqual(
  proxyCandidates(
    { HTTPS_PROXY: "http://127.0.0.1:1087" },
    { httpProxy: "http://127.0.0.1:7899", system: ["http://127.0.0.1:7890"] },
  ),
  ["http://127.0.0.1:7899", "http://127.0.0.1:7890", "http://127.0.0.1:1087"],
  "顺序：pi 设置 → 系统代理 → env",
);
assert.deepEqual(proxyCandidates({}, { httpProxy: "  ", system: [] }), [], "设置里是空的就当没填");
// 守卫：候选链里不许再长出写死的兜底端口或网关占位（D537）。
const gitSrc = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "scripts", "hotdeploy-git.mjs"), "utf8");
assert.ok(!/DEFAULT_HOTDEPLOY_PROXY/.test(gitSrc), "不许再导出写死的默认代理");
assert.ok(!/"BILLION_CONTEXT_PROXY"/.test(gitSrc), "网关占位主机名不进候选链");
assert.ok(!/18791/.test(gitSrc), "候选链里不许再出现历史默认端口");

// 系统代理的两种写法（只解文本，不去碰真注册表）
assert.deepEqual(parseWindowsProxyServer("127.0.0.1:7899"), ["http://127.0.0.1:7899"], "一个地址时所有协议共用");
assert.deepEqual(
  parseWindowsProxyServer("http=127.0.0.1:7899;https=127.0.0.1:7900"),
  ["http://127.0.0.1:7899", "http://127.0.0.1:7900"],
  "分协议写法：CONNECT 代理本身走 http",
);
assert.deepEqual(parseWindowsProxyServer(""), [], "空值不算候选");
assert.deepEqual(
  parseScutilProxy(
    "HTTPProxy : 127.0.0.1\nHTTPPort : 7899\nHTTPSProxy : 127.0.0.1\nHTTPSPort : 7899\nSOCKSEnable : 0\n",
  ),
  ["http://127.0.0.1:7899"],
  "scutil 的 HTTP/HTTPS 合并去重",
);
assert.deepEqual(parseScutilProxy("ProxyAutoConfigEnable : 1\n"), [], "PAC 自动脚本拿不到具体地址，不猜");

// ------------------------------------------------- ④ fetch 每次尝试都有上限（D375）

assert.ok(
  Number.isInteger(FETCH_DIRECT_TIMEOUT_MS) && FETCH_DIRECT_TIMEOUT_MS >= 3_000 && FETCH_DIRECT_TIMEOUT_MS <= 60_000,
  `直连上限要有，20s 太长、1s 太短（首轮上限见 ⑨），现在是 ${FETCH_DIRECT_TIMEOUT_MS}`,
);
assert.ok(
  Number.isInteger(FETCH_PROXY_TIMEOUT_MS) && FETCH_PROXY_TIMEOUT_MS > FETCH_DIRECT_TIMEOUT_MS,
  `代理上限要比直连长，现在是 ${FETCH_PROXY_TIMEOUT_MS}`,
);

const workerSrc = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "scripts", "hotdeploy.mjs"), "utf8");
// 直连与代理那两次 fetch 各是一条 git([... "fetch" ...], env, { timeout: budget(FETCH_*_TIMEOUT_MS) })；解析到本条语句结束为止。
const fetchCalls = [...workerSrc.matchAll(/git\(\s*\[[^\]]*"fetch"[^\]]*\]/g)].map((m) =>
  workerSrc.slice(m.index, workerSrc.indexOf(");", m.index) + 2),
);
assert.equal(fetchCalls.length, 3, "worker 里是直连、代理、换传输三次 fetch");
for (const call of fetchCalls) {
  assert.ok(
    /timeout: [^\n]*FETCH_(DIRECT|PROXY|SSH)_TIMEOUT(_SLOW)?_MS|timeout: [^\n]*budget\(limit\)/.test(call),
    `fetch 调用没带上限（直连被墙时会坐满 300s）：${call.slice(0, 120)}`,
  );
  assert.ok(
    /timeout: budget\(/.test(call),
    `fetch 的上限要经过总预算（D376），否则候选一多又回到五分钟：${call.slice(0, 120)}`,
  );
}

// ------------------------------------------------- ⑥ 失败后重试一轮，但总时长有预算（D376）

assert.equal(directTimeout(1, { kind: "direct" }, []), 8000);
assert.equal(directTimeout(1, { kind: "direct" }, ["proxy"]), FETCH_DIRECT_TIMEOUT_MS);
assert.equal(directTimeout(1, null, []), FETCH_DIRECT_TIMEOUT_MS);
assert.equal(directTimeout(2, null, []), FETCH_DIRECT_TIMEOUT_SLOW_MS);
assert.equal(FETCH_ATTEMPTS, 2, "所有候选都不通时只再试一轮，不无限重试");
assert.ok(
  Number.isInteger(FETCH_RETRY_DELAY_MS) && FETCH_RETRY_DELAY_MS >= 1_000 && FETCH_RETRY_DELAY_MS <= 10_000,
  `重试前的等待要在 1~10s 之间（网络抖动几秒就好的量级），现在是 ${FETCH_RETRY_DELAY_MS}`,
);
assert.ok(
  Number.isInteger(FETCH_TOTAL_BUDGET_MS) && FETCH_TOTAL_BUDGET_MS >= 60_000 && FETCH_TOTAL_BUDGET_MS <= 300_000,
  `所有尝试合计的上限要在 1~5 分钟之间，现在是 ${FETCH_TOTAL_BUDGET_MS}`,
);
assert.ok(
  FETCH_TOTAL_BUDGET_MS < 2 * (FETCH_DIRECT_TIMEOUT_MS + 3 * FETCH_PROXY_TIMEOUT_MS),
  "三个代理候选时总预算必须真的能截住两轮",
);
assert.ok(/resolveProxyCandidates\(\)/.test(workerSrc), "worker 要读 pi 设置与系统代理，不能只看 env（D376）");
// brain 模式只有真的跑在壳上才能「交给壳换脑」；入口退到 index.js 时再 finish("ok") 就是谎报成功。
assert.ok(/if \(isShellEntry\(REPO\)\)/.test(workerSrc), "brain 模式要先确认入口是壳");
assert.ok(/这次没有壳/.test(workerSrc) && /按完整模式重启旧桥/.test(workerSrc), "退路入口要继续完整重启，不能谎报成功");
assert.ok(/for \(let attempt = 1; attempt <= FETCH_ATTEMPTS/.test(workerSrc), "fetch 要有「再试一轮」的循环");
assert.ok(/sleepSync\(FETCH_RETRY_DELAY_MS\)/.test(workerSrc), "重试间隔要用同步等待（worker 是同步流程）");

// ------------------------------------------------- ⑦ 换传输：SSH over 443 当最后一条路（D377）

assert.ok(
  Number.isInteger(FETCH_SSH_TIMEOUT_MS) && FETCH_SSH_TIMEOUT_MS >= 10_000 && FETCH_SSH_TIMEOUT_MS <= 60_000,
  `换传输的上限要在 10~60s 之间，现在是 ${FETCH_SSH_TIMEOUT_MS}`,
);
// 只顶替 https://github.com/… ：origin 是 SSH 地址或别的宿主时这条 insteadOf 会把请求送到错误的地方。
assert.equal(ssh443InsteadOf("https://github.com/Yang-Code01/pi-web-client.git"), SSH_443_INSTEADOF);
assert.equal(ssh443InsteadOf("https://github.com/Yang-Code01/pi-web-client"), SSH_443_INSTEADOF, "不带 .git 也认");
assert.equal(ssh443InsteadOf("git@github.com:Yang-Code01/pi-web-client.git"), "", "已经是 SSH 了不用顶替");
assert.equal(ssh443InsteadOf("https://gitlab.com/a/b.git"), "", "别的宿主不吃 GitHub 的 insteadOf");
assert.equal(ssh443InsteadOf(""), "");
assert.ok(
  /ssh443InsteadOf\(String\(git\(\["remote", "get-url", "origin"\]\)/.test(workerSrc),
  "换传输前要先从 origin 读出 URL，不能硬猜",
);
assert.ok(/GIT_SSH_COMMAND/.test(workerSrc), "ssh 要带 BatchMode/ConnectTimeout，否则会停下来等人输密码");
assert.ok(/GIT_TERMINAL_PROMPT = "0"/.test(workerSrc), "worker 没有控制台，任何路径都不许等凭据");

// ------------------------------------------------- 不闪窗：worker 无控制台，每个子进程都要 windowsHide

for (const name of ["hotdeploy.mjs", "hotdeploy-git.mjs", "hotdeploy-window.mjs"]) {
  const src = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "scripts", name), "utf8");
  // 每一处 spawnSync( 调用，往后看到本条语句结束（下一个 ");"）为止，必须带 windowsHide 或走 sh()。
  for (const m of src.matchAll(/spawnSync\(/g)) {
    const stmt = src.slice(m.index, src.indexOf(");", m.index) + 2);
    if (/^spawnSync\("npm", \["run", "build"\]/.test(stmt)) continue; // 非 Windows 分支
    assert.ok(stmt.includes("windowsHide"), `${name} 里的 spawnSync 没带 windowsHide：${stmt.slice(0, 80)}`);
  }
}

// ------------------------------------------------- brain 模式只有在壳的入口上才能「交给壳换脑」
{
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "hd-entry-"));
  const dist = path.join(repo, "bridge", "dist");
  fs.mkdirSync(dist, { recursive: true });
  const oldDisable = process.env.PI_HOST_DISABLE;
  delete process.env.PI_HOST_DISABLE;
  assert.equal(isShellEntry(repo), false, "没有 dist/host.js 时入口是旧桥，不能当成有壳");
  fs.writeFileSync(path.join(dist, "host.js"), "");
  assert.equal(isShellEntry(repo), true, "有 dist/host.js 才是壳");
  process.env.PI_HOST_DISABLE = "1";
  assert.equal(isShellEntry(repo), false, "PI_HOST_DISABLE=1 的逃生口优先");
  if (oldDisable === undefined) delete process.env.PI_HOST_DISABLE;
  else process.env.PI_HOST_DISABLE = oldDisable;
  fs.rmSync(repo, { recursive: true, force: true });
}

// ------------------------------------------------- ⑨ 直连上限：首轮短、重试轮放宽（D4xx）

assert.ok(
  Number.isInteger(FETCH_DIRECT_TIMEOUT_MS) && FETCH_DIRECT_TIMEOUT_MS >= 3_000 && FETCH_DIRECT_TIMEOUT_MS <= 8_000,
  `直连首轮要够短（被墙时每轮都在白等），现在是 ${FETCH_DIRECT_TIMEOUT_MS}`,
);
assert.ok(
  Number.isInteger(FETCH_DIRECT_TIMEOUT_SLOW_MS) && FETCH_DIRECT_TIMEOUT_SLOW_MS >= 15_000,
  `网络慢时直连也要给机会：重试轮的上限现在是 ${FETCH_DIRECT_TIMEOUT_SLOW_MS}`,
);

// ------------------------------------------------- ⑩ 路线记忆：上次成功的传输排最前

const steps = (list) => list.map((s) => (s.kind === "proxy" ? `proxy:${s.proxy}` : s.kind));

assert.deepEqual(
  steps(orderCandidates(null, { proxies: ["http://127.0.0.1:7899", "http://127.0.0.1:1086"], ssh: true })),
  ["direct", "proxy:http://127.0.0.1:7899", "proxy:http://127.0.0.1:1086", "ssh"],
  "没有记忆时顺序照旧：直连 → 代理 → 换传输",
);
assert.deepEqual(
  steps(
    orderCandidates(
      { kind: "proxy", proxy: "http://127.0.0.1:1086/" },
      { proxies: ["http://127.0.0.1:7899", "http://127.0.0.1:1086"] },
    ),
  ),
  ["proxy:http://127.0.0.1:1086", "direct", "proxy:http://127.0.0.1:7899"],
  "上次走通的代理提到最前（URL 写法不同也算同一个），其余保持原序",
);
assert.deepEqual(
  steps(orderCandidates({ kind: "ssh" }, { proxies: ["http://127.0.0.1:7899"], ssh: true })),
  ["ssh", "direct", "proxy:http://127.0.0.1:7899"],
  "上次走 SSH 换传输，这次先试它",
);
assert.deepEqual(
  steps(orderCandidates({ kind: "direct" }, { proxies: ["http://127.0.0.1:7899"] })),
  ["direct", "proxy:http://127.0.0.1:7899"],
  "上次直连：本来就在最前，不动",
);
assert.deepEqual(
  steps(orderCandidates({ kind: "proxy", proxy: "http://127.0.0.1:1080" }, { proxies: ["http://127.0.0.1:7899"] })),
  ["direct", "proxy:http://127.0.0.1:7899"],
  "记忆里的代理这次不在候选里（换了机器/关了代理）就当没记忆",
);
assert.deepEqual(
  steps(orderCandidates({ kind: "ssh" }, { proxies: ["http://127.0.0.1:7899"], ssh: false })),
  ["direct", "proxy:http://127.0.0.1:7899"],
  "这次换不了传输（origin 不是 GitHub HTTPS）就不给 ssh 步骤",
);

// 路线文件：坏 JSON / 缺字段都当没有记忆，绝不让坏文件卡住部署
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hotdeploy-route-"));
  const file = path.join(dir, "route.json");
  assert.equal(readRoute(file), null, "文件不存在 → 没有记忆");
  assert.equal(writeRoute(file, { kind: "proxy", proxy: "http://127.0.0.1:7899" }), true);
  assert.deepEqual(readRoute(file), { kind: "proxy", proxy: "http://127.0.0.1:7899" }, "写进去的能读回来");
  fs.writeFileSync(file, "{ 不是 json");
  assert.equal(readRoute(file), null, "坏 JSON 当没有记忆");
  fs.writeFileSync(file, JSON.stringify({ kind: "奇怪的路线" }));
  assert.equal(readRoute(file), null, "不认识的 kind 当没有记忆");
  fs.writeFileSync(file, JSON.stringify({ kind: "proxy", proxy: "  " }));
  assert.equal(readRoute(file), null, "空代理当没有记忆");
  fs.rmSync(dir, { recursive: true, force: true });
}

// ------------------------------------------------- ⑪ 构建产物的 sha / 「已是最新」短路

assert.equal(buildSha("f4148e95-mx4qnz7q"), "f4148e95", "build id 的 sha 前缀");
assert.equal(buildSha("dev"), "", "dev 构建没有 sha");
assert.equal(buildSha(undefined), "");

const ok = { targetSha: "f4148e95abcdef", buildSha: "f4148e95-mx4qnz7q", distExists: true, stashPending: false };
assert.match(noChangeHit(ok), /f4148e95/, "目标 sha 就是正在跑的 sha：跳过");
assert.equal(noChangeHit({ ...ok, targetSha: "abcdef12" }), null, "目标与在跑的不同：要编译");
assert.equal(noChangeHit({ ...ok, distExists: false }), null, "dist 没了就不能算「已是最新」");
assert.equal(noChangeHit({ ...ok, stashPending: true }), null, "本地还留着上一轮的 stash：不短路");
assert.equal(noChangeHit({ ...ok, buildSha: "dev" }), null, "dev 构建不算任何提交");
assert.equal(noChangeHit({ ...ok, targetSha: "" }), null, "不知道目标 sha 就不猜");
// 磁盘是新的、跑的还是旧脑（上一轮编好了但换脑失败）：必须继续走完换脑，不能说「已是最新」。
assert.match(noChangeHit({ ...ok, runningId: "f4148e95-aaaa" }), /f4148e95/, "跑的与磁盘都是目标：跳过");
assert.equal(noChangeHit({ ...ok, runningId: "0badc0de-aaaa" }), null, "磁盘已是目标、脑还是旧的：要继续");
assert.equal(noChangeHit({ ...ok, runningId: "" }), null, "传了空串 = 不知道谁在跑：不短路");
assert.equal(noChangeHit({ ...ok, runningId: "0.3.1" }), null, "版号当 id（没 dist 跑源码）不算任何提交");
assert.equal(
  noChangeHit({ ...ok, buildSha: "0badc0de-x", runningId: "f4148e95-aaaa" }),
  null,
  "脑是目标但磁盘不是：下次重启会载错产物，也要编",
);

// ------------------------------------------------- ⑫ 按改动文件决定编哪几个包

assert.equal(changedPackages([]).full, true, "空 diff 说明不了什么，交给调用方（它不会走到这里）");
assert.deepEqual(changedPackages(["web/src/app.ts"]), { full: false, packages: ["web"], why: "web" });
assert.deepEqual(
  changedPackages(["web\\src\\app.ts", "bridge/src/hotdeploy.ts"]),
  { full: false, packages: ["bridge", "web"], why: "bridge, web" },
  "Windows 分隔符也要认；结果按固定顺序",
);
assert.deepEqual(changedPackages(["peer/src/http.ts"]).packages, ["peer"]);
assert.equal(changedPackages(["package-lock.json"]).full, true, "根锁文件变了：依赖可能整体变了");
assert.equal(changedPackages(["package.json"]).full, true);
assert.equal(changedPackages(["scripts/build.mjs"]).full, true, "构建脚本自己变了");
assert.deepEqual(changedPackages(["bridge/src/e2e/mcp.ts", "docs/features/skills-and-plugins.md"]).packages, [
  "bridge",
]);
assert.deepEqual(changedPackages(["README.md", "docs/DECISIONS.md", "CHANGELOG.md", "GLOSSARY.md"]).packages, []);
assert.deepEqual(changedPackages([".pi/skills/pi-web-client-test-dev/SKILL.md", "web/src/app.ts"]).packages, ["web"]);
for (const path of ["unknown.md", "docs/script.js", "scripts/build.mjs", "package-lock.json"]) {
  assert.equal(changedPackages(["docs/a.md", path]).full, true, `未知或共享输入仍然全量：${path}`);
}
assert.deepEqual(changedPackages(["web/package-lock.json"]).packages, ["web"], "包自己的锁只影响它自己");
assert.deepEqual(changedPackages(["bridge/tsconfig.json"]).packages, ["bridge"], "包的 tsconfig 只影响它自己");

// worker 真的用上了这些（源码守卫）：跳包要传 --only，短路要在 stash 之前。
assert.ok(/--only/.test(workerSrc), "worker 要把选中的包传给 build.mjs");
assert.ok(
  workerSrc.indexOf("noChangeHit(") > 0 && workerSrc.indexOf("noChangeHit(") < workerSrc.indexOf("stashPush("),
  "「已是最新」的判断要在 stash 之前，否则省的只是编译那一段",
);
assert.ok(/\.\.\.changedPackages\(|changedPackages\(/.test(workerSrc), "worker 要按改动文件选包");
// 「已是最新」比的是正在跑的脑：两个起 worker 的地方都要传 --running，worker 要交给 noChangeHit。
assert.ok(/runningId:\s*RUNNING/.test(workerSrc), "worker 要把 --running 交给 noChangeHit");
for (const name of ["hotdeploy.ts", "host/deploy-run.ts"]) {
  const src = fs.readFileSync(path.join(import.meta.dirname, "..", "src", name), "utf8");
  assert.ok(/args\.push\("--running"/.test(src), `${name} 起 worker 时要传 --running`);
}
// 按包编译后页面拿自己 bundle 的 id 比：只编 bridge 时 id 已经换了，web 的没换。
const buildSrc = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "scripts", "build.mjs"), "utf8");
assert.ok(
  /targets\.includes\("web"\) \? id : previous\.webId \|\| previous\.id/.test(buildSrc),
  "没编 web 时 webId 沿用上一份",
);
// #917：id / sha 只描述 bridge 的产物 —— 判据在 build-record.mjs，build.mjs 必须真的用它。
assert.ok(/shouldAdvanceBridgeId\(/.test(buildSrc), "build.mjs 要用 build-record 的判据决定 id / sha");
assert.ok(/changedSince\(previous\.sha\)/.test(buildSrc), "要把「上一份产物之后改了什么」交给判据");
// 重命名默认只报新路径：bridge/ 里搬出去的文件会被当成 web 改动，只编 web 也会把 id 推到新提交。
assert.ok(/"--no-renames"/.test(buildSrc), "diff 要关掉重命名检测，两侧路径都要进清单");
// 选包的那次 diff 也得关：只护住记录、不护住选包的话，会变成「每轮都编 web、id 永远不前进」。
const hotdeploySrc = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "scripts", "hotdeploy.mjs"), "utf8");
assert.ok(
  /git\(\["diff", "--no-renames", "--name-only", base, target\]\)/.test(hotdeploySrc),
  "planFor 的 diff 要和 build.mjs 同一口径",
);
// 没有基线（build-id.json 被删 / 写坏）时也要留下 webId，否则页面永远等一个比不上的 id（D497）。
assert.ok(
  /\.\.\.\(recordId \? \{ id: recordId, sha: recordSha \} : \{\}\)/.test(buildSrc) &&
    /if \(!recordId && !webId\)/.test(buildSrc),
  "没有基线时只留 webId，不要整份不写",
);
const indexSrc = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "index.ts"), "utf8");
assert.ok(/webBuildId: WEB_BUILD_ID/.test(indexSrc), "hello 要带 webBuildId");
// 并行编译不能让没过门禁的页面先上线：桥直接从磁盘的 web/dist 给页面。
const webBuildSrc = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "web", "scripts", "build.mjs"), "utf8");
assert.ok(/"--outDir", STAGE/.test(webBuildSrc), "vite 要编到 dist.next，不能直接写 dist");
assert.ok(
  webBuildSrc.indexOf("if (tsc || vite)") > 0 &&
    webBuildSrc.indexOf("if (tsc || vite)") < webBuildSrc.indexOf("promoteDist()"),
  "tsc / vite 任一失败都在换上去之前退出",
);
assert.ok(/PI_WEB_DEFER_PROMOTE: "1"/.test(buildSrc), "根构建要让 web 先不换");
assert.ok(
  buildSrc.indexOf("if (failed.length)") > 0 &&
    buildSrc.indexOf("if (failed.length)") < buildSrc.indexOf("promoteDist()"),
  "根构建要等所有包都过了再换 web/dist",
);
const appSrc = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "web", "src", "app.ts"), "utf8");
assert.ok(/checkBuild\(String\(msg\.webBuildId \?\? msg\.buildId\)\)/.test(appSrc), "页面先看 webBuildId");

// ------------------------------------------------- ⑬ 有壳时面板看谁的记录
{
  const worker = (result, finishedAt) => ({
    pid: 1234,
    branch: "main",
    step: 1,
    phase: "ok",
    result,
    startedAt: finishedAt,
    finishedAt,
  });
  const swapped = { phase: "switched", at: Date.parse("2026-12-01T10:00:00Z"), ok: true, buildId: "aaa1111-x" };

  // 壳还空着（没跑过）：看见 worker 写的那份。
  assert.equal(pickRun(worker("nochange", "2026-12-01T10:00:00Z"), { phase: "idle" }, "host", 7864)?.branch, "main");

  // 壳的 switched 是上一轮留下的，worker 这一轮「已是最新」更新：拿 worker 的。
  const newer = pickRun(worker("nochange", "2026-12-01T10:05:00Z"), swapped, "host", 7864);
  assert.equal(newer?.result, "nochange", "已是最新不能被上一轮的 switched 盖掉");
  assert.equal(newer?.stage, undefined);

  // 真的换过脑：shell 的记录更权威（哪怕 worker 那份是 ok）。
  const okRun = pickRun(worker("ok", "2026-12-01T10:05:00Z"), swapped, "host", 7864);
  assert.equal(okRun?.stage, "switched", "真换了脑就看壳的阶段");
  assert.equal(okRun?.result, undefined, "壳的记录里没有 result，别凭空造");

  // 壳刚跑完一轮、worker 的「已是最新」反而更旧（上一轮留下的）：看壳。
  const older = pickRun(worker("nochange", "2026-12-01T09:00:00Z"), swapped, "host", 7864);
  assert.equal(older?.stage, "switched", "时间戳比壳早就不算这一轮的");

  // 壳自己记下了 nochange（runDeploy 跳过换脑那条路）：壳的记录也要说「已是最新」。
  const byShell = pickRun(
    worker("ok", "2026-12-01T09:00:00Z"),
    { phase: "switched", at: Date.parse("2026-12-01T10:00:00Z"), ok: true, nochange: true },
    "host",
    7864,
  );
  assert.equal(byShell?.result, "nochange", "壳的 nochange 要透给面板");
  assert.equal(byShell?.phase, "ok");

  // 壳正在跑：running 映射成面板的 running，别被 worker 的旧状态抢走。
  const live = pickRun(
    worker("nochange", "2026-12-01T10:05:00Z"),
    { phase: "running", at: Date.parse("2026-12-01T10:00:00Z") },
    "host",
    7864,
  );
  assert.equal(live?.phase, "running");
  assert.equal(live?.stage, "running");

  // 壳报失败：面板拿到的 run.error 就是壳的那句话（不能又被换回退出码）。
  const failed = pickRun(
    worker("build-failed", "2026-12-01T10:05:00Z"),
    {
      phase: "failed",
      at: Date.parse("2026-12-01T10:06:00Z"),
      ok: false,
      reason: "构建失败：src/a.ts(1,2): error TS1: x",
    },
    "host",
    7864,
  );
  assert.match(String(failed?.error), /error TS1/, "失败原因要原样送到面板");
  assert.equal(failed?.phase, "fail");
}

// 第 81 秒仍在编译。壳不能在 worker 刚启动时借用上一轮的状态，也不能提前报成功。
{
  const start = Date.parse("2026-12-12T05:24:43.900Z");
  const iso = (ms) => new Date(start + ms).toISOString();
  const stamps = [50, 17944, 26937].map((ms, step) => ({ step, at: start + ms }));
  const run = { pid: 71796, port: 7864, branch: "main", phase: "running", startedAt: iso(14), step: 2, stamps };
  const shell = { phase: "running", at: start, startedAt: start };
  const pick = (worker, extra = {}) => pickRun(worker, { ...shell, ...extra }, "host", 7864);
  for (const step of [0, 1, 2, 3]) assert.equal(pick({ ...run, step }).step, step);
  assert.deepEqual(pick(run).stamps, stamps);
  assert.equal(pick({ ...run, startedAt: iso(-1000) }).step, 0);
  assert.equal(pick({ ...run, port: 9999 }).step, 0);
  assert.equal(pickRun(run, { phase: "running", at: start }, "host", 7864).step, 2, "旧壳也能看到编译");
  const ready = {
    ...run,
    phase: "ok",
    result: "ok",
    step: 4,
    finishedAt: iso(92221),
    stamps: [...stamps, { step: 4, at: start + 92186 }],
  };
  assert.equal(pick(ready).phase, "running");
  assert.equal(pick(ready).step, 4);
  const observingAt = start + 117081;
  const watching = pick(ready, { phase: "observing", observingAt });
  assert.equal(watching.step, 5);
  assert.equal(watching.finishedAt, null);
  const done = pick(ready, { phase: "switched", ok: true, at: start + 122129, observingAt });
  assert.equal(done.step, 5);
  assert.equal(done.stamps.at(-1).at, observingAt);
  assert.equal(done.startedAt, iso(0));
  assert.equal(done.finishedAt, iso(122129));
  const bad = pick(
    { ...run, phase: "fail", finishedAt: iso(81000) },
    { phase: "failed", at: start + 81100, reason: "tsc error" },
  );
  assert.equal(bad.step, 2);
  assert.equal(bad.error, "tsc error");
  assert.equal(pick(ready, { phase: "failed", at: start + 120000, observingAt }).step, 5);
}

// ------------------------------------------------- ⑭ 失败原因：从本轮 state 里读，别只剩退出码

{
  const since = Date.parse("2026-12-05T14:29:00Z");
  assert.equal(
    failureReasonFromRun(
      {
        result: "build-failed",
        error: "src/windowdrag.ts(221,7): error TS2353: 假的报错\n✗ 类型检查没过：web/dist 保持原样\n\n✗ 构建失败：web",
        finishedAt: "2026-12-05T14:29:16Z",
      },
      1,
      since,
    ),
    "构建失败：src/windowdrag.ts(221,7): error TS2353: 假的报错 / ✗ 类型检查没过：web/dist 保持原样 / ✗ 构建失败：web",
  );
  assert.equal(failureReasonFromRun(null, 1, since), "构建失败（退出码 1）");
  // 陈旧记录（finishedAt 早于本轮开跑）不能当这一轮的原因。
  assert.equal(
    failureReasonFromRun(
      { result: "build-failed", error: "上一轮的报错", finishedAt: "2026-12-05T14:28:00Z" },
      1,
      since,
    ),
    "构建失败（退出码 1）",
  );
  assert.equal(
    failureReasonFromRun(
      { result: "stash-failed", error: "git stash 冲突", finishedAt: "2026-12-05T14:29:16Z" },
      2,
      since,
    ),
    "部署失败（stash-failed）：git stash 冲突",
  );
  // failAfterStash 把「本地改动恢复失败」接在 message 最后，前 4 行截不到它，但它最要紧。
  const why = [
    "error TS1: 第一行",
    "noise 2",
    "noise 3",
    "noise 4",
    "noise 5",
    "本地改动恢复失败（stash: abc123）：boom",
  ];
  const reason = failureReasonFromRun(
    { result: "build-failed", error: why.join("\n"), finishedAt: "2026-12-05T14:29:16Z" },
    1,
    since,
  );
  assert.match(reason, /error TS1/);
  assert.match(reason, /本地改动恢复失败（stash: abc123）/, "恢复失败的那行不能被前 4 行截掉");
}

// ------------------------------------------------- ⑮ 构建失败原因：只取本轮输出里的报错行，不拿日志尾凑数

{
  const noisy = [
    "> fake@1.0.0 build",
    "src/windowdrag.ts(221,7): error TS2353: Object literal may only specify known properties",
    ...Array.from({ length: 20 }, (_, i) => `dist.next/assets/chunk-${i}.js   10.00 kB │ gzip: 1.00 kB`),
    "(!) Some chunks are larger than 500 kB after minification.",
    "✗ 类型检查没过：web/dist 保持原样",
    "✗ 构建失败：web",
  ].join("\n");
  const why = failureLines(noisy);
  assert.match(why, /error TS2353/, "tsc 报错要留下");
  assert.match(why, /✗ 构建失败：web/);
  assert.doesNotMatch(why, /chunk-\d+\.js/, "产物体积表不是原因，不能占位置");
  assert.equal(failureLines(""), "", "一行都挑不到也不编");

  // readSince：只读 offset 之后新增的那一段；文件变短读不到、文件不存在=空串。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hotdeploy-log-"));
  const file = path.join(dir, "worker.log");
  fs.writeFileSync(file, "old-1\nold-2\n");
  const from = fs.statSync(file).size;
  fs.appendFileSync(file, "error TS1: 新的报错\nasset 1\n");
  assert.equal(readSince(file, from).trim(), "error TS1: 新的报错\nasset 1");
  assert.match(failureLines(readSince(file, from)), /error TS1/);
  assert.equal(readSince(file, 999999), "", "offset 超过文件长度就当没读到");
  assert.equal(readSince(path.join(dir, "nope.log"), 0), "");
  fs.rmSync(dir, { recursive: true, force: true });
}

// ------------------------------------------------- ⑯ build-id 的 id / sha 只描述 bridge 的产物（#917）

// 事故现场：只编了 web，而 c39c6215..HEAD 里有 bridge/ 的改动（#864）。
// 那一版 build-id 把 sha 抄成了 HEAD，脑拿旧 JS 报新 id，热部署从此再也不重编 bridge。
const incident = { built: ["web"], previousSha: "c39c6215" };
assert.equal(
  shouldAdvanceBridgeId({ ...incident, changed: ["web/src/app.ts", "bridge/src/subpages.ts"] }).advance,
  false,
  "改动里有 bridge/ 却没编 bridge：id 不许前进",
);
assert.match(
  shouldAdvanceBridgeId({ ...incident, changed: ["web/src/app.ts", "bridge/src/subpages.ts"] }).why,
  /bridge\/src\/subpages\.ts/,
  "要说清楚是被哪个文件拦下的",
);

assert.equal(
  shouldAdvanceBridgeId({ built: ["bridge", "web"], previousSha: "c39c6215", changed: ["bridge/src/subpages.ts"] })
    .advance,
  true,
  "真的编了 bridge：可以前进",
);
assert.equal(
  shouldAdvanceBridgeId({ ...incident, changed: ["web/src/app.ts"] }).advance,
  true,
  "改动只在 web：产物仍然等价，前进（热部署「已经在跑」的快路径靠它）",
);
assert.equal(
  shouldAdvanceBridgeId({ built: ["peer"], previousSha: "c39c6215", changed: ["peer/src/http.ts"] }).advance,
  true,
  "只编 peer 且改动就是 peer：前进",
);
assert.equal(
  shouldAdvanceBridgeId({
    built: ["peer"],
    previousSha: "c39c6215",
    changed: ["peer/src/http.ts", "bridge/src/index.ts"],
  }).advance,
  false,
  "编了 peer 但 bridge/ 也改过：还不能前进",
);
assert.equal(
  shouldAdvanceBridgeId({ ...incident, changed: ["package-lock.json"] }).advance,
  false,
  "根依赖变过：没编 bridge 就不敢说产物等价",
);
assert.equal(shouldAdvanceBridgeId({ ...incident, changed: null }).advance, false, "查不到改动清单：不许前进");
assert.equal(
  shouldAdvanceBridgeId({ built: ["bridge", "peer", "web"], previousSha: "c39c6215", changed: null }).advance,
  true,
  "全量重编过：查不到也不要紧",
);
assert.equal(
  shouldAdvanceBridgeId({ built: ["web"], previousSha: "", changed: ["web/src/app.ts"] }).advance,
  false,
  "没有基线、也没编产物：别写一个说不清的 id",
);
assert.equal(
  shouldAdvanceBridgeId({ built: ["peer"], previousSha: "", changed: ["peer/src/http.ts"] }).advance,
  false,
  "没有基线、只编了 peer：bridge/dist 里还是旧 JS，不能把新提交记上去",
);
assert.equal(
  shouldAdvanceBridgeId({ built: ["bridge"], previousSha: "", changed: null }).advance,
  false,
  "没有基线、只编了 bridge：peer 也是未知，与「查不到改动」同一把尺子",
);
assert.equal(
  shouldAdvanceBridgeId({ built: ["bridge", "peer"], previousSha: "", changed: null }).advance,
  true,
  "第一次就把两个包都编了：可以记",
);
assert.equal(packageFor(".\\bridge\\src\\index.ts"), "bridge", "Windows 分隔符与 ./ 前缀都要认");
assert.equal(packageFor("./peer/src/x.ts"), "peer");
assert.equal(packageFor("web/src/app.ts"), "", "web 变了不需要重编 bridge");
assert.equal(packageFor("docs/DECISIONS.md"), "");
assert.equal(packageFor(""), "");

console.log("hotdeploy-unit: ok");
