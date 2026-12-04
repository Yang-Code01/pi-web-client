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
import { mountChain } from "./chain.ts";
import { mountTopic } from "./topic.ts";
import "./learning.css";

applyLang(bootLang());
bootTheme();

const root = document.getElementById("learning-root");
let ws = NO_WORKSPACE;
let ready = false;
/** 上一页留下的监听与在途请求（学习页要摘掉 `message` 监听与正在跑的那一句）。 */
let dispose: (() => void) | null = null;

function isLocation(value: string): value is LearningLocation {
  return value === "workspace" || value === "global";
}

function route(): void {
  if (!root) return;
  dispose?.();
  dispose = null;
  if (!ready) {
    root.replaceChildren(el("p", "ln-muted", tr("正在打开…")));
    return;
  }
  const hash = location.hash || "#/";
  const readOnlyTopic = /^#\/ro\/([^/]+)\/(.+)$/.exec(hash);
  if (readOnlyTopic && isLocation(readOnlyTopic[1])) {
    const from = readOnlyTopic[1];
    dispose = mountTopic(root, decodeURIComponent(readOnlyTopic[2]), {
      ws: () => ws,
      back: () => {
        location.hash = `#/o/${from}`;
      },
      // 只读看别人的那份：能看完整篇，但不长新的链（选了也问不了）。
      openChain: () => undefined,
      readonly: from,
    });
    return;
  }
  // 一条追问链的整页：`#/t/<slug>/c/<chainId>`（卡片上点「展开」来这儿）。
  const chain = /^#\/t\/([^/]+)\/c\/([^/]+)$/.exec(hash);
  if (chain) {
    const slug = decodeURIComponent(chain[1]);
    const chainId = decodeURIComponent(chain[2]);
    dispose = mountChain(root, {
      ws: () => ws,
      slug,
      chainId,
      // 回上一层：主干上的链回学习页，嵌在链里的回它父链那一页。
      back: (parent) => {
        location.hash = parent ? `#/t/${encodeURIComponent(slug)}/c/${encodeURIComponent(parent)}` : `#/t/${encodeURIComponent(slug)}`;
      },
      openChain: (child) => {
        location.hash = `#/t/${encodeURIComponent(slug)}/c/${encodeURIComponent(child)}`;
      },
    });
    return;
  }
  const topic = /^#\/t\/(.+)$/.exec(hash);
  if (topic) {
    const slug = decodeURIComponent(topic[1]);
    dispose = mountTopic(root, slug, {
      ws: () => ws,
      back: () => {
        location.hash = "#/";
      },
      openChain: (chainId) => {
        location.hash = `#/t/${encodeURIComponent(slug)}/c/${encodeURIComponent(chainId)}`;
      },
      readonly: null,
    });
    return;
  }
  const other = /^#\/o\/([^/]+)$/.exec(hash);
  const page = new TopicList(
    root,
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
}

window.addEventListener("hashchange", route);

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
  if (changed) route();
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
