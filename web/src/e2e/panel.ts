/**
 * 回归用例库（D553 / D554 / D557）：顶栏按钮打开的三栏控制台 —— 左栏组 / 中栏用例 / 右栏正文。
 *
 * 为什么是独立模块而不是「插件与 MCP」的第四栏（D553）：用例不是技能、不是插件包，界面上也不该
 * 寄生在别人家里。它自己的按钮、自己的面板、自己的帧（`e2e.*`，由 `App.msgRouter` 认领）。
 *
 * 三条交互由决定直接指定：
 * - 组没有独立组表：左栏就是 `case.json` 里出现过的那几个组名字符串，按最近活动排（D554）。
 * - 自动执行 = 新开会话 + 自动发第一句；同名用例已在跑时先拦，给「切过去 / 再开一个」（D557）。
 * - 手工用例（命令为空）没有「自动执行」，只有「交给 agent 做」：只预填、不发送（D553）。
 */
import { createEl as el } from "../chat.ts";
import { askConfirm } from "../confirm.ts";
import { attachWindowGeom } from "../dialoggeom.ts";
import { icon } from "../icons.ts";
import { markSurface } from "../modal.ts";
import { renderMarkdown } from "../md.ts";
import type { SheetHost } from "../sheet-host.ts";
import { tr } from "../i18n/index.ts";
import { caseColumn, paintCaseSlot, type CaseColumnOpts } from "./cases-column.ts";
import { paintEditor, type Draft } from "./editor.ts";
import { onPublished, publishGroupButton, publishOneButton } from "./publish.ts";
import "./e2e.css";

export interface E2eMeta {
  group: string;
  name: string;
  command: string;
  cwd: string;
  expect: string;
  jira: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

export interface E2eRun {
  at: number;
  result: "pass" | "fail" | "blocked";
  sessionId: string;
  note: string;
}

export interface E2eCaseData extends E2eMeta {
  body: string;
  runs: E2eRun[];
  /** 这条用例在盘上的目录（手工用例的「交给 agent 做」要带绝对路径）。 */
  dir?: string;
}

export interface E2eGroup {
  name: string;
  n: number;
  lastAt: number;
}

export interface E2eHost {
  sheet: SheetHost;
  send: (msg: unknown) => void;
  /** 自动执行之后跳到那个会话（D557 的 watching 指过去）。 */
  openSession: (id: string) => void;
  /** 用例没写 cwd 时的兜底：当前会话的工作目录。 */
  sessionCwd: () => string | null;
  /** 「交给 agent 做」：只填输入框，不按发送键（跟记录 / Jira 面板同一个出口）。 */
  prefill: (text: string, name?: string) => void;
  flash: (text: string, bad?: boolean) => void;
}

/** 桥发来的 `e2e.*` 帧（字段都是 JSON，缺的按默认处理）。 */
interface E2eFrame {
  type?: string;
  group?: string;
  name?: string;
  groups?: E2eGroup[];
  cases?: E2eMeta[];
  mcp?: { registered: boolean; name?: string; conflict?: boolean };
  error?: string;
  case?: E2eCaseData;
  body?: string;
  runs?: E2eRun[];
  command?: string;
  cwd?: string;
  expect?: string;
  jira?: string;
  tags?: string[];
  createdAt?: number;
  updatedAt?: number;
  dir?: string;
  ok?: boolean;
  n?: number;
  to?: string;
  sessionId?: string;
  message?: string;
}

/** 标签在用的时候才过 `tr()`：模块加载时 `bootLang()` 还没跑，做成常量会永远停在中文（D110）。 */
const RESULT_KEY: Record<E2eRun["result"], string> = { pass: "通过", fail: "失败", blocked: "受阻" };
const resultLabel = (r: E2eRun["result"]): string => tr(RESULT_KEY[r]);

export class E2eLibrary {
  private readonly host: E2eHost;
  /** 顶栏那颗按钮：模块自己建、自己重画，App 只为它留一行 `mount()`。 */
  private button: HTMLButtonElement | null = null;
  private root: HTMLElement | null = null;
  private groups: E2eGroup[] = [];
  private cases: E2eMeta[] = [];
  private loaded = false;
  private error: string | null = null;
  private mcp: { registered: boolean; name?: string; conflict?: boolean } = { registered: false };
  private group: string | null = null;
  private name: string | null = null;
  private filter = "";
  private current: E2eCaseData | null = null;
  private draft: Draft | null = null;
  /** 编辑态那棵树与它对应的草稿：同一份草稿重复 paint 时不再重建（保住焦点）。 */
  private draftEl: HTMLElement | null = null;
  private draftRef: Draft | null = null;
  /** 打开草稿那一刻的快照，用来判「改过没有」。 */
  private draftBase = "";
  /** 已经在跑的同名会话（`e2e.run.blocked` 带回来，右栏画「切过去 / 再开一个」）。 */
  private blocked: { sessionId: string; name: string } | null = null;
  private armDelete: { group: string; name: string } | null = null;
  private groupRename: { input: HTMLInputElement; from: string } | null = null;
  private els: Record<string, HTMLElement> = {};

