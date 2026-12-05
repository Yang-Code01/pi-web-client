/**
 * Learning 子应用的入口（#864 / #865）。
 *
 * 地址即状态：`#/` 列表、`#/o/<root>` 只读看另一套根、`#/t/<slug>` 占位学习页、`#/ro/<root>/<slug>`
 * 只读看另一套根里的某一份。用 hash 而不是自建状态机，是因为弹窗关上再打开（甚至刷新 iframe）之后
 * 还得回到同一页 —— 而且 #866 换成真学习页时路由不用动。
 *
 * 工作区由主站经 `learning:init` 送进来（列表按工作区分开存）。它没到之前先不画：几十毫秒的事，
 * 画错工作区反而更晃眼；1 秒还没到就当成「没有会话」兜底，省得直接打开 `/learning` 时一片空白。
 */
import { applyLang, bootLang, getLang, isLang, tr } from "../i18n/index.ts";
import { bootTheme } from "../theme.ts";
import type { LearningLocation } from "./api.ts";
import { el } from "./dom.ts";
import { NO_WORKSPACE, parseFrame } from "./frame.ts";
import { TopicList } from "./list.ts";
import { closeSaved } from "./saved.ts";
import { bindScrollSaver, lastHash, restoreScroll } from "./remember.ts";
import { mountChain as mountChainPage } from "./chain.ts";
import { mountRetell as mountRetellPage, RETELL_PREFIX } from "./retell.ts";
import { mountTopic as mountTopicPage } from "./topic.ts";
import "./learning.css";

applyLang(bootLang());
bootTheme();

const root = document.getElementById("learning-root");
let ws = NO_WORKSPACE;
let ready = false;
/** 「看原回答」要闪的那一条：设好之后跳回学习页，由那边消费一次就清掉。 */
let flashQa = "";
/** 上一页留下的监听与在途请求（学习页要摘掉 `message` 监听与正在跑的那一句）。 */
let dispose: (() => void) | null = null;
/** 已经画在屏上的那一页（同一页的 hashchange 不重画，见 `route()`）。 */
let mountedHash = "";

function isLocation(value: string): value is LearningLocation {
  return value === "workspace" || value === "global";
}

function route(force = false): void {
  if (!root) return;
  const hash = location.hash || "#/";
  // 同一页不用重画：启动时把地址栏补回上次那一页，会额外收到一个 hashchange（先挂载一次，
  // 事件再来一次），重画一遍等于把已经在跑的请求掐掉再发一遍。换工作区 / 数据变了的重画走 force。
  if (!force && ready && hash === mountedHash) return;
  // 资料阅读面板挂在 body 上（全屏遮罩），不跟着上一页的 dispose 走 —— 换页时先收掉它。
  closeSaved();
  dispose?.();
  dispose = null;
  if (!ready) {
    root.replaceChildren(el("p", "ln-muted", tr("正在打开…")));
    return;
  }
  mountedHash = hash;
  const wide = mountReadOnly(hash) || mountRetell(hash) || mountChain(hash) || mountTopic(hash);
  // 学习页 / 链页 / 复述页里有图有表，弹窗拖多大就用多大；列表页是一列表单，仍旧窄栏。
  // 这是同一份 `#learning-root`，所以每次换页都得把它重新定下来（上一页的类不能留）。
  root.classList.toggle("ln-wide", wide);
  if (!wide) mountList(hash);
  // 换页之后重新认领「这一页滚到哪儿」（上一页的监听要摘掉，否则会把它记到新地址名下）。
  bindScrollSaver(hash);
  restoreScroll(hash);
}

/** 只读看另一套根里的某一份（`#/ro/<root>/<slug>`）：能看完整篇，但不长新链、没有复述入口。 */
function mountReadOnly(hash: string): boolean {
  const matched = /^#\/ro\/([^/]+)\/(.+)$/.exec(hash);
  if (!matched || !isLocation(matched[1]) || !root) return false;
  const from = matched[1];
  dispose = mountTopicPage(root, decodeURIComponent(matched[2]), {
    ws: () => ws,
    back: () => {
      location.hash = `#/o/${from}`;
    },
    openChain: () => undefined,
    onRetell: () => undefined,
    readonly: from,
  });
  return true;
}

/** 复述页：`#/t/<slug>/r/<qaId>`（回答右上角那颗「复述」来这儿，#871）。 */
function mountRetell(hash: string): boolean {
  const matched = /^#\/t\/([^/]+)\/r\/([^/]+)$/.exec(hash);
  if (!matched || !root) return false;
  const slug = decodeURIComponent(matched[1]);
  dispose = mountRetellPage(root, {
    ws: () => ws,
    slug,
    qaId: decodeURIComponent(matched[2]),
    back: () => {
      location.hash = `#/t/${encodeURIComponent(slug)}`;
    },
    // 「看原回答」：回那条回答所在的页，闪一下那一条（`flashQa` 由那边的 `paint` 消费一次）。
    openTopic: (at, thread) => {
      flashQa = at;
      const inChain = thread && thread !== "main" && thread !== "opening";
      location.hash = inChain
        ? `#/t/${encodeURIComponent(slug)}/c/${encodeURIComponent(thread)}`
        : `#/t/${encodeURIComponent(slug)}`;
    },
    openChain: (chainId) => {
      location.hash = `#/t/${encodeURIComponent(slug)}/c/${encodeURIComponent(chainId)}`;
    },
  });
  return true;
}

