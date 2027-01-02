/**
 * 输入框下「技能」按钮的弹出框：贴着按钮上方、左列表右预览（D655）。
 *
 * 两个视图来回切：技能（`/skill:name`）与提示词模板（与随手问同一份 `scratch-prompts.json`）。
 * 上次停在哪个视图记在本机。技能清单仍归 `App`（补全、工作流图也在用），这里只管弹出框。
 */
import "./skill-palette.css";
import { createEl as el } from "./chat.ts";
import { appZoom, markSurface, pushEscLayer } from "./modal.ts";
import { tr } from "./i18n/index.ts";
import { createEntryLabel, templateEntries, templateErrorText, type TemplateEntry } from "./prompt-templates.ts";
import { openTemplateSheet } from "./skill-tpl-sheet.ts";
import {
  MAX_TEMPLATE_TEXT,
  parsePromptTemplatesFile,
  type PromptTemplate,
} from "../../bridge/src/scratch-prompts-protocol.ts";
import type { SkillInfo } from "./types.ts";

export interface SkillPaletteHost {
  skills(): SkillInfo[];
  starting(): boolean;
  /** 清单过旧时向桥要一份新的。 */
  refreshSkills(): void;
  anchor(): HTMLElement | null;
  send(msg: unknown): void;
  insertSkill(name: string): void;
  insertTemplate(text: string): void;
  viewSkill(name: string): void;
  openStore(): void;
  focusComposer(): void;
  toast(text: string): void;
}

type View = "skills" | "templates";
type Row = { kind: "skill"; skill: SkillInfo } | { kind: "template"; entry: TemplateEntry };

const VIEW_KEY = "pi.skillPaletteView";
const WIDTH = 660;
const HEIGHT = 420;
/** 箭头尖到按钮、弹出框到视口边的留白。 */
const GAP = 12;

function savedView(): View {
  return localStorage.getItem(VIEW_KEY) === "templates" ? "templates" : "skills";
}

/** 按名字与描述打分；同分按次数、最近使用、名字。全部列出，超出面板就滚动（D656）。 */
export function rankSkills(skills: SkillInfo[], query: string): SkillInfo[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const scored: { skill: SkillInfo; score: number }[] = [];
  for (const skill of skills) {
    const name = skill.name.toLowerCase();
    const desc = (skill.description ?? "").toLowerCase();
    let score = 0;
    let hit = true;
    for (const term of terms) {
      if (name.startsWith(term)) score += 100;
      else if (name.includes(term)) score += 60;
      else if (desc.includes(term)) score += 10;
      else {
        hit = false;
        break;
      }
    }
    if (hit) scored.push({ skill, score });
  }
  return scored
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.skill.uses - a.skill.uses ||
        b.skill.lastUsed - a.skill.lastUsed ||
        a.skill.name.localeCompare(b.skill.name),
    )
    .map((x) => x.skill);
}

function button(cls: string, text: string, onClick: () => void): HTMLButtonElement {
  const node = el("button", cls, text);
  node.type = "button";
  node.onclick = (ev) => {
    ev.stopPropagation();
    onClick();
  };
  return node;
}

interface Dom {
  pop: HTMLElement;
  search: HTMLInputElement;
  list: HTMLElement;
  side: HTMLElement;
  arrow: HTMLElement;
  reset: HTMLButtonElement;
  add: HTMLButtonElement;
  mode: HTMLButtonElement;
}

export class SkillPalette {
  private dom: Dom | null = null;
  private view: View = "skills";
  private sel = 0;
  private templates: PromptTemplate[] = [];
  /** 本面板发出、还没见到回包的写操作：面板关了，失败也要在这里说。
   *  append 与 create 分开：追加失败时输入框里什么都没有，不能拿「已仅填入本次输入」的话术。 */
  private pending: "create" | "append" | "write" | null = null;
  private dispose: (() => void) | null = null;
  private readonly host: SkillPaletteHost;

  constructor(host: SkillPaletteHost) {
    this.host = host;
  }

  get isOpen(): boolean {
    return this.dom !== null;
  }

  toggle(): void {
    if (this.dom) this.close();
    else this.open();
  }

  /** 技能清单到了 / 变了。 */
  refresh(): void {
    if (this.dom) this.render();
  }

