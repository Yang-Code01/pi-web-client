// 「存储位置」的核心：增量复制、逐目录切换、断电续做、不跟随链接的删除（D658）。
// 跑法：node --experimental-strip-types --test bridge/tests/storage-switch-unit.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { freePort } from "../../tools/free-port.mjs";

const box = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-storage-"));
process.env.PI_WEB_STATE = path.join(box, "unset");
process.env.PI_PEER_STATE = path.join(box, "unset-peer");

const { measureTree, placementOf, removeTree, renameHeld, syncTree } = await import("../src/storage/tree.ts");
const { bulkPath, planJobs, strayDirs, deadLinks, readRecord, writeRecord, BRIDGE_BULK, MARKER } =
  await import("../src/storage/layout.ts");
const { abandonStorage, storageGate } = await import("../src/storage/mover.ts");
const { StorageManager } = await import("../src/storage/manager.ts");
const { missingText } = await import("../src/storage/missing.ts");
const { halfDone, linkMissing, runSwitch, undoHalf, wrapUp } = await import("../src/storage/switch.ts");

const WIN = process.platform === "win32";
let n = 0;
/** 每个用例一套新的「状态目录 / 内网通目录 / 两块盘」。 */
let home, peer, diskA, diskB;

beforeEach(() => {
  const root = path.join(box, `case-${++n}`);
  home = path.join(root, "state");
  peer = path.join(root, "peer");
  diskA = path.join(root, "disk-a", "pi-web-client");
  diskB = path.join(root, "disk-b", "pi-web-client");
  for (const dir of [home, peer, diskA, diskB]) fs.mkdirSync(dir, { recursive: true });
  process.env.PI_WEB_STATE = home;
  process.env.PI_PEER_STATE = peer;
});

after(async () => {
  await removeTree(box);
});

const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file) => fs.readFileSync(file, "utf8");
const seed = () => {
  put(path.join(home, "passphrase.txt"), "secret");
  put(path.join(home, "ctxlog", "ab", "one.jsonl"), "1\n");
  put(path.join(home, "notes", "items", "n1", "body.html"), "<p>hi</p>");
  put(path.join(peer, "inbox", "file.bin"), "inbox");
  put(path.join(peer, "config.json"), "{}");
};
const move = (target, id = "1", hooks = {}) => runSwitch(planJobs(target), target, id, { heldMs: 300, ...hooks });

// ---------------------------------------------------------------- 增量复制

test("第二遍只补差量：没变的不重写，变了 / 多了 / 少了的都跟上", async () => {
  const src = path.join(home, "ctxlog");
  const dst = path.join(diskA, "ctxlog");
  put(path.join(src, "same.txt"), "same");
  put(path.join(src, "sub", "grow.txt"), "a");
  put(path.join(src, "gone.txt"), "x");
  await syncTree(src, dst);
  const before = fs.statSync(path.join(dst, "same.txt"));

  fs.appendFileSync(path.join(src, "sub", "grow.txt"), "b");
  fs.rmSync(path.join(src, "gone.txt"));
  put(path.join(src, "new", "n.txt"), "n");
  await syncTree(src, dst);

  assert.equal(fs.statSync(path.join(dst, "same.txt")).ctimeMs, before.ctimeMs, "没变的文件不该再写一遍");
  assert.equal(read(path.join(dst, "sub", "grow.txt")), "ab");
  assert.equal(read(path.join(dst, "new", "n.txt")), "n");
  assert.equal(fs.existsSync(path.join(dst, "gone.txt")), false);
});

test("大小没变、内容变了也认得出来（按修改时间）", async () => {
  const src = path.join(home, "a");
  const dst = path.join(diskA, "a");
  put(path.join(src, "f"), "111");
  await syncTree(src, dst);
  fs.writeFileSync(path.join(src, "f"), "222");
  fs.utimesSync(path.join(src, "f"), new Date(), new Date(Date.now() + 5000));
  await syncTree(src, dst);
  assert.equal(read(path.join(dst, "f")), "222");
});

