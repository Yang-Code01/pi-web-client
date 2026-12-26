/**
 * 本机管理 · 订餐分区：照着公司订餐系统的「我的订餐」页做。
 *
 * 点日期只是**暂存**，「本月 / 本周全订」也是；「提交」弹框确认之后才逐天发出去。
 * 登录、存密码、跟订餐系统说话都在桥那边（`bridge/src/meal.ts`），密码不会回到页面。
 * 改没改成一律以订餐系统的回话为准：提交完重新拉一遍，被拒的那天原样显示原因。
 */
import { req } from "./api.ts";
import { createEl as el } from "./chat.ts";
import { askConfirm } from "./confirm.ts";
import { errText, tr } from "./i18n/index.ts";
import { icon, type IconName } from "./icons.ts";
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
import { button, input, mealSetupForm, postMeal, type MealStatus } from "./sys-meal-setup.ts";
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
  private readonly notice = el("div", "sys-hint sys-rms-notice meal-notice", "");
  private readonly body = el("div", "meal");
  private status: MealStatus | null = null;
  private meals: MealsReply | null = null;
  private readonly drafts: Drafts = new Map();
  /** 想看的周期；`shown` 是手上数据所在的周期，翻页回包没到时两者不同。 */
  private cycle = cycleOf(localToday());
  private shown = "";
  private setup = false;
  /** 提交进度文字；非空就是正在提交，期间什么都不许改。 */
  private sending = "";
  private disposed = false;
  /** 连点翻页时只认最后一次的回包。 */
  private seq = 0;

  constructor(pane: HTMLElement) {
    this.notice.setAttribute("role", "status");
    this.say("", tr("读取中…"));
    pane.append(this.notice, this.body);
  }

  dispose(): void {
    this.disposed = true;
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
    this.notice.dataset.tone = tone;
    this.notice.textContent = text;
    this.notice.hidden = !text;
  }

  /** 拉一个周期。旧内容一直留着，拿到新的才换；拉不到就退回原来的周期。返回拉到没有。 */
  private async load(): Promise<boolean> {
    const mine = ++this.seq;
    const cycle = this.cycle;
    let ok = false;
    try {
      const next = await req<MealsReply>(`/api/sys/meal/list?cycle=${cycle}`);
      if (mine !== this.seq || this.disposed) return false;
      this.meals = next;
      this.shown = cycle;
      pruneDrafts(this.drafts, next.days);
      this.say("", "");
      ok = true;
    } catch (err) {
      if (mine !== this.seq || this.disposed) return false;
      if (this.shown) this.cycle = this.shown;
      this.say("bad", errText(err));
    }
    // 表单正填到一半时别重画。
    if (!this.setup) this.paint();
    return ok;
  }

  private paint(): void {
    if (this.disposed) return;
    // 整块重画会丢焦点；键盘用户按完一天要能接着按下一天。
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined;
    this.body.replaceChildren(...(this.setup ? [this.setupForm()] : this.page()));
    if (focused) this.body.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus();
  }

  // ---------------------------------------------------------------- 设置

  private openSetup(): void {
    this.setup = true;
    this.say("", "");
    this.paint();
  }

  private setupForm(): HTMLElement {
    return mealSetupForm({
      status: this.status,
      saved: (status) => {
        this.status = status;
        // 可能换了人：旧数据和没提交的修改都不能留。
        this.meals = null;
        this.shown = "";
        this.drafts.clear();
        this.closeSetup();
      },
      cancel: () => this.closeSetup(),
      fail: (text) => this.say("bad", text),
    });
  }

  private closeSetup(): void {
    this.setup = false;
    this.say("", this.meals ? "" : tr("读取中…"));
    this.paint();
    if (!this.meals) void this.load();
  }

  // ---------------------------------------------------------------- 页面

  private page(): HTMLElement[] {
    const { meals } = this;
    if (!meals) return [this.header(null)];
    if (!meals.days.length) return [this.header(meals), this.fallback(meals.text)];
    return [this.header(meals), this.stats(meals.days), this.calendar(meals), this.footer(meals)];
  }

  private today(): string {
    return this.meals?.today ?? localToday();
  }

  /** 位置、周期、翻页。 */
  private header(meals: MealsReply | null): HTMLElement {
    const bar = el("div", "meal-card meal-head");
    const { first, last } = cycleRange(this.shown || this.cycle);
    const slash = (d: string): string => d.replaceAll("-", "/");
    if (meals && meals.room !== null) bar.append(info(tr("当前位置"), meals.room || tr("未分配房间")));
    bar.append(info(tr("订餐周期"), `${slash(first)}-${slash(last)}`));
    if (meals?.deadline) bar.append(info(tr("当天截止"), meals.deadline));

    const nav = el("div", "meal-nav");
    const add = (key: string, label: string, run: () => void, cls = "btn"): void => {
      const b = button(cls, label);
      b.dataset.key = key;
      b.disabled = Boolean(this.sending);
      b.onclick = run;
      nav.append(b);
    };
    add("prev", tr("上月"), () => void this.go(shiftCycle(this.cycle, -1)));
    add("now", tr("本月"), () => void this.go(cycleOf(this.today())));
    add("next", tr("下月"), () => void this.go(shiftCycle(this.cycle, 1)));
    add("reload", tr("刷新"), () => void this.go(this.cycle));
    add("account", tr("账号设置"), () => this.openSetup(), "btn ghost");
    bar.append(nav);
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

  private stats(days: MealDay[]): HTMLElement {
    const { ordered, notOrdered, rate } = statsOf(days, this.drafts);
    const row = el("div", "meal-stats");
    row.append(
      stat("ordered", "box-check", tr("本月已订餐"), tr("{p1} 天", { p1: ordered })),
      stat("missing", "box-empty", tr("本月未订餐"), tr("{p1} 天", { p1: notOrdered })),
      stat("rate", "pie", tr("本月订餐率"), `${rate}%`),
    );
    return row;
  }

  // ---------------------------------------------------------------- 日历

  private calendar(meals: MealsReply): HTMLElement {
    const card = el("div", "meal-card");
    const head = el("div", "meal-cal-head");
    const legend = el("div", "meal-legend");
    legend.append(
      tag("ordered", "box-check", tr("已选择（可修改）")),
      tag("missing", "box-empty", tr("未订餐（可修改）")),
      tag("off", "box-off", tr("不可订餐")),
      tag("locked", "lock", tr("已锁定")),
    );
    head.append(el("span", "meal-title", tr("订餐日历")), legend);

    const [year, month] = this.shown.split("-").map(Number);
    const grid = el("div", "meal-grid");
    for (const name of [tr("一"), tr("二"), tr("三"), tr("四"), tr("五"), tr("六"), tr("日")])
      grid.append(el("span", "meal-week", name));
    const byDate = new Map(meals.days.map((d) => [d.date, d]));
    for (const { date, inside } of cycleCells(this.shown)) {
      const day = inside ? byDate.get(date) : undefined;
      grid.append(day ? this.cell(day) : el("span", "meal-day outside", date.slice(8)));
    }
    card.append(head, el("div", "meal-month", tr("{p1} 年 {p2} 月", { p1: year, p2: month })), grid);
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
    cell.append(el("span", "meal-day__date", day.date.slice(8)), icon(cellIcon(kind, on), { size: 18 }));
    if (kind === "locked") cell.append(icon("lock", { size: 14, cls: "meal-day__lock" }));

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

  private footer(meals: MealsReply): HTMLElement {
    const bar = el("div", "meal-card meal-foot");
    bar.append(this.batchButton("cycle", meals.days), this.batchButton("week", meals.days));
    const hint = this.sending || (this.drafts.size ? tr("订餐状态已修改，请提交！") : "");
    const submit = button("btn primary", tr("提交"));
    submit.dataset.key = "submit";
    submit.disabled = !this.drafts.size || Boolean(this.sending);
    submit.onclick = () => void this.submit();
    bar.append(el("span", "meal-foot__hint", hint), submit);
    return bar;
  }

  private batchButton(scope: Scope, all: MealDay[]): HTMLElement {
    const days = scopeDays(all, scope, this.today());
    const order = !allOrdered(days, this.drafts);
    const text = batchText(scope, order);
    const b = button(order ? "btn" : "btn danger", text.title);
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
    const ok = await askConfirm({
      title: tr("确认订餐"),
      body: [
        tr("本次提交，将产生下列的更新变化，请确认。"),
        `${tr("新增订餐：{p1} 天", { p1: add.length })}${dateList(add)}`,
        `${tr("取消订餐：{p1} 天", { p1: drop.length })}${dateList(drop)}`,
      ].join("\n"),
      ok: tr("确认提交"),
    });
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
    const wrap = el("div", "");
    const bar = el("div", "sys-toolbar");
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
  if (kind === "rest") return "box-off";
  return on ? "box-check" : "box-empty";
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

/** ` (12/28, 12/29)`；没有就空。 */
function dateList(dates: string[]): string {
  return dates.length ? ` (${dates.map((d) => d.slice(5).replace("-", "/")).join(", ")})` : "";
}

function info(label: string, value: string): HTMLElement {
  const node = el("div", "meal-info");
  node.append(el("span", "meal-info__label", label), el("span", "meal-info__value", value));
  return node;
}

function stat(tone: string, name: IconName, label: string, value: string): HTMLElement {
  const card = el("div", "meal-card meal-stat");
  card.dataset.tone = tone;
  const mark = el("span", "meal-stat__icon", "");
  mark.append(icon(name, { size: 18 }));
  const text = el("div", "");
  text.append(el("div", "meal-stat__label", label), el("div", "meal-stat__value", value));
  card.append(mark, text);
  return card;
}

function tag(tone: string, name: IconName, label: string): HTMLElement {
  const node = el("span", "meal-tag", "");
  node.dataset.tone = tone;
  node.append(icon(name, { size: 14 }), label);
  return node;
}
