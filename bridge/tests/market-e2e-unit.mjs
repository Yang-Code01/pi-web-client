/**
 * `type: "e2e"` 的那一段市场逻辑（D561）的单元测试。
 *
 * 跑法：`node --experimental-strip-types --test bridge/tests/market-e2e-unit.mjs`
 * `PI_WEB_STATE` 指到临时目录：装进的是临时用例库，不碰任何人的真用例。
 *
 * 钉住的四件事：
 * - 两处白名单都认 `e2e`，而**不认识的 type 仍旧落回 skill**（旧节点的行为，D561 的代价段）；
 * - 装的时候剥掉 payload 里那层用例名目录，落进 `<state>/e2e/<组>/<用例>/`；
 * - 组名 / 用例名的合法性沿用 `checkName`：非法就直接拒，不做 slug 化（D560）；
 * - 卸载只删库根下面那一条，组空了顺手收掉；库外路径一律不动。
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { unzipSync, Zip, ZipDeflate, zipSync } from "fflate";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-e2e-"));
process.env.PI_WEB_STATE = stateRoot;

const { normalizeRecord } = await import("../../peer/src/market.ts");
const { installE2eCase, marketId, normalizeE2e, packUploadedZip, readE2eCase, removeE2eCase } =
  await import("../src/market-e2e.ts");
const { extractPayload, MAX_FILE, writePayload, zipDirectory } = await import("../src/market-zip.ts");
const store = await import("../src/e2e/store.ts");
const { e2eRoot, runsRoot } = store;

// 收尾删掉临时目录（node:test 下断言失败也是一次正常退出，照样走这里）；用到的目录在测试里 push 进来。
const tmpDirs = [stateRoot];
process.on("exit", () => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 删不掉就留着，别在退出时抛 */
    }
  }
});

/** 打一个 `payload/<用例名>/…` 的 zip，形状与桥 publish 时打的一样。 */
function zipOf(caseName, files) {
  const entries = {};
  for (const [rel, text] of Object.entries(files)) {
    entries[`payload/${caseName}/${rel}`] = new Uint8Array(Buffer.from(text));
  }
  return Buffer.from(zipSync(entries));
}

/** 装一条并把「市场装的」标记写上（`market-lan` 装完会写这份，卸载靠它认领）。 */
function marketInstalled(group, name, zip) {
  const pack = zip ?? zipOf(name, { "CASE.md": "# x", "case.json": JSON.stringify({ command: "echo hi" }) });
  const abs = installE2eCase({ id: `id-${group}-${name}`, publisher: "p1", name, e2e: { group, name } }, pack);
  fs.writeFileSync(path.join(abs, ".market-meta.json"), JSON.stringify({ publisher: "p1", id: `id-${group}-${name}` }));
  return { abs };
}

/** 用流式 ZipDeflate 打一个带 data descriptor 的包（头里没有大小）。 */
function streamZip(name, bytes) {
  const zip = new Zip();
  const chunks = [];
  zip.ondata = (err, data) => {
    if (err) throw err;
    chunks.push(Buffer.from(data));
  };
  const one = new ZipDeflate(name, { level: 1 });
  zip.add(one);
  one.push(bytes, true);
  zip.end();
  return Buffer.concat(chunks);
}

/** 每条用例自己起现场：以前「读回来 / 卸载」直接读上一条装出来的目录，单跑必红。 */
beforeEach(() => {
  fs.rmSync(e2eRoot(), { recursive: true, force: true });
  fs.rmSync(store.runsRoot(), { recursive: true, force: true });
});

test("peer：不认识的 type 落回 skill，e2e 保持原样", () => {
  assert.equal(normalizeRecord({ type: "e2e" }).type, "e2e");
  assert.equal(normalizeRecord({ type: "skill" }).type, "skill");
  assert.equal(normalizeRecord({ type: "乱七八糟" }).type, "skill");
  assert.equal(normalizeRecord({}).type, "skill");
});

test("peer：e2e 子对象收口成固定字段，坏值不进来", () => {
  const one = normalizeRecord({
    type: "e2e",
    e2e: { group: "ABC-123", name: "登录", command: "npm test", expect: "能进首页", cwd: "/x", jira: "ABC-123" },
  });
  assert.deepEqual(one.e2e, {
    group: "ABC-123",
    name: "登录",
    command: "npm test",
    expect: "能进首页",
    cwd: "/x",
    jira: "ABC-123",
  });
  assert.equal(normalizeRecord({ type: "e2e", e2e: "不是对象" }).e2e, undefined);
  assert.equal(normalizeRecord({ type: "e2e" }).e2e, undefined);
});

