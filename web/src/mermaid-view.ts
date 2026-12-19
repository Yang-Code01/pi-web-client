/**
 * Mermaid 图：文档预览与聊天气泡里的 ```mermaid 围栏渲染成图（D439 / D483）。
 *
 * - mermaid 本体约 1 MB，按需 `import()`：没有 mermaid 围栏的页面一个字节都不下载（Vite 拆成独立 chunk）。
 * - 先放源码 `<pre>` 占位；渲染成功换成带工具栏的 GitHub 风图卡，失败保留源码并在下面写一行原因。
 * - `securityLevel: "strict"` + `dompurifyConfig`（D483）：标签里的 HTML 在量尺寸前就被清掉、零外链请求；
 *   拿到的 SVG 字符串用 `DOMParser` 解析成节点再接进来，不走 `innerHTML`。
 * - 按 `(theme, source)` 缓存 SVG 字符串：聊天气泡流式刷其他段落时，已闭合渲染好的图不闪烁、不重算。
 * - 点击图或右上角「放大查看」打开全屏交互查看器（缩放 / 平移 / 重置，见 `mermaid-viewer.ts`）。
 */

import { tr } from "./i18n/index.ts";
import { mermaidIcon, openMermaidViewer } from "./mermaid-viewer.ts";
import { isTheme, themeInfo } from "./theme.ts";

/** mermaid 自己的类型（不从包里抄一份，改了不会对不上）。 */
type MermaidApi = (typeof import("mermaid"))["default"];

let loader: Promise<MermaidApi> | null = null;
/** mermaid 上一次 initialize 用的主题；同一主题不必重复配置全局状态。 */
let initedTheme: "default" | "dark" | null = null;
let seq = 0;
/** 串行渲染：mermaid 的 render 共用一份全局配置与临时节点，并发会互相踩。 */
let queue: Promise<unknown> = Promise.resolve();
/** SVG 缓存：键 = `${theme}\0${text}`，流式刷新时零闪烁。 */
const MAX_CACHE = 64;
const svgCache = new Map<string, string>();

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans", "Microsoft YaHei", sans-serif';

const LIGHT_VARS = {
  background: "#ffffff",
  fontFamily: FONT_STACK,
  fontSize: "13px",
  primaryColor: "#ececff",
  primaryBorderColor: "#9e95e2",
  primaryTextColor: "#1f2328",
  secondaryColor: "#f3f4f6",
  secondaryBorderColor: "#c8cbd2",
  secondaryTextColor: "#1f2328",
  tertiaryColor: "#f6f8fa",
  tertiaryBorderColor: "#d0d7de",
  tertiaryTextColor: "#1f2328",
  lineColor: "#57606a",
  textColor: "#1f2328",
  edgeLabelBackground: "#ffffff",
  clusterBkg: "#f6f8fa",
  clusterBorder: "#d0d7de",
  titleColor: "#1f2328",
  actorBkg: "#ececff",
  actorBorder: "#b5b0ec",
  actorTextColor: "#1f2328",
  actorLineColor: "#8c959f",
  signalColor: "#57606a",
  signalTextColor: "#1f2328",
  labelBoxBkgColor: "#f6f8fa",
  labelBoxBorderColor: "#d0d7de",
  labelTextColor: "#1f2328",
  loopTextColor: "#1f2328",
  noteBkgColor: "#fff8c5",
  noteBorderColor: "#d4a72c",
  noteTextColor: "#1f2328",
  activationBkgColor: "#e8e6ff",
  activationBorderColor: "#9370db",
};

const DARK_VARS = {
  background: "#1c2128",
  fontFamily: FONT_STACK,
  fontSize: "13px",
  primaryColor: "#2a2845",
  primaryBorderColor: "#6f6aa8",
  primaryTextColor: "#e6edf3",
  secondaryColor: "#262c36",
  secondaryBorderColor: "#484f58",
  secondaryTextColor: "#e6edf3",
  tertiaryColor: "#21262d",
  tertiaryBorderColor: "#3d444d",
  tertiaryTextColor: "#e6edf3",
  lineColor: "#8b949e",
  textColor: "#e6edf3",
  edgeLabelBackground: "#1c2128",
  clusterBkg: "#21262d",
  clusterBorder: "#3d444d",
  titleColor: "#e6edf3",
  actorBkg: "#2a2845",
  actorBorder: "#6f6aa8",
  actorTextColor: "#e6edf3",
  actorLineColor: "#6e7681",
  signalColor: "#8b949e",
  signalTextColor: "#e6edf3",
  labelBoxBkgColor: "#262c36",
  labelBoxBorderColor: "#484f58",
  labelTextColor: "#e6edf3",
  loopTextColor: "#e6edf3",
  noteBkgColor: "#3d3317",
  noteBorderColor: "#9e7b1c",
  noteTextColor: "#f0e6c0",
  activationBkgColor: "#34305a",
  activationBorderColor: "#8c82d6",
};

