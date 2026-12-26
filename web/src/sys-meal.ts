/**
 * 本机管理 · 订餐分区（macOS 风重排）。
 *
 * 版式：吸顶玻璃工具栏（周期切换分段控件 + 位置/截止胶囊 + 刷新/账号）→
 * 概览条（订餐率进度 + 已订 / 未订数字 + 四色图例）→ 月历卡 → 底部玻璃批量与提交栏。
 *
 * 点日期只是**暂存**，「本月 / 本周全订」也是；「提交」弹 macOS 小窗确认之后才逐天发出去。
 * 登录、存密码、跟订餐系统说话都在桥那边（`bridge/src/meal.ts`），密码不会回到页面。
 */
import { req } from "./api.ts";
import { createEl as el } from "./chat.ts";
import { askConfirm } from "./confirm.ts";
import { errText, tr } from "./i18n/index.ts";
import { icon, type IconName } from "./icons.ts";
import { confirmMealSubmit, openMealSetupSheet } from "./sys-meal-sheet.ts";
import { button, input, postMeal, type MealStatus } from "./sys-meal-setup.ts";
import {
  allOrdered,
  cycleCells,
  cycleOf,
  cycleRange,
  dayKind,
  localToday,
  pruneDrafts,
  scopeDays,
  setDraft,
  shiftCycle,
  statsOf,
  wanted,
  type DayKind,
  type Drafts,
  type MealDay,
  type Scope,
} from "./sys-meal-model.ts";
import "./sys-meal.css";

interface MealsReply {
  days: MealDay[];
  text: string;
  /** null = 回包里没有这一项；"" = 没分配房间。 */
  room: string | null;
  deadline: string;
  /** 订餐系统认为的今天；没说就是 null。 */
  today: string | null;
}

export function paintMeal(pane: HTMLElement): { dispose: () => void; refresh: () => void } {
  const page = new MealPage(pane);
  void page.start();
  return { dispose: () => page.dispose(), refresh: () => void page.start() };
}

class MealPage {
  private readonly root = el("div", "meal");
  private readonly notice = el("div", "meal-banner");
  private readonly body = el("div", "meal-body");
  private status: MealStatus | null = null;
  private meals: MealsReply | null = null;
  private readonly drafts: Drafts = new Map();
  /** 想看的周期；`shown` 是手上数据所在的周期，翻页回包没到时两者不同。 */
  private cycle = cycleOf(localToday());
  private shown = "";
  private setup = false;
  /** 提交进度文字；非空就是正在提交，期间什么都不许改。 */
  private sending = "";
  private loading = false;
  private disposed = false;
  /** 连点翻页时只认最后一次的回包。 */
  private seq = 0;

  constructor(pane: HTMLElement) {
    this.root.dataset.mealRoot = "1";
    this.notice.setAttribute("role", "status");
    this.notice.hidden = true;
    pane.append(this.root);
    this.root.append(this.notice, this.body);
    this.say("", tr("读取中…"));
  }

  private closeSetupSheet: (() => void) | null = null;

  dispose(): void {
    this.disposed = true;
    this.closeSetupSheet?.();
    this.closeSetupSheet = null;
  }

  async start(): Promise<void> {
    // 正在填设置或正在提交时别重来。
    if (this.setup || this.sending) return;
    try {
      this.status = await req<MealStatus>("/api/sys/meal");
    } catch (err) {
      this.say("bad", errText(err));
      return;
    }
    if (this.disposed) return;
    if (this.status.userCode && this.status.hasPassword) await this.load();
    else this.openSetup();
  }

  private say(tone: "" | "ok" | "bad", text: string): void {
    this.notice.dataset.tone = tone || "none";
    this.notice.textContent = text;
    this.notice.hidden = !text;
  }

