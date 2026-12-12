/**
 * `type: "e2e"` 的那一段市场逻辑（D561）：公告里的索引对象、发布取包、装进用例库、卸载。
 *
 * 为什么单独一个模块：`market-lan.ts` 登记在 `size-budget.json` 里只许变小，而这段是
 * 「另一种包类型」的完整分派（发布 / 安装 / 卸载 + 索引对象收口），塞回去会把那个文件撑大。
 *
 * 落盘仍归用例库自己的存储（`bridge/src/e2e/store.ts`，D559）：这里只负责把 zip 变成
 * `<state>/e2e/<组>/<用例>/` 下的文件，名字合法性沿用 `checkName`（D560：名字就是身份）。
 */
import fs from "node:fs";
import path from "node:path";
import { readJson, readJsonChecked } from "./paths.ts";
import { asText as str, caseDir, checkName } from "./e2e/model.ts";
import { e2eRoot, listCases, removeCase, saveCase } from "./e2e/store.ts";
import { writeEnvironment } from "./e2e/environment.ts";
import { prefix, decodeBundle, bundleFile, publishedFiles } from "./e2e/bundle.ts";
import { bundleReport, CASE_TOKEN, foreignPaths, looksAbsolute, sameDir, toPortable } from "./e2e/portable.ts";
import { extractAnyZip, extractPayload, writePayload, zipDirectory, zipFromFiles } from "./market-zip.ts";

/**
 * `type: "e2e"` 公告里的那个**可选** `e2e` 子对象（D561 / 协议 §6）：只为了让「没装也能浏览」。
 * 落盘以 zip 里的 `case.json` 为准，它不是权威。
 */
export interface MarketE2e {
  group: string;
  name: string;
  command: string;
  expect: string;
  cwd: string;
  jira: string;
  suite?: string;
  dependsOn?: string[];
}

function cleanDeps(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is string => typeof v === "string")
    .map((s) => s.trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 64);
}

export function normalizeE2e(raw: unknown): MarketE2e | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const suite = str(o.suite, 120).trim();
  const dependsOn = cleanDeps(o.dependsOn);
  return {
    group: str(o.group, 120),
    name: str(o.name, 120),
    command: str(o.command, 4000),
    expect: str(o.expect, 4000),
    cwd: str(o.cwd, 1000),
    jira: str(o.jira, 40),
    ...(suite ? { suite } : {}),
    ...(dependsOn.length ? { dependsOn } : {}),
  };
}

/** 发布时要的最小条目形状（`MarketItem` / `MarketRecord` 都满足它，省得两个模块互相 import）。 */
export interface E2eAnnouncedItem {
  id: string;
  name: string;
  category: string;
  /** 发布者节点 id：覆盖同名用例前要核对「这份是不是同一个来源装的」。 */
  publisher?: string;
  e2e?: MarketE2e;
}

/**
 * 定位一条可发布的用例：组 / 用例由**桥**按名字找（页面不传路径，免得变成一条能读任意目录的通道）。
 * 名字不合法直接拒 —— 不做 slug 化（D560）。
 */
export function readE2eCase(group: string, name: string): { abs: string; e2e: MarketE2e } {
  const err = checkName("组", group) ?? checkName("用例", name);
  if (err) throw new Error(err);
  const abs = caseDir(e2eRoot(), group, name);
  if (!fs.existsSync(path.join(abs, "CASE.md"))) throw new Error("这条用例没有 CASE.md，发不了");
  // 用 readJsonChecked：`readJson` 把「读坏了 / 被占用」也当默认值，发出去的公告会是一条没有
  // 命令也没有期望的用例，而发布者这边看不出任何异常。
  const meta = readJsonChecked<Record<string, unknown>>(path.join(abs, "case.json"), {});
  if (!meta.ok) throw new Error(`这条用例的 case.json 读不出来（被占用或坏了），先别发：${meta.error ?? ""}`.trim());
  const raw = meta.value;
  const suite = str(raw?.suite, 120).trim();
  const dependsOn = cleanDeps(raw?.dependsOn);
  return {
    abs,
    e2e: {
      group,
      name,
      command: str(raw?.command, 4000).trim(),
      expect: str(raw?.expect, 4000).trim(),
      cwd: str(raw?.cwd, 1000).trim(),
      jira: str(raw?.jira, 40).trim(),
      ...(suite ? { suite } : {}),
      ...(dependsOn.length ? { dependsOn } : {}),
    },
  };
}