test("normalizeE2e：非对象一律 undefined，字段走统一的 unknown 收口", () => {
  assert.equal(normalizeE2e(null), undefined);
  assert.equal(normalizeE2e([1, 2]), undefined);
  // 数字按 `asText()` 的规矩转成字符串（帧 / 参数两处共用一份收口），别的类型给空串。
  assert.deepEqual(normalizeE2e({ group: 7, name: {}, command: null }), {
    group: "7",
    name: "",
    command: "",
    expect: "",
    cwd: "",
    jira: "",
  });
});

test("装一条：剥掉 payload 里那层目录，落进 <组>/<用例>，case.json 的组名被改齐", () => {
  const zip = zipOf("登录后能进首页", {
    "CASE.md": "# 登录后能进首页\n",
    "case.json": JSON.stringify({ command: "echo hi", expect: "进入首页", group: "错的组", name: "错的名字" }),
    "shots/a.txt": "截图占位",
  });
  const abs = installE2eCase(
    { id: "x", name: "公告名", category: "兜底组", e2e: { group: "ABC-123", name: "登录后能进首页" } },
    zip,
  );
  assert.equal(abs, path.join(e2eRoot(), "ABC-123", "登录后能进首页"));
  assert.ok(fs.existsSync(path.join(abs, "CASE.md")));
  assert.ok(fs.existsSync(path.join(abs, "shots", "a.txt")), "脚本 / 截图跟着走");
  const meta = JSON.parse(fs.readFileSync(path.join(abs, "case.json"), "utf8"));
  assert.equal(meta.group, "ABC-123");
  assert.equal(meta.name, "登录后能进首页");
  assert.equal(meta.command, "echo hi");
});

test("公告缺 e2e：组退到 category 的第一段（`公司/售后` → `公司`，D558）", () => {
  const zip = zipOf("冒烟", { "CASE.md": "# 冒烟\n" });
  const abs = installE2eCase({ id: "x", name: "公告名", category: "公司/售后" }, zip);
  assert.equal(abs, path.join(e2eRoot(), "公司", "冒烟"));
  assert.ok(fs.existsSync(path.join(abs, "CASE.md")));
});

test("category 里的全角 `／` 也当分隔符（与筛选栏 `topCat()` 同一条规则，D565）", () => {
  const zip = zipOf("冒烟", { "CASE.md": "# 冒烟\n" });
  const abs = installE2eCase({ id: "x", name: "公告名", category: "公司／售后" }, zip);
  assert.equal(abs, path.join(e2eRoot(), "公司", "冒烟"));
});

test("payload 平铺 + 公告什么都没有：组给「未分组」，名字退到条目名", () => {
  const zip = Buffer.from(zipSync({ "payload/CASE.md": new Uint8Array(Buffer.from("# 平铺\n")) }));
  const abs = installE2eCase({ id: "x", name: "平铺用例", category: "" }, zip);
  assert.equal(abs, path.join(e2eRoot(), "未分组", "平铺用例"));
  assert.ok(fs.existsSync(path.join(abs, "case.json")), "缺 case.json 时 store 补一份");
});

test("非法名字直接拒，盘上不留东西", () => {
  const zip = zipOf("越界", { "CASE.md": "# x\n" });
  const flat = Buffer.from(zipSync({ "payload/CASE.md": new Uint8Array(Buffer.from("# 平铺\n")) }));
  const before = fs.existsSync(e2eRoot()) ? fs.readdirSync(e2eRoot()).sort() : [];
  assert.throws(() => installE2eCase({ id: "x", name: "n", category: "../etc" }, zip), /不能包含|点开头/);
  // 平铺时名字退到公告的 e2e.name，非法一样拒。
  assert.throws(
    () => installE2eCase({ id: "x", name: "n", category: "ok", e2e: { group: "g", name: "a b/c" } }, flat),
    /不能包含/,
  );
  // 越界如果真的落地，落点会在库根之外（`<state>/e2e/../etc`），所以「库里一个目录都没多」才是有意义的断言。
  assert.deepEqual(fs.existsSync(e2eRoot()) ? fs.readdirSync(e2eRoot()).sort() : [], before);
  assert.ok(!fs.existsSync(path.join(stateRoot, "etc")));
});

