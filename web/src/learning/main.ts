/**
 * 学习台正在建设中：入口、开关与这扇窗已经能用，内容随后就到。
 */
import { applyLang, bootLang, getLang, isLang, tr } from "../i18n/index.ts";
import { bootTheme } from "../theme.ts";
import { parseFrame } from "./frame.ts";
import "./learning.css";

applyLang(bootLang());
bootTheme();

const root = document.getElementById("learning-root");

/** 现在这个页面只有一个占位说明：内容（列表页 / 学习页）从 #865 起陆续进来。 */
function paint(): void {
  if (!root) return;
  root.replaceChildren();
  const title = document.createElement("h1");
  title.className = "ln-title";
  title.textContent = tr("Learning");
  const note = document.createElement("p");
  note.className = "ln-soon";
  note.textContent = tr("学习台正在建设中：入口、开关与这扇窗已经能用，内容随后就到。");
  root.append(title, note);
}
paint();

window.addEventListener("message", (ev) => {
  // 同源 + 只能来自父窗口（主站）。两个都查，缺一个就等于谁都能改你的语言。
  if (ev.origin !== location.origin || ev.source !== window.parent) return;
  const msg = parseFrame(ev.data);
  if (msg?.type !== "learning:init") return;
  // 语言以主站为准（它可能刚切过、storage 事件还没到）；主题在 localStorage 里只有一份，
  // 重跑一次 `bootTheme()` 就是「读现在那份」，不另存第二个真相。
  if (isLang(msg.lang) && msg.lang !== getLang()) applyLang(msg.lang);
  bootTheme();
  paint();
});

// 焦点在 iframe 里时主文档收不到 keydown：转达「按了 Esc」，由外层关窗。
window.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape" || ev.isComposing) return;
  window.parent.postMessage({ type: "learning:esc" }, location.origin);
});