/** payload 里的顶层目录（平铺时是 {""}）：调用方据此判断「唯一一层」还是「混着多层」。 */
function payloadTops(files: Map<string, Uint8Array>): Set<string> {
  return new Set([...files.keys()].map((k) => (k.includes("/") ? k.split("/")[0] : "")));
}

/** 非空白的第一个；全空时给空串。名字候选链用它，少几层 `||`。 */
function firstFilled(...vals: (string | undefined)[]): string {
  for (const v of vals) if (v?.trim()) return v.trim();
  return "";
}

/** `category` 是发布者自由填的字符串（`公司/售后/Jira`，D558）：当组名兜底时只取第一段。
 *  全角 `／` 也算分隔符 —— 与页面筛选栏的 `topCat()`（`web/src/lan-market-query.ts`）同一条规则，
 *  中文输入法常打出这个，不切的话整段会被当成组名、`checkName` 再把它拒掉。 */
function firstSegment(s: string | undefined): string {
  return String(s ?? "")
    .split(/[/／]/)[0]
    .trim();
}

/** 去掉 payload 里那层用例名目录前缀。 */
function stripTop(files: Map<string, Uint8Array>, prefix: string): Map<string, Uint8Array> {
  if (!prefix) return files;
  const out = new Map<string, Uint8Array>();
  for (const [rel, data] of files) out.set(rel.startsWith(prefix) ? rel.slice(prefix.length) : rel, data);
  return out;
}

/** 组名 / 用例名里的禁用字符换成 `-`（`safeName` 会拒掉带路径分隔符的 id）。 */
function cleanId(raw: string): string {
  // 只留字母 / 数字 / 空格与 `_.-`，其余（路径分隔符、引号、NUL…）一律换 `-`。
  return raw.replace(/[^\p{L}\p{N} _.-]/gu, "-");
}

/** 短哈希（djb2）：市场 id 的尾巴，见 `marketId()`。 */
function shortHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * 市场条目的 id（`(publisher, id)` 是主键，改版靠 version 往上走，所以必须稳定）。
 * 由桥算而不是页面传：桥侧 `safeName` 会拒掉带 `/` 的 id，报错却是「manifest.json 缺 id / name」。
 */
export function marketId(group: string, name: string): string {
  // 组名 + 用例名直接拼会撞（`ABC-1` + `2` 与 `ABC` + `1-2` 都是 `e2e-ABC-1-2`，`cleanId` 把禁用
  // 字符统一换成 `-` 还会再造一批）。所以可读部分只取用例名，唯一性交给「组名\0用例名」的短哈希：
  // 4 + 40 + 1 + 8 = 53 字，在 `safeName` 的 64 字上限内。
  return `e2e-${cleanId(name).slice(0, 40)}-${shortHash(`${group}\u0000${name}`)}`;
}

/**
 * 发布前把一条用例换成「换台机器也说得通」的写法（D574），换不掉就抛（拒发）。
 *
 * `cwd` 是发布者本机的绝对路径时，包里的 `cwd` 落成空串 —— 那正好等价于 `<cwd>` 解析出来的值
 * （用执行时会话的目录）。唯一例外是它**就是这条用例自己的目录**：那时发 `<case>`，装上去照旧开在
 * 用例目录里（脚本随包发的那类用例要的就是这个）。相对路径本来就是便携的，原样留着。
 * 发布者自己那边用的是本机 `case.json`，一个字都不受影响。
 */
export function publishable(e2e: MarketE2e, caseDirAbs: string): MarketE2e {
  const cwd = e2e.cwd.trim();
  const publisherCwd = looksAbsolute(cwd) ? cwd : "";
  const command = toPortable(e2e.command, { cwd: publisherCwd, caseDir: caseDirAbs });
  const foreign = foreignPaths(command);
  if (foreign.length) {
    const more = foreign.length > 3 ? " 等" : "";
    throw new Error(
      `命令里有本机绝对路径，别人装了跑不了：${foreign.slice(0, 3).join("、")}${more}。` +
        `改成相对路径，或用 <cwd>（运行时的目录）/ <case>（这条用例的目录）引用再发`,
    );
  }
  if (!publisherCwd) return { ...e2e, command, cwd };
  const portableCwd = sameDir(publisherCwd, caseDirAbs) ? CASE_TOKEN : "";
  return { ...e2e, command, cwd: portableCwd };
}