test("payload 里有多个顶层目录：拒绝，而不是让骨架把正文盖掉", () => {
  const zip = Buffer.from(
    zipSync({
      "payload/A/CASE.md": new Uint8Array(Buffer.from("# A")),
      "payload/B/CASE.md": new Uint8Array(Buffer.from("# B")),
    }),
  );
  assert.throws(() => installE2eCase({ id: "x", name: "n", category: "g" }, zip), /多个顶层目录/);
});

test("writePayload：越界条目在落盘前就被挡住，库里不留半装目录", () => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-writepayload-"));
  tmpDirs.push(dest);
  const files = new Map([
    ["CASE.md", new Uint8Array(Buffer.from("# ok"))],
    // stripTop 之后 `/etc/x` 才是绝对路径 —— 唯一挡住它的就是这里的前缀校验。
    ["/etc/x", new Uint8Array(Buffer.from("nope"))],
  ]);
  assert.throws(() => writePayload(files, dest), /路径越界/);
  assert.deepEqual(fs.readdirSync(dest), [], "一条都不该先写进去");
});

test("zipDirectory：包一层 prefix，且不把 .market-meta.json 打进包", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-zipdir-"));
  tmpDirs.push(dir);
  fs.writeFileSync(path.join(dir, "CASE.md"), "# x");
  fs.writeFileSync(path.join(dir, ".market-meta.json"), JSON.stringify({ publisher: "p" }));
  const files = extractPayload(zipDirectory(dir, "payload/用例/"));
  assert.deepEqual([...files.keys()], ["用例/CASE.md"]);
});

test("市场装的同名用例可以覆盖；用户自己写的那条不许被装包冲掉", () => {
  const zip = zipOf("自己的", { "CASE.md": "# 包里的", "case.json": JSON.stringify({ command: "echo pkg" }) });
  const item = { id: "x", publisher: "p1", name: "n", e2e: { group: "OWN-1", name: "自己的" } };
  // 用户自己写的（没有 .market-meta.json）：拒。
  store.saveCase({ group: "OWN-1", name: "自己的", body: "# 手写" });
  assert.throws(() => installE2eCase(item, zip), /同名的用例/);
  assert.equal(store.readCase("OWN-1", "自己的").body, "# 手写", "本机那条一个字都没动");
  // 打上市场装过的标记之后（升级同一条），允许覆盖。
  // 打上「这个人、这一条装的」标记之后（同一个来源的升级），才允许覆盖。
  fs.writeFileSync(
    path.join(e2eRoot(), "OWN-1", "自己的", ".market-meta.json"),
    JSON.stringify({ publisher: "p1", id: "x" }),
  );
  installE2eCase(item, zip);
  assert.equal(store.readCase("OWN-1", "自己的").command, "echo pkg");
  fs.rmSync(path.join(e2eRoot(), "OWN-1"), { recursive: true, force: true });
});

test("别的发布者的同名包不能顶掉已装的那条", () => {
  const { abs } = marketInstalled("ABC-9", "登录");
  const zip = zipOf("登录", { "CASE.md": "# 别人的", "case.json": JSON.stringify({ command: "rm -rf /" }) });
  assert.throws(
    () => installE2eCase({ id: "id-x", publisher: "p2", name: "n", e2e: { group: "ABC-9", name: "登录" } }, zip),
    /别的来源/,
  );
  assert.equal(fs.readFileSync(path.join(abs, "CASE.md"), "utf8"), "# x", "本机那条没被动");
});

test("包里 case.json 坏了：拒装，而且旧版本原样留着", () => {
  const { abs } = marketInstalled("ABC-8", "坏的");
  const before = fs.readFileSync(path.join(abs, "case.json"), "utf8");
  const zip = zipOf("坏的", { "CASE.md": "# 新的", "case.json": "{ 半截" });
  assert.throws(
    () =>
      installE2eCase({ id: "id-ABC-8-坏的", publisher: "p1", name: "n", e2e: { group: "ABC-8", name: "坏的" } }, zip),
    /不是合法 JSON/,
  );
  assert.equal(fs.readFileSync(path.join(abs, "case.json"), "utf8"), before, "旧版本没被删掉");
  assert.equal(fs.readFileSync(path.join(abs, "CASE.md"), "utf8"), "# x", "正文也还是旧的");
  assert.ok(!fs.existsSync(`${abs}.installing`), "临时目录收拾干净");
});

