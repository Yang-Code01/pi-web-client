/**
 * 预览弹窗里「按类型把内容画出来」的那一块（D302）。
 *
 * 从 `main.ts` 搬出来的（D498 的行数棘轮）：层带修复要给 `main.ts` 加几行，而它只许变小。
 * 这里只管往给定的 `body` 里填内容 —— 弹窗外壳、Esc、层带都还在 `main.ts` / `layer-band.ts`。
 */
import { fmtNum, tr } from "../i18n/index.ts";
import { renderMarkdown } from "../md.ts";
import { CSV_MAX_BYTES, readCsv } from "../sheet/csv.ts";
import { h } from "./dom.ts";
import { SANDBOX_TOKENS } from "./sandbox.ts";

/** 一份「可以看的东西」：内网通里的一条文件消息（`entryId`），或选择器里还没发出去的本机文件（`path`）。 */
export interface PreviewSrc {
  name: string;
  mime: string;
  size: number;
  /** 取字节的地址（`/api/peer/file?id=` 或 `/api/peer/fs/raw?path=`）。 */
  url: string;
  entryId?: string;
  path?: string;
}

/** 预览按「哪一类」画。 */
export type PreviewKind =
  "html" | "image" | "pdf" | "video" | "audio" | "markdown" | "csv" | "office" | "text" | "other";

/** 预览里最多喂多少文本给 `<pre>` / Markdown / 表格（再大就点「下载」）。 */
const MAX_PREVIEW_TEXT = 2 * 1024 * 1024;

/**
 * 认类型的规则表，顺序即优先级。
 *
 * 类型既看 mime 也看后缀：历史里的 mime 可能是旧版本写的 `application/octet-stream`
 * （那时候 MIME 表里还没有 `.html`），只看 mime 会把网页当二进制。
 */
const KIND_RULES: [PreviewKind, (name: string, mime: string) => boolean][] = [
  ["html", (n, m) => /\.(html?|xhtml)$/.test(n) || m.startsWith("text/html") || m === "application/xhtml+xml"],
  ["image", (n, m) => m.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/.test(n)],
  ["pdf", (n, m) => m === "application/pdf" || n.endsWith(".pdf")],
  ["video", (n, m) => m.startsWith("video/") || /\.(mp4|m4v|webm|mov|mkv|avi|wmv|flv)$/.test(n)],
  ["audio", (n, m) => m.startsWith("audio/") || /\.(mp3|m4a|wav|ogg|oga|opus|flac|aac)$/.test(n)],
  ["markdown", (n, m) => /\.(md|markdown|mdown)$/.test(n) || m.startsWith("text/markdown")],
  ["csv", (n, m) => /\.(csv|tsv)$/.test(n) || /^text\/(csv|tab-separated-values)/.test(m)],
  // Office 家族：浏览器里一律不给内容，交回本机程序（Excel 例外，走表格浮窗）。
  ["office", (n) => /\.(docx?|pptx?|pptm|ppsx|potx|xlsx|xlsm|xls|odt|ods|odp|rtf|pages|numbers|key)$/.test(n)],
  [
    "text",
    (n, m) =>
      m.startsWith("text/") ||
      /\.(md|markdown|txt|log|json|ya?ml|toml|ini|csv|ts|tsx|js|jsx|mjs|css|html?|xml|py|go|rs|java|c|h|cpp|sh|bash|zsh|bat|ps1|diff|patch|sql|conf|env)$/.test(
        n,
      ),
  ],
];

export function kindOf(src: PreviewSrc): PreviewKind {
  const n = src.name.toLowerCase();
  const m = (src.mime || "").toLowerCase();
  for (const [kind, hit] of KIND_RULES) if (hit(n, m)) return kind;
  return "other";
}

/**
 * meta 行那一截类型名：认得出来的就别写 `application/octet-stream`。
 *
 * 末尾是 `m || …` 而不是 `m ?? …`：`m` 是 `src.mime || ""` 得到的**字符串**，没有 mime 时是空串
 * （`previewLocal` 就是 `mime: file.mime ?? ""`），`??` 跳不过空串，meta 行会空白（PR #898 评审）。
 */
export function typeLabel(src: PreviewSrc, kind: PreviewKind): string {
  const m = (src.mime || "").trim();
  if (m && !/^application\/(octet-stream|x-zip-compressed)$/i.test(m)) return m;
  const known: Partial<Record<PreviewKind, string>> = {
    html: tr("网页"),
    markdown: tr("Markdown 文档"),
    csv: tr("表格"),
    video: tr("视频"),
    audio: tr("音频"),
    office: tr("Office 文档"),
  };
  return known[kind] ?? (m || tr("未知类型"));
}

/** 预览外壳要用的三样：怎么量大小、点路径怎么复制、「这里看不了」那张卡怎么画。 */
export interface PreviewHost {
  sizeOf: (bytes: number) => string;
  copyPath: (path: string) => void;
  /** 「这里看不了」的那张卡：说清楚原因，给出口（本机程序 / 下载）。 */
  fallbackCard: (src: PreviewSrc, msg: string) => HTMLElement;
}