/** 一条追问链的整页：`#/t/<slug>/c/<chainId>`（卡片上点「展开」来这儿）。 */
function mountChain(hash: string): boolean {
  const matched = /^#\/t\/([^/]+)\/c\/([^/]+)$/.exec(hash);
  if (!matched || !root) return false;
  const slug = decodeURIComponent(matched[1]);
  // 从复述页「看原回答」跳过来时带的一次性闪烁。
  const flash = flashQa;
  flashQa = "";
  dispose = mountChainPage(root, {
    ws: () => ws,
    slug,
    chainId: decodeURIComponent(matched[2]),
    // 回上一层：主干上的链回学习页，嵌在链里的回它父链那一页，锚在复述稿上的回复述页。
    back: (parent) => {
      location.hash = parentRoute(slug, parent);
    },
    openChain: (child) => {
      location.hash = `#/t/${encodeURIComponent(slug)}/c/${encodeURIComponent(child)}`;
    },
    onRetell: (qaId) => {
      location.hash = `#/t/${encodeURIComponent(slug)}/r/${encodeURIComponent(qaId)}`;
    },
    ...(flash ? { flash } : {}),
  });
  return true;
}

/** 学习页：`#/t/<slug>`。 */
function mountTopic(hash: string): boolean {
  const matched = /^#\/t\/(.+)$/.exec(hash);
  if (!matched || !root) return false;
  const slug = decodeURIComponent(matched[1]);
  // 「看原回答」那一闪是一次性的：取走就清掉，重画时不会再闪。
  const flash = flashQa;
  flashQa = "";
  dispose = mountTopicPage(root, slug, {
    ws: () => ws,
    back: () => {
      location.hash = "#/";
    },
    openChain: (chainId) => {
      location.hash = `#/t/${encodeURIComponent(slug)}/c/${encodeURIComponent(chainId)}`;
    },
    onRetell: (qaId) => {
      location.hash = `#/t/${encodeURIComponent(slug)}/r/${encodeURIComponent(qaId)}`;
    },
    ...(flash ? { flash } : {}),
    readonly: null,
  });
  return true;
}

/** 列表页（`#/` 或 `#/o/<root>`）。 */
function mountList(hash: string): void {
  const other = /^#\/o\/([^/]+)$/.exec(hash);
  const page = new TopicList(
    root!,
    {
      ws: () => ws,
      open: (slug, readOnly) => {
        const target = encodeURIComponent(slug);
        location.hash = readOnly ? `#/ro/${readOnly}/${target}` : `#/t/${target}`;
      },
      go: (next) => {
        location.hash = next;
      },
    },
    other && isLocation(other[1]) ? other[1] : null,
  );
  page.mount();
  dispose = () => page.dispose();
}

// 上次看的那一页：启动时先补回地址栏（`route()` 只认 hash，不另做一套「恢复」分支）。
const back = lastHash();
if (back && (!location.hash || location.hash === "#/")) location.hash = back;

window.addEventListener("hashchange", () => {
  route();
});

window.addEventListener("message", (ev) => {
  // 同源 + 只能来自父窗口（主站）。两个都查，缺一个就等于谁都能改你的语言。
  if (ev.origin !== location.origin || ev.source !== window.parent) return;
  const msg = parseFrame(ev.data);
  if (msg?.type !== "learning:init") return;
  // 语言以主站为准（它可能刚切过、storage 事件还没到）；主题在 localStorage 里只有一份，
  // 重跑一次 `bootTheme()` 就是「读现在那份」，不另存第二个真相。
  if (isLang(msg.lang) && msg.lang !== getLang()) applyLang(msg.lang);
  bootTheme();
  const changed = !ready || msg.ws !== ws;
  ws = msg.ws;
  ready = true;
  if (changed) route(true);
});

// 直接打开 `/learning`（没有父窗口送 init）时别一直空着：1 秒后按「没有会话」起步。
setTimeout(() => {
  if (ready) return;
  ready = true;
  route();
}, 1000);

route();

// 焦点在 iframe 里时主文档收不到 keydown：转达「按了 Esc」，由外层关窗。
window.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape" || ev.isComposing) return;
  window.parent.postMessage({ type: "learning:esc" }, location.origin);
});

/** 一条链的上一层落在哪个地址：主干 → 学习页，链 → 父链整页，复述稿 → 复述页（#871）。 */
function parentRoute(slug: string, parent: string | null): string {
  const at = encodeURIComponent(slug);
  if (!parent) return `#/t/${at}`;
  if (parent.startsWith(RETELL_PREFIX)) return `#/t/${at}/r/${encodeURIComponent(parent.slice(RETELL_PREFIX.length))}`;
  return `#/t/${at}/c/${encodeURIComponent(parent)}`;
}