const TOOLBAR_ICONS = {
  expand: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
  code: "M8 9l-4 3 4 3M16 9l4 3-4 3M14 5l-4 14",
  copy: "M9 9h10v10H9zM5 15V5h10",
} as const;

function loadMermaid(): Promise<MermaidApi> {
  loader ??= import("mermaid")
    .then((m) => m.default)
    .catch((err: unknown) => {
      // 加载失败（断网、chunk 404）不留在缓存里：下一次围栏重试，而不是刷新前一直报错。
      loader = null;
      throw err;
    });
  return loader;
}

/** 当前主题用哪套 mermaid 配色：查 `theme.ts` 的主题表，不按 id 里有没有 `light` 猜。 */
export function mermaidTheme(theme: string | undefined): "default" | "dark" {
  return isTheme(theme) && themeInfo(theme).light ? "default" : "dark";
}

/**
 * 标签里的 HTML 是文档内容（可能是 AI 输出、粘来的文本），`securityLevel: "strict"` 下的 DOMPurify
 * 只清事件与 `<script>`：`<img src>` / `<video src>` / `<link href>` / `<use href>` 这类照样放行，
 * 而请求是在** mermaid 量标签尺寸的时候就发了**，比 `svgNode()` 早得多 —— 地址只能在这一层掐掉。
 * 作者写的 `style` 也一并禁：`background:url(…)` 与 `<img>` 是同一条泄露面。
 * 默认那套 `FORBID_TAGS: ["style"]` 在被覆盖后不会合并，所以照样列上。
 */
const DP_CONFIG = {
  FORBID_TAGS: [
    "style",
    "img",
    "video",
    "audio",
    "source",
    "track",
    "iframe",
    "embed",
    "object",
    "link",
    "image",
    "use",
  ],
  FORBID_ATTR: ["style", "src", "srcset", "poster", "data"],
};

/** 主题变了才 initialize：mermaid 的配置是全局的，每个围栏重复配一遍纯属浪费。 */
function ensureInit(mermaid: MermaidApi, theme: "default" | "dark"): void {
  if (initedTheme === theme) return;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    themeVariables: theme === "default" ? LIGHT_VARS : DARK_VARS,
    flowchart: {
      htmlLabels: true,
      curve: "basis",
      nodeSpacing: 36,
      rankSpacing: 58,
      padding: 14,
      diagramPadding: 18,
      wrappingWidth: 260,
    },
    sequence: {
      actorMargin: 48,
      boxMargin: 10,
      messageMargin: 34,
      noteMargin: 10,
      useMaxWidth: false,
    },
    dompurifyConfig: DP_CONFIG,
  });
  initedTheme = theme;
}

function cachePut(key: string, svg: string): void {
  if (svgCache.has(key)) svgCache.delete(key);
  else if (svgCache.size >= MAX_CACHE) {
    const oldest = svgCache.keys().next().value;
    if (oldest !== undefined) svgCache.delete(oldest);
  }
  svgCache.set(key, svg);
}

/**
 * mermaid 的标签是 HTML（`htmlLabels` 默认开），`<br>` / `<hr>` 这类 void 元素按 HTML 写法输出、
 * 不带自闭合斜杠。整段 SVG 当 XML 解析时这就是「标签没闭合」（`Opening and ending tag mismatch:
 * br line 1 and p`），parsererror 一来整张图就没了。补成 `<br …/>` 再解析即可；只碰这十几个
 * void 标签（名字后面必须跟空白 / `/` / `>`，否则 `<colgroup>` 会被当成 `<col>` 改写掉），
 * 属性值里的引号与 `>` 都按引号 eat 掉，不会截断在错的地方。
 */
const VOID_TAG =
  /<(img|br|hr|input|wbr|source|area|col|embed|param|track)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*?)\s*\/?>/gi;

function selfCloseVoidTags(svg: string): string {
  return svg.replace(VOID_TAG, (m, tag: string, attrs: string) => (m.endsWith("/>") ? m : `<${tag}${attrs}/>`));
}

/** 把 mermaid 给的 SVG 文本解析成节点；解析不了返回 null。 */
export function svgNode(svg: string): SVGSVGElement | null {
  const parse = (s: string): SVGSVGElement | null => {
    const parsed = new DOMParser().parseFromString(s, "image/svg+xml");
    const root = parsed.documentElement;
    if (!root || root.nodeName.toLowerCase() !== "svg" || parsed.getElementsByTagName("parsererror").length)
      return null;
    const node = document.importNode(root, true);
    return node instanceof SVGSVGElement ? node : null;
  };
  // 先按原样解析（绝大多数图本来就合法）；只有解析不了才动字符串，不给正常输出做无谓改写。
  return parse(svg) ?? parse(selfCloseVoidTags(svg));
}