test("复制途中被改的文件（大小不变），停机那一遍会重新补齐", async () => {
  const src = path.join(home, "filesearch");
  const dst = path.join(diskA, "filesearch");
  fs.mkdirSync(src, { recursive: true });
  const db = path.join(src, "db");
  fs.writeFileSync(db, Buffer.alloc(40 * 1024 * 1024, 1));
  let touched = false;
  await syncTree(src, dst, {
    lenient: true,
    onBytes: () => {
      if (touched) return;
      touched = true; // 第一块已经读走了，这时索引库往开头写了一页：大小不变
      const fd = fs.openSync(db, "r+");
      fs.writeSync(fd, Buffer.alloc(4096, 9), 0, 4096, 0);
      fs.closeSync(fd);
    },
  });
  assert.ok(touched);
  assert.notEqual(fs.readFileSync(path.join(dst, "db"))[0], 9, "前提：这一遍复制到的是旧内容");
  await syncTree(src, dst);
  assert.ok(fs.readFileSync(db).equals(fs.readFileSync(path.join(dst, "db"))), "停机那一遍必须补上");
});

test("同一个时钟节拍里又被改了一次：大小和时间都没变，停机那一遍也要补上", async () => {
  const src = path.join(home, "a");
  const dst = path.join(diskA, "a");
  const file = path.join(src, "f");
  put(file, "111");
  const { atime, mtime } = fs.statSync(file);
  await syncTree(src, dst, { lenient: true });
  fs.writeFileSync(file, "222");
  fs.utimesSync(file, atime, mtime);
  await syncTree(src, dst);
  assert.equal(read(path.join(dst, "f")), "222");
});

for (const [disk, step] of [
  ["exFAT（10 毫秒）", 10],
  ["FAT32（2 秒）", 2000],
]) {
  test(`目标盘时间记得粗：${disk}，没变的不重拷，变了的照样认得出`, async (t) => {
    const src = path.join(home, "a");
    const dst = path.join(diskA, "a");
    const hour = Date.now() / 1000 - 3600;
    for (const [i, name] of ["x", "y", "z"].entries()) {
      put(path.join(src, name), "111");
      fs.utimesSync(path.join(src, name), hour, hour + i * 7 + 0.123_4);
    }
    const { utimes, copyFile } = fs.promises;
    const copied = [];
    const round = (s) => (Math.floor((s * 1000) / step) * step) / 1000;
    t.mock.method(fs.promises, "utimes", (file, a, m) => utimes(file, round(a), round(m)));
    t.mock.method(fs.promises, "copyFile", (from, to) => {
      copied.push(path.basename(from));
      return copyFile(from, to);
    });

    await syncTree(src, dst, { lenient: true });
    assert.deepEqual(copied.sort(), ["x", "y", "z"]);
    copied.length = 0;
    fs.writeFileSync(path.join(src, "y"), "222"); // 大小没变
    await syncTree(src, dst);
    assert.deepEqual(copied, ["y"]);
    assert.equal(read(path.join(dst, "y")), "222");
    assert.deepEqual(fs.readdirSync(dst).sort(), ["x", "y", "z"], "试精度的文件不留下");
  });
}

test("只读文件能复制、能再盖一次、能删（git 的对象文件就是只读的）", async () => {
  const src = path.join(home, "market");
  const dst = path.join(diskA, "market");
  put(path.join(src, "obj"), "v1");
  fs.chmodSync(path.join(src, "obj"), 0o444);
  await syncTree(src, dst);
  fs.chmodSync(path.join(src, "obj"), 0o666);
  fs.writeFileSync(path.join(src, "obj"), "v2-longer");
  fs.chmodSync(path.join(src, "obj"), 0o444);
  await syncTree(src, dst);
  assert.equal(read(path.join(dst, "obj")), "v2-longer");
  await removeTree(src);
  assert.equal(fs.existsSync(src), false);
});