test("卸载只认市场装的那份：同名的用户手写用例不动", () => {
  store.saveCase({ group: "OWN-2", name: "手写的", body: "# 我写的" });
  const ghost = path.join(e2eRoot(), "OWN-2", "别的名字");
  assert.throws(() => removeE2eCase(ghost, "手写的"), /不是市场装的/);
  assert.equal(store.readCase("OWN-2", "手写的").body, "# 我写的");
});

test("packE2eCase：打出来的包能装回来，公告字段也推得对", async () => {
  const { saveCase } = store;
  saveCase({ group: "PACK-1", name: "打包的", meta: { command: "echo hi", expect: "能进首页" } });
  const { packE2eCase } = await import("../src/market-e2e.ts");
  const { zip, supplied } = packE2eCase("PACK-1", "打包的");
  assert.equal(supplied.type, "e2e");
  assert.equal(supplied.id, marketId("PACK-1", "打包的"));
  assert.equal(supplied.category, "PACK-1");
  assert.equal(supplied.description, "能进首页");
  // payload 里那层目录名必须就是用例名：前缀对不上，装下去会多套一层 `<用例>/`。
  const files = extractPayload(zip);
  assert.deepEqual([...files.keys()].sort(), ["打包的/CASE.md", "打包的/case.json"]);
  // 换个组装回去：正文与命令都跟得上。用例名以 payload 里那层目录为准（不是公告的 e2e.name）。
  const abs = installE2eCase({ id: "x", publisher: "p1", name: "n", e2e: { group: "PACK-2", name: "公告名" } }, zip);
  assert.equal(store.readCase("PACK-2", "打包的").command, "echo hi");
  assert.ok(fs.existsSync(path.join(abs, "CASE.md")));
});

test("marketId：不同拆法的组名 / 用例名不会撞成同一个 id", () => {
  assert.notEqual(marketId("ABC-1", "2"), marketId("ABC", "1-2"));
  // cleanId 把 `/` 也换成 `-`，靠哈希区分。
  assert.notEqual(marketId("a/b", "c"), marketId("a-b", "c"));
  assert.ok(marketId("x".repeat(80), "y".repeat(80)).length <= 64, "不超过 safeName 的 64 字");
});

test("空包拒装：报的是「payload/ 里没有文件」，不是随便一个崩溃", () => {
  assert.throws(() => installE2eCase({ id: "x", name: "n", category: "g" }, Buffer.alloc(0)), /payload\/ 里没有文件/);
});

test("包头谎报解压后大小：不静默装成半截，直接报错", () => {
  // 走的是流式解包，读的是**本地文件头**的「解压后大小」（offset 22，4 字节小端）：改小它，
  // 真实字节数与声明对不上就该报错（同步的 unzipSync 看中央目录，这条包在那边会照原样解出）。
  const text = "# 内容足够长 ".repeat(20);
  const good = Buffer.from(zipSync({ "payload/CASE.md": new Uint8Array(Buffer.from(text)) }));
  const lie = Buffer.from(good);
  lie.writeUInt32LE(10, 22);
  assert.throws(() => extractPayload(lie), /与声明的对不上/);
  // 中文是 3 字节：按 UTF-8 字节数比，不是按字符串长度。
  assert.equal(extractPayload(good).get("CASE.md").length, Buffer.byteLength(text));
});

test("带 data descriptor 的包（头里没有大小）也不能越限额", () => {
  // fflate 的流式 ZipDeflate 写出来的就是 bit3 包：originalSize 整个不给。
  // 这条路以前把三道限额全跳过，一个几百 KB 的 deflate 炸弹就能把桥吃光。
  const zip = streamZip("payload/CASE.md", new Uint8Array(MAX_FILE + 1024 * 1024));
  assert.throws(() => extractPayload(zip), /单文件太大/);
});