/**
 * mermaid 默认给 SVG 写 `width="100%"` + `max-width`，宽图会被压进容器宽度（实测 3808px 的图缩成 600×11）。
 * 改成 viewBox 的原始像素宽，配 `.md-mermaid-fig` 的 `overflow-x: auto` 才是「太宽就滚动、不缩」。
 */
function naturalWidth(node: SVGSVGElement): void {
  const vb = node.viewBox?.baseVal;
  if (vb?.width) node.setAttribute("width", String(Math.ceil(vb.width)));
}

/**
 * 给图卡右上角挂线性工具角标：放大查看 / 切换源码 / 复制源码。
 */
function buildToolbar(node: SVGSVGElement, source: string, pre: HTMLElement, fig: HTMLElement): HTMLElement {
  const tools = document.createElement("div");
  tools.className = "md-mermaid-tools";
  const make = (icon: string, label: string, onClick: (ev: MouseEvent) => void): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "md-mermaid-tool";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.appendChild(mermaidIcon(icon));
    btn.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onClick(ev);
    };
    return btn;
  };
  let showSource = false;
  const expandBtn = make(TOOLBAR_ICONS.expand, tr("放大查看"), () => openMermaidViewer(node, source));
  const codeBtn = make(TOOLBAR_ICONS.code, tr("查看源码"), () => {
    showSource = !showSource;
    pre.hidden = !showSource;
    fig.hidden = showSource;
    codeBtn.classList.toggle("is-active", showSource);
    const label = showSource ? tr("查看图形") : tr("查看源码");
    codeBtn.title = label;
    codeBtn.setAttribute("aria-label", label);
  });
  const copyBtn = make(TOOLBAR_ICONS.copy, tr("复制源码"), () => {
    void navigator.clipboard?.writeText(source).catch(() => undefined);
  });
  tools.append(expandBtn, codeBtn, copyBtn);
  return tools;
}

function mountDiagram(box: HTMLElement, node: SVGSVGElement, text: string, pre: HTMLElement): void {
  naturalWidth(node);
  const fig = document.createElement("div");
  fig.className = "md-mermaid-fig";
  fig.title = tr("点击放大查看");
  fig.appendChild(node);
  fig.onclick = () => {
    if (window.getSelection()?.toString().trim()) return;
    openMermaidViewer(node, text);
  };
  pre.hidden = true;
  const tools = buildToolbar(node, text, pre, fig);
  box.replaceChildren(fig, pre, tools);
  box.dataset.state = "ok";
}

function showRenderError(box: HTMLElement, id: string, err: unknown): void {
  // mermaid 失败时会在 body 里留一个临时节点（id 前加 d），顺手清掉。
  document.getElementById(`d${id}`)?.remove();
  const msg = document.createElement("div");
  msg.className = "md-mermaid-err";
  // 保留整段原因（parse 错误的行号、片段、Expecting 都在换行后面，只留首行等于没说），
  // 折叠成一行并截断，免得一行错误把版面撑开。
  const reason = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim();
  msg.textContent = tr("Mermaid 图渲染失败：{p1}", {
    p1: reason.length > 300 ? `${reason.slice(0, 300)}…` : reason,
  });
  box.appendChild(msg);
  box.dataset.state = "error";
}

/**
 * 一个 mermaid 围栏的占位块。返回的节点立刻可插入；命中缓存时同步出图，否则异步渲染后替换内容。
 * `pre` 是调用方已经建好的源码块（带不带高亮都行），渲染失败时就留着它。
 */
export function mermaidBlock(text: string, pre: HTMLElement): HTMLElement {
  const box = document.createElement("div");
  box.className = "md-mermaid";
  box.dataset.state = "pending";
  box.appendChild(pre);

  const theme = mermaidTheme(document.documentElement.dataset.theme);
  const cacheKey = `${theme}\0${text}`;
  const cached = svgCache.get(cacheKey);
  if (cached) {
    const node = svgNode(cached);
    if (node) {
      mountDiagram(box, node, text, pre);
      return box;
    }
  }

  const id = `md-mermaid-${++seq}`;
  const job = async () => {
    // 预览切走 / 被重新渲染后，box 已经不在文档里：跳过 render，不占串行队列也不白做布局。
    if (!box.isConnected) return;
    try {
      const mermaid = await loadMermaid();
      ensureInit(mermaid, theme);
      const { svg } = await mermaid.render(id, text);
      const node = svgNode(svg);
      if (!node) throw new Error(tr("图的输出无法解析"));
      cachePut(cacheKey, svg);
      mountDiagram(box, node, text, pre);
    } catch (err) {
      showRenderError(box, id, err);
    }
  };
  queue = queue.then(job, job);
  return box;
}
