/**
 * 输入框的补全菜单：`/` 命令（内建 + pi 的 get_commands）与 `@` 文件，含键盘挑选与技能行的「查看」。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `ComposerCompleteHost` 里。
 */
import { tr } from "./i18n/index.ts";
import { atSpan, type CommandItem, filterCommands, PANEL_COMMANDS, slashSpan } from "./commands.ts";
import { markSurface } from "./modal.ts";
import { createEl as el } from "./chat.ts";
import { type SessionState } from "./types.ts";
import { type ServerFrameType } from "./frames.ts";

/** `/` menu entries the page runs itself (see runBuiltinCommand), with what they do. */
const BUILTIN_COMMANDS: [string, string][] = [
  ["new", tr("开新会话")],
  ["resume", tr("到会话列表里选一个")],
  ["model", tr("选模型 / 思考档位")],
  ["thinking", tr("思考档位（/thinking high）")],
  ["name", tr("会话名（/name 新名字）")],
  ["session", tr("会话信息：用量、费用、文件")],
  ["compact", tr("压缩上下文（/compact 要保留什么）")],
  ["tree", tr("会话树：看分支、从任意消息分叉")],
  ["fork", tr("从某条消息之前分叉")],
  ["clone", tr("复制当前分支为新会话")],
  ["import", tr("导入会话文件（/import 路径）")],
  ["export", tr("导出 HTML（/export jsonl 下载原文件）")],
  ["copy", tr("复制最后一条回复")],
  ["debug", tr("这个会话的 pi 日志")],
  ["hotkeys", tr("快捷键")],
  ["settings", tr("pi 设置（全局 / 项目）")],
  ["sysmanage", tr("本机管理（信息 / DNS / 端口）")],
  ["scoped-models", tr("循环切换的模型范围")],
  ["reload", tr("重启这个会话的 pi，读到最新设置 / 扩展 / 技能")],
  ["trust", tr("项目信任：要不要加载这个目录的 .pi 配置")],
  ["changelog", tr("pi 更新日志")],
  ["whatsnew", tr("本项目的更新日志（不是 pi 的）")],
  ["share", tr("上传会话、生成查看链接（Radius 或私有 gist）")],
  ["sent-chat-to-someone", tr("把当前会话发给内网通好友")],
  ["bug", tr("给 pi 开发者提交 bug 报告（/bug 描述）")],
  ["login", tr("登录模型 provider（API key / OAuth）")],
  ["logout", tr("登出某个 provider")],
  ...PANEL_COMMANDS.map((c): [string, string] => [c.id, tr(c.desc)]),
];

export interface ComposerCompleteHost {
  send(msg: unknown): void;
  composerText: string;
  readonly currentId: string | null;
  readonly els: Record<string, HTMLElement>;
  fitComposer: (preGrowHeight?: number) => void;
  noteDraft: () => void;
  openPreview: (path: string, sessionId?: string | null, replace?: boolean) => Promise<boolean>;
  readonly session: SessionState | null;
  readonly textarea: HTMLTextAreaElement | null;
}

export class ComposerComplete {
  private readonly host: ComposerCompleteHost;

  constructor(host: ComposerCompleteHost) {
    this.host = host;
  }

  /** #25 inline completion: `/command` at the start, `@path` anywhere. */
  private complete: {
    mode: "cmd" | "file";
    start: number;
    end: number;
    query: string;
    items: CommandItem[];
    sel: number;
    node: HTMLElement;
  } | null = null;

  /**
   * #799：`/` 菜单里点了技能行的「查看」，预览会拿走焦点 —— 菜单得留着，好接着挑下一个。
   * 置起它，`input.onblur` 的「焦点走了就关」就跳过；重新输入或关菜单时清掉。放在 App 上而不是
   * `this.complete` 里：`showComplete()` 每敲一个字都会把那一份整个重造。
   */
  completePinned = false;

  /** pi's commands for the current session (get_commands), for the `/` menu. */
  private piCommands: {
    sessionId: string;
    at: number;
    list: { name: string; description: string; source: string; viewable?: boolean }[];
  } | null = null;

  private fileQuerySeq = 0;