test("大文件分块复制，进度是连续的，内容一致", async () => {
  const src = path.join(home, "filesearch");
  const dst = path.join(diskA, "filesearch");
  fs.mkdirSync(src, { recursive: true });
  const big = Buffer.alloc(33 * 1024 * 1024 + 7, 7);
  big.write("tail", big.length - 4);
  fs.writeFileSync(path.join(src, "db"), big);
  const steps = [];
  await syncTree(src, dst, { onBytes: (b) => steps.push(b) });
  assert.ok(steps.length > 5, "几十 MB 的文件不该只报一次进度");
  assert.equal(
    steps.reduce((a, b) => a + b, 0),
    big.length,
  );
  assert.ok(fs.readFileSync(path.join(dst, "db")).equals(big));
  const again = [];
  const ctime = fs.statSync(path.join(dst, "db")).ctimeMs;
  await syncTree(src, dst, { onBytes: (b) => again.push(b) });
  assert.equal(fs.statSync(path.join(dst, "db")).ctimeMs, ctime, "第二遍不该重写大文件");
});

test("目录里的链接照原样重建，统计与删除都不进链接", async () => {
  const real = path.join(home, "runtimes", "python", "cpython-3.12.13");
  put(path.join(real, "python.exe"), "exe");
  fs.symlinkSync(real, path.join(home, "runtimes", "python", "cpython-3.12"), "junction");
  assert.equal((await measureTree(path.join(home, "runtimes"))).files, 1, "链接那一头不重复计");

  const dst = path.join(diskA, "runtimes");
  await syncTree(path.join(home, "runtimes"), dst);
  const link = placementOf(path.join(dst, "python", "cpython-3.12"));
  assert.equal(link.kind, "link");

  await removeTree(path.join(dst, "python", "cpython-3.12"));
  assert.equal(read(path.join(real, "python.exe")), "exe", "删链接不能动到那一头");
});

test("大文件搬过去还带着执行位", { skip: WIN && "Windows 没有执行位" }, async () => {
  const src = path.join(home, "runtimes");
  const dst = path.join(diskA, "runtimes");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "node"), Buffer.alloc(33 * 1024 * 1024, 1));
  fs.chmodSync(path.join(src, "node"), 0o755);
  await syncTree(src, dst);
  assert.equal(fs.statSync(path.join(dst, "node")).mode & 0o777, 0o755);
});

test("指向文件的链接、写相对路径的目录链接，重建后都打得开", async (t) => {
  const src = path.join(home, "market");
  put(path.join(src, "real", "a.txt"), "a");
  try {
    fs.symlinkSync(path.join("real", "a.txt"), path.join(src, "file-link"), "file");
    fs.symlinkSync("real", path.join(src, "dir-link"), "dir");
  } catch (err) {
    if (err.code === "EPERM") return t.skip("这台机器没有建符号链接的权限");
    throw err;
  }
  const staging = path.join(diskA, "staging");
  await syncTree(src, staging);
  const dst = path.join(diskA, "market");
  fs.renameSync(staging, dst); // 搬回默认位置就是这样改名过来的：写死绝对路径的会断
  assert.equal(read(path.join(dst, "file-link")), "a");
  assert.equal(read(path.join(dst, "dir-link", "a.txt")), "a");
});

// ---------------------------------------------------------------- 切换

test("搬走之后：逻辑路径读写照旧，实体在新盘，设置留在原处，旧数据还在", async () => {
  seed();
  const out = await move(diskA);
  assert.deepEqual(out.stuck, []);

  const legacy = path.join(home, "ctxlog", "ab", "one.jsonl"); // 历史会话里写死的就是这种路径
  assert.equal(read(legacy), "1\n");
  fs.appendFileSync(legacy, "2\n");
  assert.equal(read(path.join(bulkPath(diskA, "bridge", "ctxlog"), "ab", "one.jsonl")), "1\n2\n");
  assert.equal(read(path.join(peer, "inbox", "file.bin")), "inbox");
  assert.equal(placementOf(path.join(peer, "inbox")).kind, "link");

  assert.equal(fs.lstatSync(path.join(home, "passphrase.txt")).isFile(), true);
  assert.equal(fs.existsSync(path.join(diskA, "bridge", "passphrase.txt")), false, "口令不能跟着搬出用户目录");
  assert.equal(read(path.join(home, ".old-1", "ctxlog", "ab", "one.jsonl")), "1\n", "旧数据只改名不删");
  assert.deepEqual(out.old.sort(), [path.join(home, ".old-1"), path.join(peer, ".old-1")].sort());
  assert.deepEqual(strayDirs(diskA), []);
});

