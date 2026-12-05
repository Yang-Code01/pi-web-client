/**
 * 学习台的落盘层（#865）：一份学习台 = 一个目录，一个问答 = 一个文件。
 *
 * 为什么不是一个大 JSON：问答会长到上百条、每条带着模型自画的块，整读整写会让列表页跟着变慢，
 * 而且中途写坏就整份学习台都没了。一问答一文件（D507）之后，坏的那一条只坏它自己。
 *
 * 两套根（`ws/<工作区>` 与 `all/`）互不迁移：切「全局一份」只是换读哪个根，原来那份原地不动 ——
 * 迁移是这类功能最容易吃掉用户数据的地方（D507）。软删也一样：挪进本级 `_deleted/`，名字前缀是
 * 时间戳，去掉前缀改回去就恢复。回收处按根分开，免得一次恢复把全局那份搬进某个工作区。
 *
 * 路径全部在这里校验：`wsKey` / `slug` / 问答 id / 回收处名字都不许带 `..`，因为这些东西有一半
 * 来自浏览器（用户写的那句话、URL 里的 slug），不能让它们决定文件落在根外面。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir, readJsonChecked, writeJson } from "../paths.ts";

export const LEARNING_LOCATIONS = ["workspace", "global"] as const;
export type LearningLocation = (typeof LEARNING_LOCATIONS)[number];

export interface LearningSettings {
  /** 读哪个根：跟着工作区，还是全局一份。切换不迁移数据。 */
  location: LearningLocation;
  /** 开题 / 提问用哪个模型：pi `--model` 认的那一串（`provider/id`）。没选就跟着全局默认。 */
  model?: string;
  /** 配模型用的思考档位（`--thinking`）。留空就是不传，由 pi 按模型自己定。 */
  thinking?: string;
}

/**
 * 能不能进 `--thinking`：pi 认识的就这七个（`docs/cli.md`）。不在表里的不存 —— 存了开题时
 * 子进程会启动失败，而报错出现在一个用户看不见的地方。
 */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** 模型串会原样进 argv，带空白就会被拆成两个参数（`--tools` 开关就混进来了）。 */
const MODEL_RE = /^[^\s]{1,200}$/;

/** `topic.json`：一个学习台的元信息。`ask` 是用户写的那句话，开题跑完之后 `title` 会变成更好的那个。 */
export interface TopicMeta {
  schema: 1;
  slug: string;
  title: string;
  ask: string;
  /** 工作区原文（归一化过的 cwd），显示与「接上」用。全局那份也记着它是从哪儿起的。 */
  path?: string;
  /**
   * 开题（#872）还没跑完。建台即写 `true`，页面上跑完（成功或失败）再摘掉 —— 于是列表页能说
   * 「准备中」，而这件事与谁在跑开题无关（页面关了下次进来接着跑）。
   */
  preparing?: boolean;
  /**
   * 开题写下的底稿：原文（一行一个块），页面用同一个渲染器重画。之后每次提问都把它拼进 prompt，
   * 所以上下文不必从零建。
   */
  draft?: string;
  /** 开题失败的原因（成功就没有这一个字段）。页面直接显示它。 */
  note?: string;
  createdAt: number;
  updatedAt: number;
}

/** 列表页一行。`lastQuestion` / `qaCount` 是扫 `qa/` 得出的，不额外存一份真相。 */
export interface TopicRow {
  slug: string;
  title: string;
  asks: string;
  lastQuestion: string | null;
  qaCount: number;
  /** 开题还在跑（列表页那一行写「准备中」）。 */
  preparing: boolean;
  updatedAt: number;
}

export interface QaRecord {
  id: string;
  at: number;
  q: string;
  /** 其余字段（块、锚点、颜色、标记…）由上层自定，这里原样存取。 */
  [field: string]: unknown;
}

/**
 * 一条追问链从哪儿长出来（#868）：哪条问答的第几个字到第几个字。
 *
 * 锚的是**字符区间**而不是像素（同 `PLAN-learning.md` §8.5 的标记）：字号 80%~200%、三套主题、
 * 区域倍率都会让几何变，字符坐标不变。`text` 是当时的原文，偏移对不上时按它回退查找一次。
 */
export interface QaAnchor {
  qa: string;
  start: number;
  end: number;
  text: string;
}

/** 荧光笔标记（#870）：锚在回答 / 问题的**纯文本字符区间**上，不锚像素。 */
export interface QaMark {
  start: number;
  end: number;
  /** 当时的原文：偏移对不上时按它回退找一次。 */
  text: string;
}

/** 一条问答上最多留几处标记（一页全是黄条谁也读不了；也是坏数据的上限）。 */
const MARK_COUNT_MAX = 200;
const MARK_TEXT_MAX = 1000;
/** 读资料的上限：再大的东西不该塞进一个浮动面板（也让一次 GET 有个天花板）。 */
const FILE_MAX = 512 * 1024;