  /** 拉一个周期。旧内容一直留着，拿到新的才换；拉不到就退回原来的周期。返回拉到没有。 */
  private async load(): Promise<boolean> {
    const mine = ++this.seq;
    const cycle = this.cycle;
    this.loading = true;
    let ok = false;
    try {
      const next = await req<MealsReply>(`/api/sys/meal/list?cycle=${cycle}`);
      if (mine !== this.seq || this.disposed) return false;
      this.meals = next;
      this.shown = cycle;
      pruneDrafts(this.drafts, next.days);
      if (!this.sending) this.say("", "");
      ok = true;
    } catch (err) {
      if (mine !== this.seq || this.disposed) return false;
      if (this.shown) this.cycle = this.shown;
      this.say("bad", errText(err));
    } finally {
      if (mine === this.seq) this.loading = false;
    }
    if (!this.setup) this.paint();
    return ok;
  }

  private paint(): void {
    if (this.disposed) return;
    // 整块重画会丢焦点；键盘用户按完一天要能接着按下一天。
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined;
    this.body.replaceChildren(...this.page());
    if (focused) this.body.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus();
  }

  // ---------------------------------------------------------------- 设置

  private openSetup(): void {
    if (this.setup || this.disposed) return;
    this.setup = true;
    const saved = (status: MealStatus): void => {
      this.closeSetupSheet = null;
      if (this.disposed) return;
      this.setup = false;
      this.status = status;
      // 可能换了人：旧数据和没提交的修改都不能留。
      this.meals = null;
      this.shown = "";
      this.drafts.clear();
      this.say("", "");
      void this.load();
    };
    const cancelled = (): void => {
      this.closeSetupSheet = null;
      if (this.disposed) return;
      this.setup = false;
      this.paint();
      if (!this.meals && this.status?.userCode && this.status.hasPassword) void this.load();
    };
    this.closeSetupSheet = openMealSetupSheet({ status: this.status, saved, cancelled });
  }

  // ---------------------------------------------------------------- 页面

  private page(): HTMLElement[] {
    const { meals } = this;
    if (!meals) return [this.topbar(null), this.placeholder()];
    if (!meals.days.length) return [this.topbar(meals), this.fallback(meals.text)];
    return [this.topbar(meals), this.overview(meals.days), this.calendar(meals), this.dock(meals)];
  }

  private placeholder(): HTMLElement {
    const box = el("div", "meal-card meal-empty");
    box.textContent = this.loading ? tr("正在读取订餐日历…") : tr("暂时没有订餐数据，点右上角刷新试试。");
    return box;
  }

  private today(): string {
    return this.meals?.today ?? localToday();
  }

  /** 吸顶玻璃工具栏：分段翻页 + 位置 / 截止胶囊 + 刷新与账号设置。 */
  private topbar(meals: MealsReply | null): HTMLElement {
    const bar = el("div", "meal-topbar");
    const seg = el("div", "meal-seg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", tr("订餐周期"));
    const addSeg = (key: string, label: string, run: () => void, current = false): void => {
      const b = button("meal-seg__btn", label);
      b.dataset.key = key;
      b.setAttribute("aria-selected", String(current));
      b.disabled = Boolean(this.sending) || !meals;
      b.onclick = run;
      seg.append(b);
    };
    addSeg("prev", tr("上月"), () => void this.go(shiftCycle(this.cycle, -1)));
    addSeg("now", tr("本月"), () => void this.go(cycleOf(this.today())), this.cycle === cycleOf(this.today()));
    addSeg("next", tr("下月"), () => void this.go(shiftCycle(this.cycle, 1)));

    const meta = el("div", "meal-pills");
    if (meals && meals.room !== null) meta.append(pill("pin", meals.room || tr("未分配房间"), tr("当前位置")));
    if (meals?.deadline) meta.append(pill("clock", tr("截止 {p1}", { p1: meals.deadline }), tr("当天截止")));

    const actions = el("div", "meal-topbar__actions");
    const reload = iconButton("refresh", tr("刷新"), "reload", () => void this.go(this.cycle));
    reload.classList.toggle("spinning", this.loading);
    reload.disabled = Boolean(this.sending) || this.loading;
    const account = iconButton("gear", tr("账号设置"), "account", () => this.openSetup());
    account.disabled = Boolean(this.sending);
    actions.append(reload, account);

    bar.append(seg, meta, actions);
    return bar;
  }

