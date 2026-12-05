/**
 * 内网通群的 @ 候选层：在输入框里打 `@` 就贴着光标弹一列成员，边打边筛，↑↓ 选、Enter/Tab 确认、Esc 关。
 *
 * 只负责「面板 + 键位 + 插什么名字」，不碰消息协议：插入的仍是一段纯文本 `@自报昵称 `，
 * 接收端 `peer/src/thread-tail.ts` 的纯文本匹配照旧认得（见 D538）。
 *
 * 几个看着多余、其实都是踩过的：
 * - 入口判据是「@ 前一个字符不是字母数字」：`a@b.com`、`@decorator` 不该弹，`请@张` 该弹。
 * - 插入用 `execCommand("insertText")`：它是唯一既进撤销栈、又触发 input（编辑器靠它存草稿）的插法。
 * - 组字期间一个键都不抢（`isComposing` / keyCode 229），`compositionend` 之后拿最终文本重筛。
 * - Esc 之后这一次 `@` 不再弹，删掉重打才弹 —— 否则每次打字都被强制弹出，用户根本关不掉。
 * - 上翻时以输入框上沿为界，不用光标行：光标在第一行时，贴光标往上放会压住输入区顶部（样张实测 3~9px）。
 */

import { tr } from "../i18n/index.ts";
import { pinyinScore } from "./pinyin.ts";

/** 候选层里的一个人（不含自己）。`nick` 才是真正会被 @ 进去、接收端认得的那个名字。 */
export interface MentionUser {
  nodeId: string;
  /** 这台机器上显示的名字：备注名优先，其次会话名 / 在线表。 */
  name: string;
  /** 对方自报的昵称 —— 只有它会被接收端当成提醒。 */
  nick: string;
  online: boolean;
}

export interface MentionHost {
  /** 输入框（contenteditable）。 */
  editor: HTMLElement;
  /** 面板挂哪儿：传 composer 的 wrap（轮询重画时它会被复用，面板不会跟着丢）。 */
  root: HTMLElement;
  /** 群成员，已排除自己。 */
  people: () => MentionUser[];
  /** `@所有人` 的当前语言写法（`tr(MENTION_ALL)`）。 */
  allLabel: () => string;
  /** 按钮模式：插到光标处（走 main.ts 的 insertEmoji，保留草稿与撤销）。 */
  insertAtCaret: (text: string) => void;
  /** 打开前收掉别的浮层（表情面板）。 */
  beforeOpen?: () => void;
  /** 这个会话能不能 @ 人：1:1 没有可选的成员，打 `@` 不该弹层。 */
  canOpen?: () => boolean;
}

interface Token {
  node: Text;
  /** `@` 在 text node 里的下标。 */
  start: number;
  /** 光标下标（token 结束处）。 */
  end: number;
  query: string;
}

interface Row {
  key: string;
  name: string;
  nick: string;
  online: boolean;
  all: boolean;
}

/** `@` 前面是这些字符时不弹：邮箱、装饰器、变量名里到处都是 @。 */
const NOT_A_MENTION = /[A-Za-z0-9_.-]/;
/** `@所有人` 的别名：输入这些词时它才留在列表里（不含 `@` 本身与各语言译名，那两个按 label 比）。 */
// i18n-ignore-start 用户输入的关键词（不是界面文案，任何语言下都按这些字面筛）
// 与 main.ts 的 MENTION_ALL 是同一个 i18n 键（tr 的键就是中文原文）。
const MENTION_ALL = "@所有人";

const ALL_ALIASES = ["所有", "全员", "everyone", "all", "suoyou", "quanyuan"];
// i18n-ignore-end
const GAP = 6;

export class MentionPicker {
  private readonly host: MentionHost;
  /** 按钮模式的原点（工具栏那颗 @）；光标模式下为 null。 */
  private anchor: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  private list: HTMLElement | null = null;
  private rows: Row[] = [];
  private cursor = 0;
  /** 光标模式下这次 @ 的位置；按钮模式为 null（插到光标处）。 */
  private token: Token | null = null;
  /** Esc 关掉的那一个 @：同一个 @ 不再重弹，删掉重打才弹。 */
  private muted: { node: Text; start: number } | null = null;
  private detachers: (() => void)[] = [];

  constructor(host: MentionHost) {
    this.host = host;
  }

  get isOpen(): boolean {
    return this.panel !== null;
  }