test("还没有过的目录也先链好：以后第一次用到时不会又长在默认位置", async () => {
  seed();
  await move(diskA);
  const uploads = path.join(home, "uploads");
  assert.equal(placementOf(uploads).kind, "link");
  fs.mkdirSync(path.join(uploads, "s1"), { recursive: true });
  assert.ok(fs.existsSync(path.join(diskA, "bridge", "uploads", "s1")));

  fs.unlinkSync(uploads); // 换新版后多出来的目录：开机时补链接
  assert.equal(linkMissing(diskA), 1);
  assert.equal(linkMissing(diskA), 0);
  assert.equal(placementOf(uploads).kind, "link");
});

test("复制时还没有、切换前刚长出来的目录：里面是真数据，要一起搬", async () => {
  seed();
  const jobs = planJobs(diskA);
  assert.equal(jobs.find((job) => job.dir === "uploads").from, null);
  put(path.join(home, "uploads", "s1", "a.png"), "png"); // 联机复制那几分钟里第一次传附件
  await runSwitch(jobs, diskA, "1", { heldMs: 300 });
  assert.equal(read(path.join(home, "uploads", "s1", "a.png")), "png");
  assert.equal(read(path.join(diskA, "bridge", "uploads", "s1", "a.png")), "png");
});

test("断在「挪开」和「放链接」之间：重跑接着做完，数据一个不少", async () => {
  seed();
  const jobs = planJobs(diskA);
  const job = jobs.find((one) => one.dir === "ctxlog");
  await syncTree(job.from, job.staging);
  fs.mkdirSync(path.join(home, ".old-1"));
  fs.renameSync(job.from, path.join(home, ".old-1", "ctxlog"));
  assert.equal(fs.existsSync(job.logical), false);
  assert.deepEqual(
    halfDone(jobs, diskA, "1").map((one) => one.dir),
    ["ctxlog"],
  );

  const out = await runSwitch(jobs, diskA, "1", { heldMs: 300 });
  assert.deepEqual(out.stuck, []);
  assert.equal(read(path.join(home, "ctxlog", "ab", "one.jsonl")), "1\n");
  assert.deepEqual(halfDone(jobs, diskA, "1"), []);
});

test("反复起不完就放弃：以前搬成的也算数，旧数据都登记；没搬的留在原处", async () => {
  seed();
  const jobs = planJobs(diskA);
  const pick = (dir) => jobs.filter((one) => one.dir === dir);
  await runSwitch(pick("notes"), diskA, "1", { heldMs: 300 }); // 第一次搬完一个就死了
  const [job] = pick("ctxlog"); // 第二次断在半路
  await syncTree(job.from, job.staging);
  fs.renameSync(job.from, path.join(home, ".old-1", "ctxlog"));

  const out = await wrapUp(jobs, diskA, "1", { heldMs: 300 });
  assert.equal(out.moved, 2);
  assert.deepEqual(out.old, [path.join(home, ".old-1")]);
  assert.equal(read(path.join(home, "ctxlog", "ab", "one.jsonl")), "1\n");
  assert.equal(placementOf(path.join(peer, "inbox")).kind, "dir", "没轮到的留在原处");
  assert.deepEqual(strayDirs(diskA), ["inbox"]);
});

test("断电后原位被建了个空壳：不能拿空壳把完整的副本镜像成空的", async () => {
  seed();
  const jobs = planJobs(diskA);
  const job = jobs.find((one) => one.dir === "ctxlog");
  await syncTree(job.from, job.staging);
  fs.mkdirSync(path.join(home, ".old-1"));
  fs.renameSync(job.from, path.join(home, ".old-1", "ctxlog"));
  fs.mkdirSync(job.logical); // 空壳

  await runSwitch(jobs, diskA, "1", { heldMs: 300 });
  assert.equal(read(path.join(home, "ctxlog", "ab", "one.jsonl")), "1\n");
  assert.equal(placementOf(path.join(home, "ctxlog")).kind, "link");
});

