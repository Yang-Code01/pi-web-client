/**
 * 台前调度缩略图的快照（D499）：拍、占位、跨刷新留存。
 *
 * - 拍：离开会话时聊天区**视口里看得见**的那几个节点的克隆 + 一条假输入框，按当时的滚动位置对齐。
 *   只拍看得见的：「最后几条」常常是高度为 0 的工具调用壳，拍下来就是一张黑卡。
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

export function snapshotOf(scroll: HTMLElement, scale: number): HTMLElement | null {
  const view = scroll.getBoundingClientRect();
  const seen: { node: HTMLElement; top: number }[] = [];
  for (const n of scroll.children) {
    if (!(n instanceof HTMLElement) || n.classList.contains("chat-jump") || n.classList.contains("chat-more")) continue;
    const r = n.getBoundingClientRect();
    if (r.height > 0 && r.bottom > view.top && r.top < view.bottom) seen.push({ node: n, top: r.top - view.top });
  }
  if (!seen.length) return null;
  const root = el("div", "stage-snap");
  const body = el("div", "chat-scroll stage-snap-scroll");
  for (const { node } of seen.slice(0, SNAP_N)) body.append(node.cloneNode(true));
  // 第一个可见节点可能只露出下半截：用（可能为负的）上边距把它推回当时的位置，减掉 .chat-scroll 自己 16px 的上内边距。
  const first = body.firstElementChild as HTMLElement;
  first.style.marginTop = `${Math.round(seen[0].top / scale - 16)}px`;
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
    /* 存满了 / 隐私模式：这张就不留了，刷新后画占位 */
  }
}

export function dropSnap(id: string): void {
  try {
    sessionStorage.removeItem(KEY + id);
  } catch {
    /* 同上 */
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