  /** 翻页 / 刷新都会丢掉没提交的修改，先问一句。 */
  private async go(cycle: string): Promise<void> {
    if (this.drafts.size) {
      const ok = await askConfirm({
        title: tr("放弃未提交的修改？"),
        body: tr("有 {p1} 天的修改还没提交，离开后不会保留。", { p1: this.drafts.size }),
        ok: tr("放弃修改"),
        danger: true,
      });
      if (!ok || this.disposed || this.sending) return;
      this.drafts.clear();
      this.paint();
    }
    this.cycle = cycle;
    await this.load();
  }

  /** 概览卡：左侧订餐率与大数字，右侧图例。 */
  private overview(days: MealDay[]): HTMLElement {
    const { ordered, notOrdered, rate } = statsOf(days, this.drafts);
    const card = el("div", "meal-card meal-overview");
    const hero = el("div", "meal-rate");
    const head = el("div", "meal-rate__head");
    head.append(el("span", "meal-rate__label", tr("本月订餐率")), el("span", "meal-rate__value", `${rate}%`));
    const bar = el("div", "meal-rate__track");
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuenow", String(rate));
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    const fill = el("span", "meal-rate__fill");
    fill.style.width = `${Math.min(100, Math.max(0, rate))}%`;
    bar.append(fill);
    const counts = el("div", "meal-counts");
    const orderedNode = el("span", "meal-count");
    orderedNode.dataset.tone = "ordered";
    orderedNode.append(el("strong", "", String(ordered)), el("span", "", tr("已订")));
    const missingNode = el("span", "meal-count");
    missingNode.dataset.tone = "missing";
    missingNode.append(el("strong", "", String(notOrdered)), el("span", "", tr("未订")));
    counts.append(orderedNode, el("span", "meal-counts__sep", "·"), missingNode);
    hero.append(head, bar, counts);

    const legend = el("div", "meal-legend");
    legend.append(
      tag("ordered", tr("已订")),
      tag("open", tr("未订")),
      tag("off", tr("不可订餐")),
      tag("locked", tr("已锁定")),
    );
    card.append(hero, legend);
    return card;
  }

  // ---------------------------------------------------------------- 日历

  private calendar(meals: MealsReply): HTMLElement {
    const card = el("div", "meal-card meal-cal");
    const [year, month] = this.shown.split("-").map(Number);
    const { first, last } = cycleRange(this.shown);
    const slash = (d: string): string => d.replaceAll("-", "/").slice(5);
    const head = el("div", "meal-cal-head");
    const titleBox = el("div", "meal-cal-title");
    titleBox.append(
      el("div", "meal-cal-title__main", tr("{p1} 年 {p2} 月", { p1: year, p2: month })),
      el("div", "meal-cal-title__range", tr("周期 {p1} – {p2}", { p1: slash(first), p2: slash(last) })),
    );
    const badge = el(
      "span",
      "meal-cal-badge",
      tr("可改 {p1} 天", { p1: scopeDays(meals.days, "cycle", this.today()).length }),
    );
    head.append(titleBox, badge);

    const grid = el("div", "meal-grid");
    grid.setAttribute("role", "group");
    for (const name of [tr("一"), tr("二"), tr("三"), tr("四"), tr("五"), tr("六"), tr("日")])
      grid.append(el("span", "meal-week", name));
    const byDate = new Map(meals.days.map((d) => [d.date, d]));
    for (const { date, inside } of cycleCells(this.shown)) {
      const day = inside ? byDate.get(date) : undefined;
      grid.append(day ? this.cell(day) : el("span", "meal-day outside", date.slice(8)));
    }
    card.append(head, grid);
    return card;
  }