test("整个跑完再跑一遍什么都不变（切换完、记录还没写就断电）", async () => {
  seed();
  const jobs = planJobs(diskA);
  await runSwitch(jobs, diskA, "1", { heldMs: 300 });
  fs.appendFileSync(path.join(home, "ctxlog", "ab", "one.jsonl"), "after\n");
  const out = await runSwitch(jobs, diskA, "1", { heldMs: 300 });
  assert.deepEqual(out.stuck, []);
  assert.equal(read(path.join(home, "ctxlog", "ab", "one.jsonl")), "1\nafter\n", "不能拿旧数据盖回去");
});

test("有程序占着的目录留在原处，其余照搬；放开后再搬一次就好", { skip: !WIN && "只有 Windows 会拦" }, async () => {
  seed();
  const fd = fs.openSync(path.join(home, "ctxlog", "ab", "one.jsonl"), "a");
  let out;
  try {
    out = await move(diskA);
  } finally {
    fs.closeSync(fd);
  }
  assert.deepEqual(
    out.stuck.map((one) => one.dir),
    ["ctxlog"],
  );
  assert.match(out.stuck[0].code, /EPERM|EBUSY|EACCES/);
  assert.ok(
    out.old.every((dir) => fs.readdirSync(dir).length),
    "旧数据里不留空壳",
  );
  assert.equal(placementOf(path.join(home, "ctxlog")).kind, "dir");
  assert.equal(read(path.join(home, "ctxlog", "ab", "one.jsonl")), "1\n");
  assert.equal(placementOf(path.join(home, "notes")).kind, "link");
  assert.deepEqual(strayDirs(diskA), ["ctxlog"]);

  const again = await move(diskA, "2");
  assert.deepEqual(again.stuck, []);
  assert.deepEqual(strayDirs(diskA), []);
});

test("再换一块盘：逻辑路径还是老样子，链接直接指过去，不经过第一块盘", async () => {
  seed();
  await move(diskA, "1");
  put(path.join(home, "notes", "items", "n2", "body.html"), "second");
  const out = await move(diskB, "2");
  assert.deepEqual(out.stuck, []);
  assert.equal(placementOf(path.join(home, "notes")).to, bulkPath(diskB, "bridge", "notes"));
  assert.equal(read(path.join(home, "notes", "items", "n2", "body.html")), "second");
  assert.deepEqual(out.old.sort(), [path.join(diskA, "bridge", ".old-2"), path.join(diskA, "peer", ".old-2")].sort());
});

test("切换途中原来那块盘掉线：没搬完的不能拿旧副本冒充搬成了，已搬的旧数据照样登记", async () => {
  seed();
  await move(diskA, "1");
  const jobs = planJobs(diskB);
  for (const job of jobs) if (job.from) await syncTree(job.from, job.staging); // 联机复制
  fs.appendFileSync(path.join(home, "ctxlog", "ab", "one.jsonl"), "late\n"); // 之后又写了东西
  await runSwitch(
    jobs.filter((one) => one.dir === "notes"),
    diskB,
    "2",
    { heldMs: 300 },
  );
  await renameHeld(diskA, `${diskA}-unplugged`, 5_000);

  const out = await runSwitch(jobs, diskB, "2", { heldMs: 300 });
  assert.ok(out.stuck.some((one) => one.dir === "ctxlog"));
  assert.equal(placementOf(path.join(home, "ctxlog")).to, bulkPath(diskA, "bridge", "ctxlog"), "还指着原来那块盘");
  assert.deepEqual(out.old, [path.join(diskA, "bridge", ".old-2")]);

  await renameHeld(`${diskA}-unplugged`, diskA, 5_000);
  const again = await move(diskB, "3");
  assert.deepEqual(again.stuck, []);
  assert.equal(read(path.join(home, "ctxlog", "ab", "one.jsonl")), "1\nlate\n");
});

test("搬回默认位置：变回真目录，不留链接和暂存目录", async () => {
  seed();
  await move(diskA, "1");
  put(path.join(home, "notes", "items", "n2", "body.html"), "second");
  const out = await move(null, "2");
  assert.deepEqual(out.stuck, []);
  assert.equal(placementOf(path.join(home, "notes")).kind, "dir");
  assert.equal(read(path.join(home, "notes", "items", "n2", "body.html")), "second");
  assert.equal(fs.existsSync(path.join(home, ".incoming")), false);
  assert.equal(fs.existsSync(path.join(peer, ".incoming")), false);
  assert.deepEqual(planJobs(null), []);
});