  /** 挂上输入框的监听（每个 composer 一份；重画换会话时 destroy）。 */
  bind(): void {
    const on = (el: EventTarget, type: string, fn: EventListener, capture = false): void => {
      el.addEventListener(type, fn, capture);
      this.detachers.push(() => el.removeEventListener(type, fn, capture));
    };
    on(this.host.editor, "input", () => this.sync());
    // 挂在 document 的捕获阶段：点 @ 按钮打开时焦点在按钮上，键盘事件到不了输入框。
    on(document, "keydown", (ev) => this.onKey(ev as KeyboardEvent), true);
    on(this.host.editor, "compositionend", () => this.sync());
    on(this.host.editor, "focus", () => this.sync());
    on(document, "pointerdown", (ev) => this.onOutside(ev as PointerEvent), true);
    on(document, "selectionchange", () => this.onSelectionChange());
    on(window, "resize", () => this.reposition());
    // 输入框自己滚（长草稿）时光标会动：任何滚动都重量一次位置。
    on(document, "scroll", () => this.reposition(), true);
  }

  destroy(): void {
    for (const off of this.detachers) off();
    this.detachers = [];
    this.close();
  }

  /** 工具栏那颗 @：开同一个面板，贴在按钮上方；确认后插到光标处。 */
  openAtButton(anchor: HTMLElement): void {
    if (this.isOpen) return this.close();
    if (!this.allowed()) return;
    this.host.beforeOpen?.();
    this.anchor = anchor;
    this.token = null;
    this.muted = null;
    this.rows = this.collect("");
    this.cursor = 0;
    this.show();
    this.place(anchor.getBoundingClientRect());
  }

  // ------------------------------------------------------------ 触发与筛选

  /** 光标是不是还落在同一个 `@...` 里；是就刷新，不是就关。 */
  /** 这个会话能不能弹：1:1 不弹（开着就顺手关掉）。 */
  private allowed(): boolean {
    if (this.host.canOpen?.() !== false) return true;
    this.close();
    return false;
  }

  private sync(): void {
    if (!this.allowed()) return;
    const token = this.tokenAtCaret();
    if (!token) {
      this.muted = null;
      if (this.isOpen && this.token) this.close();
      return;
    }
    if (this.muted) {
      const same = this.muted.node === token.node && this.muted.start === token.start && this.muted.node.isConnected;
      if (same) {
        if (this.isOpen && this.token) this.close();
        return;
      }
      this.muted = null;
    }
    this.token = token;
    const before = !this.isOpen;
    this.rows = this.collect(token.query);
    if (!this.rows.length) return this.close();
    if (before) {
      this.host.beforeOpen?.();
      this.cursor = 0;
      this.show();
    } else {
      this.cursor = Math.min(this.cursor, this.rows.length - 1);
      this.paint();
    }
    this.place(this.anchorRect(token));
  }

  private onSelectionChange(): void {
    const sel = document.getSelection();
    // 选区跑到输入框外面（点了别的地方）就关。
    if (!this.host.editor.contains(sel?.anchorNode ?? null)) {
      if (this.isOpen) this.close();
      return;
    }
    // 面板开着就跟光标走；光标自己退回到一个 @ 词里（方向键回来改名字）时也重新弹。
    if (this.isOpen || sel?.isCollapsed) this.sync();
  }

  /** 光标前面那一段 `@...`；`@` 前面是字母数字、或者中间有空格换行，都不算。 */
  private tokenAtCaret(): Token | null {
    const at = this.caretInText();
    if (!at) return null;
    const { node, offset: off } = at;
    const text = node.data;
    let i = off - 1;
    while (i >= 0 && !/\s/.test(text[i]) && text[i] !== "@") i--;
    if (i < 0 || text[i] !== "@") return null;
    // 前面那个字符：同一个 text node 里看前一位，否则看上一个兄弟的末尾（跨节点边界）。
    const prev = i > 0 ? text[i - 1] : this.tailBefore(node);
    if (prev && NOT_A_MENTION.test(prev)) return null;
    return { node, start: i, end: off, query: text.slice(i + 1, off) };
  }

