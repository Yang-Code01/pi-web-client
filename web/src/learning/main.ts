/**
 * Learning 子应用的入口（#864 只到「占位页」这一层）。
 *
 * 它跑在自己的文档里（`learning.html`），跟内网通页面同一套做法：
 *
 * - **主题与界面语言**是同一份 `localStorage` 偏好（同源），启动时 `bootTheme()` / `bootLang()`
 *   各跑一次；主站改了偏好，这边的 `storage` 事件会把它再跑一次（D350 的老办法）。
 * - **字号倍率**不用自己接：`#app` 上的 `zoom` 会连 iframe 里的渲染一起缩放，再叠一层就是乘两次。
 * - **主站另外还会送一条 `learning:init`**：它管的是「iframe 刚起来、storage 事件还没到」这一段，
 *   以及以后要塞进来的东西（模型列表、当前工作区）。形状与校验在 `frame.ts`，那边有单测。
 *
 * 页面只跟桥说话（登录 cookie + `/api/learning/*`），不开第二条 WebSocket。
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
  if (ev.origin !== location.origin) return;
  const msg = parseFrame(ev.data);
  if (!msg) return;
  // 语言以主站为准（它可能刚切过、storage 事件还没到）；主题在 localStorage 里只有一份，
  // 重跑一次 `bootTheme()` 就是「读现在那份」，不另存第二个真相。
  if (isLang(msg.lang) && msg.lang !== getLang()) applyLang(msg.lang);
  bootTheme();
  paint();
});