test("搬回默认位置断在最后一步：暂存目录还在，就不能当做完了", async () => {
  seed();
  await move(diskA, "1");
  const jobs = planJobs(null);
  const job = jobs.find((one) => one.dir === "notes");
  await syncTree(job.from, job.staging);
  const old = path.join(diskA, "bridge", ".old-2");
  fs.mkdirSync(old);
  fs.renameSync(job.from, path.join(old, "notes"));
  fs.unlinkSync(job.logical);
  fs.mkdirSync(job.logical); // 链接拆了、暂存还没改名过来，又有人建了空壳

  await runSwitch(jobs, null, "2", { heldMs: 300 });
  assert.equal(read(path.join(home, "notes", "items", "n1", "body.html")), "<p>hi</p>");
});

test(
  "最后一步没做成：挪开的放回去，老路径照样读得到，而且说得出它没搬成",
  {
    skip: !WIN && "只有 Windows 会拦",
  },
  async () => {
    seed();
    put(path.join(diskA, MARKER), "{}");
    await move(diskA, "1");
    const jobs = planJobs(null);
    const job = jobs.find((one) => one.dir === "notes");
    await syncTree(job.from, job.staging);
    const fd = fs.openSync(path.join(job.staging, "items", "n1", "body.html"), "r"); // 暂存目录改不了名
    let out;
    try {
      out = await runSwitch(jobs, null, "2", { heldMs: 300 });
    } finally {
      fs.closeSync(fd);
    }
    assert.deepEqual(
      out.stuck.map((one) => one.dir),
      ["notes"],
    );
    assert.equal(placementOf(path.join(home, "notes")).to, bulkPath(diskA, "bridge", "notes"), "链接要接回去");
    assert.equal(read(path.join(home, "notes", "items", "n1", "body.html")), "<p>hi</p>");
    assert.deepEqual(strayDirs(null), ["notes"], "搬回默认位置时留下的也要报出来");

    const again = await move(null, "3");
    assert.deepEqual(again.stuck, []);
    assert.deepEqual(strayDirs(null), []);
    assert.equal(read(path.join(home, "notes", "items", "n1", "body.html")), "<p>hi</p>");
  },
);

/** 从 A 盘往外搬，断在「旧的挪开」和「放上新的」之间：原位的旧链接这时指着空处。 */
async function cutHalfway(target) {
  seed();
  await move(diskA, "1");
  const jobs = planJobs(target);
  const job = jobs.find((one) => one.dir === "notes");
  await syncTree(job.from, job.staging);
  fs.mkdirSync(path.join(diskA, "bridge", ".old-2"));
  fs.renameSync(job.from, path.join(diskA, "bridge", ".old-2", "notes"));
  const state = { id: "2", target, phase: "switching", jobs, startedAt: 1, attempts: 1, aclOk: true };
  writeRecord({ base: diskA, aclOk: true, move: { ...state, total: { bytes: 0, files: 0 } }, old: [], last: null });
  assert.deepEqual(
    deadLinks().map((one) => one.logical),
    [path.join(home, "notes")],
  );
  return jobs;
}

test("断电时原位的旧链接正好是断的：不能当成「盘没接上」拒绝启动，要放行接着做完", async () => {
  const jobs = await cutHalfway(null);
  assert.equal(missingText(), "");
  await runSwitch(jobs, null, "2", { heldMs: 300 });
  assert.equal(read(path.join(home, "notes", "items", "n1", "body.html")), "<p>hi</p>");
});

test("断在半路、新位置那块盘又掉了：退回原样，照常用", async () => {
  const jobs = await cutHalfway(diskB);
  await renameHeld(diskB, `${diskB}-unplugged`, 5_000);
  await undoHalf(jobs, diskB, "2", 300);
  assert.equal(read(path.join(home, "notes", "items", "n1", "body.html")), "<p>hi</p>");
  assert.deepEqual(deadLinks(), []);
});