/** 页颜色的档数（18 档淡色，见 `web/src/learning/tokens.css`）。 */
export const TONE_COUNT = 18;

/** 思维模型里的一条：哪一份学习台的哪条问答收了哪几张图（`text` 是原文，列表页靠它重画）。 */
export interface ThoughtItem {
  slug: string;
  title: string;
  qaId: string;
  at: number;
  kept: number[];
  text: string;
}

/** 列链用的一行。`id` 就是这些问答共用的 `thread`；`parent` 由锚点落在哪条问答上推出来。 */
export interface ChainInfo {
  id: string;
  at: number;
  anchor: QaAnchor | null;
  /** 上一层链的 id；锚在主干的问答上就是 `null`。 */
  parent: string | null;
  qaCount: number;
  lastQuestion: string;
}

/** 主干与开题不是追问链：它们是学习台自己的两条线程，不能当链子删掉。 */
const RESERVED_THREADS = new Set(["main", "opening"]);

/**
 * 复述（#871）那一轮存成的问答，`thread` 是 `retell-<出自的问答 id>`。
 *
 * 它**不是一条追问链**：目录、地图、列表页的问答数都不该看见它；但它照样是一条真问答 ——
 * 能标黄、能被追问、能收进思维模型。于是「复述页和普通页一样能追问」不用另写一套。
 */
export const RETELL_PREFIX = "retell-";

export function isRetellThread(thread: string): boolean {
  return thread.startsWith(RETELL_PREFIX);
}
/** 回收处里的一条链：`<时间戳>-<链 id>.json`。 */
const CHAIN_TRASH_RE = /^(\d{10,16})-([a-z0-9][a-z0-9-]{0,63})\.json$/;