  // ---------------------------------------------------------------- inline completion (#25)
  /** Look at the text left of the caret and open / refresh / close the suggestion list. */
  update(): void {
    const field = this.host.textarea;
    if (!field || !this.host.currentId) return this.close();
    const text = field.value;
    const caret = field.selectionStart ?? text.length;
    if (caret !== (field.selectionEnd ?? caret)) return this.close();
    const cmd = slashSpan(text, caret);
    if (cmd) {
      const query = cmd.query;
      if (
        !this.piCommands ||
        this.piCommands.sessionId !== this.host.currentId ||
        Date.now() - this.piCommands.at > 60_000
      ) {
        this.piCommands = {
          sessionId: this.host.currentId,
          at: Date.now(),
          list: this.piCommands?.sessionId === this.host.currentId ? this.piCommands.list : [],
        };
        this.host.send({ type: "commands", sessionId: this.host.currentId, cwd: this.host.session?.cwd });
      }
      this.show("cmd", cmd.start, cmd.end, query, this.commandItems(query));
      return;
    }
    const at = atSpan(text, caret);
    if (at) {
      const { start, end, query } = at;
      const seq = ++this.fileQuerySeq;
      const sessionId = this.host.currentId;
      // Keep the old rows while the next answer is on its way: no flicker per keystroke.
      if (!this.complete || this.complete.mode !== "file") this.show("file", start, end, query, []);
      else Object.assign(this.complete, { start, end, query });
      fetch(`/api/files?id=${encodeURIComponent(sessionId)}&q=${encodeURIComponent(query)}`, {
        credentials: "same-origin",
      })
        .then((r) => r.json())
        .then((out: { files?: string[] }) => {
          if (seq !== this.fileQuerySeq || this.complete?.mode !== "file" || this.host.currentId !== sessionId) return;
          const items = (out.files ?? []).map((f) => ({ insert: `@${f} `, label: f, tag: tr("文件") }));
          this.show("file", start, end, query, items);
        })
        .catch(() => {
          /* no list is fine: the user keeps typing */
        });
      return;
    }
    this.close();
  }

  /** Built-in commands the page runs itself, then pi's own (extension / template / skill). */
  private commandItems(query: string): CommandItem[] {
    const all: CommandItem[] = BUILTIN_COMMANDS.map(([name, desc]) => ({
      insert: `/${name} `,
      label: `/${name}`,
      desc,
      tag: tr("内建"),
    }));
    const tagOf: Record<string, string> = { extension: tr("扩展"), prompt: tr("模板"), skill: tr("技能") };
    for (const c of this.piCommands?.list ?? []) {
      if (all.some((x) => x.label === `/${c.name}`)) continue;
      const isSkill = c.source === "skill";
      all.push({
        insert: `/${c.name} `,
        label: `/${c.name}`,
        desc: c.description,
        tag: tagOf[c.source] ?? c.source,
        // #799：技能行多带一份「能不能看」，桥上按同一套盘上扫描算好推过来（缺省当能看）。
        ...(isSkill ? { skill: c.name.replace(/^skill:/, ""), viewable: c.viewable !== false } : {}),
      });
    }
    return filterCommands(all, query);
  }

  private show(mode: "cmd" | "file", start: number, end: number, query: string, items: CommandItem[]): void {
    let node = this.complete?.node;
    if (!node || !node.isConnected) {
      node = markSurface(el("div", "complete-pop"), "menu");
      const row = this.host.els.composerHost.querySelector(".row");
      if (row) this.host.els.composerHost.insertBefore(node, row);
      else this.host.els.composerHost.append(node);
    }
    const sel =
      this.complete && this.complete.mode === mode ? Math.min(this.complete.sel, Math.max(0, items.length - 1)) : 0;
    this.complete = { mode, start, end, query, items, sel, node };
    this.paint();
  }