  private cell(day: MealDay): HTMLElement {
    const kind = dayKind(day);
    const on = wanted(day, this.drafts);
    const changed = this.drafts.has(day.date);
    const cell = button("meal-day", "");
    cell.dataset.key = day.date;
    cell.dataset.kind = kind;
    cell.classList.toggle("on", on);
    cell.classList.toggle("changed", changed);
    cell.classList.toggle("today", day.date === this.today());

    const top = el("div", "meal-day__top");
    top.append(el("span", "meal-day__date", day.date.slice(8)));
    if (day.date === this.today()) top.append(el("span", "meal-day__today", tr("今天")));
    cell.append(top);

    const status = el("span", "meal-day__pill");
    if (kind === "locked") status.append(icon("lock", { size: 14 }));
    else status.append(icon(cellIcon(kind, on), { size: 14 }));
    status.append(el("span", "", kindLabel(kind, on)));
    cell.append(status);

    const state = [on ? tr("已订") : tr("未订"), changed ? tr("未提交") : "", day.reason].filter(Boolean).join(" · ");
    cell.setAttribute("aria-label", `${day.date} ${state}`);
    cell.setAttribute("aria-pressed", String(on));
    cell.title = state;
    if (kind !== "open") {
      // 不用 disabled：点一下能看到「为什么不能改」。
      cell.setAttribute("aria-disabled", "true");
      cell.onclick = () => this.say("bad", `${day.date} ${day.reason || tr("这天不能改")}`);
      return cell;
    }
    cell.onclick = () => {
      if (this.frozen()) return;
      setDraft(this.drafts, day, !on);
      this.say("", "");
      this.paint();
    };
    return cell;
  }

  /** 正在提交、或翻页回包还没到（手上的格子马上要换掉）时不接受修改。 */
  private frozen(): boolean {
    return Boolean(this.sending) || this.cycle !== this.shown;
  }

  // ---------------------------------------------------------------- 批量与提交

  /** 底部玻璃条：左边批量菜单按钮，右边未提交计数 + 主按钮。 */
  private dock(meals: MealsReply): HTMLElement {
    const bar = el("div", "meal-dock");
    const batch = el("div", "meal-batch");
    batch.append(this.batchButton("week", meals.days), this.batchButton("cycle", meals.days));

    const side = el("div", "meal-dock__side");
    if (this.sending) {
      const progress = el("div", "meal-progress");
      progress.append(el("span", "meal-spinner"), el("span", "", this.sending));
      side.append(progress);
    } else if (this.drafts.size) {
      const label = el("span", "meal-dock__hint", tr("{p1} 天待提交", { p1: this.drafts.size }));
      const undo = button("btn ghost meal-undo", tr("撤销"));
      undo.dataset.key = "undo";
      undo.onclick = () => {
        this.drafts.clear();
        this.paint();
      };
      side.append(label, undo);
    } else {
      side.append(el("span", "meal-dock__clean", tr("已全部同步")));
    }
    const submit = button("btn primary meal-submit", this.sending || tr("提交"));
    submit.dataset.key = "submit";
    submit.disabled = !this.drafts.size || Boolean(this.sending);
    submit.onclick = () => void this.submit();
    side.append(submit);
    bar.append(batch, side);
    return bar;
  }

  private batchButton(scope: Scope, all: MealDay[]): HTMLElement {
    const days = scopeDays(all, scope, this.today());
    const order = !allOrdered(days, this.drafts);
    const text = batchText(scope, order);
    const b = button("btn meal-batch-btn", text.title);
    b.dataset.key = scope;
    b.disabled = !days.length || Boolean(this.sending);
    b.onclick = async () => {
      const ok = await askConfirm({ title: text.title, body: text.body, danger: !order });
      if (!ok || this.disposed || this.frozen() || this.meals?.days !== all) return;
      for (const day of days) setDraft(this.drafts, day, order);
      this.say("", "");
      this.paint();
    };
    return b;
  }

  private async submit(): Promise<void> {
    if (this.frozen()) return;
    const jobs = [...this.drafts].sort(([a], [b]) => a.localeCompare(b));
    const add = jobs.filter(([, ordered]) => ordered).map(([date]) => date);
    const drop = jobs.filter(([, ordered]) => !ordered).map(([date]) => date);
    const ok = await confirmMealSubmit({ add, drop });
    if (!ok || this.disposed || this.frozen()) return;
    await this.send(jobs);
  }

