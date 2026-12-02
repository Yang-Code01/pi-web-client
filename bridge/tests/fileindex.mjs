/**
 * D321 文件搜索索引：纯函数先行，再用临时目录跑一遍真扫描 + 真查询（node:sqlite）。
 *
 *   node bridge/tests/fileindex.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { autoScanOnBoot, escapeLike, FileIndex, volumeOf } from "../src/fileindex.ts";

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await check("escapeLike：%、_、\\ 变成字面量，普通字符不动", async () => {
  assert.equal(escapeLike("100%"), "100\\%");
  assert.equal(escapeLike("a_b"), "a\\_b");
  assert.equal(escapeLike("C:\\temp"), "C:\\\\temp");
  assert.equal(escapeLike("report"), "report");
});

await check("volumeOf：Windows 取盘符，POSIX 归到 /", async () => {
  if (process.platform === "win32") {
    assert.equal(volumeOf("C:\\Users\\x"), "C:");
    assert.equal(volumeOf("d:/work"), "D:");
  } else {
    assert.equal(volumeOf("/home/x"), "/");
  }
});

await check("autoScanOnBoot：只有用户自己的状态目录默认扫，临时目录等面板开口", async () => {
  assert.equal(autoScanOnBoot(true, {}), true, "默认目录：开机自己扫");
  assert.equal(autoScanOnBoot(false, {}), false, "PI_WEB_STATE 指向的临时目录：不扫");
  assert.equal(autoScanOnBoot(false, { PI_WEB_FILEINDEX: "1" }), true, "显式要就扫");
  assert.equal(autoScanOnBoot(true, { PI_WEB_FILEINDEX: "0" }), false, "显式不要就不扫");
  assert.equal(autoScanOnBoot(true, { PI_WEB_FILEINDEX: "" }), true, "空串等于没设");
});

await check("扫描一个临时目录：前缀能命中、子串也能命中、SKIP 目录不进库", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  const nested = path.join(root, "docs", "guide");
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(root, "report.md"), "a".repeat(120));
  fs.writeFileSync(path.join(nested, "install-report.txt"), "b".repeat(20));
  fs.writeFileSync(path.join(root, "notes.txt"), "c");
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "d");

  const index = new FileIndex({ dbFile: path.join(root, ".idx", "files.db"), roots: [root] });
  await index.open();
  assert.equal(index.status().state, "off", "空库时状态是 off");
  index.start();
  for (let i = 0; i < 100 && index.status().state !== "ready"; i += 1) await sleep(50);
  const ready = index.status();
  assert.equal(ready.state, "ready", `扫描没在 5s 内完成：${JSON.stringify(ready)}`);
  assert.ok(ready.indexed >= 3, `库里应该至少 3 条，实际 ${ready.indexed}`);

  const prefix = index.query("report");
  assert.ok(prefix.rows.length >= 1, "按名字前缀应命中 report.md");
  assert.equal(prefix.rows[0].name.toLowerCase().startsWith("report") || prefix.rows[0].name.includes("report"), true);

  const substr = index.query("install");
  assert.ok(
    substr.rows.some((r) => r.name === "install-report.txt"),
    "子串段应该补上 install-report.txt",
  );

  const none = index.query("没有这个文件xyz");
  assert.equal(none.rows.length, 0);

  const bySize = index.query("", { sort: "size" });
  assert.ok(bySize.rows.length >= 3);
  assert.ok(bySize.rows[0].size >= bySize.rows[bySize.rows.length - 1].size, "按大小排应从大到小");

  const skipped = index.query("index.js");
  assert.equal(
    skipped.rows.some((r) => r.path.includes("node_modules")),
    false,
    "node_modules 不该进库",
  );

  assert.equal(index.query("report", { limit: 1 }).rows.length, 1, "limit 生效");

  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("删掉的文件在下一次 syncPath 后消失", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  const gone = path.join(root, "gone.txt");
  fs.writeFileSync(gone, "x");
  const index = new FileIndex({ dbFile: path.join(root, ".idx", "files.db"), roots: [root] });
  await index.open();
  index.start();
  for (let i = 0; i < 100 && index.status().state !== "ready"; i += 1) await sleep(50);
  assert.equal(index.query("gone").rows.length, 1);
  fs.rmSync(gone, { force: true });
  await index.syncPath(gone);
  assert.equal(index.query("gone").rows.length, 0, "删掉之后不该还在结果里");
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("PI_WEB_FILEINDEX=0 时不开库", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  process.env.PI_WEB_FILEINDEX = "0";
  const index = new FileIndex({ dbFile: path.join(root, "files.db"), roots: [root] });
  await index.open();
  assert.equal(index.status().state, "off");
  assert.equal(index.query("x").rows.length, 0);
  delete process.env.PI_WEB_FILEINDEX;
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("卷勾选：全取消 = 一条不给，勾回一个 = 只剩它", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  fs.writeFileSync(path.join(root, "alpha.txt"), "x");
  const index = new FileIndex({ dbFile: path.join(root, ".idx", "files.db"), roots: [root] });
  await index.open();
  index.start();
  for (let i = 0; i < 100 && index.status().state !== "ready"; i += 1) await sleep(50);
  const vol = index.status().volumes[0].id;
  assert.equal(index.query("alpha").rows.length, 1);
  index.setVolumes([]);
  assert.equal(index.status().volumes[0].enabled, false, "全取消后卷应是 disabled");
  assert.equal(index.query("alpha").rows.length, 0, "全取消后一条都不该给 —— 空范围≠不限范围");
  index.setVolumes([vol]);
  assert.equal(index.status().volumes[0].enabled, true);
  assert.equal(index.query("alpha").rows.length, 1, "勾回之后应恢复");
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("扫到一半被打断：再开库不认半套索引，转 off 等重扫", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  const dbFile = path.join(root, ".idx", "files.db");
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbFile);
  db.exec(`
    CREATE TABLE files(path TEXT PRIMARY KEY, nlow TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0,
      mtime INTEGER NOT NULL DEFAULT 0, is_dir INTEGER NOT NULL DEFAULT 0, vol TEXT NOT NULL, gen INTEGER NOT NULL);
    CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);
  db.prepare("INSERT INTO files(path,nlow,size,mtime,is_dir,vol,gen) VALUES(?,?,?,?,?,?,?)").run(
    "C:\\half\\a.txt",
    "a.txt",
    1,
    0,
    0,
    "C:",
    1,
  );
  db.prepare("INSERT INTO meta(k, v) VALUES('scanStartedAt', ?)").run(String(Date.now()));
  db.close();
  const index = new FileIndex({ dbFile, roots: [root] });
  await index.open();
  assert.equal(index.status().state, "off", "半套索引不该当 ready —— 否则会永久缺一半文件");
  assert.equal(index.status().indexed, 1, "库里的行还在（只是等重扫清掉）");
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

// D324：2.06M 行的真库上，计划走歪 = 单次 20 s 的同步阻塞，面板空着、整个 bridge 停住。
// 计划只看 SQL 形状与索引，小库上 SQLite 的选择和大库一样（都没 ANALYZE），所以在这里钉死。
await check("查询计划：不走 idx_files_vol、前缀是区间、名字子串是覆盖扫描、空查询不排临时表", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  fs.writeFileSync(path.join(root, "alpha.txt"), "x");
  const index = new FileIndex({ dbFile: path.join(root, ".idx", "files.db"), roots: [root] });
  await index.open();
  index.start();
  for (let i = 0; i < 100 && index.status().state !== "ready"; i += 1) await sleep(50);
  const vols = [index.status().volumes[0].id];
  for (const sort of ["name", "size", "mtime"]) {
    for (const q of ["", "al", "pha"]) {
      for (const plan of index.explain(q, { volumes: vols, sort })) {
        assert.ok(!plan.includes("idx_files_vol"), `q=${q} sort=${sort} 走了 vol 索引：${plan}`);
        // 空查询按名字排就该顺着名字索引走（取够 LIMIT 就停）；有词时顺着它逐行回表找子串 = 读完整张表。
        if (q)
          assert.ok(
            !/SCAN files USING INDEX idx_files_nlow/.test(plan),
            `q=${q} sort=${sort} 顺着名字索引逐行回表：${plan}`,
          );
      }
    }
    const empty = index.explain("", { volumes: vols, sort })[0];
    assert.ok(!empty.includes("TEMP B-TREE"), `空查询 sort=${sort} 要走索引顺序，不排全表：${empty}`);
  }
  const [prefix, sub, ...rest] = index.explain("al", { volumes: vols });
  assert.match(prefix, /idx_files_nlow \(nlow>\? AND nlow<\?\)/, `前缀要用名字索引的区间：${prefix}`);
  assert.match(sub, /COVERING INDEX idx_files_nlow/, `名字子串要在索引上覆盖扫描：${sub}`);
  assert.equal(rest.length, 0, "不带分隔符时不该扫整条路径");
  assert.equal(index.explain("x/al", { volumes: vols }).length, 3, "带分隔符才加路径那一段");
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("只按名字匹配；搜索词带 \\ 或 / 才匹配路径", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  fs.mkdirSync(path.join(root, "docs", "guide"), { recursive: true });
  fs.writeFileSync(path.join(root, "docs", "guide", "install.txt"), "x");
  const index = new FileIndex({ dbFile: path.join(root, ".idx", "files.db"), roots: [root] });
  await index.open();
  index.start();
  for (let i = 0; i < 100 && index.status().state !== "ready"; i += 1) await sleep(50);
  const names = (q) => index.query(q).rows.map((r) => r.name);
  assert.deepEqual(names("guide"), ["guide"], "只命中名字叫 guide 的目录，不命中它下面的文件");
  assert.ok(names("guide/inst").includes("install.txt"), "带 / 时按路径命中");
  assert.ok(names(`guide${path.sep}inst`).includes("install.txt"), "带本机分隔符时按路径命中");
  assert.equal(names("100%").length, 0, "% 是字面量");
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("重建索引不清表：重扫期间照样搜得到，扫完删掉没再见到的行", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  fs.writeFileSync(path.join(root, "keep.txt"), "x");
  fs.writeFileSync(path.join(root, "gone.txt"), "x");
  const index = new FileIndex({ dbFile: path.join(root, ".idx", "files.db"), roots: [root] });
  await index.open();
  index.start();
  for (let i = 0; i < 100 && index.status().state !== "ready"; i += 1) await sleep(50);
  index.close();
  // 关着的时候删一个：再开库不会收到 watch 事件，只能靠重扫按 gen 清掉。
  fs.rmSync(path.join(root, "gone.txt"));
  const again = new FileIndex({ dbFile: path.join(root, ".idx", "files.db"), roots: [root] });
  await again.open();
  again.start();
  assert.equal(again.status().state, "scanning");
  assert.equal(again.query("keep").rows.length, 1, "重扫刚开始就该还能搜到旧行");
  for (let i = 0; i < 100 && again.status().state !== "ready"; i += 1) await sleep(50);
  assert.equal(again.query("keep").rows.length, 1);
  assert.equal(again.query("gone").rows.length, 0, "扫完应删掉本轮没见到的行");
  again.close();
  fs.rmSync(root, { recursive: true, force: true });
});

// #777：表头三列可排。空查询与带词查询走的不是同一段 SQL，所以两边的「按列单调」都要钉住。
const scanReady = async (root) => {
  const index = new FileIndex({ dbFile: path.join(root, ".idx", "files.db"), roots: [root] });
  await index.open();
  index.start();
  for (let i = 0; i < 200 && index.status().state !== "ready"; i += 1) await sleep(50);
  assert.equal(index.status().state, "ready", `扫描没在 10s 内完成：${JSON.stringify(index.status())}`);
  return index;
};

const sortKey = (row, col) => {
  if (col === "name") return row.name.toLowerCase();
  if (col === "size") return row.size;
  return row.mtime;
};

const assertMonotone = (rows, col, dir, label) => {
  for (let i = 1; i < rows.length; i += 1) {
    const a = sortKey(rows[i - 1], col);
    const b = sortKey(rows[i], col);
    const ok = dir === "asc" ? a <= b : a >= b;
    assert.ok(ok, `${label} 没按列单调（${col} ${dir}）：${JSON.stringify(a)} 排在 ${JSON.stringify(b)} 前面`);
  }
};

await check("排序：三列 × 两方向都按列单调，同一份库上重复查询结果一致", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  const base = Date.UTC(2024, 0, 1);
  for (const [name, size, off] of [
    ["alpha.txt", 300, 0],
    ["beta.txt", 30, 60],
    ["gamma.txt", 3000, 120],
  ]) {
    const abs = path.join(root, name);
    fs.writeFileSync(abs, "x".repeat(size));
    const when = new Date(base + off * 1000);
    fs.utimesSync(abs, when, when);
  }
  const index = await scanReady(root);
  for (const col of ["name", "size", "mtime"]) {
    for (const dir of ["asc", "desc"]) {
      const rows = index
        .query("", { sort: col, dir, limit: 50 })
        .rows.filter((r) => !r.path.includes(`${path.sep}.idx`));
      assert.equal(
        rows.length,
        3,
        `${col}/${dir} 应给全 3 条（实际 ${rows.length}：${rows.map((r) => r.name).join(",")}）`,
      );
      assertMonotone(rows, col, dir, `空查询 ${col}/${dir}`);
      const again = index
        .query("", { sort: col, dir, limit: 50 })
        .rows.filter((r) => !r.path.includes(`${path.sep}.idx`));
      assert.deepEqual(
        again.map((r) => r.path),
        rows.map((r) => r.path),
        `${col}/${dir} 两次结果不一致`,
      );
    }
  }
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("带搜索词：前缀段与子串段合并后仍按列单调（今天会红的用例）", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  const base = Date.UTC(2024, 0, 1);
  // 前缀命中的两条都比子串命中的那条旧：不重排就会出现「200、100、300」这种顺序。
  for (const [name, size, off] of [
    ["report-old.txt", 10, 0],
    ["report-mid.txt", 20, 100],
    ["my-report-new.txt", 5, 200],
  ]) {
    const abs = path.join(root, name);
    fs.writeFileSync(abs, "x".repeat(size));
    const when = new Date(base + off * 1000);
    fs.utimesSync(abs, when, when);
  }
  const index = await scanReady(root);
  for (const col of ["mtime", "size", "name"]) {
    for (const dir of ["asc", "desc"]) {
      const rows = index.query("report", { sort: col, dir, limit: 50 }).rows;
      assert.equal(rows.length, 3, `report 应命中 3 条（实际 ${rows.length}）`);
      assertMonotone(rows, col, dir, `带词 report ${col}/${dir}`);
    }
  }
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("前缀段凑满一页也不能吃掉后面的子串命中（全局有序的前提）", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  const base = Date.UTC(2024, 0, 1);
  // 三条以前缀命中、都比较旧；子串命中的那条最新。limit=2 时前缀段自己就凑够了 need=3 行，
  // 旧实现到这里就 break，「按时间该排第一的 zz-report.txt」根本不进结果集。
  for (const [name, off] of [
    ["rep-1.txt", 0],
    ["rep-2.txt", 100],
    ["rep-3.txt", 200],
    ["zz-report.txt", 300],
  ]) {
    const abs = path.join(root, name);
    fs.writeFileSync(abs, "x");
    const when = new Date(base + off * 1000);
    fs.utimesSync(abs, when, when);
  }
  const index = await scanReady(root);
  const rows = index.query("rep", { sort: "mtime", dir: "desc", limit: 2 }).rows;
  assert.equal(
    rows.map((r) => r.name).join(","),
    "zz-report.txt,rep-3.txt",
    `最新那条子串命中应进第一页（实际 ${rows.map((r) => r.name).join(",")}）`,
  );
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("同值行在合并后按路径字典序（同一份库上可复现）", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  // 先建 z 再建 a：rowid 顺序是 z、a，只在内存里兜底排序才会变成 a、z。
  for (const name of ["dup-z.txt", "dup-a.txt"]) fs.writeFileSync(path.join(root, name), "xxxx");
  const index = await scanReady(root);
  const rows = index.query("dup", { sort: "size", dir: "desc", limit: 10 }).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].size, rows[1].size, "这两条体积应当相同");
  assert.ok(rows[0].path < rows[1].path, `同值应按路径升序兜底：${rows.map((r) => r.name).join(",")}`);
  const again = index.query("dup", { sort: "size", dir: "desc", limit: 10 }).rows;
  assert.deepEqual(
    again.map((r) => r.path),
    rows.map((r) => r.path),
    "同值兜底必须可复现",
  );
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("带搜索词时 offset 生效：第 2 页从第 limit + 1 条接着", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  for (let i = 1; i <= 5; i += 1) fs.writeFileSync(path.join(root, `hit-${i}.txt`), "x".repeat(i * 100));
  const index = await scanReady(root);
  const all = index.query("hit", { sort: "size", dir: "asc", limit: 10 }).rows.map((r) => r.path);
  assert.equal(all.length, 5);
  const page = index.query("hit", { sort: "size", dir: "asc", limit: 2, offset: 2 }).rows.map((r) => r.path);
  assert.deepEqual(page, all.slice(2, 4), `offset 没作用在合并后的结果上：${JSON.stringify(page)}`);
  const beyond = index.query("hit", { sort: "size", dir: "asc", limit: 2, offset: 9 }).rows;
  assert.equal(beyond.length, 0, "越过末尾应回空");
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("查询计划：两个方向都走索引、空查询仍不排临时表", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  fs.writeFileSync(path.join(root, "alpha.txt"), "x");
  const index = await scanReady(root);
  const vols = [index.status().volumes[0].id];
  for (const sort of ["name", "size", "mtime"]) {
    for (const dir of ["asc", "desc"]) {
      for (const q of ["", "al"]) {
        for (const plan of index.explain(q, { volumes: vols, sort, dir })) {
          assert.ok(!plan.includes("idx_files_vol"), `q=${q} ${sort}/${dir} 走了 vol 索引：${plan}`);
        }
      }
      const empty = index.explain("", { volumes: vols, sort, dir })[0];
      assert.ok(!empty.includes("TEMP B-TREE"), `空查询 ${sort}/${dir} 不该排临时表：${empty}`);
      assert.equal(index.explain("", { volumes: vols, sort, dir }).length, 1, "空查询只有一段");
    }
  }
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("目录也采真实修改时间，体积仍是 0", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  const sub = path.join(root, "projects");
  fs.mkdirSync(sub, { recursive: true });
  const when = new Date(Date.UTC(2023, 5, 1, 12, 0, 0));
  fs.utimesSync(sub, when, when);
  fs.writeFileSync(path.join(root, "a-file.txt"), "x");
  const index = await scanReady(root);
  const row = index.query("projects", { sort: "name", dir: "asc" }).rows.find((r) => r.isDir);
  assert.ok(row, "目录应进库");
  assert.equal(row.size, 0, "目录的体积仍记 0（列表里画「—」）");
  assert.ok(Math.abs(row.mtime - when.getTime()) < 2000, `目录的 mtime 应是真值：${row.mtime} vs ${when.getTime()}`);
  // 口径写明：体积升序时目录（0）自然排在最前 —— 这是「按列混排」的结果，不是目录置顶。
  // 得把测试自己建的索引目录（.idx，体积也是 0、路径字典序还靠前）过滤掉，否则这条光凭它就成立。
  const asc = index.query("", { sort: "size", dir: "asc" }).rows.filter((r) => !r.path.includes(`${path.sep}.idx`));
  assert.ok(
    asc[0]?.isDir === true && asc[0]?.name === "projects",
    `体积升序时目录（0 B）应在最前：${JSON.stringify(asc.map((r) => [r.name, r.size]))}`,
  );
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

await check("旧库升级：后台把目录的 mtime 补成真值，期间查询照常", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fileindex-"));
  const sub = path.join(root, "olddir");
  fs.mkdirSync(sub, { recursive: true });
  const when = new Date(Date.UTC(2023, 6, 2, 9, 30, 0));
  fs.utimesSync(sub, when, when);
  const dbFile = path.join(root, ".idx", "files.db");
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbFile);
  db.exec(`
    CREATE TABLE files(path TEXT PRIMARY KEY, nlow TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0,
      mtime INTEGER NOT NULL DEFAULT 0, is_dir INTEGER NOT NULL DEFAULT 0, vol TEXT NOT NULL, gen INTEGER NOT NULL);
    CREATE INDEX idx_files_nlow ON files(nlow);
    CREATE INDEX idx_files_mtime ON files(mtime);
    CREATE INDEX idx_files_size ON files(size);
    CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
  // 旧版本扫出来的行：目录 mtime = 0（当年的捷径），也没有版本标记。
  db.prepare("INSERT INTO files(path,nlow,size,mtime,is_dir,vol,gen) VALUES(?,?,?,?,?,?,?)").run(
    sub,
    "olddir",
    0,
    0,
    1,
    volumeOf(root),
    1,
  );
  db.prepare("INSERT INTO meta(k, v) VALUES('lastScanAt', ?)").run(String(Date.now()));
  db.close();

  const index = new FileIndex({ dbFile, roots: [root] });
  await index.open();
  assert.equal(index.status().state, "ready", "旧库应直接可用");
  let row = null;
  for (let i = 0; i < 100; i += 1) {
    row = index.query("olddir", { sort: "name", dir: "asc" }).rows.find((r) => r.isDir);
    assert.ok(row, "回填期间也该查得到这一行");
    if (row.mtime > 0) break;
    await sleep(30);
  }
  assert.ok(row && row.mtime > 0, `目录 mtime 没被补上：${JSON.stringify(row)}`);
  assert.ok(Math.abs(row.mtime - when.getTime()) < 2000, `补上的应是真值：${row.mtime} vs ${when.getTime()}`);
  assert.equal(row.size, 0, "回填不动体积");
  for (let i = 0; i < 50 && index.status().dirBackfill; i += 1) await sleep(30);
  assert.equal(index.status().dirBackfill, null, "补完进度要收起来");
  index.close();

  // 标记写上了：再开一次库不该又补一遍（dirBackfill 立刻是 null）。
  const again = new FileIndex({ dbFile, roots: [root] });
  await again.open();
  assert.equal(again.status().dirBackfill, null, "升级只补一次");
  again.close();
  fs.rmSync(root, { recursive: true, force: true });
});

if (failures) {
  console.log(`\n${failures} 项失败`);
  process.exit(1);
}
console.log("\nfileindex: ok");