  close(): void {
    this.dispose?.();
    this.dispose = null;
    this.dom?.pop.remove();
    this.dom = null;
  }

  /** 排在随手问前面：模板列表帧只旁听；自己引出的错误帧才认领。 */
  handleMsg(msg: unknown): boolean {
    const rec = (msg ?? {}) as Record<string, unknown>;
    if (rec.type === "scratch.prompts") {
      this.templates = parsePromptTemplatesFile(rec.items) ?? [];
      this.pending = null;
      if (this.view === "templates") this.refresh();
      return false;
    }
    if (rec.type !== "scratch.prompts.error" || !this.pending) return false;
    const code = typeof rec.code === "string" ? rec.code : "error";
    this.host.toast(templateErrorText(code, this.pending === "create"));
    this.pending = null;
    return true;
  }

  private open(): void {
    this.host.refreshSkills();
    // 每次打开都拉最新模板：随手问或别的页面改过的也看得到。
    this.host.send({ type: "scratch.prompts.get" });
    this.view = savedView();
    this.sel = 0;
    const root = document.getElementById("app") ?? document.body;
    this.dom = this.build();
    root.append(this.dom.pop);
    this.dispose = this.listen(this.dom.pop);
    this.render();
    this.dom.search.focus();
  }

  private build(): Dom {
    const pop = el("div", "skill-pop");
    const panel = markSurface(el("div", "skill-panel"), "menu");
    const search = el("input", "skill-search");
    search.spellcheck = false;
    search.oninput = () => {
      this.sel = 0;
      this.render();
      // 选中项回到第一行，列表也要回顶：不然按 Enter 会选中看不见的那条。
      list.scrollTop = 0;
    };
    search.onkeydown = (ev) => this.onKey(ev);
    const body = el("div", "skill-body");
    const list = el("div", "skill-list");
    const side = el("div", "skill-side");
    body.append(list, side);
    const foot = el("div", "skill-foot");
    foot.append(el("span", "skill-foot-hint", tr("1–9 直接选 · ↑↓ 选 · Enter 确认 · Esc 关闭")));
    const reset = button("btn ghost skill-foot-btn skill-reset", tr("恢复默认模板"), () => this.write("reset"));
    const add = button("btn ghost skill-foot-btn skill-add", tr("＋ 追加模板"), () => this.appendTemplate());
    add.title = tr("新建一条提示词模板（不填入输入框）");
    const mode = button("btn ghost skill-foot-btn skill-mode", "", () => this.switchView());
    // D126：进技能商店的路在页脚 —— 面板本身只管挑。
    const store = button("btn ghost skill-foot-btn skill-store-open", tr("商店"), () => {
      this.close();
      this.host.openStore();
    });
    store.title = tr("安装 / 卸载技能");
    // 「商店」两个视图都在：切换钮才能原地不动，不然「恢复默认」会滑到刚点过的位置上，连点两下就清掉了模板。
    foot.append(add, reset, mode, store);
    panel.append(search, body, foot);
    const arrow = el("i", "skill-arrow");
    pop.append(panel, arrow);
    return { pop, search, list, side, arrow, reset, add, mode };
  }