/** 包里那份 `case.json` 也要换成便携值：装的人拿到的是它，不能只改公告（D574）。 */
function withPortableMeta(files: Map<string, Uint8Array>, e2e: MarketE2e): Map<string, Uint8Array> {
  const raw = files.get("case.json");
  let meta: Record<string, unknown> = {};
  if (raw) {
    // 坏 JSON 在前面的 `readE2eCase` / `caseMetaOf` 已经挡过；这里只保留 tags / 时间戳这些别的字段。
    try {
      const parsed: unknown = JSON.parse(Buffer.from(raw).toString("utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed as Record<string, unknown>;
    } catch {
      meta = {};
    }
  }
  const out = publishedFiles(e2e.command, files);
  const bundle = marketBundle(e2e.command, out);
  if (bundle) {
    const report = bundleReport(bundle);
    if (!report.ok) throw new Error(report.hint);
  }
  const body = `${JSON.stringify({ ...meta, command: e2e.command, cwd: e2e.cwd }, null, 2)}\n`;
  out.set("case.json", new Uint8Array(Buffer.from(body, "utf8")));
  return out;
}

/** 把一条用例打成市场包（`payload/<用例名>/**`）并推导公告字段（D561）。 */
export function packE2eCase(
  group: string,
  name: string,
): { zip: Buffer<ArrayBufferLike>; supplied: Record<string, unknown> } {
  const one = readE2eCase(group, name);
  const e2e = publishable(one.e2e, one.abs);
  // 先按目录打、再按便携值重打：`zipDirectory` 会跳过 `.market-meta.json`（D248 / D561），
  // 这份过滤只有它一处，别为了改一个 case.json 在发布路里再写一套遍历。
  const files = extractPayload(zipDirectory(one.abs));
  return {
    zip: zipFromFiles(withPortableMeta(files, e2e), `payload/${e2e.name}/`),
    supplied: {
      id: marketId(group, name),
      delivery: "archive",
      type: "e2e",
      name: e2e.name,
      description: e2e.expect,
      category: e2e.group,
      e2e,
    },
  };
}

/**
 * 上传的用例包 → 市场包（D566）：解包校验，按 `payload/<用例名>/` 重打一份，根上再放一份 `manifest.json`。
 *
 * 页面只交 zip 字节与「分到哪个分类」，其余（组名 / 用例名 / id / 公告字段）都由桥推导 ——
 * 与 D561「页面不传路径」同一条理由：上传的包不先落库，规则必须只有桥这一处。
 */
export function packUploadedZip(
  zip: Buffer,
  categoryRaw: string,
): { zip: Buffer<ArrayBufferLike>; supplied: Record<string, unknown> } {
  const all = extractAnyZip(zip);
  if (!all.size) throw new Error("这个 zip 里没有文件");
  // 两种形状都收：协议包（`payload/**`）与人手做的包（`CASE.md` 在根上或一层目录里）。
  const inner = new Map(
    [...all].filter(([k]) => k.startsWith("payload/")).map(([k, v]) => [k.slice("payload/".length), v]),
  );
  const files = inner.size ? inner : all;
  const tops = payloadTops(files);
  if (tops.size > 1) throw new Error("包里有多个顶层目录，认不出哪一层是用例名");
  const top = tops.has("") ? "" : [...tops][0];
  const plain = stripTop(files, top ? `${top}/` : "");
  const meta = caseMetaOf(plain);
  const group = firstFilled(str(meta.group), "其他组");
  const name = firstFilled(str(meta.name), top);
  if (!name) throw new Error("认不出用例名：给 case.json 写上 name，或者把文件放进 payload/<用例名>/");
  const err = checkName("组", group) ?? checkName("用例", name);
  if (err) throw new Error(err);
  if (!plain.has("CASE.md")) throw new Error("包里没有 CASE.md：正文要跟包一起发");
  const suite = str(meta.suite, 120).trim();
  const dependsOn = cleanDeps(meta.dependsOn);
  const e2e: MarketE2e = {
    group,
    name,
    command: str(meta.command, 4000),
    expect: str(meta.expect, 4000),
    cwd: str(meta.cwd, 1000),
    jira: str(meta.jira, 40),
    ...(suite ? { suite } : {}),
    ...(dependsOn.length ? { dependsOn } : {}),
  };
  // 上传的包同样过一道便携化（D574）：人手做的包里写自己本机路径是常事，规则不能只在「发布」那一头。
  // `caseDir` 传空：这条用例还没装到本机，`<case>` 留到安装后由运行侧换（那才是它真正的目录）。
  const portable = publishable(e2e, "");
  const supplied: Record<string, unknown> = {
    id: marketId(group, name),
    delivery: "archive",
    type: "e2e",
    name,
    description: portable.expect,
    category: categoryOf(categoryRaw),
    e2e: portable,
  };
  return {
    zip: zipFromFiles(withPortableMeta(plain, portable), `payload/${name}/`, {
      "manifest.json": new Uint8Array(Buffer.from(JSON.stringify(supplied), "utf8")),
    }),
    supplied,
  };
}

/** 分类由上传的人选（D566）：没选就落到「其他组」；协议里 `category` 只留 500 字。 */
function categoryOf(raw: unknown): string {
  return str(raw, 200).trim() || "其他组";
}

/** 包里的 `case.json`：读不出来就报错，不当「没有」—— 拿默认值重打等于默默丢掉元数据。 */
function caseMetaOf(files: Map<string, Uint8Array>): Record<string, unknown> {
  const raw = files.get("case.json");
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw).toString("utf8"));
  } catch {
    throw new Error("包里的 case.json 不是合法 JSON，先修好再传");
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

/**
 * 装一条回归用例：payload 里可能带一层用例名目录，也可能平铺。
 * 组名取公告的 `e2e.group`，退到 `category`，再退到「未分组」。
 */
function marketBundle(command: string, files: Map<string, Uint8Array>) {
  if (!command.startsWith(prefix)) return;
  const bytes = files.get(bundleFile(command));
  if (!bytes) throw new Error("缺少用例包");
  return decodeBundle(command, Buffer.from(bytes).toString("utf8"));
}
function installEnvironment(abs: string, plain: Map<string, Uint8Array>) {
  const installed = marketBundle(str(caseMetaOf(plain).command, 4000).trim(), plain);
  if (installed?.environment) writeEnvironment(abs, installed.environment);
}
export function installE2eCase(item: E2eAnnouncedItem, zip: Buffer): string {
  const files = extractPayload(zip);
  if (!files.size) throw new Error("payload/ 里没有文件");
  const tops = payloadTops(files);
  // 多个顶层目录认不出哪一层是用例名：写下去文件会散在子目录里，`saveCase` 又在根上找不到
  // CASE.md、拿骨架把正文盖掉 —— 装成功但内容是空的。这种包直接拒。
  if (tops.size > 1) throw new Error("包里有多个顶层目录，认不出哪一层是用例名");
  const top = tops.has("") ? "" : [...tops][0];
  const group = firstFilled(item.e2e?.group, firstSegment(item.category)) || "未分组";
  const name = firstFilled(top, item.e2e?.name, item.name, item.id);
  const err = checkName("组", group) ?? checkName("用例", name);
  if (err) throw new Error(err);
  const abs = path.join(e2eRoot(), group, name);
  assertCanReplace(abs, item);
  const plain = stripTop(files, top ? `${top}/` : "");
  assertPayloadOk(plain);
  // 临时 / 备份目录用**点开头**的名字：store 的 `dirs()` 只忽略点开头的，留一个 `<用例>.old`
  // 会被当成一条新用例摆进左栏。
  const bag = path.dirname(abs);
  const tmp = path.join(bag, `.installing-${name}`);
  const bak = path.join(bag, `.old-${name}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  writePayload(plain, tmp);
  const had = fs.existsSync(abs);
  try {
    if (had) {
      fs.rmSync(bak, { recursive: true, force: true });
      fs.renameSync(abs, bak);
    }
    fs.renameSync(tmp, abs);
    // 目录名就是身份：把 case.json 里的组名 / 用例名改齐（缺正文时 store 会补骨架）。
    // 这一步也在事务里 —— 它失败时旧版本还在 `bak`，别让用户两头落空。
    installEnvironment(abs, plain);
    saveCase({ group, name });
    if (had) fs.rmSync(bak, { recursive: true, force: true });
  } catch (err) {
    fs.rmSync(abs, { recursive: true, force: true });
    if (had) fs.renameSync(bak, abs);
    throw err;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return abs;
}

/** 同名目录的归属：本机手写的（没有 .market-meta.json）不许覆盖，别的来源装的也不许顶掉。 */
function assertCanReplace(abs: string, item: E2eAnnouncedItem): void {
  if (!fs.existsSync(abs)) return;
  const meta = readJson<{ publisher?: string; id?: string }>(path.join(abs, ".market-meta.json"), {});
  if (!meta.publisher) throw new Error("库里已经有一条同名的用例（不是市场装的），先改名或删掉再装");
  if (meta.publisher !== item.publisher || meta.id !== item.id) {
    throw new Error("这条用例是从别的来源装的（或本机自己写的），不能拿这个包覆盖它");
  }
}

/** 包里的 case.json 必须先能解析：否则换上去的是一条读不出来的用例，`saveCase` 也会抛。 */
function assertPayloadOk(files: Map<string, Uint8Array>): void {
  const meta = files.get("case.json");
  if (!meta) return;
  try {
    JSON.parse(Buffer.from(meta).toString("utf8"));
  } catch {
    throw new Error("包里的 case.json 不是合法 JSON，发之前先修好");
  }
}

/**
 * 撤掉一条装的用例：只动用例库根下面那一条；组空了顺手收掉（D560：没有空组）。
 *
 * 账本记的是**安装当时**的绝对路径：用例在库里被改名 / 搬组之后那个路径就没了。这时按用例名在库里
 * 找唯一一条删掉；找不到就抛 —— 让「卸载」报错，而不是账本删了、用例还躺在库里（那样再也卸不掉）。
 */
export function removeE2eCase(
  dir: string | null | undefined,
  name?: string,
  owner?: { publisher: string; id: string },
): void {
  const root = path.resolve(e2eRoot());
  const abs = path.resolve(String(dir ?? ""));
  if (abs.startsWith(root + path.sep) && fs.existsSync(abs)) return dropOne(abs);
  // 账本记的路径与名字都可能过期（用例被改名 / 搬组）：先按 `.market-meta.json` 里的
  // (publisher, id) 找 —— 那是唯一不随名字变的；再退回按当前名字找。
  const owned = owner ? findByOwner(root, owner) : null;
  if (owned) return dropOne(owned);
  const hit = name ? listCases().filter((c) => c.name === name) : [];
  if (hit.length === 1) return dropOne(path.join(root, hit[0].group, hit[0].name));
  throw new Error(`库里找不到「${name ?? "这条用例"}」了（可能被改名或搬组）：先在用例库里手动处理`);
}

/** 按 (publisher, id) 在库里找市场装过的那条。 */
function findByOwner(root: string, owner: { publisher: string; id: string }): string | null {
  if (!fs.existsSync(root)) return null;
  for (const group of fs.readdirSync(root, { withFileTypes: true })) {
    if (!group.isDirectory() || group.name.startsWith(".")) continue;
    for (const one of fs.readdirSync(path.join(root, group.name), { withFileTypes: true })) {
      if (!one.isDirectory() || one.name.startsWith(".")) continue;
      const abs = path.join(root, group.name, one.name);
      const meta = readJson<{ publisher?: string; id?: string }>(path.join(abs, ".market-meta.json"), {});
      if (meta.publisher === owner.publisher && meta.id === owner.id) return abs;
    }
  }
  return null;
}

/** 只删市场装的那一份；走 store 的 `removeCase`，账本（e2e-runs）与空组才会一起收掉。 */
function dropOne(abs: string): void {
  if (!fs.existsSync(path.join(abs, ".market-meta.json"))) {
    throw new Error("这条用例不是市场装的（可能是你自己写的），卸载不会动它");
  }
  const parts = path.relative(path.resolve(e2eRoot()), abs).split(path.sep);
  if (parts.length !== 2) throw new Error("这条用例的位置不对劲，先在用例库里手动处理");
  // `removeCase` 把 rmSync 的异常吞成 false：这里必须认这个返回值，否则账本撤了、目录还在。
  if (!removeCase(parts[0], parts[1])) throw new Error("删不掉这条用例（文件被占用？）：关掉占用的程序再试");
}
