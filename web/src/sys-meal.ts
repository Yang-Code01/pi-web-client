/**
 * 本机管理 · 订餐分区。
 *
 * 第一次填 MCP 地址、工号、密码；之后打开就是当前周期的日历，点一天就订 / 退。
 * 登录、存密码、跟订餐系统说话都在桥那边（`bridge/src/meal.ts`），密码不会回到页面。
 * 改没改成一律以订餐系统的回话为准：成功后重新拉一遍，被拒就原样显示原因。
 */
import { req } from "./api.ts";
import { createEl as el } from "./chat.ts";
import { errText, tr } from "./i18n/index.ts";
import { cycleCells, cycleOf, localToday, shiftCycle } from "./sys-meal-model.ts";
import "./sys-meal.css";

interface MealStatus {
  url: string;
  userCode: string;
  hasPassword: boolean;
}

interface MealDay {
  date: string;
  ordered: boolean;
  editable: boolean | null;
  reason: string;
}

interface MealsReply {
  days: MealDay[];
  text: string;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return req<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function paintMeal(pane: HTMLElement): { dispose: () => void; refresh: () => void } {
  const page = new MealPage(pane);
  void page.start();
  return { dispose: () => page.dispose(), refresh: () => void page.start() };
}

class MealPage {
  private readonly notice = el("div", "sys-hint sys-rms-notice", "");
  private readonly body = el("div", "");
  private status: MealStatus | null = null;
  private meals: MealsReply | null = null;
  private cycle = cycleOf(localToday());
  private setup = false;
  private busy = false;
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
    // 正在填设置时别重画，会把填到一半的内容清掉。
    if (this.setup) return;
    try {
      this.status = await req<MealStatus>("/api/sys/meal");
    } catch (err) {
      this.say("bad", errText(err));
      return;
    }
    if (this.disposed) return;
    if (this.status.userCode && this.status.hasPassword) return this.load();
    this.say("", "");
    this.setup = true;
    this.paint();
  }

  private say(tone: "" | "ok" | "bad", text: string): void {
    this.notice.dataset.tone = tone;
    this.notice.textContent = text;
    this.notice.hidden = !text;
  }

  /** 拉一个周期。旧内容一直留着，拿到新的才换。 */
  private async load(done = ""): Promise<void> {
    const mine = ++this.seq;
    try {
      const next = await req<MealsReply>(`/api/sys/meal/list?cycle=${this.cycle}`);
      if (mine !== this.seq || this.disposed) return;
      this.meals = next;
      this.say(done ? "ok" : "", done);
    } catch (err) {
      if (mine !== this.seq || this.disposed) return;
      this.say("bad", done ? `${done} ${errText(err)}` : errText(err));
    }
    this.paint();
  }

  private paint(): void {
    if (this.disposed) return;
    this.body.replaceChildren(...(this.setup ? this.setupForm() : this.calendar()));
  }

  // ---------------------------------------------------------------- 设置

  private setupForm(): HTMLElement[] {
    const url = input("text", this.status?.url ?? "");
    const userCode = input("text", this.status?.userCode ?? "");
    const password = input("password", "");
    // 与 RMS 分区同口径：别让浏览器把本站口令填进来。
    password.autocomplete = "new-password";
    if (this.status?.hasPassword) password.placeholder = tr("密码已存；留空表示不改");
    const form = el("form", "");
    const fields = el("div", "sys-rms-form");
    fields.append(field(tr("MCP 地址"), url), field(tr("工号"), userCode), field(tr("密码"), password));
    const save = button("btn primary", tr("保存并登录"));
    save.type = "submit";
    const bar = el("div", "sys-toolbar");
    bar.append(save);
    if (this.status?.userCode && this.status.hasPassword) {
      const back = button("btn ghost", tr("取消"));
      back.onclick = () => this.closeSetup();
      bar.append(back);
    }
    form.append(fields, bar, el("div", "sys-hint", tr("密码只存在这台电脑上，只用来登录订餐系统。")));
    form.onsubmit = (ev) => {
      ev.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      save.textContent = tr("登录中…");
      void this.saveSetup({ url: url.value, userCode: userCode.value, password: password.value }).finally(() => {
        save.disabled = false;
        save.textContent = tr("保存并登录");
      });
    };
    return [form];
  }

  private async saveSetup(body: Record<string, string>): Promise<void> {
    try {
      this.status = await post<MealStatus>("/api/sys/meal/config", body);
    } catch (err) {
      this.say("bad", errText(err));
      return;
    }
    this.meals = null;
    this.closeSetup();
  }

  private closeSetup(): void {
    this.setup = false;
    this.say("", this.meals ? "" : tr("读取中…"));
    this.paint();
    if (!this.meals) void this.load();
  }

  // ---------------------------------------------------------------- 日历

  private calendar(): HTMLElement[] {
    const today = localToday();
    const parts = [this.toolbar(today)];
    if (this.meals?.days.length) parts.push(this.grid(today, this.meals.days));
    else if (this.meals) parts.push(this.fallback(today, this.meals.text));
    return parts;
  }

