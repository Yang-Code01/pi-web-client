/**
 * 台前调度缩略图的快照（D499）：拍、占位、跨刷新留存。
 *
 * - 拍：离开会话时聊天区最后一屏（打开时会看到的样子）的克隆 + 一条假输入框；高度为 0 的工具调用壳不算，
 *   否则拍下来是一张黑卡。
 * - 留存：页面上只有当前会话的消息，刷新之后别的会话就没有内容可画了，所以按会话存一份 HTML 到
 *   `sessionStorage`（同一个标签页里刷新还在，关了标签页就没了）。单张超过 SNAP_MAX 不存，存满了就算了。
 * - 取回时只当**我们自己画过的 DOM** 来用，但仍然去掉 script / iframe / object / embed 与所有 on* 属性，
 *   并且整块 `inert`：不可聚焦、不可选、读屏跳过。
 */
import { createEl as el } from "./chat.ts";
import type { SessionState } from "./types.ts";

/** 快照最多留几个节点：只拍那一屏，留多了只是白占内存。 */
const SNAP_N = 12;
/** 单张快照存进 sessionStorage 的上限（字符）：大的不存，刷新后退回占位。 */
const SNAP_MAX = 200_000;
const KEY = "pi.stage.snap.";

/**
 * 拍「打开时会看到的那一屏」：会话打开时聊天区落在最新一条，所以拍**最后一屏**（从末尾往前取，攒够聊天区高度为止），
 * 而不是离开时恰好停在哪。快照的聊天区高度写成真聊天区的高度、内容贴底 —— 替身落地时与真中栏逐像素对齐，
 * 交叉淡入时内容不跳（用户 2026-12-02：落地那一下内容跳一下）。一个看得见的节点都没有就返回 null。
 */
export function snapshotOf(scroll: HTMLElement): HTMLElement | null {
  const kids = [...scroll.children].filter(
    (n): n is HTMLElement => n instanceof HTMLElement && !n.matches(".chat-jump, .chat-more") && n.offsetHeight > 0,
  );
  if (!kids.length) return null;
  const view = scroll.clientHeight;
  const picked: HTMLElement[] = [];
  let h = 0;
  for (let i = kids.length - 1; i >= 0 && h < view && picked.length < SNAP_N; i--) {
    picked.unshift(kids[i]);
    h += kids[i].offsetHeight + 12; // + .chat-scroll 的 gap
  }
  const root = el("div", "stage-snap");
  const body = el("div", "chat-scroll stage-snap-scroll");
  Object.assign(body.style, { flex: "none", height: `${view}px` });
  for (const node of picked) body.append(node.cloneNode(true));
  for (const n of body.querySelectorAll("[id]")) n.removeAttribute("id");
  root.append(body, el("div", "stage-snap-composer"));
  root.inert = true;
  return root;
}

/**
 * 从没拍到过的会话：名字 + 首条消息，排成一扇「还没打开过」的窗口。只给缩略图用 ——
 * 替身飞进中栏时 CSS 把这些字藏掉（`.stage-fly .stage-ph-*`），否则大号会话名会在中栏一闪而过。
 */
export function placeholderOf(s: SessionState): HTMLElement {
  const root = el("div", "stage-snap stage-ph");
  root.append(el("div", "stage-ph-name", s.name || s.id.slice(0, 8)));
  if (s.preview) root.append(el("div", "stage-ph-text", s.preview.slice(0, 280)));
  else root.append(el("div", "stage-ph-lines"));
  root.append(el("div", "stage-snap-composer"));
  root.inert = true;
  return root;
}

export function saveSnap(id: string, snap: HTMLElement): void {
  const html = snap.outerHTML;
  try {
    if (html.length > SNAP_MAX) sessionStorage.removeItem(KEY + id);
    else sessionStorage.setItem(KEY + id, html);
  } catch {
    // 存满了 / 隐私模式：这张就不留了，刷新后画占位
    return;
  }
}

export function dropSnap(id: string): void {
  try {
    sessionStorage.removeItem(KEY + id);
  } catch {
    // 同上
    return;
  }
}

/** 取回上次存的快照；没有或解析不出来就是 null。 */
export function loadSnap(id: string): HTMLElement | null {
  let html: string | null;
  try {
    html = sessionStorage.getItem(KEY + id);
  } catch {
    return null;
  }
  if (!html) return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const root = doc.body.firstElementChild;
  if (!(root instanceof HTMLElement) || !root.classList.contains("stage-snap")) return null;
  for (const bad of root.querySelectorAll("script, iframe, object, embed")) bad.remove();
  for (const node of [root, ...root.querySelectorAll("*")]) {
    for (const attr of [...node.attributes])
      if (attr.name.toLowerCase().startsWith("on")) node.removeAttribute(attr.name);
  }
  const snap = document.adoptNode(root);
  snap.inert = true;
  return snap;
}