  constructor(host: E2eHost) {
    this.host = host;
  }

  /** 把顶栏那颗按钮挂上去（App 的 `build()` 只调这一行）。 */
  mount(into: HTMLElement): void {
    const btn = document.createElement("button");
    btn.className = "icon-btn wide";
    btn.dataset.act = "e2e";
    btn.onclick = () => this.open();
    this.button = btn;
    this.paintButton();
    into.append(btn);
  }

  /** 切语言 / 改「显示名称」偏好时顶栏重画都经过这里（`App.paintChrome()`）。 */
  paintButton(): void {
    const btn = this.button;
    if (!btn) return;
    const box = el("span", "ic");
    box.append(icon("checklist", { size: 15 }));
    btn.replaceChildren(box, el("span", "lb", tr("用例库")));
    btn.title = tr("回归用例库：按组放 e2e 用例，点「自动执行」开新会话替你发第一句");
    btn.setAttribute("aria-label", btn.title);
  }

  /** 顶栏按钮 / 深链都走这里。再点一次不关（跟记录面板一致），只把库刷一遍。 */
  open(): void {
    if (this.root?.isConnected) {
      this.refresh();
      return;
    }
    this.build();
    this.refresh();
  }

  // ---------------------------------------------------------------- 帧

  /** `App.msgRouter` 认领 `e2e.*`（D553：不往 `onMessage` 的 switch 里加 case）。 */
  handleMsg(raw: unknown): boolean {
    const msg = (raw ?? {}) as E2eFrame;
    const type = msg.type ?? "";
    // 只认自己的属性：直接 `this.frames[type]` 会走原型链，`constructor` / `toString` 这种帧会被当成
    // 「已处理」而不再往下传。
    if (!Object.hasOwn(this.frames, type)) return false;
    this.frames[type].call(this, msg);
    return true;
  }

  /** 一帧一个函数：臂多、每个臂都有事做，塞进一条 switch 会撞上复杂度上限（D498）。 */
  private readonly frames: Record<string, (msg: E2eFrame) => void> = {
    "e2e.library": (msg) => this.onLibrary(msg),
    "e2e.case": (msg) => this.onCase(msg),
    "e2e.saved": (msg) => this.onSaved(msg),
    "e2e.deleted": (msg) => this.onDeleted(msg),
    "e2e.renamed": (msg) => this.onRenamed(msg),
    "e2e.recorded": (msg) => this.onRecorded(msg),
    "e2e.ran": (msg) => this.onRan(msg),
    "e2e.run.blocked": (msg) => this.onBlocked(msg),
    "e2e.error": (msg) => this.onError(msg),
    "e2e.published": (msg) => onPublished(this.host, msg),
  };

  private onLibrary(msg: E2eFrame): void {
    this.groups = msg.groups ?? [];
    this.cases = msg.cases ?? [];
    this.mcp = msg.mcp ?? { registered: false };
    this.loaded = true;
    this.repick();
    this.paint();
    if (this.group && this.name && !this.draft) this.read(this.group, this.name);
  }

  /** 选中的组 / 用例没了（被删、被改名），退回到第一个。 */
  private repick(): void {
    const group = this.group && this.groups.some((g) => g.name === this.group) ? this.group : this.groups[0]?.name;
    this.group = group ?? null;
    const keep = Boolean(this.name && this.cases.some((c) => c.group === this.group && c.name === this.name));
    // 选中那条被删 / 被改名 / 被别的标签页搬走后，右栏不能继续画它：先清空，让下面重新读。
    if (!keep) this.current = null;
    this.name = keep ? this.name : (this.groupCases()[0]?.name ?? null);
  }