  private paint(): void {
    const c = this.complete;
    if (!c) return;
    c.node.replaceChildren();
    if (!c.items.length) {
      // D357：pi 还在启动时「没有匹配的命令」是句假话 —— 扩展命令 / 提示词模板都在它手里，清单还没到。
      const empty =
        c.mode === "file"
          ? c.query
            ? tr("找不到「{p1}」", { p1: c.query })
            : tr("输入文件名的一部分…")
          : this.host.session?.starting
            ? tr("pi 正在启动（加载扩展，通常几秒）…命令表随后到")
            : tr("没有匹配的命令");
      c.node.append(el("div", "complete-empty", empty));
      return;
    }
    c.items.forEach((item, i) => {
      const cls = `complete-row${i === c.sel ? " on" : ""}`;
      // #462 的规矩沿用到 #799：技能行里放了一个真按钮，按钮不能嵌按钮 —— 这一行只能用 div。
      const row = item.skill ? el("div", cls) : (el("button", cls) as HTMLButtonElement);
      if (row instanceof HTMLButtonElement) row.type = "button";
      else row.tabIndex = -1;
      row.append(el("span", "complete-label", item.label));
      if (item.tag) row.append(el("span", "complete-tag", item.tag));
      if (item.desc) row.append(el("span", "complete-desc", item.desc));
      row.onmousedown = (ev) => ev.preventDefault(); // keep the caret in the textarea
      row.onclick = () => this.pick(i);
      if (item.skill) row.append(this.viewButton(item, i));
      c.node.append(row);
    });
    c.node.querySelector(".complete-row.on")?.scrollIntoView({ block: "nearest" });
  }

  /** Arrow keys / Enter / Tab / Esc while the list is open. Returns true when it took the key. */
  key(ev: KeyboardEvent): boolean {
    const c = this.complete;
    if (!c || ev.isComposing) return false;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      this.close();
      return true;
    }
    if (!c.items.length) return false;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      c.sel = (c.sel + (ev.key === "ArrowDown" ? 1 : -1) + c.items.length) % c.items.length;
      this.paint();
      return true;
    }
    if ((ev.key === "Enter" && !ev.shiftKey && !ev.altKey) || ev.key === "Tab") {
      // Already typed out in full: Enter sends instead of completing to the same text.
      const typed = this.host.textarea?.value.slice(c.start, c.end).trim() ?? "";
      if (ev.key === "Enter" && typed === c.items[c.sel]?.insert.trim()) {
        this.close();
        return false;
      }
      ev.preventDefault();
      this.pick(c.sel);
      return true;
    }
    return false;
  }

  private pick(index: number): void {
    const c = this.complete;
    const field = this.host.textarea;
    if (!c || !field) return;
    const item = c.items[index];
    if (!item) return;
    const text = field.value;
    const next = `${text.slice(0, c.start)}${item.insert}${text.slice(c.end).replace(/^ /, "")}`;
    const caret = c.start + item.insert.length;
    this.close();
    field.value = next;
    this.host.composerText = next;
    this.host.noteDraft();
    field.focus();
    field.setSelectionRange(caret, caret);
    this.host.fitComposer();
  }

  /**
   * #799：`/` 菜单技能行的「查看」。和技能面板的 `.sk-view` 走同一个出口（`skill:` 预览），
   * 区别只有一处：点完菜单留着、并且钉住（`completePinned`），不影响「行本身 = 使用」。
   */
  private viewButton(item: CommandItem, index: number): HTMLButtonElement {
    const btn = el("button", "complete-view") as HTMLButtonElement;
    btn.type = "button";
    btn.tabIndex = -1; // 键盘入口先不做：↑↓/Enter 仍是「使用」
    btn.textContent = tr("查看");
    btn.disabled = item.viewable === false;
    btn.title = btn.disabled ? tr("扩展提供的技能，本机没有它的 SKILL.md") : tr("查看 SKILL.md");
    btn.onmousedown = (ev) => ev.preventDefault(); // 别把 caret / 选区抢走（也盖住行的 mousedown）
    btn.onclick = (ev) => {
      ev.stopPropagation(); // 否则冒泡到行上，变成「使用」
      if (!item.skill || item.viewable === false) return;
      this.completePinned = true;
      if (this.complete) this.complete.sel = index;
      this.paint();
      void this.host.openPreview(`skill:${item.skill}`);
    };
    return btn;
  }

  close(): void {
    this.completePinned = false;
    this.complete?.node.remove();
    this.complete = null;
  }

  /** `commands`：当前会话 pi 的命令清单（`/` 菜单用）。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      case "commands":
        if (msg.sessionId !== this.host.currentId) break;
        this.piCommands = {
          sessionId: String(msg.sessionId),
          at: Date.now(),
          list: Array.isArray(msg.commands) ? msg.commands : [],
        };
        if (this.complete?.mode === "cmd") this.update();
        break;
      default:
        return false;
    }
    return true;
  }
}