  /**
   * 光标落在哪个文本节点的第几位。
   *
   * 光标锚在元素上很常见（空编辑器点一下、`execCommand` 插完、程序化 `addRange`），
   * 这时 `anchorNode` 是 DIV 而不是 TEXT —— 直接按 text node 判会静默不弹，正是「打 @ 没反应」的形状。
   * 所以按「编辑器正文里的字符下标」换算一次，再从前往后找回那个文本节点。
   */
  private caretInText(): { node: Text; offset: number } | null {
    const sel = document.getSelection();
    if (!sel?.rangeCount || !sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    if (!this.host.editor.contains(r.startContainer)) return null;
    if (r.startContainer.nodeType === Node.TEXT_NODE) {
      const text = r.startContainer as Text;
      return { node: text, offset: Math.min(r.startOffset, text.data.length) };
    }
    const pre = document.createRange();
    pre.selectNodeContents(this.host.editor);
    pre.setEnd(r.startContainer, r.startOffset);
    const index = pre.toString().length;
    let acc = 0;
    for (const t of this.textNodes()) {
      const len = t.data.length;
      if (index <= acc + len) return { node: t, offset: index - acc };
      acc += len;
    }
    return null;
  }

  /** 编辑器正文里的所有文本节点（文档顺序）。 */
  private textNodes(): Text[] {
    const walker = document.createTreeWalker(this.host.editor, NodeFilter.SHOW_TEXT);
    const list: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) list.push(n as Text);
    return list;
  }

  /** 某个 text node 之前、紧挨着的那个字符（跳过空的兄弟节点）。 */
  private tailBefore(node: Text): string {
    let cur: Node | null = node;
    while (cur) {
      let sib = cur.previousSibling;
      while (sib && !(sib.textContent ?? "")) sib = sib.previousSibling;
      if (sib) return (sib.textContent ?? "").slice(-1);
      cur = cur.parentNode;
      if (cur === this.host.editor) return "";
    }
    return "";
  }

  /** 候选 + 排序：前缀命中 → 在线 → 群成员原顺序；`@所有人` 只在筛「所有 / all」类词时留下。 */
  private collect(query: string): Row[] {
    const q = query.trim().toLowerCase();
    // i18n 的 `@所有人` 自带一个 `@`（英/日也是），剥掉再拼：否则变成 `@@所有人`。
    const label = this.host.allLabel().replace(/^@/, "");
    const all: Row = { key: "__all__", name: label, nick: label, online: true, all: true };
    const allHit =
      !q ||
      label.toLowerCase().includes(q) ||
      ALL_ALIASES.some((alias) => (q.length > 1 && alias.startsWith(q)) || q.startsWith(alias));
    const scored: { row: Row; score: number; order: number }[] = [];
    this.host.people().forEach((p, order) => {
      const score = q ? this.score(p, q) : 1;
      if (!score) return;
      scored.push({
        row: { key: p.nodeId, name: p.name, nick: p.nick, online: p.online, all: false },
        score,
        order,
      });
    });
    scored.sort((a, b) => b.score - a.score || Number(b.row.online) - Number(a.row.online) || a.order - b.order);
    const rows = scored.map((s) => s.row);
    return allHit ? [all, ...rows] : rows;
  }

  private score(p: MentionUser, q: string): number {
    const name = p.name.toLowerCase();
    const nick = p.nick.toLowerCase();
    const prefix = (text: string): boolean => text.startsWith(q);
    if (prefix(name) || prefix(nick)) return 4;
    if (pinyinScore(p.name, q) === 2 || pinyinScore(p.nick, q) === 2) return 3;
    if (name.includes(q) || nick.includes(q)) return 2;
    if (pinyinScore(p.name, q) || pinyinScore(p.nick, q)) return 1;
    return 0;
  }

  // ------------------------------------------------------------ 键位

  private onKey(ev: KeyboardEvent): void {
    if (!this.isOpen) return;
    // 组字中一个键都不碰：拼音输入法的空格 / 回车 / 方向键属于输入法。
    if (ev.isComposing || ev.keyCode === 229) return;
    switch (ev.key) {
      case "ArrowDown":
        this.move(1);
        break;
      case "ArrowUp":
        this.move(-1);
        break;
      case "Enter":
      case "Tab":
        this.commit(this.rows[this.cursor]);
        break;
      case "Escape":
        this.mute();
        break;
      default:
        return;
    }
    ev.preventDefault();
    ev.stopPropagation();
  }

  private move(delta: number): void {
    if (!this.rows.length) return;
    this.cursor = (this.cursor + delta + this.rows.length) % this.rows.length;
    this.paint();
    this.scrollCursorIntoView();
  }

  /** Esc：关掉，并记住这个 `@` 别再弹（删掉重打才弹）。 */
  private mute(): void {
    if (this.token) this.muted = { node: this.token.node, start: this.token.start };
    this.close();
  }

  // ------------------------------------------------------------ 插入