/** 取文本，超过上限就只给一句话（不把几十 MB 塞进 DOM）。 */
async function previewText(body: HTMLElement, src: PreviewSrc, sizeOf: PreviewHost["sizeOf"]): Promise<string | null> {
  if (src.size > MAX_PREVIEW_TEXT) {
    body.append(h("div", "none", tr("太大了（{p1}），点「下载」再看", { p1: sizeOf(src.size) })));
    return null;
  }
  try {
    const res = await fetch(src.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } catch (err) {
    body.append(h("div", "none", tr("读不出来：{p1}", { p1: (err as Error).message })));
    return null;
  }
}

/** 网页：只渲染，不给源码（用户的决定）。沙箱里没有同源身份：脚本跑得了，
 * 但读不到本站的 cookie / localStorage / 同源接口。和主界面预览面板同一套口径。 */
function fillHtml(body: HTMLElement, src: PreviewSrc): void {
  const frame = h("iframe", "frame-html");
  frame.setAttribute("sandbox", SANDBOX_TOKENS);
  frame.referrerPolicy = "no-referrer";
  frame.title = src.name;
  frame.src = src.url;
  body.append(frame);
}

function fillImage(body: HTMLElement, src: PreviewSrc): void {
  const img = h("img");
  img.src = src.url;
  img.alt = src.name;
  body.append(img);
}

function fillPdf(body: HTMLElement, src: PreviewSrc): void {
  const frame = h("iframe");
  frame.src = src.url;
  frame.title = src.name;
  body.append(frame);
}

/** 影音：浏览器自带的播放器，不自动播、只拉元数据。解不了码（avi / 冷门编码）就换成出口卡。 */
function fillMedia(body: HTMLElement, src: PreviewSrc, kind: "video" | "audio", host: PreviewHost): void {
  const media = h(kind, `media ${kind}`);
  media.controls = true;
  media.preload = "metadata";
  media.src = src.url;
  media.addEventListener("error", () => {
    const msg =
      kind === "audio"
        ? tr("这个音频浏览器放不了（格式或编码不支持），用本机程序打开")
        : tr("这个视频浏览器放不了（格式或编码不支持），用本机程序打开");
    body.replaceChildren(host.fallbackCard(src, msg));
  });
  body.append(media);
}

async function fillMarkdown(body: HTMLElement, src: PreviewSrc, host: PreviewHost): Promise<void> {
  const text = await previewText(body, src, host.sizeOf);
  if (text === null) return;
  const doc = h("div", "md-doc");
  // 相对路径的图和链接指向发送方机器，这里一概不取；点路径仍旧复制走。
  doc.append(
    renderMarkdown(text, {
      doc: true,
      tables: true,
      imageSrc: () => null,
      openPath: (path) => host.copyPath(path),
    }),
  );
  body.append(doc);
}

function csvTable(rows: string[][]): HTMLElement {
  const table = h("table", "csv-grid");
  const head = rows[0] ?? [];
  if (!head.length) return table;
  const thead = h("thead");
  const headRow = h("tr");
  for (const c of head) headRow.append(h("th", "", c));
  thead.append(headRow);
  table.append(thead);
  const tbody = h("tbody");
  for (const row of rows.slice(1)) {
    const trEl = h("tr");
    for (let i = 0; i < head.length; i++) trEl.append(h("td", "", row[i] ?? ""));
    tbody.append(trEl);
  }
  table.append(tbody);
  return table;
}

async function fillCsv(body: HTMLElement, src: PreviewSrc, host: PreviewHost): Promise<void> {
  // 整个文件得先进内存才解析得动（readCsv 吃的是完整字节），几十上百 MB 的表格会把标签页拖死。
  // 上限用解析器自己的那个（CSV_MAX_BYTES），不是另外拍一个数。
  if (src.size > CSV_MAX_BYTES) {
    body.append(host.fallbackCard(src, tr("太大了（{p1}），用本机程序打开", { p1: host.sizeOf(src.size) })));
    return;
  }
  try {
    const res = await fetch(src.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const data = readCsv(bytes, 2000);
    const wrap = h("div", "csvwrap");
    wrap.append(csvTable(data.rows));
    body.append(wrap);
    if (data.truncated) body.append(h("div", "none", tr("只显示前 {p1} 行", { p1: fmtNum(data.rows.length) })));
  } catch (err) {
    body.append(h("div", "none", tr("读不出来：{p1}", { p1: (err as Error).message })));
  }
}

async function fillPlainText(body: HTMLElement, src: PreviewSrc, host: PreviewHost): Promise<void> {
  const text = await previewText(body, src, host.sizeOf);
  if (text === null) return;
  body.append(h("pre", "", text));
}

/**
 * 按类型把内容画进 `body`。
 *
 * 网页在沙箱 iframe 里跑（只渲染，不给源码）、图片 `<img>`、PDF `<iframe>`、影音用浏览器自带播放器、
 * Markdown 排成文档、CSV 画成表格，其余（Office 之类）走「这里看不了」那张卡。
 */
export async function fillPreview(body: HTMLElement, src: PreviewSrc, host: PreviewHost): Promise<void> {
  const kind = kindOf(src);
  switch (kind) {
    case "html":
      return fillHtml(body, src);
    case "image":
      return fillImage(body, src);
    case "pdf":
      return fillPdf(body, src);
    case "video":
    case "audio":
      return fillMedia(body, src, kind, host);
    case "markdown":
      return fillMarkdown(body, src, host);
    case "csv":
      return fillCsv(body, src, host);
    case "text":
      return fillPlainText(body, src, host);
    case "office":
      return void body.append(host.fallbackCard(src, tr("这个格式这里不支持，用本机程序打开")));
    default:
      return void body.append(host.fallbackCard(src, tr("这个类型在这儿看不了，点「下载」用别的程序打开")));
  }
}