  private toolbar(today: string): HTMLElement {
    const bar = el("div", "sys-toolbar");
    const prev = button("btn ghost", "‹");
    prev.setAttribute("aria-label", tr("上个周期"));
    prev.onclick = () => this.turn(-1);
    const next = button("btn ghost", "›");
    next.setAttribute("aria-label", tr("下个周期"));
    next.onclick = () => this.turn(1);
    bar.append(prev, el("span", "sys-rms-state", tr("{p1} 周期", { p1: this.cycle })), next);

    const day = this.meals?.days.find((d) => d.date === today);
    if (day) {
      const quick = button(day.ordered ? "btn" : "btn primary", day.ordered ? tr("今天已订，点此退订") : tr("订今天"));
      quick.disabled = day.editable === false;
      if (day.reason) quick.title = day.reason;
      quick.onclick = () => void this.change(today, !day.ordered);
      bar.append(quick);
    }
    const account = button("btn ghost", tr("账号设置"));
    account.onclick = () => {
      this.setup = true;
      this.say("", "");
      this.paint();
    };
    const count = this.meals?.days.filter((d) => d.ordered).length ?? 0;
    const meta = el("span", "sys-toolbar__meta", this.meals?.days.length ? tr("已订 {p1} 天", { p1: count }) : "");
    bar.append(meta, account);
    return bar;
  }

  private turn(by: number): void {
    this.cycle = shiftCycle(this.cycle, by);
    void this.load();
  }

  private grid(today: string, days: MealDay[]): HTMLElement {
    const byDate = new Map(days.map((d) => [d.date, d]));
    const grid = el("div", "meal-grid");
    for (const name of [tr("一"), tr("二"), tr("三"), tr("四"), tr("五"), tr("六"), tr("日")])
      grid.append(el("span", "meal-week", name));
    // 翻页的回包没到之前，画的还是手上这份数据所在的周期。
    for (const date of cycleCells(cycleOf(days[0].date)))
      grid.append(date ? this.cell(date, byDate.get(date), date === today) : el("span", ""));
    return grid;
  }

  private cell(date: string, day: MealDay | undefined, isToday: boolean): HTMLElement {
    const cell = button("meal-day", "");
    const label = !day ? "" : day.ordered ? tr("已订") : day.editable === false ? tr("不可改") : tr("未订");
    cell.append(el("span", "meal-day__date", date.slice(5).replace("-", "/")), el("span", "meal-day__state", label));
    cell.classList.toggle("on", day?.ordered === true);
    cell.classList.toggle("today", isToday);
    cell.setAttribute("aria-pressed", String(day?.ordered === true));
    if (!day) {
      cell.disabled = true;
      return cell;
    }
    if (day.reason) cell.title = day.reason;
    if (day.editable === false) {
      // 不用 disabled：点一下能看到「为什么不能改」。
      cell.setAttribute("aria-disabled", "true");
      cell.onclick = () => this.say("bad", `${date} ${day.reason || tr("这天不能改")}`);
    } else cell.onclick = () => void this.change(date, !day.ordered);
    return cell;
  }

  /** 回包认不出每天的状态：原话照登，订 / 退仍然能用。 */
  private fallback(today: string, text: string): HTMLElement {
    const wrap = el("div", "");
    const bar = el("div", "sys-toolbar");
    const date = input("date", today);
    date.classList.add("meal-date");
    const order = button("btn primary", tr("订餐"));
    order.onclick = () => void this.change(date.value, true);
    const cancel = button("btn", tr("退餐"));
    cancel.onclick = () => void this.change(date.value, false);
    bar.append(date, order, cancel);
    wrap.append(bar, el("pre", "meal-raw", text));
    return wrap;
  }

  private async change(date: string, ordered: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.body.classList.add("meal-busy");
    try {
      const { text } = await post<{ text: string }>("/api/sys/meal/set", { date, ordered });
      if (this.disposed) return;
      // 回话是 JSON 就别糊给人看。
      const said = text && !/^\s*[{[]/.test(text) ? text : "";
      await this.load(said || (ordered ? tr("{p1} 已订餐", { p1: date }) : tr("{p1} 已退餐", { p1: date })));
    } catch (err) {
      if (!this.disposed) this.say("bad", errText(err));
    } finally {
      this.busy = false;
      this.body.classList.remove("meal-busy");
    }
  }
}

function button(cls: string, text: string): HTMLButtonElement {
  const b = el("button", cls, text);
  b.type = "button";
  return b;
}

function input(type: "text" | "password" | "date", value: string): HTMLInputElement {
  const node = el("input", "sys-input");
  node.type = type;
  node.value = value;
  node.spellcheck = false;
  return node;
}

function field(label: string, node: HTMLInputElement): HTMLElement {
  const wrap = el("label", "sys-rms-field");
  wrap.append(el("span", "sys-rms-field__label", label), node);
  return wrap;
}