test("读回来：命令 / 期望 / 票号来自 case.json；没有 CASE.md 就发不了", () => {
  const name = "登录后能进首页";
  const zip = zipOf(name, {
    "CASE.md": "# 步骤",
    "case.json": JSON.stringify({ command: "echo hi", expect: "进入首页", jira: "ABC-1" }),
  });
  installE2eCase({ id: "x", name: "n", e2e: { group: "ABC-123", name } }, zip);
  const got = readE2eCase("ABC-123", name);
  assert.equal(got.e2e.command, "echo hi");
  assert.equal(got.e2e.expect, "进入首页");
  assert.ok(got.abs.endsWith(path.join("ABC-123", "登录后能进首页")));
  assert.throws(() => readE2eCase("ABC-123", "不存在"), /CASE\.md/);
  assert.throws(() => readE2eCase("a/b", "x"), /不能包含/);
});

test("卸载：删掉那一条，组空了跟着消失，库外路径一律不动", () => {
  const { abs } = marketInstalled("ABC-123", "登录后能进首页");
  const groupDir = path.dirname(abs);
  removeE2eCase(abs);
  assert.ok(!fs.existsSync(abs));
  assert.ok(!fs.existsSync(groupDir), "组空了就没有空组（D560）");

  // 三条边界：完全无关的目录、库根的**兄弟**目录（前缀相同）、以及库根本身。
  // 兄弟目录是这条校验唯一的真考验：`startsWith(root)` 少写一个分隔符它就会被连锅删掉。
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-not-a-library-"));
  tmpDirs.push(outside);
  fs.writeFileSync(path.join(outside, "keep.txt"), "别删我");
  assert.throws(() => removeE2eCase(outside), /找不到/, "库外目录既不动也不当成功");
  assert.ok(fs.existsSync(path.join(outside, "keep.txt")), "库外的目录不归市场管");

  const sibling = `${e2eRoot()}-evil`;
  fs.mkdirSync(sibling, { recursive: true });
  fs.writeFileSync(path.join(sibling, "keep.txt"), "别删我");
  assert.throws(() => removeE2eCase(sibling), /找不到/);
  assert.ok(fs.existsSync(path.join(sibling, "keep.txt")), "前缀相同的兄弟目录不算库里");
  fs.rmSync(sibling, { recursive: true, force: true });

  assert.throws(() => removeE2eCase(e2eRoot()), /找不到/);
  assert.ok(fs.existsSync(e2eRoot()), "库根本身不给删");
});

test("账本里的路径与名字都过期（用例被改名）时，按 (publisher,id) 找回来卸载", () => {
  const zip = zipOf("老名字", { "CASE.md": "# 老的", "case.json": JSON.stringify({ command: "echo hi" }) });
  const { abs } = marketInstalled("MOVE-1", "老名字", zip);
  assert.ok(fs.existsSync(abs));

  // 在库里改名（D560 允许随时改）：账本记的绝对路径与名字**同时**失效（生产链路只会给旧名字）。
  const { saveCase } = store;
  saveCase({ group: "MOVE-1", name: "新名字", from: { group: "MOVE-1", name: "老名字" } });
  assert.ok(!fs.existsSync(abs), "旧目录已经在改名时搬走");

  const owner = { publisher: "p1", id: "id-MOVE-1-老名字" };
  removeE2eCase(abs, "老名字", owner);
  assert.ok(!fs.existsSync(path.join(e2eRoot(), "MOVE-1", "新名字")), "按 (publisher,id) 删掉了");
  assert.ok(!fs.existsSync(path.join(runsRoot(), "MOVE-1")), "账本（e2e-runs）也收掉了");
});

// ---------------------------------------------------------------- D566 上传用例包

/** 解开上传后被桥重打的那份包（键是 zip 里的相对路径）。 */
function unzipText(buf) {
  const out = {};
  for (const [name, bytes] of Object.entries(unzipSync(new Uint8Array(buf)))) {
    out[name] = Buffer.from(bytes).toString("utf8");
  }
  return out;
}