  /** 逐天发。某天被拒就记下原因接着发；网络或登录出了问题就停，剩下的留在草稿里。 */
  private async send(jobs: [string, boolean][]): Promise<void> {
    const failed: string[] = [];
    let done = 0;
    for (const [i, [date, ordered]] of jobs.entries()) {
      this.sending = tr("提交中 {p1}/{p2}…", { p1: i + 1, p2: jobs.length });
      this.paint();
      try {
        await postMeal("set", { date, ordered });
        done++;
        this.settle(date, ordered);
      } catch (err) {
        failed.push(errText(err).includes(date) ? errText(err) : `${date} ${errText(err)}`);
        if ((err as { code?: string }).code !== "meal_refused") break;
        this.drafts.delete(date);
      }
    }
    this.sending = "";
    const fresh = await this.load();
    if (this.disposed) return;
    const said = done ? tr("订餐提交成功：{p1} 天", { p1: done }) : "";
    const stale = fresh ? "" : tr("最新状态没有取到，请点刷新核对。");
    const trouble = [...failed, stale].filter(Boolean);
    this.say(trouble.length ? "bad" : "ok", [said, ...trouble].filter(Boolean).join("\n"));
  }

  /** 这天已由订餐系统确认：就算之后重新拉失败，页面也不会退回旧状态。 */
  private settle(date: string, ordered: boolean): void {
    const day = this.meals?.days.find((d) => d.date === date);
    if (day) day.ordered = ordered;
    this.drafts.delete(date);
  }

  // ---------------------------------------------------------------- 兜底

  /** 回包认不出每天的状态：原话照登，订 / 退仍然能用。 */
  private fallback(text: string): HTMLElement {
    const wrap = el("div", "meal-card meal-fallback");
    wrap.append(el("div", "meal-fallback__title", tr("订餐系统返回了未识别的格式，可手动按日期订 / 退：")));
    const bar = el("div", "meal-fallback__bar");
    const date = input("date", this.today());
    date.classList.add("meal-date");
    const add = (cls: string, label: string, ordered: boolean): void => {
      const b = button(cls, label);
      b.disabled = Boolean(this.sending);
      b.onclick = async () => {
        const day = date.value;
        if (!day || this.frozen()) return;
        const ok = await askConfirm({ title: tr("确认订餐"), body: `${day} ${label}`, ok: tr("确认提交") });
        if (ok && !this.disposed && !this.frozen()) await this.send([[day, ordered]]);
      };
      bar.append(b);
    };
    bar.append(date);
    add("btn primary", tr("订餐"), true);
    add("btn", tr("退餐"), false);
    wrap.append(bar, el("pre", "meal-raw", text));
    return wrap;
  }
}

function cellIcon(kind: DayKind, on: boolean): IconName {
  if (kind === "rest" || kind === "closed") return "box-off";
  return on ? "box-check" : "box-empty";
}

function kindLabel(kind: DayKind, on: boolean): string {
  if (kind === "locked") return tr("已锁定");
  if (kind === "rest" || kind === "closed") return tr("不可订");
  return on ? tr("已订") : tr("未订");
}

function iconButton(name: IconName, label: string, key: string, run: () => void): HTMLButtonElement {
  const b = button("meal-icon-btn", "");
  b.dataset.key = key;
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(icon(name, { size: 16 }));
  b.onclick = run;
  return b;
}

function pill(name: IconName, text: string, title: string): HTMLElement {
  const node = el("span", "meal-pill");
  node.title = title;
  node.append(icon(name, { size: 14 }), el("span", "", text));
  return node;
}

function tag(tone: string, label: string): HTMLElement {
  const node = el("span", "meal-tag");
  node.dataset.tone = tone;
  node.append(el("span", "meal-tag__dot"), label);
  return node;
}

function batchText(scope: Scope, order: boolean): { title: string; body: string } {
  if (scope === "cycle")
    return order
      ? { title: tr("本月全订"), body: tr("确定要将本月的所有可订餐工作日设为订餐吗？") }
      : { title: tr("本月全不订"), body: tr("确定要取消本月所有可订餐工作日的订餐吗？") };
  return order
    ? { title: tr("本周全订"), body: tr("确定要将本周所有可订餐工作日设为订餐吗？") }
    : { title: tr("本周全不订"), body: tr("确定要取消本周所有可订餐工作日的订餐吗？") };
}
