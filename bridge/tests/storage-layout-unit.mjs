// 「存储位置」的归类表与目标校验（D658）。
// 跑法：node --experimental-strip-types --test bridge/tests/storage-layout-unit.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const box = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-layout-"));
const home = path.join(box, "state");
fs.mkdirSync(home);
process.env.PI_WEB_STATE = home;
process.env.PI_PEER = "0";

const { BRIDGE_BULK, BRIDGE_KEEP, PEER_BULK, peerHome } = await import("../src/storage/layout.ts");
const { assertNoLeftover, resolveTarget, prepareTarget, retireTarget, targetAlive } =
  await import("../src/storage/prepare.ts");
const { fileIndexDb } = await import("../src/storage/index-db.ts");

after(() => fs.rmSync(box, { recursive: true, force: true }));

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) return sources(full);
    return ent.name.endsWith(".ts") ? [fs.readFileSync(full, "utf8")] : [];
  });
}

/** 源码里用到的状态目录顶层名字：`statePath("x"…)`、`path.join(stateDir(), "x"…)`、`path.join(opts.stateDir, "x")`。 */
function topNames(pkg) {
  const names = new Set();
  for (const text of sources(path.join(ROOT, pkg, "src"))) {
    for (const re of [/statePath\(\s*"([^"]+)"/g, /path\.join\(\s*(?:opts\.)?stateDir(?:\(\))?,\s*"([^"]+)"/g])
      for (const hit of text.matchAll(re)) names.add(hit[1]);
  }
  return names;
}

/** 没有扩展名、但确实是文件的那几个。 */
const PLAIN_FILES = new Set(["secret", "notify-token", "nodeId"]);
const isDir = (name) => !name.includes(".") && !PLAIN_FILES.has(name);

test("桥的每个顶层目录都归了类：新加一个就得想清楚它能不能搬", () => {
  const used = topNames("bridge");
  for (const text of sources(path.join(ROOT, "bridge", "src", "slides")))
    for (const hit of text.matchAll(/\bdir: "([\w-]+)"/g)) used.add(hit[1]); // docpdf 的缓存目录名是传进去的
  const known = new Set([...Object.keys(BRIDGE_BULK), ...BRIDGE_KEEP]);
  const missing = [...used].filter((name) => isDir(name) && !known.has(name));
  assert.deepEqual(
    missing,
    [],
    "这些目录没归类。会长大的进 BRIDGE_BULK；带密钥的、常驻进程占着的、控制用的小文件进 BRIDGE_KEEP（bridge/src/storage/layout.ts）",
  );
  // webview2 是桌面版窗口建的（launcher/window.cs），桥自己不碰
  const dead = [...known].filter((name) => !used.has(name) && name !== "webview2");
  assert.deepEqual(dead, [], "表里有、代码里已经不用的名字");
});

test("内网通的每个顶层目录都在表里", () => {
  const used = [...topNames("peer")].filter(isDir);
  assert.deepEqual(used.sort(), [...PEER_BULK].sort());
});

test("一个目录只归一边；装密钥的不在能搬的那边", () => {
  assert.deepEqual(
    BRIDGE_KEEP.filter((name) => name in BRIDGE_BULK),
    [],
  );
  for (const secret of ["github", "ssh", "mail", "jira", "market-git", "loopback"])
    assert.ok(BRIDGE_KEEP.includes(secret), `${secret} 里有密钥 / 令牌，要留在用户目录`);
});

test("测试 / 第二实例没给 PI_PEER_STATE 时，不碰用户真实的 ~/.pi-peer", () => {
  assert.equal(peerHome({}, true), path.join(os.homedir(), ".pi-peer"));
  assert.equal(peerHome({}, false), null);
  assert.equal(peerHome({ PI_PEER_STATE: path.join(box, "p") }, false), path.join(box, "p"));
  assert.equal(peerHome({ PI_PEER: "0" }, true), null);
});

const codeOf = (run) => {
  try {
    run();
    return "ok";
  } catch (err) {
    return err.code;
  }
};

test("选目录：在里面套一层自己的；自己以前建的能直接选中；别人的不要", () => {
  const disk = path.join(box, "disk");
  fs.mkdirSync(disk);
  const base = path.join(disk, "pi-web-client");
  assert.equal(resolveTarget(disk), base);
  assert.equal(fs.existsSync(base), false, "校验不该写盘");
  const aclOk = prepareTarget(base);
  assert.equal(targetAlive(base), true);
  assert.equal(prepareTarget(base), aclOk, "隔多久再选中，都记得权限收紧成功没有");
  fs.writeFileSync(path.join(base, "half-copied"), "x");
  assert.equal(resolveTarget(disk), base, "接着上次的：里面有东西也认");
  assert.equal(resolveTarget(base), base, "直接选中它本身也行");

  const other = path.join(box, "other", "pi-web-client");
  prepareTarget(other);
  const marker = path.join(other, ".pi-web-client.json");
  fs.writeFileSync(marker, JSON.stringify({ app: "pi-web-client", home: path.join(box, "someone-else") }));
  assert.equal(
    codeOf(() => resolveTarget(path.join(box, "other"))),
    "storage_taken",
  );
});

test("那边已经有以前搬过去的数据：不许再往里复制（复制会把它镜像掉）", () => {
  const base = path.join(box, "back-again", "pi-web-client");
  prepareTarget(base);
  fs.mkdirSync(path.join(base, "bridge", "notes"), { recursive: true });
  assertNoLeftover(base); // 只有空目录不算
  fs.writeFileSync(path.join(base, "bridge", "notes", "a.md"), "唯一的一份");
  assert.equal(
    codeOf(() => assertNoLeftover(base)),
    "storage_leftover",
  );
});

test("权限没收紧成功的目录再次选中：不能因为有标记就当成收紧过", () => {
  const base = path.join(box, "acl", "pi-web-client");
  prepareTarget(base);
  const marker = path.join(base, ".pi-web-client.json");
  const read = () => JSON.parse(fs.readFileSync(marker, "utf8"));
  assert.equal(read().aclOk, true);
  fs.writeFileSync(marker, JSON.stringify({ ...read(), aclOk: false }));
  prepareTarget(base);
  assert.equal(read().aclOk, true, "上次没成的这次重新试过，而不是沿用标记");
});

test("选在 git 仓库里、默认位置里面，都要拒绝", () => {
  const repo = path.join(box, "repo", "sub");
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(path.join(box, "repo", ".git"));
  assert.equal(
    codeOf(() => resolveTarget(repo)),
    "storage_in_repo",
  );
  fs.mkdirSync(path.join(home, "x"));
  assert.equal(
    codeOf(() => resolveTarget(path.join(home, "x"))),
    "storage_inside_home",
  );
});

test("收尾只收自己的空壳：里面还有东西、或者不是我们建的，都不动", () => {
  const base = path.join(box, "r1", "pi-web-client");
  prepareTarget(base);
  fs.mkdirSync(path.join(base, "bridge"));
  fs.writeFileSync(path.join(base, "user.txt"), "x");
  retireTarget(base);
  assert.ok(fs.existsSync(path.join(base, "user.txt")));
  fs.rmSync(path.join(base, "user.txt"));
  retireTarget(base);
  assert.equal(fs.existsSync(base), false);

  const foreign = path.join(box, "r2");
  fs.mkdirSync(foreign);
  retireTarget(foreign);
  assert.ok(fs.existsSync(foreign));
});

test("索引库从老位置挪进子目录；上一个脑还开着它就先用老的，绝不只挪走一半", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const legacy = path.join(home, "filesearch.db");
  const now = path.join(home, "filesearch", "filesearch.db");
  assert.equal(fileIndexDb(), now, "新装的直接用新位置");

  const old = new DatabaseSync(legacy);
  old.exec("PRAGMA journal_mode=WAL; CREATE TABLE files(path TEXT); INSERT INTO files VALUES('a')");
  if (process.platform === "win32") {
    // 热部署观察那几秒：上一个脑还开着库。SQLite 不许别人改它的名，主库没挪成，日志就不能先走。
    assert.equal(fileIndexDb(), legacy);
    assert.ok(fs.existsSync(`${legacy}-wal`));
    assert.equal(old.prepare("SELECT COUNT(*) c FROM files").get().c, 1);
  }
  old.close();

  // 上次没正常关库（被强杀）：日志还在，要跟着主库一起走，里面的内容不能丢。
  const killed = new DatabaseSync(legacy);
  killed.exec("PRAGMA journal_mode=WAL; INSERT INTO files VALUES('b')");
  const wal = fs.readFileSync(`${legacy}-wal`);
  const main = fs.readFileSync(legacy);
  killed.close();
  fs.writeFileSync(legacy, main);
  fs.writeFileSync(`${legacy}-wal`, wal);

  assert.equal(fileIndexDb(), now);
  assert.equal(fs.existsSync(legacy), false);
  const moved = new DatabaseSync(now);
  assert.equal(moved.prepare("SELECT COUNT(*) c FROM files").get().c, 2, "日志里那条也要读得到");
  moved.close();
  assert.equal(fileIndexDb(), now, "挪过之后不再动");
});