  /** D115：点外面就关。「技能」按钮自己跳过，它的点击本来就是开关。返回拆除函数。 */
  private listen(pop: HTMLElement): () => void {
    const away = (ev: Event): void => {
      const target = ev.target as Node | null;
      if (!target || pop.contains(target)) return;
      if (target instanceof Element && target.closest('[data-act="skills"]')) return;
      // 模板编辑弹层盖在弹窗上：点在弹层（含遮罩）上不关底下弹窗（#1209）。
      if (target instanceof Element && target.closest(".tpl-sheet-back")) return;
      this.close();
    };
    const place = (): void => this.place();
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", place);
    // 输入区高度一变（后台任务条出现、输入框长高），按钮跟着挪。
    const anchorBox = this.host.anchor()?.closest(".composer");
    const watch = new ResizeObserver(place);
    if (anchorBox) watch.observe(anchorBox);
    const popEsc = pushEscLayer({ el: pop, onEsc: () => this.close() });
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", place);
      watch.disconnect();
      popEsc();
    };
  }

  /** 水平对准按钮、底边贴在按钮上方；量到的是视觉 px，写回去要除掉 `#app` 的 zoom。 */
  private place(): void {
    const dom = this.dom;
    if (!dom) return;
    const zoom = appZoom();
    const viewW = window.innerWidth / zoom;
    const viewH = window.innerHeight / zoom;
    const rect = this.host.anchor()?.getBoundingClientRect();
    const shown = rect && rect.width > 0;
    const center = shown ? (rect.left + rect.width / 2) / zoom : viewW / 2;
    const top = shown ? rect.top / zoom : viewH - 4 * GAP;
    const width = Math.min(WIDTH, viewW - 2 * GAP);
    const left = Math.max(GAP, Math.min(center - width / 2, viewW - width - GAP));
    dom.pop.style.width = `${width}px`;
    dom.pop.style.left = `${left}px`;
    dom.pop.style.bottom = `${viewH - top + GAP}px`;
    dom.pop.style.height = `${Math.max(160, Math.min(HEIGHT, top - 2 * GAP))}px`;
    dom.arrow.style.left = `${Math.max(GAP, Math.min(center - left, width - GAP))}px`;
    dom.arrow.hidden = !shown;
  }

  private switchView(): void {
    const dom = this.dom;
    if (!dom) return;
    this.view = this.view === "skills" ? "templates" : "skills";
    localStorage.setItem(VIEW_KEY, this.view);
    this.sel = 0;
    dom.search.value = "";
    this.render();
    dom.list.scrollTop = 0;
    dom.search.focus();
  }

  private rows(): Row[] {
    const query = this.dom?.search.value ?? "";
    if (this.view === "skills") return rankSkills(this.host.skills(), query).map((skill) => ({ kind: "skill", skill }));
    return templateEntries(this.templates, query).map((entry) => ({ kind: "template", entry }));
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.isComposing || ev.keyCode === 229) return;
    const rows = this.rows();
    if (ev.key === "Escape") {
      ev.preventDefault();
      this.close();
      this.host.focusComposer();
    } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const step = ev.key === "ArrowDown" ? 1 : -1;
      this.select(Math.max(0, Math.min(rows.length - 1, this.sel + step)));
      this.dom?.list.children[this.sel]?.scrollIntoView({ block: "nearest" });
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      this.pick(rows[this.sel] ?? rows[0]);
    } else if (!this.dom?.search.value && /^[1-9]$/.test(ev.key) && rows[Number(ev.key) - 1]) {
      // 空搜索框里敲数字 = 「第 N 行」。
      ev.preventDefault();
      this.pick(rows[Number(ev.key) - 1]);
    }
  }

  private pick(row: Row | undefined): void {
    if (!row) return;
    this.close();
    if (row.kind === "skill") {
      this.host.insertSkill(row.skill.name);
      return;
    }
    // 正文先进输入框，不等桥回包；存不进去会单独提示。
    if (row.entry.kind === "create") this.write("add", { title: "", text: row.entry.text.slice(0, MAX_TEMPLATE_TEXT) });
    this.host.insertTemplate(row.entry.text);
  }

  private write(op: "add" | "update" | "delete" | "reset", extra: Record<string, unknown> = {}): void {
    this.pending = op === "add" ? "create" : "write";
    this.host.send({ type: `scratch.prompts.${op}`, ...extra });
  }

  /** 行内「编辑」：弹层改完发 update（#1209）。 */
  private editTemplate(entry: TemplateEntry): void {
    void openTemplateSheet({ mode: "edit", title: entry.title, text: entry.text }).then((result) => {
      if (!result) return;
      this.write("update", { id: entry.id, title: result.title, text: result.text });
    });
  }

  /** 页脚「追加模板」：弹层新建，保存只入库、不填进输入框（与搜索框回车新建并填入并存）。 */
  private appendTemplate(): void {
    void openTemplateSheet({ mode: "create", title: "", text: "" }).then((result) => {
      if (!result) return;
      this.pending = "append";
      this.host.send({ type: "scratch.prompts.add", title: result.title, text: result.text });
    });
  }

  private viewSkill(skill: SkillInfo): void {
    this.close();
    this.host.viewSkill(skill.name);
  }

  private render(): void {
    const dom = this.dom;
    if (!dom) return;
    const skills = this.view === "skills";
    dom.search.placeholder = skills
      ? tr("搜索技能：名字或描述…")
      : tr("搜模板名称或正文；输入新内容按 Enter 新建并填入…");
    dom.mode.textContent = skills ? tr("模板") : tr("技能");
    dom.reset.hidden = skills;
    dom.add.hidden = skills;
    const rows = this.rows();
    this.sel = Math.max(0, Math.min(this.sel, rows.length - 1));
    if (rows.length) dom.list.replaceChildren(...rows.map((row, i) => this.rowNode(row, i)));
    else dom.list.replaceChildren(el("div", "skill-empty", this.emptyText()));
    this.select(this.sel);
    this.place();
  }

  private emptyText(): string {
    if (this.view === "templates") return tr("没有匹配的模板，直接输入内容回车即可新建。");
    if (this.host.skills().length) return tr("没有匹配「{p1}」的技能", { p1: this.dom?.search.value ?? "" });
    // D357：pi 还在启动时清单只是「还没到」，不能说「没有」。
    return this.host.starting()
      ? tr("pi 正在启动（加载扩展，通常几秒）…技能表随后到")
      : tr("技能列表还没到，稍等一下…");
  }

  private rowNode(row: Row, index: number): HTMLElement {
    // 行是 div 而不是 button：里面还要装按钮，按钮不能嵌按钮（#462）。
    const node = el("div", "skill-row");
    node.tabIndex = 0;
    node.append(el("span", "sk-num", index < 9 ? String(index + 1) : ""));
    const body = el("span", "sk-body");
    const acts = el("span", "sk-acts");
    if (row.kind === "skill") this.fillSkill(row.skill, body, acts);
    else this.fillTemplate(row.entry, body, acts);
    node.append(body, acts);
    node.onclick = () => this.pick(row);
    // 按钮上的回车会把 keydown 冒上来：只认落在行本身上的那一下。
    node.onkeydown = (ev) => {
      if (ev.target !== node || (ev.key !== "Enter" && ev.key !== " ")) return;
      ev.preventDefault();
      this.pick(row);
    };
    // 只认鼠标真的动了：键盘滚动把行带到指针下面也会触发 mouseenter，会抢走选中项。
    node.onmousemove = () => {
      if (this.sel !== index) this.select(index);
    };
    return node;
  }

  private fillSkill(skill: SkillInfo, body: HTMLElement, acts: HTMLElement): void {
    body.append(el("span", "sk-name", skill.name));
    if (skill.description) body.append(el("span", "sk-desc", skill.description));
    const view = button("sk-view", tr("查看"), () => this.viewSkill(skill));
    view.disabled = skill.viewable === false;
    acts.append(
      button("sk-use", tr("使用"), () => this.pick({ kind: "skill", skill })),
      view,
    );
  }

  private fillTemplate(entry: TemplateEntry, body: HTMLElement, acts: HTMLElement): void {
    if (entry.kind === "create") {
      body.append(el("span", "sk-name sk-create", createEntryLabel(entry.title)));
      return;
    }
    body.append(el("span", "sk-name", entry.title), el("span", "sk-desc", entry.text));
    const edit = button("sk-edit", tr("编辑"), () => this.editTemplate(entry));
    edit.title = tr("编辑模板");
    const del = button("sk-del", tr("删除"), () => this.write("delete", { id: entry.id }));
    del.title = tr("删除模板");
    acts.append(edit, del);
  }

  /** 选中行 + 右侧预览。 */
  private select(index: number): void {
    const dom = this.dom;
    if (!dom) return;
    this.sel = index;
    dom.list.querySelectorAll(".skill-row").forEach((node, i) => node.classList.toggle("on", i === index));
    const row = this.rows()[index];
    dom.side.replaceChildren();
    if (!row) return;
    const title = row.kind === "skill" ? row.skill.name : row.entry.title;
    const text = row.kind === "skill" ? (row.skill.description ?? "") : row.entry.text;
    dom.side.append(el("div", "skill-side-title", title), el("div", "skill-side-text", text));
    if (row.kind === "skill" && row.skill.viewable === false)
      dom.side.append(el("div", "sk-note", tr("扩展提供的技能，本机没有它的 SKILL.md")));
  }
}