test("盘真的没接上：切换到一半也照样说", async () => {
  await cutHalfway(null);
  await renameHeld(diskA, `${diskA}-unplugged`, 5_000); // 杀软可能正扫着
  assert.match(missingText(), /读不到/);
  assert.ok(missingText().includes(diskA));
});

test("索引库还躺在老位置时切换：先收进子目录，跟着一起搬走", async () => {
  seed();
  put(path.join(home, "filesearch.db"), "index"); // 热部署那次上一个脑开着它，没挪成
  const jobs = planJobs(diskA);
  assert.equal(jobs.find((one) => one.dir === "filesearch").from, null);
  put(path.join(diskA, MARKER), "{}");
  const state = { id: "1", target: diskA, phase: "switching", jobs, startedAt: 1, attempts: 0, aclOk: true };
  writeRecord({ base: null, aclOk: null, move: { ...state, total: { bytes: 0, files: 0 } }, old: [], last: null });
  delete process.env.PI_HOST_LINK; // 没有壳：搬完接着往下走，不退出进程
  process.env.PI_WEB_PORT = String(await freePort());
  process.env.PI_WEB_HOST = "127.0.0.1";
  await storageGate();
  assert.equal(read(path.join(diskA, "bridge", "filesearch", "filesearch.db")), "index");
  assert.equal(fs.existsSync(path.join(home, "filesearch.db")), false);
});

const newManager = () =>
  new StorageManager({
    log: () => {},
    busy: () => ({ running: 0, e2e: 0 }),
    respawn: () => true,
    deploying: () => false,
  });