  private onCase(msg: E2eFrame): void {
    if (msg.error) {
      this.current = null;
      this.error = msg.error;
    } else {
      // 帧是平铺的：一条用例的所有字段都在这一层（桥那边 `{...one, dir}`）。逐字段收口，
      // 不做 `as` —— 少写一个字段时 TS 会当场说，而不是运行到右栏才显示空白。
      this.current = {
        group: msg.group ?? "",
        name: msg.name ?? "",
        command: msg.command ?? "",
        cwd: msg.cwd ?? "",
        expect: msg.expect ?? "",
        jira: msg.jira ?? "",
        tags: msg.tags ?? [],
        createdAt: msg.createdAt ?? 0,
        updatedAt: msg.updatedAt ?? 0,
        body: msg.body ?? "",
        runs: msg.runs ?? [],
        dir: msg.dir,
      };
      this.group = this.current.group;
      this.name = this.current.name;
      this.error = null;
    }
    this.paint();
  }

  private onSaved(msg: E2eFrame): void {
    this.draft = null;
    this.error = null;
    this.host.flash(tr("已保存"));
    if (msg.case) {
      this.group = msg.case.group;
      this.name = msg.case.name;
      this.current = msg.case;
    }
    this.loaded = false;
    this.refresh();
  }

  private onDeleted(msg: E2eFrame): void {
    this.draft = null;
    this.current = null;
    if (msg.ok) {
      this.name = null;
      this.host.flash(tr("已删除"));
    } else this.error = tr("删除失败");
    this.loaded = false;
    this.refresh();
  }

  private onRenamed(msg: E2eFrame): void {
    this.host.flash(tr("改组名：{p1} 条", { p1: msg.n ?? 0 }));
    this.group = msg.to ?? "";
    this.groupRename = null;
    this.loaded = false;
    this.refresh();
  }

  private onRecorded(msg: E2eFrame): void {
    // 回包带 group / name：点完马上切到另一条时，晚到的账本不能塞给现在这条。
    const mine = msg.group === this.current?.group && msg.name === this.current?.name;
    if (mine && this.current && msg.runs) {
      this.current = { ...this.current, runs: msg.runs };
      this.error = null;
      this.paint();
    }
    this.loaded = false;
    this.refresh();
  }

  private onRan(msg: E2eFrame): void {
    const sid = msg.sessionId ?? "";
    // 建会话要好几秒，这期间用户可能已经关了用例库、开了别的面板：只收自己那一扇。
    if (this.root && this.host.sheet.isCurrent(this.root)) this.host.sheet.close();
    if (sid) this.host.openSession(sid);
  }

  private onBlocked(msg: E2eFrame): void {
    this.blocked = { sessionId: msg.sessionId ?? "", name: msg.name ?? "" };
    this.paint();
  }

  private onError(msg: E2eFrame): void {
    this.error = msg.message ?? tr("操作失败");
    this.paint();
  }

  // ---------------------------------------------------------------- 请求

  private refresh(): void {
    this.loaded = false;
    this.paint();
    this.host.send({ type: "e2e.list" });
  }

  private read(group: string, name: string): void {
    this.current = null;
    this.host.send({ type: "e2e.read", group, name });
  }