export class LearningError extends Error {
  readonly code: "bad-path" | "bad-input" | "not-found";
  constructor(code: LearningError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DELETED_RE = /^(\d{10,16})-([a-z0-9][a-z0-9-]{0,63})$/;

function badPath(what: string): never {
  throw new LearningError("bad-path", `${what}里有不允许的路径片段`);
}

/**
 * 工作区 key 的校验：它来自浏览器（归一化 cwd），`..` 一律拒绝 —— 一个工作区的路径里本来就不会有。
 * 合法的 key 再折成「看得懂的前缀 + 短哈希」当目录名，于是它连字符集都不再影响落盘位置。
 */
function wsKeyOf(raw: unknown): string {
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!key) throw new LearningError("bad-input", "没有工作区");
  if (key.includes("\0")) badPath("工作区");
  if (key.split(/[\\/]+/).some((seg) => seg === ".." || seg === ".")) badPath("工作区");
  return key;
}

/** 工作区目录名：`proj-a-1a2b3c4d`。带哈希是因为两台机器的同名目录不能撞在一起。
 * 学习台的落盘根与专用会话目录都用它：一个工作区只能有一个目录，两处各算一套迟早不一致。 */
export function wsDirOf(wsKey: string): string {
  const base = wsKey.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop();
  const name =
    (base ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "ws";
  const hash = createHash("sha1").update(wsKey).digest("hex").slice(0, 8);
  return `${name}-${hash}`;
}

function slugOf(raw: unknown): string {
  const slug = typeof raw === "string" ? raw.trim() : "";
  if (slug.includes("..") || !SLUG_RE.test(slug)) badPath("学习台名字");
  return slug;
}

function qaIdOf(raw: unknown): string {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (id.includes("..") || !SLUG_RE.test(id)) badPath("问答编号");
  return id;
}

/**
 * 追问链的 id（就是那几条问答共用的 `thread`）。
 *
 * `main` / `opening` 是保留名：它们属于学习台自己，不该有一条「链」跟它们同名 —— 否则删一条链
 * 会把整页历史一起挪走。空串也是错的（那等于「主干」）。
 */
function chainIdOf(raw: unknown): string {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (RESERVED_THREADS.has(id) || id.includes("..") || !SLUG_RE.test(id)) badPath("追问链编号");
  return id;
}

/** 一条问答属于哪条线程（老文件没有这个字段，按主干算）。 */
function threadOf(record: QaRecord): string {
  return typeof record.thread === "string" && record.thread.trim() ? record.thread.trim() : "main";
}

/** 锚点收窄：形状不对就当没有（宁可不画那根下划线，也别拿 NaN 去切字符串）。 */
function anchorOf(raw: unknown): QaAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<QaAnchor>;
  if (typeof value.qa !== "string" || !value.qa.trim()) return null;
  if (typeof value.start !== "number" || typeof value.end !== "number") return null;
  if (!Number.isFinite(value.start) || !Number.isFinite(value.end)) return null;
  const start = Math.max(0, Math.floor(value.start));
  const end = Math.max(start, Math.floor(value.end));
  const text = typeof value.text === "string" ? value.text : "";
  if (!text) return null;
  return { qa: value.qa, start, end, text };
}

/** 中文标题折不出 slug 时给个稳定的兜底；重名由调用方去避让。 */
function slugify(title: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return SLUG_RE.test(ascii) ? ascii : "topic";
}

function isLocation(value: unknown): value is LearningLocation {
  return value === "workspace" || value === "global";
}

function isThinking(value: unknown): value is LearningSettings["thinking"] & string {
  return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

export class LearningStore {
  private readonly rootDir: string;

  constructor(opts: { root: string }) {
    this.rootDir = opts.root;
  }

  root(): string {
    return this.rootDir;
  }

  // ------------------------------------------------------------ 设置

  settings(): LearningSettings {
    const file = path.join(this.root(), "settings.json");
    const got = readJsonChecked<Partial<LearningSettings>>(file, {});
    const value = got.ok && got.value && typeof got.value === "object" ? got.value : {};
    return {
      location: isLocation(value.location) ? value.location : "workspace",
      ...(typeof value.model === "string" && MODEL_RE.test(value.model) ? { model: value.model } : {}),
      ...(isThinking(value.thinking) ? { thinking: value.thinking } : {}),
    };
  }

  /**
   * 记下用哪个模型问（#866）：挑模型那扇窗选完就存这儿，于是「选完对后续回答生效」不依赖页面
   * 自己的内存（刷新 / 换一台机器打开同一个学习台都算数）。
   *
   * 只给一样就只动一样：空串是清掉那一样（回到全局默认），没给的那一样原地不动。
   */
  setModel(input: { model?: string; thinking?: string }): LearningSettings {
    const next: LearningSettings = { ...this.settings() };
    if (input.model !== undefined) {
      if (input.model && !MODEL_RE.test(input.model)) {
        throw new LearningError("bad-input", "这个模型名不像 pi 认的样子（不能带空白）");
      }
      if (input.model) next.model = input.model;
      else delete next.model;
    }
    if (input.thinking !== undefined) {
      if (input.thinking && !isThinking(input.thinking)) {
        throw new LearningError("bad-input", "思考档位只有 off / minimal / low / medium / high / xhigh / max");
      }
      if (input.thinking) next.thinking = input.thinking;
      else delete next.thinking;
    }
    writeJson(path.join(this.root(), "settings.json"), next);
    return next;
  }

  setLocation(location: LearningLocation): LearningSettings {
    if (!isLocation(location)) throw new LearningError("bad-input", "存储位置只有「跟着工作区」与「全局一份」两种");
    const next: LearningSettings = { ...this.settings(), location };
    writeJson(path.join(this.root(), "settings.json"), next);
    return next;
  }

  /** 当前这一级的根目录：`ws/<工作区>` 或 `all`。 */
  private base(location: LearningLocation, wsKey: string): string {
    if (location === "global") return ensureDir(path.join(this.root(), "all"));
    return ensureDir(path.join(this.root(), "ws", wsDirOf(wsKey)));
  }

  private topicsDir(location: LearningLocation, wsKey: string): string {
    return path.join(this.base(location, wsKey), "topics");
  }

  private trashDir(location: LearningLocation, wsKey: string): string {
    return path.join(this.base(location, wsKey), "_deleted");
  }

  private topicDir(location: LearningLocation, wsKey: string, slug: string): string {
    return path.join(this.topicsDir(location, wsKey), slug);
  }

  // ------------------------------------------------------------ 建台 / 列台 / 读

  createTopic(input: { wsKey: string; title: string }): TopicMeta {
    const wsKey = wsKeyOf(input.wsKey);
    const ask = String(input.title ?? "").trim();
    if (!ask) throw new LearningError("bad-input", "先写一句想学什么");
    const location = this.settings().location;
    const dir = this.topicsDir(location, wsKey);
    ensureDir(dir);

    let slug = slugify(ask);
    for (let n = 2; fs.existsSync(path.join(dir, slug)); n++) slug = `${slugify(ask).slice(0, 56)}-${n}`;

    const now = Date.now();
    const meta: TopicMeta = {
      schema: 1,
      slug,
      title: ask.slice(0, 120),
      ask,
      path: wsKey,
      // 开题（#872）在页面那边跑：建台当场就是「准备中」，跑完由 `updateTopic` 摘掉。
      preparing: true,
      createdAt: now,
      updatedAt: now,
    };
    ensureDir(path.join(dir, slug, "qa"));
    ensureDir(path.join(dir, slug, "files"));
    writeJson(path.join(dir, slug, "topic.json"), meta);
    return meta;
  }

  /** 一个根下一列。`location` 不写就是设置里那个（列表页默认用它）。 */
  listTopics(input: { wsKey: string; location?: LearningLocation }): TopicRow[] {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const dir = this.topicsDir(location, wsKey);
    const rows: TopicRow[] = [];
    for (const slug of readDirs(dir)) {
      // 目录名自己就不是 slug（手工改名、加了中文/大写）：跳过，别让它把整页列表炸成 400。
      if (!SLUG_RE.test(slug)) continue;
      const meta = this.readMeta(location, wsKey, slug);
      if (!meta) continue; // 坏掉的目录（写一半、手工动过）不拖垮整页列表
      const qa = this.readQa(location, wsKey, slug);
      // 复述稿不是「一轮问答」：列表页的问答数与「最后问的那句」都不该被它顶掉。
      const turns = qa.filter((record) => !isRetellThread(threadOf(record)));
      const latest = turns.reduce<QaRecord | null>((a, b) => (!a || b.at >= a.at ? b : a), null);
      rows.push({
        slug: meta.slug,
        title: meta.title,
        asks: meta.ask,
        lastQuestion: latest?.q ?? null,
        qaCount: turns.length,
        preparing: meta.preparing === true,
        updatedAt: meta.updatedAt,
      });
    }
    return rows.sort((a, b) => b.updatedAt - a.updatedAt || a.slug.localeCompare(b.slug));
  }

  /** 另一套根里还有几份（列表页那句「另有一份在 X」）。 */
  otherRoot(input: { wsKey: string }): { location: LearningLocation; count: number } {
    const location: LearningLocation = this.settings().location === "global" ? "workspace" : "global";
    return { location, count: this.listTopics({ wsKey: input.wsKey, location }).length };
  }

  readTopic(input: { wsKey: string; slug: string; location?: LearningLocation }): {
    meta: TopicMeta;
    qa: QaRecord[];
  } {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const meta = this.readMeta(location, wsKey, slugOf(input.slug));
    if (!meta) throw new LearningError("not-found", "没有这个学习台");
    return { meta, qa: this.readQa(location, wsKey, meta.slug) };
  }

  /**
   * 改一份元信息（开题跑完、改标题、记失败原因都走这里）。只给哪一项就只动哪一项。
   *
   * 「开题有结论了」的判据是**给没给 `draft` / `note`**（成功留下底稿、失败留下原因），或者显式
   * `preparing: false`。只说改标题 / 只改底稿都算有结论，于是这个标记不必由调用方记得再传一遍。
   */
  updateTopic(input: {
    wsKey: string;
    slug: string;
    location?: LearningLocation;
    title?: string;
    draft?: string;
    note?: string;
    preparing?: boolean;
  }): TopicMeta {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const prev = this.readMeta(location, wsKey, slugOf(input.slug));
    if (!prev) throw new LearningError("not-found", "没有这个学习台");
    const title = typeof input.title === "string" ? input.title.trim() : "";
    const settled = input.draft !== undefined || input.note !== undefined || input.preparing === false;
    const next: TopicMeta = {
      ...prev,
      ...(title ? { title: title.slice(0, 120) } : {}),
      ...(input.draft !== undefined ? { draft: input.draft } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      updatedAt: Date.now(),
    };
    if (settled) delete next.preparing;
    if (!next.note) delete next.note;
    writeJson(path.join(this.topicDir(location, wsKey, prev.slug), "topic.json"), next);
    return next;
  }

  private readMeta(location: LearningLocation, wsKey: string, rawSlug: string): TopicMeta | null {
    const slug = slugOf(rawSlug);
    const got = readJsonChecked<Partial<TopicMeta>>(path.join(this.topicDir(location, wsKey, slug), "topic.json"), {});
    if (!got.ok || !got.value || typeof got.value !== "object") return null;
    const value = got.value;
    if (typeof value.title !== "string") return null;
    const createdAt = typeof value.createdAt === "number" ? value.createdAt : 0;
    return {
      schema: 1,
      slug,
      title: value.title,
      ask: typeof value.ask === "string" ? value.ask : value.title,
      ...(typeof value.path === "string" ? { path: value.path } : {}),
      ...(value.preparing === true ? { preparing: true } : {}),
      ...(typeof value.draft === "string" ? { draft: value.draft } : {}),
      ...(typeof value.note === "string" ? { note: value.note } : {}),
      createdAt,
      updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : createdAt,
    };
  }

  private readQa(location: LearningLocation, wsKey: string, slug: string): QaRecord[] {
    const dir = path.join(this.topicDir(location, wsKey, slug), "qa");
    const out: QaRecord[] = [];
    for (const id of readFiles(dir)) {
      const got = readJsonChecked<QaRecord | null>(path.join(dir, id), null);
      if (!got.ok || !got.value || typeof got.value !== "object") continue;
      if (typeof got.value.q !== "string") continue;
      out.push(got.value);
    }
    return out.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || String(a.id).localeCompare(String(b.id)));
  }

  // ------------------------------------------------------------ 写问答

  writeQa(input: { wsKey: string; slug: string; qa: QaRecord; location?: LearningLocation }): void {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const slug = slugOf(input.slug);
    const id = qaIdOf(input.qa?.id);
    const meta = this.readMeta(location, wsKey, slug);
    if (!meta) throw new LearningError("not-found", "没有这个学习台");
    writeJson(path.join(this.topicDir(location, wsKey, slug), "qa", `${id}.json`), { ...input.qa, id });
    // 「最近使用」按最后问的那句算：列表页靠它排序，不去扫全部问答文件。
    const at = typeof input.qa.at === "number" ? input.qa.at : Date.now();
    if (at > meta.updatedAt)
      writeJson(path.join(this.topicDir(location, wsKey, slug), "topic.json"), {
        ...meta,
        updatedAt: at,
      });
  }

  /**
   * 改写一条问答的「看法」字段（#870）：页颜色、回答里的标记、问题里的标记。
   *
   * 三项**各记各的**：没给的那一项原地不动（`undefined` 不是 `null` —— `null` 是「清掉颜色」，
   * 空数组是「标记全删了」）。问题与正文一个字节都不碰：它们只由提问那一轮写。
   */
  updateQa(input: {
    wsKey: string;
    slug: string;
    id: string;
    location?: LearningLocation;
    color?: unknown;
    marks?: unknown;
    qmarks?: unknown;
    kept?: unknown;
  }): QaRecord {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const slug = slugOf(input.slug);
    const id = qaIdOf(input.id);
    const file = path.join(this.topicDir(location, wsKey, slug), "qa", `${id}.json`);
    const got = readJsonChecked<QaRecord | null>(file, null);
    if (!got.ok || !got.value || typeof got.value !== "object") {
      throw new LearningError("not-found", "没有这条问答");
    }
    const next: QaRecord = { ...got.value, id };
    if (input.color !== undefined) {
      const tone = toneOf(input.color);
      if (tone === null) delete next.color;
      else next.color = tone;
    }
    const marks = marksOf(input.marks);
    if (marks) next.marks = marks;
    const qmarks = marksOf(input.qmarks);
    if (qmarks) next.qmarks = qmarks;
    const kept = keptOf(input.kept);
    if (kept) next.kept = kept;
    writeJson(file, next);
    return next;
  }

  /**
   * 思维模型（#871）：当前这一级里**标了 `kept` 的那几条**，跨学习台一起收，按时间倒序。
   *
   * 不收「图」本身：一条问答里哪几张图被收了记在 `kept`（块序号），列表页拿 `text` 重画那几张 ——
   * 存第二份图像等于让「模型写的原文」和「被收藏的副本」慢慢漂开。
   */
  listThoughts(input: { wsKey: string; location?: LearningLocation }): ThoughtItem[] {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const dir = this.topicsDir(location, wsKey);
    const out: ThoughtItem[] = [];
    for (const slug of readDirs(dir)) {
      if (!SLUG_RE.test(slug)) continue; // 同上：坏名字的目录不配拖垮整页
      const meta = this.readMeta(location, wsKey, slug);
      if (!meta) continue;
      for (const record of this.readQa(location, wsKey, slug)) {
        const kept = keptOf(record.kept);
        if (!kept?.length || typeof record.text !== "string") continue;
        out.push({ slug: meta.slug, title: meta.title, qaId: record.id, at: record.at, kept, text: record.text });
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  // ------------------------------------------------------------ 资料（#873）

  /**
   * 读 AI 存下的资料（`files/` 下，只读）。
   *
   * 这里是「它写的任何东西都只落在 Learning 自己的目录里」那条规矩在**读**这一侧的落点：
   * 路径只能是 `files/<名字>`，带上级目录、绝对路径、或者指向 `qa/` / `topic.json` 的一律拒绝。
   * 写那一侧（工具白名单）归 #893 —— 那是 pi 子进程能碰哪儿的问题，不是这个端点能替的。
   */
  readFile(input: { wsKey: string; slug: string; path: string; location?: LearningLocation }): {
    path: string;
    text: string;
  } {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const slug = slugOf(input.slug);
    const rel = String(input.path ?? "")
      .replace(/\\/g, "/")
      .trim();
    const segments = rel.split("/");
    const bad = !rel.startsWith("files/") || segments.some((seg) => seg === ".." || seg === ".") || rel.includes("\0");
    if (bad) throw new LearningError("bad-path", "资料只能读学习台自己的 files/ 目录");
    if (!this.readMeta(location, wsKey, slug)) throw new LearningError("not-found", "没有这个学习台");
    const base = path.resolve(this.topicDir(location, wsKey, slug), "files");
    const file = path.resolve(base, ...segments.slice(1));
    if (!file.startsWith(base + path.sep)) {
      throw new LearningError("bad-path", "资料只能读学习台自己的 files/ 目录");
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new LearningError("not-found", "没有这份资料");
    if (fs.statSync(file).size > FILE_MAX) {
      throw new LearningError("bad-input", "这份资料太大了（超过 512KB），先在页面上看摘要");
    }
    return { path: `files/${segments.slice(1).join("/")}`, text: fs.readFileSync(file, "utf8") };
  }

  /**
   * 这个学习台的 `files/` 目录（绝对路径，顺手建出来）：模型只许往这里写（#893）。
   *
   * 与 `readFile` 用同一个 `topicDir`：读的那一侧只认 `files/` 前缀、写的那一侧也只放这个目录，
   * 两边是同一份事实（扩展里的判定在 `bridge/ext/learning-guard.ts`）。
   */
  filesDir(input: { wsKey: string; slug: string; location?: LearningLocation }): string {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    return ensureDir(path.join(this.topicDir(location, wsKey, slugOf(input.slug)), "files"));
  }

  // ------------------------------------------------------------ 追问链（#868）

  /**
   * 一个学习台里的追问链：按 `thread` 分组，主干与开题不算。
   *
   * **父链不另存一份**：一条链锚在哪条问答上，那条问答属于哪条线程，它就是这条链的上一层。
   * 于是「一层层挂下去」不需要在图里维护一列指针，删链时的级联也能从同一份事实推出来。
   */
  listChains(input: { wsKey: string; slug: string; location?: LearningLocation }): ChainInfo[] {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const qa = this.readQa(location, wsKey, slugOf(input.slug));
    const threadOfQa = new Map<string, string>();
    for (const record of qa) threadOfQa.set(String(record.id), threadOf(record));
    const groups = new Map<string, QaRecord[]>();
    for (const record of qa) {
      const thread = threadOf(record);
      if (RESERVED_THREADS.has(thread) || isRetellThread(thread)) continue;
      const records = groups.get(thread) ?? [];
      records.push(record);
      groups.set(thread, records);
    }
    const chains: ChainInfo[] = [];
    for (const [id, rows] of groups) {
      const first = rows[0];
      const anchor = anchorOf(first.anchor);
      chains.push({
        id,
        at: typeof first.at === "number" ? first.at : 0,
        anchor,
        parent: parentOf(id, anchor, threadOfQa),
        qaCount: rows.length,
        lastQuestion: rows[rows.length - 1].q,
      });
    }
    return chains.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }

  /**
   * 删一条追问链：它自己 + 挂在它下面的所有链一起挪进回收处（一个文件装走，恢复时一起回来）。
   *
   * 为什么不逐条挪：用户点的是「删掉这条链」，他要的结果是「这条连同底下那一串都不见了」；
   * 分成几个文件之后回收处会冒出四五条看不出关系的记录，恢复也得一条条点。
   */
  deleteChain(input: { wsKey: string; slug: string; chainId: string; location?: LearningLocation }): {
    name: string;
    qa: string[];
  } {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const slug = slugOf(input.slug);
    const chainId = chainIdOf(input.chainId);
    const dir = this.topicDir(location, wsKey, slug);
    if (!this.readMeta(location, wsKey, slug)) throw new LearningError("not-found", "没有这个学习台");
    const qa = this.readQa(location, wsKey, slug);
    const doomed = cascadeOf(chainId, qa);
    if (!doomed.has(chainId)) throw new LearningError("not-found", "没有这条追问链");
    const moving = qa.filter((record) => doomed.has(threadOf(record)));
    const trash = ensureDir(path.join(dir, "_deleted"));
    const stamp = Date.now();
    let name = `${stamp}-${chainId}.json`;
    for (let n = 2; fs.existsSync(path.join(trash, name)); n++) name = `${stamp}-${chainId}-${n}.json`;
    const firstAt = moving[0]?.at;
    const at = typeof firstAt === "number" ? firstAt : stamp;
    writeJson(path.join(trash, name), {
      schema: 1,
      chain: chainId,
      at,
      deletedAt: stamp,
      chains: [...doomed].sort((a, b) => a.localeCompare(b)),
      qa: moving.map((record) => ({ ...record, thread: threadOf(record) })),
    });
    for (const record of moving) {
      try {
        fs.rmSync(path.join(dir, "qa", `${qaIdOf(record.id)}.json`), { force: true });
      } catch {
        // 挪不动的那一条留在原地：回收处那份里也有它，恢复时按「已存在」跳过。
      }
    }
    return { name, qa: moving.map((record) => String(record.id)) };
  }

  /** 回收处里的追问链（最近删的在前）。 */
  listDeletedChains(input: { wsKey: string; slug: string; location?: LearningLocation }): {
    name: string;
    chain: string;
    at: number;
    deletedAt: number;
    qaCount: number;
    lastQuestion: string;
  }[] {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const trash = path.join(this.topicDir(location, wsKey, slugOf(input.slug)), "_deleted");
    const rows: {
      name: string;
      chain: string;
      at: number;
      deletedAt: number;
      qaCount: number;
      lastQuestion: string;
    }[] = [];
    for (const name of readFiles(trash)) {
      const matched = CHAIN_TRASH_RE.exec(name);
      if (!matched) continue;
      const got = readJsonChecked<{ qa?: QaRecord[]; at?: number; deletedAt?: number }>(path.join(trash, name), {});
      if (!got.ok || !Array.isArray(got.value?.qa)) continue;
      const moving = got.value.qa;
      rows.push({
        name,
        chain: matched[2],
        at: typeof got.value.at === "number" ? got.value.at : Number(matched[1]),
        deletedAt: typeof got.value.deletedAt === "number" ? got.value.deletedAt : Number(matched[1]),
        qaCount: moving.length,
        lastQuestion: String(moving[moving.length - 1]?.q ?? ""),
      });
    }
    return rows.sort((a, b) => b.deletedAt - a.deletedAt || a.name.localeCompare(b.name));
  }

  /** 把回收处那条链（含级联进去的几条）挪回来；同一个 id 已经在了就跳过，绝不覆盖。 */
  restoreChain(input: { wsKey: string; slug: string; name: string; location?: LearningLocation }): {
    chain: string;
    restored: number;
    skipped: number;
  } {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const slug = slugOf(input.slug);
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const matched = name.includes("..") ? null : CHAIN_TRASH_RE.exec(name);
    if (!matched) badPath("回收处文件名");
    const dir = this.topicDir(location, wsKey, slug);
    const meta = this.readMeta(location, wsKey, slug);
    if (!meta) throw new LearningError("not-found", "没有这个学习台");
    const file = path.join(dir, "_deleted", name);
    if (!fs.existsSync(file)) throw new LearningError("not-found", "回收处没有这一条");
    const got = readJsonChecked<{ qa?: QaRecord[] }>(file, {});
    if (!got.ok || !Array.isArray(got.value?.qa)) throw new LearningError("not-found", "这一条的备份读不出来");
    const { restored, skipped } = writeBack(ensureDir(path.join(dir, "qa")), got.value.qa);
    fs.rmSync(file, { force: true });
    if (restored) writeJson(path.join(dir, "topic.json"), { ...meta, updatedAt: Date.now() });
    return { chain: matched[2], restored, skipped };
  }

  // ------------------------------------------------------------ 软删 / 回收处

  deleteTopic(input: { wsKey: string; slug: string; location?: LearningLocation }): { name: string } {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const slug = slugOf(input.slug);
    const src = this.topicDir(location, wsKey, slug);
    if (!fs.existsSync(src)) throw new LearningError("not-found", "没有这个学习台");
    const name = this.freeTrashName(location, wsKey, slug);
    ensureDir(this.trashDir(location, wsKey));
    fs.renameSync(src, path.join(this.trashDir(location, wsKey), name));
    return { name };
  }

  /** 同一个 slug 在回收处可能已经有上一份，别把旧的覆盖掉。 */
  private freeTrashName(location: LearningLocation, wsKey: string, slug: string): string {
    const trash = this.trashDir(location, wsKey);
    const stamp = Date.now();
    let name = `${stamp}-${slug}`;
    for (let n = 2; fs.existsSync(path.join(trash, name)); n++) name = `${stamp}-${slug}-${n}`;
    return name;
  }

  listDeleted(input: { wsKey: string; location?: LearningLocation }): {
    name: string;
    slug: string;
    title: string;
    deletedAt: number;
  }[] {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const trash = this.trashDir(location, wsKey);
    const out: { name: string; slug: string; title: string; deletedAt: number }[] = [];
    for (const name of readDirs(trash)) {
      const m = DELETED_RE.exec(name);
      if (!m) continue;
      const got = readJsonChecked<Partial<TopicMeta>>(path.join(trash, name, "topic.json"), {});
      const title = got.ok && typeof got.value?.title === "string" ? got.value.title : m[2];
      out.push({ name, slug: m[2], title, deletedAt: Number(m[1]) });
    }
    return out.sort((a, b) => b.deletedAt - a.deletedAt);
  }

  /** 把回收处那个目录改名挪回 `topics/`；名字不对（带 `../`）直接拒绝。 */
  restoreTopic(input: { wsKey: string; name: string; location?: LearningLocation }): { slug: string } {
    const wsKey = wsKeyOf(input.wsKey);
    const location = input.location ?? this.settings().location;
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const m = name.includes("..") ? null : DELETED_RE.exec(name);
    if (!m) badPath("回收处");
    const src = path.join(this.trashDir(location, wsKey), name);
    if (!fs.existsSync(src)) throw new LearningError("not-found", "回收处没有这一份");
    // 同一个 slug 在这期间又被建过一次：让位给它，恢复回来的那份挂个序号，别覆盖别人的。
    const topics = ensureDir(this.topicsDir(location, wsKey));
    let slug = m[2];
    for (let n = 2; fs.existsSync(path.join(topics, slug)); n++) slug = `${m[2].slice(0, 56)}-${n}`;
    fs.renameSync(src, path.join(topics, slug));
    if (slug !== m[2]) {
      const got = readJsonChecked<Partial<TopicMeta>>(path.join(topics, slug, "topic.json"), {});
      if (got.ok && got.value && typeof got.value.title === "string") {
        writeJson(path.join(topics, slug, "topic.json"), { ...got.value, slug });
      }
    }
    return { slug };
  }
}

/**
 * 把回收处那份里的问答写回 `qa/`：**同一个 id 已经在了就跳过**（绝不覆盖后来又问的那一轮）。
 *
 * 坏 id（不是 slug 形状）当跳过 —— 备份是用户手改得到的，不该为了救它把恢复整条路走死。
 */
function writeBack(qaDir: string, records: QaRecord[]): { restored: number; skipped: number } {
  let restored = 0;
  let skipped = 0;
  for (const record of records) {
    let id: string;
    try {
      id = qaIdOf(record?.id);
    } catch {
      skipped += 1;
      continue;
    }
    const target = path.join(qaDir, `${id}.json`);
    if (fs.existsSync(target)) {
      skipped += 1;
      continue;
    }
    writeJson(target, { ...record, id, ...(record.thread ? {} : { thread: "main" }) });
    restored += 1;
  }
  return { restored, skipped };
}

/** 页颜色：`null` 是清掉；其余必须是 0~17 的整数（18 / -1 / 3.5 与字符串一律拒绝）。 */
function toneOf(raw: unknown): number | null {
  if (raw === null) return null;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw < TONE_COUNT) return raw;
  throw new LearningError("bad-input", "页颜色只有 0~17 这 18 档");
}

/** 标记数组收窄：坏形状（反着的区间、空原文、不是数字、不是对象）**逐条丢掉**，不整份拒绝。 */
function marksOf(raw: unknown): QaMark[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: QaMark[] = [];
  for (const item of raw) {
    if (out.length >= MARK_COUNT_MAX) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const value = item as Record<string, unknown>;
    const start = typeof value.start === "number" && Number.isFinite(value.start) ? Math.floor(value.start) : -1;
    const end = typeof value.end === "number" && Number.isFinite(value.end) ? Math.floor(value.end) : -1;
    const text = typeof value.text === "string" ? value.text.slice(0, MARK_TEXT_MAX) : "";
    if (start < 0 || end <= start || !text.trim()) continue;
    out.push({ start, end, text });
  }
  return out;
}

/**
 * 被收进「思维模型」的那几张图：块序号（一条回答里从 0 数）。
 * 只收非负整数，去重排序，坏值丢掉；空数组是「全取消」（与 `marks` 同一个口径）。
 */
function keptOf(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = new Set<number>();
  for (const item of raw) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0) continue;
    out.add(item);
    if (out.size >= MARK_COUNT_MAX) break;
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * 一条链的上一层：锚点落在哪条问答上，那条问答属于哪条线程。
 *
 * 三道收口 —— 主干 / 开题算没有父链、自己锚自己算没有（写坏的 / 手工改过的文件不该做出环来）。
 */
function parentOf(id: string, anchor: QaAnchor | null, threadOfQa: Map<string, string>): string | null {
  if (!anchor) return null;
  const thread = threadOfQa.get(anchor.qa);
  if (!thread || RESERVED_THREADS.has(thread) || thread === id) return null;
  return thread;
}

/** 级联要挪走的全部线程：它自己 + 一层层锚在它（或它的后代）的问答上的链。 */
function cascadeOf(chainId: string, qa: QaRecord[]): Set<string> {
  const threadOfQa = new Map<string, string>();
  for (const record of qa) threadOfQa.set(String(record.id), threadOf(record));
  const parentOfThread = new Map<string, string | null>();
  for (const record of qa) {
    const thread = threadOf(record);
    if (RESERVED_THREADS.has(thread) || parentOfThread.has(thread)) continue;
    parentOfThread.set(thread, parentOf(thread, anchorOf(record.anchor), threadOfQa));
  }
  const doomed = new Set<string>();
  if (!parentOfThread.has(chainId)) return doomed;
  doomed.add(chainId);
  for (let grew = true; grew;) {
    grew = false;
    for (const [thread, parent] of parentOfThread) {
      if (doomed.has(thread) || !parent || !doomed.has(parent)) continue;
      doomed.add(thread);
      grew = true;
    }
  }
  return doomed;
}

/** 目录下的子目录名（不排序，调用方自己排）。不存在就是空。 */
function readDirs(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/** 目录下的文件名。不存在就是空。 */
function readFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".json"))
      .map((d) => d.name);
  } catch {
    return [];
  }
}