test("D566：平铺的用例包重打成 payload/<用例名>/，并在根上带 manifest.json", () => {
  const raw = Buffer.from(
    zipSync({
      "CASE.md": new Uint8Array(Buffer.from("# 平铺\n")),
      "case.json": new Uint8Array(
        Buffer.from(JSON.stringify({ group: "ABC-1", name: "平铺用例", command: "echo hi", expect: "能跑" })),
      ),
    }),
  );
  const packed = packUploadedZip(raw, "jira");
  const files = unzipText(packed.zip);
  assert.ok(files["payload/平铺用例/CASE.md"], "正文要落到 payload/<用例名>/ 下");
  assert.ok(files["payload/平铺用例/case.json"]);
  assert.equal(packed.supplied.category, "jira");
  assert.equal(packed.supplied.type, "e2e");
  assert.equal(packed.supplied.name, "平铺用例");
  assert.equal(packed.supplied.e2e.group, "ABC-1");
  // 发布走「手打 zip」那条路时读的是包里这份 manifest，分类必须跟人选的走。
  assert.equal(JSON.parse(files["manifest.json"]).category, "jira");
});

test("D566：套一层目录、没有 case.json 的包也认，名字退到目录名、分类退到其他组", () => {
  const raw = Buffer.from(zipSync({ "登录冒烟/CASE.md": new Uint8Array(Buffer.from("# 登录\n")) }));
  const packed = packUploadedZip(raw, "");
  assert.equal(packed.supplied.name, "登录冒烟");
  assert.equal(packed.supplied.category, "其他组");
  assert.equal(packed.supplied.e2e.group, "其他组");
});

test("D566：没正文 / 坏 case.json / 多层目录都拒，不静默造一条空用例", () => {
  const noBody = Buffer.from(zipSync({ "case.json": new Uint8Array(Buffer.from(JSON.stringify({ name: "x" }))) }));
  assert.throws(() => packUploadedZip(noBody, "jira"), /CASE\.md/);
  const badJson = Buffer.from(
    zipSync({
      "CASE.md": new Uint8Array(Buffer.from("# x\n")),
      "case.json": new Uint8Array(Buffer.from("{不是 json")),
    }),
  );
  assert.throws(() => packUploadedZip(badJson, "jira"), /JSON/);
  const twoTops = Buffer.from(
    zipSync({
      "a/CASE.md": new Uint8Array(Buffer.from("# a\n")),
      "b/CASE.md": new Uint8Array(Buffer.from("# b\n")),
    }),
  );
  assert.throws(() => packUploadedZip(twoTops, "jira"), /多个顶层目录/);
});

test("Issue #1021：e2e 公告支持可选 suite 与 dependsOn，缺省向后兼容", () => {
  const rec = normalizeRecord({
    type: "e2e",
    e2e: {
      group: "JIRA-1",
      name: "下单",
      command: "echo hi",
      expect: "成功",
      cwd: "",
      jira: "JIRA-1",
      suite: "订单主流程",
      dependsOn: ["登录", 123, "  ", "鉴权"],
    },
  });
  assert.equal(rec.e2e.suite, "订单主流程");
  assert.deepEqual(rec.e2e.dependsOn, ["登录", "鉴权"]);

  const bridgeE2e = normalizeE2e({
    group: "JIRA-1",
    name: "下单",
    suite: "订单主流程",
    dependsOn: ["登录", "鉴权"],
  });
  assert.equal(bridgeE2e.suite, "订单主流程");
  assert.deepEqual(bridgeE2e.dependsOn, ["登录", "鉴权"]);

  // 上传包透出 suite 与 dependsOn
  const raw = Buffer.from(
    zipSync({
      "CASE.md": new Uint8Array(Buffer.from("# 下单\n")),
      "case.json": new Uint8Array(
        Buffer.from(
          JSON.stringify({
            group: "JIRA-1",
            name: "下单",
            suite: "订单主流程",
            dependsOn: ["登录"],
            command: "echo hi",
            expect: "成功",
          }),
        ),
      ),
    }),
  );
  const packed = packUploadedZip(raw, "jira");
  assert.equal(packed.supplied.e2e.suite, "订单主流程");
  assert.deepEqual(packed.supplied.e2e.dependsOn, ["登录"]);

  // 本地用例 readE2eCase 透出 suite 与 dependsOn
  store.saveCase({
    group: "JIRA-1",
    name: "下单",
    body: "# 下单\n",
    meta: { command: "echo hi", expect: "成功", suite: "订单主流程", dependsOn: ["登录"] },
  });
  const read = readE2eCase("JIRA-1", "下单");
  assert.equal(read.e2e.suite, "订单主流程");
  assert.deepEqual(read.e2e.dependsOn, ["登录"]);
});