  private commit(row: Row | undefined): void {
    if (!row) return;
    if (row.all) {
      // `@所有人` 按当前语言插（接收端认三种写法里的任意一种）。
      this.insert(row.name);
      return;
    }
    // 插入的是自报昵称：备注名只在这台机器上有效，接收端按 `@昵称` 匹配。
    this.insert(row.nick || row.name);
  }

  private insert(name: string): void {
    const token = this.token;
    this.close();
    const editor = this.host.editor;
    editor.focus({ preventScroll: true });
    const text = `@${name}`;
    if (!token) {
      this.host.insertAtCaret(`${text} `);
      return;
    }
    // 后面已经有一个空格就不再补：`@张伟 你好` 别变成两个空格。
    const after = token.node.data.slice(token.end, token.end + 1);
    const range = document.createRange();
    range.setStart(token.node, token.start);
    // 后面已经是空格时把它一起换成「名字 + 空格」：否则光标停在名字后面，`input` 又把面板弹回来。
    range.setEnd(token.node, after === " " ? token.end + 1 : token.end);
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.execCommand("insertText", false, `${text} `);
  }

  // ------------------------------------------------------------ 面板

  private show(): void {
    const panel = document.createElement("div");
    panel.className = "atpk";
    panel.setAttribute("role", "listbox");
    const list = document.createElement("div");
    list.className = "atpk-list";
    panel.append(list);
    // 按下不抢焦点：否则输入框失焦、选区没了，插进去的位置也就没了。
    panel.addEventListener("mousedown", (ev) => ev.preventDefault());
    this.panel = panel;
    this.list = list;
    this.host.root.append(panel);
    this.paint();
  }

  private paint(): void {
    const list = this.list;
    if (!list) return;
    list.textContent = "";
    this.rows.forEach((row, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "atpk-row";
      b.dataset.on = i === this.cursor ? "1" : "0";
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", i === this.cursor ? "true" : "false");
      if (row.all) {
        b.classList.add("all");
        const icon = document.createElement("span");
        icon.className = "atpk-glyph";
        icon.textContent = "@";
        b.append(icon);
      } else {
        const av = document.createElement("span");
        av.className = "atpk-av";
        av.textContent = [...row.name][0] ?? "?";
        const dot = document.createElement("i");
        dot.className = "atpk-dot";
        if (!row.online) dot.dataset.off = "1";
        av.append(dot);
        b.append(av);
      }
      const nm = document.createElement("span");
      nm.className = "atpk-nm";
      const main = document.createElement("b");
      main.textContent = row.name;
      nm.append(main);
      const sub = row.all ? "" : row.nick !== row.name ? row.nick : "";
      if (sub) {
        const s = document.createElement("span");
        s.className = "atpk-sub";
        s.textContent = sub;
        nm.append(s);
      }
      b.append(nm);
      b.addEventListener("click", () => this.commit(row));
      b.addEventListener("mousemove", () => {
        if (this.cursor === i) return;
        this.cursor = i;
        this.paint();
      });
      list.append(b);
    });
    if (!this.rows.length) {
      const empty = document.createElement("div");
      empty.className = "atpk-empty";
      empty.textContent = tr("没有匹配的成员");
      list.append(empty);
    }
    this.scrollCursorIntoView();
  }

  private scrollCursorIntoView(): void {
    const row = this.list?.children[this.cursor] as HTMLElement | undefined;
    row?.scrollIntoView({ block: "nearest" });
  }

  /** 上翻时以输入框上沿为界，别压住正在输入的那一行。 */
  private place(anchor: DOMRect): void {
    const panel = this.panel;
    if (!panel) return;
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const compose = this.host.editor.closest<HTMLElement>(".compose")?.getBoundingClientRect();
    let left = anchor.left;
    let top = anchor.bottom + GAP;
    if (top + h > vh - 8) top = Math.min(anchor.top, compose?.top ?? anchor.top) - GAP - h;
    if (top < 8) top = Math.max(8, vh - 8 - h);
    if (left + w > vw - 8) left = vw - 8 - w;
    if (left < 8) left = 8;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }

  /** `@` 那个字符的矩形：面板贴着它，而不是贴着整段光标。 */
  private anchorRect(token: Token): DOMRect {
    const box = this.host.editor.getBoundingClientRect();
    const r = document.createRange();
    r.setStart(token.node, token.start);
    r.setEnd(token.node, Math.min(token.start + 1, token.node.data.length));
    const rect = r.getBoundingClientRect();
    if (rect.width || rect.height) return rect;
    return new DOMRect(box.left + 8, box.bottom - 22, 0, 18);
  }