  private groupCases(): E2eMeta[] {
    const q = this.filter.trim().toLowerCase();
    return this.cases
      .filter((c) => c.group === this.group)
      .filter((c) => !q || [c.name, c.command, c.expect, c.jira].join(" ").toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
  }

  // ---------------------------------------------------------------- 骨架

  private build(): void {
    const back = markSurface(el("div", "sheet-back e2e-back"), "window");
    const sheet = el("div", "sheet e2e-sheet");
    const head = el("div", "sheet-head e2e-head");
    const title = el("div", "e2e-head-title");
    const glyph = el("span", "e2e-head-glyph");
    glyph.append(icon("checklist", { size: 15 }));
    title.append(glyph, el("span", "", tr("回归用例库")));
    const mcp = el("span", "e2e-mcp", "");
    this.els.mcp = mcp;
    const close = el("button", "icon-btn");
    close.type = "button";
    close.title = tr("关闭");
    close.setAttribute("aria-label", tr("关闭"));
    close.append(icon("close", { size: 15 }));
    close.onclick = () => this.host.sheet.close();
    head.append(title, mcp, el("span", "spacer"), close);

    const body = el("div", "e2e-console");
    const groups = el("aside", "e2e-col e2e-groups");
    const cases = el("section", "e2e-col e2e-cases");
    const pane = el("section", "e2e-col e2e-pane");
    this.els.groups = groups;
    this.els.cases = cases;
    this.els.pane = pane;
    body.append(groups, cases, pane);
    sheet.append(head, body);
    back.append(sheet);
    attachWindowGeom("e2e", { back, panel: sheet, min: [720, 460] });
    this.root = back;
    this.host.sheet.begin("e2e");
    this.host.sheet.mount(back, () => {
      // 只清「看着谁」：草稿留着 —— 关掉面板 / 按 Esc 不该把正在写的 CASE.md 丢掉。
      this.root = null;
      this.current = null;
      this.draftEl = null;
    });
    this.paint();
  }

  private paint(): void {
    if (!this.root) return;
    this.paintMcp();
    this.paintGroups();
    this.paintCases();
    this.paintPane();
  }

  private paintMcp(): void {
    const box = this.els.mcp;
    if (!box) return;
    box.textContent = this.mcp.registered ? tr("MCP：已接入") : tr("MCP：未接入");
    box.classList.toggle("on", this.mcp.registered);
    box.title = this.mcp.conflict
      ? tr("pi 的 mcp.json 里已经有另一个叫 e2e 的服务，桥不改它")
      : tr("pi 里的服务名是 e2e；工具靠 tool_search 按需出现（deferred）");
  }

  private paintGroups(): void {
    const host = this.els.groups;
    if (!host) return;
    const top = host.querySelector<HTMLElement>(".e2e-list")?.scrollTop ?? 0; // 重画别把滚动位置归零
    // 改名框里的 input 会被这次重画摘下来：记下焦点与光标，重挂之后接回去。
    const editing = this.groupRename?.input ?? null;
    const caret = editing && document.activeElement === editing ? (editing.selectionStart ?? 0) : null;
    host.replaceChildren();
    const head = el("div", "e2e-col-h");
    head.append(el("span", "", tr("组")), el("span", "spacer"));
    const add = el("button", "btn ghost e2e-add", tr("新建用例"));
    add.type = "button";
    add.onclick = () => void this.canLeaveDraft().then((ok) => ok && this.startNew());
    head.append(add);
    host.append(head);
    if (!this.groups.length) {
      host.append(el("div", "e2e-empty", this.loaded ? tr("还没有用例") : tr("读取中…")));
      return;
    }
    const list = el("div", "e2e-list");
    for (const g of this.groups) {
      const row = el("button", `e2e-row${g.name === this.group ? " on" : ""}`);
      row.type = "button";
      row.append(el("span", "e2e-row-name", g.name), el("span", "e2e-count", String(g.n)));
      row.title = tr("{p1} 条用例", { p1: g.n });
      row.onclick = async () => {
        if (!(await this.canLeaveDraft())) return;
        this.group = g.name;
        this.name = null;
        this.current = null;
        this.draft = null;
        this.groupRename = null;
        this.paint();
        const first = this.groupCases()[0];
        if (first) this.read(g.name, first.name);
      };
      list.append(row);
    }
    host.append(list);
    list.scrollTop = top;
    host.append(this.groupRenameBox());
    if (editing && caret !== null) {
      editing.focus();
      editing.setSelectionRange(caret, caret);
    }
  }

  /** 「改组名」：没有组表，改名就是批量改这一组里每条用例的组名（D554 的代价段）。 */
  private groupRenameBox(): HTMLElement {
    const box = el("div", "e2e-rename");
    if (this.groupRename) {
      const { input, from } = this.groupRename;
      // 不回填 `input.value`：每次 paint 都覆盖一遍会把用户正在敲的字冲掉。
      const ok = el("button", "btn primary", tr("保存"));
      ok.type = "button";
      ok.onclick = () => {
        const to = input.value.trim();
        if (!to || to === from) {
          this.groupRename = null;
          this.paint();
          return;
        }
        // `from` 用打开时记下的那一组：中途点过别的组也不能把人家整组改名。
        this.host.send({ type: "e2e.group.rename", from, to });
        this.groupRename = null;
        this.paint();
      };
      const no = el("button", "btn ghost", tr("取消"));
      no.type = "button";
      no.onclick = () => {
        this.groupRename = null;
        this.paint();
      };
      box.append(input, ok, no);
      return box;
    }
    if (!this.group) return box;
    const ren = el("button", "btn ghost e2e-rename-btn", tr("改组名"));
    ren.type = "button";
    ren.onclick = () => {
      const input = el("input", "e2e-input");
      input.placeholder = tr("新的组名");
      input.value = this.group ?? "";
      this.groupRename = { input, from: this.group ?? "" };
      this.paint();
    };
    box.append(ren);
    return box;
  }

  private paintCases(): void {
    const host = this.els.cases;
    if (!host) return;
    // 判据是「slot 还是当前这一列的子节点吗」，不是 `isConnected`：关闭遮罩要等 210ms 才摘掉，
    // 这期间重开面板会拿到新的一列、旧 slot 却还挂在文档上，中栏就整块空白。
    if (!this.els.caseSlot || !host.contains(this.els.caseSlot)) this.els.caseSlot = caseColumn(this.caseColumnOpts());
    paintCaseSlot(this.els.caseSlot, this.caseColumnOpts());
  }

  private caseColumnOpts(): CaseColumnOpts {
    const group = this.group;
    return {
      host: this.els.cases,
      filter: this.filter,
      group,
      current: this.name,
      loaded: this.loaded,
      rows: this.groupCases(),
      whole: group ? this.cases.filter((c) => c.group === group).map((c) => c.name) : [],
      onFilter: (value) => {
        this.filter = value;
        paintCaseSlot(this.els.caseSlot, this.caseColumnOpts());
      },
      onPick: async (g, name) => {
        if (!(await this.canLeaveDraft())) return;
        this.name = name;
        this.draft = null;
        this.blocked = null;
        this.error = null;
        this.paint();
        this.read(g, name);
      },
      publishFoot: (names) => publishGroupButton(this.host, group ?? "", names),
    };
  }

  private paintPane(): void {
    const host = this.els.pane;
    if (!host) return;
    // 同一份草稿且它就在这一栏里：整块跳过重建。判据必须在 `replaceChildren()` **之前** ——
    // 清空之后 `isConnected` 永远是 false，守卫从不生效（第 4 轮修过一次，就是踩在这里）。
    if (this.draft && this.draftEl && this.draftRef === this.draft && host.contains(this.draftEl)) {
      // 只更新错误那一行：重建整块编辑器会把正在输入的元素换掉，而报错必须看得见。
      const box = this.draftEl.querySelector<HTMLElement>(".e2e-error");
      if (box) {
        box.textContent = this.error ?? "";
        box.hidden = !this.error;
      }
      return;
    }
    host.replaceChildren();
    if (this.draft) {
      this.draftRef = this.draft;
      this.draftEl = paintEditor(this.draft, {
        error: this.error,
        onSave: () => this.save(this.draft!),
        onCancel: () => {
          this.draft = null;
          this.error = null;
          this.paint();
        },
      });
      host.append(this.draftEl);
      return;
    }
    this.draftEl = null;
    this.draftRef = null;
    const one = this.current;
    if (!one) {
      const why = this.error ?? (this.name ? tr("读取中…") : tr("选一条用例，或点「新建用例」"));
      host.append(el("div", "e2e-empty", why));
      return;
    }
    host.append(this.paintViewer(one));
  }

  // ---------------------------------------------------------------- 右栏：查看 / 编辑

  private paintViewer(one: E2eCaseData): HTMLElement {
    const wrap = el("div", "e2e-view");
    wrap.append(this.viewerHead(one));
    if (this.error) wrap.append(el("div", "e2e-error", this.error));
    if (this.blocked?.name === one.name) wrap.append(this.blockedBox(one));
    wrap.append(this.viewerMeta(one));
    const md = el("div", "e2e-md md");
    md.append(renderMarkdown(one.body || ""));
    wrap.append(md, this.viewerRuns(one));
    return wrap;
  }

  /** 标题行 + 动作：自动执行 / 交给 agent 做 / 编辑 / 删除。 */
  private viewerHead(one: E2eCaseData): HTMLElement {
    const head = el("div", "e2e-pane-h");
    const title = el("div", "e2e-pane-title");
    title.append(el("span", "e2e-pane-name", one.name), el("span", "e2e-pane-group", one.group));
    const acts = el("div", "e2e-acts");
    const last = one.runs[0];
    if (last) {
      const badge = el("span", `e2e-badge ${last.result}`, resultLabel(last.result));
      badge.title = tr("最近一次：{p1}", { p1: timeText(last.at) });
      acts.append(badge);
    }
    if (one.command) {
      const run = el("button", "btn primary", tr("自动执行"));
      run.type = "button";
      run.title = tr("新开一个会话（名字 = 用例名），把第一句替你发出去");
      run.onclick = () => this.run(one);
      acts.append(run);
    } else {
      const hand = el("button", "btn primary", tr("交给 agent 做"));
      hand.type = "button";
      hand.title = tr("手工用例：把步骤与路径摆进当前会话的输入框，不替你按发送");
      hand.onclick = () => this.handoff(one);
      acts.append(hand);
    }
    const edit = el("button", "btn", tr("编辑"));
    edit.type = "button";
    edit.onclick = () => void this.canLeaveDraft().then((ok) => ok && this.startEdit(one));
    acts.append(edit, publishOneButton(this.host, one), this.deleteButton(one));
    head.append(title, el("span", "spacer"), acts);
    return head;
  }

  /** 删除是两步：点一次变红问一次，3 秒内再点才真删（只对同一条有效）。 */
  private deleteButton(one: E2eCaseData): HTMLButtonElement {
    const armed = this.armDelete?.group === one.group && this.armDelete?.name === one.name;
    const del = el("button", "btn ghost", armed ? tr("确认删除") : tr("删除"));
    del.type = "button";
    del.onclick = () => {
      if (!armed) {
        const mine = { group: one.group, name: one.name };
        this.armDelete = mine;
        this.paint();
        // 只清自己这一次：在 A 上点出的确认，不能把 2 秒后 B 的确认窗口一起收掉。
        window.setTimeout(() => {
          if (this.armDelete === mine) {
            this.armDelete = null;
            this.paint();
          }
        }, 3000);
        return;
      }
      this.armDelete = null;
      this.host.send({ type: "e2e.delete", group: one.group, name: one.name });
    };
    return del;
  }

  private viewerMeta(one: E2eCaseData): HTMLElement {
    const meta = el("div", "e2e-meta");
    meta.append(this.metaRow(tr("命令"), one.command || tr("（无：手工用例）")));
    meta.append(this.metaRow(tr("工作目录"), one.cwd || tr("（不填 = 当前会话的 cwd）")));
    if (one.expect) meta.append(this.metaRow(tr("期望"), one.expect));
    if (one.jira) meta.append(this.metaRow(tr("票号"), one.jira));
    if (one.dir) meta.append(this.metaRow(tr("位置"), one.dir));
    return meta;
  }

  /** 最近 5 次结果 + 三个「记一笔」按钮（D557：列表只显最近一次，右栏才列这 5 次）。 */
  private viewerRuns(one: E2eCaseData): HTMLElement {
    const runs = el("div", "e2e-runs");
    const head = el("div", "e2e-col-h");
    head.append(el("span", "", tr("最近结果")), el("span", "spacer"));
    for (const r of ["pass", "fail", "blocked"] as const) {
      const b = el("button", `btn ghost e2e-rec ${r}`, resultLabel(r));
      b.type = "button";
      b.title = tr("把最近一次结果记成「{p1}」", { p1: resultLabel(r) });
      b.onclick = () => this.host.send({ type: "e2e.record", group: one.group, name: one.name, result: r });
      head.append(b);
    }
    runs.append(head);
    if (!one.runs.length) runs.append(el("div", "e2e-empty", tr("还没跑过")));
    for (const r of one.runs) {
      const row = el("div", `e2e-run ${r.result}`);
      row.append(
        el("span", `e2e-badge ${r.result}`, resultLabel(r.result)),
        el("span", "e2e-run-at", timeText(r.at)),
        el("span", "e2e-run-note", r.note || ""),
      );
      runs.append(row);
    }
    return runs;
  }

  /** 同名会话在跑（D557）：给「切过去 / 再开一个」，不默默开第二份。 */
  private blockedBox(one: E2eCaseData): HTMLElement {
    const box = el("div", "e2e-blocked");
    box.append(
      el("div", "", tr("这条用例已经有一个会话在跑（名字 = {p1}）。", { p1: this.blocked?.name ?? one.name })),
    );
    const go = el("button", "btn primary", tr("切过去"));
    go.type = "button";
    go.onclick = () => {
      const sid = this.blocked?.sessionId ?? "";
      this.blocked = null;
      this.host.sheet.close();
      if (sid) this.host.openSession(sid);
    };
    const again = el("button", "btn", tr("再开一个"));
    again.type = "button";
    again.onclick = () => {
      this.blocked = null;
      this.host.send({ type: "e2e.run", group: one.group, name: one.name, cwd: this.host.sessionCwd(), force: true });
      this.paint();
    };
    const no = el("button", "btn ghost", tr("取消"));
    no.type = "button";
    no.onclick = () => {
      this.blocked = null;
      this.paint();
    };
    const acts = el("div", "e2e-acts");
    acts.append(go, again, no);
    box.append(acts);
    return box;
  }

  private metaRow(label: string, value: string): HTMLElement {
    const row = el("div", "e2e-meta-row");
    row.append(el("span", "e2e-meta-k", label), el("span", "e2e-meta-v", value));
    return row;
  }

  // ---------------------------------------------------------------- 动作

  private startNew(): void {
    this.error = null;
    this.blocked = null;
    this.draft = {
      isNew: true,
      group: this.group ?? "",
      name: "",
      command: "",
      cwd: this.host.sessionCwd() ?? "",
      expect: "",
      jira: "",
      body: "",
    };
    this.draftBase = draftKey(this.draft);
    this.paint();
  }

  private startEdit(one: E2eCaseData): void {
    this.error = null;
    this.draft = {
      isNew: false,
      from: { group: one.group, name: one.name },
      group: one.group,
      name: one.name,
      command: one.command,
      cwd: one.cwd,
      expect: one.expect,
      jira: one.jira,
      body: one.body,
    };
    this.draftBase = draftKey(this.draft);
    this.paint();
  }

  /** 草稿改过没有：拿打开时的快照比（正文常常是最长的一段，离开前得问一句）。 */
  private draftDirty(): boolean {
    return Boolean(this.draft) && draftKey(this.draft!) !== this.draftBase;
  }

  /** 离开编辑态前问一句；返回 true = 可以走（本来没改，或用户确认放弃）。 */
  private async canLeaveDraft(): Promise<boolean> {
    if (!this.draftDirty()) return true;
    return askConfirm({
      title: tr("放弃这条用例没保存的修改？"),
      body: tr("表单和正文里改过的内容都会丢掉。"),
      ok: tr("放弃"),
      danger: true,
    });
  }

  private save(d: Draft): void {
    const group = d.group.trim();
    const name = d.name.trim();
    if (!group || !name) {
      this.error = tr("组名与用例名都要填");
      this.paint();
      return;
    }
    this.error = null;
    const renamed = d.from && (d.from.group !== group || d.from.name !== name);
    this.host.send({
      type: "e2e.save",
      group,
      name,
      command: d.command,
      cwd: d.cwd,
      expect: d.expect,
      jira: d.jira,
      // 已有用例的正文一律交回去（清空是有效操作）；新建时留空才让桥写骨架。
      ...(d.isNew && !d.body.trim() ? {} : { body: d.body }),
      ...(renamed && d.from ? { from: d.from } : {}),
    });
  }

  private run(one: E2eCaseData): void {
    this.blocked = null;
    this.error = null;
    this.host.send({ type: "e2e.run", group: one.group, name: one.name, cwd: this.host.sessionCwd() });
  }

  /** 手工用例：只预填不发送（D553）。 */
  private handoff(one: E2eCaseData): void {
    const where = one.dir ? `${one.dir}/CASE.md` : "CASE.md";
    const lines = [
      tr("这是一条回归用例「{p1}」（组 {p2}）。", { p1: one.name, p2: one.group }),
      tr("先读 {p1}，按里面的步骤人工跑一遍。", { p1: where }),
      one.cwd ? tr("工作目录：{p1}", { p1: one.cwd }) : "",
      one.expect ? tr("期望：{p1}", { p1: one.expect }) : "",
      tr("跑完把结果告诉我。"),
    ].filter(Boolean);
    this.host.sheet.close();
    this.host.prefill(lines.join("\n"), one.name);
  }
}

/** 草稿的「内容指纹」：判脏、判是不是同一份都靠它。 */
function draftKey(d: Draft): string {
  return JSON.stringify([d.group, d.name, d.command, d.cwd, d.expect, d.jira, d.body]);
}

/** 时间戳 → 「12-08 14:03」（本机时区，够看清先后；列表里不占地方）。 */
function timeText(at: number): string {
  if (!at) return "";
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