async function settle(manager) {
  for (let i = 0; i < 200; i += 1) {
    const snap = manager.snapshot();
    if (snap.phase !== "purging" && !snap.measuring) return snap;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("等太久");
}

test("放弃到一半脑没了：记录还在，能再放弃一次，删完才算完", async () => {
  seed();
  const jobs = planJobs(diskA);
  for (const job of jobs) if (job.from) await syncTree(job.from, job.staging);
  put(path.join(diskA, MARKER), JSON.stringify({ app: "pi-web-client", home }));
  const state = { id: "1", target: diskA, phase: "copied", jobs, startedAt: 1, attempts: 0, aclOk: true };
  writeRecord({ base: null, aclOk: null, move: { ...state, total: { bytes: 0, files: 0 } }, old: [], last: null });

  const dying = newManager();
  dying.cancel();
  dying.dispose();
  assert.equal(readRecord().move?.phase, "copying", "副本可能只剩一半，不能再说「复制好了」");

  const next = newManager();
  assert.equal((await settle(next)).phase, "interrupted");
  next.cancel();
  assert.equal((await settle(next)).phase, "idle");
  next.dispose();
  assert.equal(readRecord().move, null);
  assert.equal(fs.existsSync(diskA), false, "副本和空壳都收掉了");
  assert.equal(read(path.join(home, "ctxlog", "ab", "one.jsonl")), "1\n");
});

test("放弃时那块盘没接上：放得掉；盘接回来再选同一个位置，不会被那份作废的副本拦住", async () => {
  seed();
  const jobs = planJobs(diskA);
  for (const job of jobs) if (job.from) await syncTree(job.from, job.staging);
  put(path.join(diskA, MARKER), JSON.stringify({ app: "pi-web-client", home, aclOk: true }));
  const state = { id: "1", target: diskA, phase: "copying", jobs, startedAt: 1, attempts: 0, aclOk: true };
  writeRecord({ base: null, aclOk: null, move: { ...state, total: { bytes: 0, files: 0 } }, old: [], last: null });
  await renameHeld(diskA, `${diskA}-unplugged`, 5_000);

  const manager = newManager();
  manager.cancel();
  assert.equal((await settle(manager)).phase, "idle");
  assert.equal(readRecord().move, null);
  assert.deepEqual(readRecord().dropped, [diskA]);

  await renameHeld(`${diskA}-unplugged`, diskA, 5_000);
  assert.equal(manager.check(path.dirname(diskA)).base, diskA);
  manager.start(path.dirname(diskA));
  assert.deepEqual(readRecord().dropped, [], "用上了就不再是作废的");
  manager.dispose();
});

/** 切换做到一半（`notes` 已经切过去，还没放的目录也有链好的），新盘坏了。 */
async function targetDies(base, phase) {
  const jobs = planJobs(diskB);
  await runSwitch(
    jobs.filter((one) => ["notes", "exports"].includes(one.dir)),
    diskB,
    "2",
    { heldMs: 300 },
  );
  const state = { id: "2", target: diskB, phase, jobs, startedAt: 1, attempts: 1, aclOk: true };
  writeRecord({ base, aclOk: true, move: { ...state, total: { bytes: 0, files: 0 } }, old: [], last: null });
  await renameHeld(diskB, `${diskB}-dead`, 5_000);
}

for (const from of ["默认位置", "另一块盘"]) {
  test(`从${from}切换到一半，新盘坏了：不用等它回来，退回原来的位置照常用`, async () => {
    seed();
    if (from === "另一块盘") {
      await move(diskA, "1");
      put(path.join(diskA, MARKER), "{}");
    }
    const base = from === "另一块盘" ? diskA : null;
    await targetDies(base, "switching");
    assert.equal(missingText(), "");
    delete process.env.PI_HOST_LINK;
    process.env.PI_WEB_PORT = String(await freePort());
    process.env.PI_WEB_HOST = "127.0.0.1";
    await storageGate();
    assert.equal(read(path.join(home, "notes", "items", "n1", "body.html")), "<p>hi</p>");
    assert.deepEqual(deadLinks(), []);
    assert.equal(missingText(), "", "下次开机也不受影响");
    assert.equal(readRecord().base, base);
    assert.equal(readRecord().last.failure.code, "storage_missing");
  });
}

test("盘坏了重来：旧数据在另一块盘上的，也说得出在哪、记得下来", async () => {
  seed();
  await move(diskA, "1");
  await targetDies(diskA, "copied");
  const kept = path.join(diskA, "bridge", ".old-2");
  assert.ok((await abandonStorage()).includes(kept));
  assert.deepEqual(readRecord().old, [kept]);
  assert.equal(read(path.join(kept, "notes", "items", "n1", "body.html")), "<p>hi</p>");
});

test("删旧数据时有一块盘没接上：删得到的删掉，删不到的留着记录并说出来", async () => {
  const here = path.join(home, ".old-1");
  put(path.join(here, "ctxlog", "a"), "old");
  const letter = [..."QRSTUVWXYZ"].find((one) => !fs.existsSync(`${one}:\\`));
  const away = path.join(WIN ? `${letter}:\\` : path.join(diskB, "gone"), "pi-web-client", "bridge", ".old-2");
  writeRecord({ base: null, aclOk: null, move: null, old: [here, away], last: null });

  const manager = newManager();
  manager.purge();
  const snap = await settle(manager);
  assert.equal(fs.existsSync(here), false);
  assert.deepEqual(readRecord().old, [away]);
  assert.equal(snap.failure?.code, "storage_old_missing");
  assert.throws(() => manager.purge(), { code: "storage_old_missing" });

  // 用户自己在资源管理器里删掉的：放它的地方还在，就不用再提了
  writeRecord({ ...readRecord(), old: [here] });
  manager.purge();
  assert.equal((await settle(manager)).old, null);
  manager.dispose();
});

test("用户自己用 mklink 挪走的目录，不当成「没搬过去」", () => {
  const mine = path.join(home, "..", "my-disk", "logs");
  fs.mkdirSync(mine, { recursive: true });
  fs.symlinkSync(mine, path.join(home, "logs"), "junction");
  assert.deepEqual(strayDirs(null), []);
});

test("数据盘没挂上：认得出是哪些链接断了", async () => {
  seed();
  await move(diskA, "1");
  assert.deepEqual(deadLinks(), []);
  await renameHeld(diskA, `${diskA}-unplugged`, 5_000); // 杀软可能正扫着
  const dead = deadLinks();
  assert.ok(dead.length >= Object.keys(BRIDGE_BULK).length);
  assert.ok(dead.every((one) => one.to.startsWith(diskA)));
});