  private reposition(): void {
    if (!this.isOpen) return;
    if (this.token?.node.isConnected) return this.place(this.anchorRect(this.token));
    // 按钮打开的层没有光标锚：视口变了（手机键盘弹起）跟着按钮重排，上翻判据与打开时同一套。
    if (this.anchor?.isConnected) this.place(this.anchor.getBoundingClientRect());
  }

  private onOutside(ev: PointerEvent): void {
    if (!this.isOpen) return;
    const el = ev.target instanceof Element ? ev.target : null;
    if (el?.closest(".atpk, .peer-rich")) return;
    this.close();
  }

  private close(): void {
    this.panel?.remove();
    this.panel = null;
    this.list = null;
    this.token = null;
  }
}

/**
 * 群成员 → 候选层要的形态（D538）。
 *
 * 显示名用「这台机器上的叫法」（备注名优先，见 `nameOf`），插入用的自报昵称单独带一份 ——
 * 备注名只在本机有效，接收端 `mentioned()` 只按自报昵称匹配。两者不一样时把昵称当副标题显示。
 */
export function mentionPeopleOf(
  members: { nodeId: string; nickname?: string }[],
  online: Iterable<string>,
  self: string,
  nameOf: (nodeId: string, nick?: string) => string,
): MentionUser[] {
  const live = new Set(online);
  return members
    .filter((m) => m.nodeId !== self)
    .map((m) => {
      const nick = m.nickname?.trim() ?? "";
      const name = nameOf(m.nodeId, nick);
      return { nodeId: m.nodeId, name, nick: nick === "" ? name : nick, online: live.has(m.nodeId) };
    });
}

/** 手敲的 `@名字` 提醒不到人时该说的那句（都提醒得到就是 null）。 */
export function unreachableAt(text: string, people: MentionUser[], all: string[]): string | null {
  const allNames = all.map((a) => a.replace(/^@/, ""));
  const known = [...allNames, ...people.map((p) => p.nick), ...people.map((p) => p.name)]
    .filter((n) => n !== "")
    .sort((a, b) => b.length - a.length);
  for (const hit of text.matchAll(/@([^\s@]{1,20})/g)) {
    const run = hit[1];
    const low = run.toLowerCase();
    // 「名字是这段字的前缀」（`@老王看下` 里认出「老王」）或「这段字还是名字的前缀」（刚打到一半）都算认出来了。
    const who = known.find((n) => {
      const k = n.toLowerCase();
      return low.startsWith(k) || k.startsWith(low);
    });
    if (who === undefined) {
      // 邮箱 / 域名 / `@decorator` 那类拉丁串不当名字提醒（昵称对得上时上面已经命中）。
      if (/^[A-Za-z0-9_.@-]+$/.test(run)) continue;
      const shown = run.length > 12 ? run.slice(0, 12) : run;
      return tr("这条「{p1}」不会提醒到任何人", { p1: `@${shown}` });
    }
    if (allNames.includes(who)) continue;
    if (people.some((p) => p.nick.toLowerCase() === who.toLowerCase())) continue;
    const byRemark = people.find((p) => p.name === who);
    return tr("「{p1}」是备注名，对方自报昵称是「{p2}」，这条不会提醒到", {
      p1: `@${who}`,
      p2: `@${byRemark?.nick ?? who}`,
    });
  }
  return null;
}

/** 建好并挂上监听（main.ts 里只留两行转调，见 D498 的行数棘轮）。 */
export function mountPicker(
  editor: HTMLElement,
  root: HTMLElement,
  opts: {
    people: () => MentionUser[];
    label: () => string;
    insert: (text: string) => void;
    close?: () => void;
  },
  /** 这个会话能不能 @ 人（1:1 不弹）；不传就是能。 */
  canOpen?: () => boolean,
): MentionPicker {
  const picker = new MentionPicker({
    editor,
    root,
    people: opts.people,
    allLabel: opts.label,
    insertAtCaret: opts.insert,
    beforeOpen: opts.close,
    canOpen,
  });
  picker.bind();
  return picker;
}

/** 发送前的提醒封装（main.ts 的 send() 里只留一行）。 */
export function warnAt(text: string, people: MentionUser[], notify: (s: string) => void): void {
  const note = unreachableAt(text, people, [MENTION_ALL, tr(MENTION_ALL)]);
  if (note) notify(note);
}
