/**
 * 设置 → 连接与设置 →「存储位置」（D658）。
 *
 * 一张卡讲一件事：现在在哪、占多少、搬到哪一步。整个过程两次停下来等人 —— 选目录、挑时间切换；
 * 其余时候只看进度。切换那十几秒 WS 会断，进度靠轮询 `/api/storage` 接着看（那时答话的是搬家模式的脑）。
 */
import "./storage-pane.css";
import type { StorageCheck, StorageSnapshot } from "../../bridge/src/storage/protocol.ts";
import { req } from "./api.ts";
import { formatBytes } from "./bytes.ts";
import { createEl as el } from "./chat.ts";
import { askConfirm } from "./confirm.ts";
import { mountDirPicker } from "./dirpicker.ts";
import { tr } from "./i18n/index.ts";
import { stCards, stRow, stSection } from "./st-kit.ts";
import {
  diskOf,
  groupName,
  isBusy,
  leftText,
  percentOf,
  secondsLeft,
  shapeOf,
  storageError,
  switchFailure,
} from "./storage-model.ts";

const POLL_MS = 700;

type Action = "start" | "cancel" | "switch" | "purge";

const post = <T>(action: string, dir?: string | null): Promise<T> =>
  req<T>(`/api/storage/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(dir === undefined ? {} : { dir }),
  });

function button(label: string, run: () => void, cls = ""): HTMLButtonElement {
  const btn = el("button", `btn${cls ? ` ${cls}` : ""}`, label);
  btn.type = "button";
  btn.onclick = run;
  return btn;
}

export interface StorageHost {
  flashToast(text: string, bad: boolean, ms: number): void;
}

export class StoragePane {
  /** 一直是同一个节点：设置页自己会重画（隧道开关、换页签），重画时把它挂回去就行，选到一半的目录不会丢。 */
  readonly root = el("div", "sto");
  private readonly cards = el("div");
  private readonly panel = el("div", "settings-panel");
  private readonly extra = el("div");
  private readonly host: StorageHost;
  private snap: StorageSnapshot | null = null;
  private shape = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 正在选目录：选择器活在这个节点里，轮询重画时原样留着。 */
  private chooser: HTMLElement | null = null;
  private live: { fill: HTMLElement; bar: HTMLElement; meta: HTMLElement } | null = null;
  private sending = false;

  constructor(host: StorageHost) {
    this.host = host;
    this.panel.append(el("div", "empty", tr("读取中…")));
    this.root.append(this.cards, this.panel, this.extra);
  }

  /** 设置页每次画到这一格都会叫一下。没露在外面就什么也不问（统计占用要起一个子进程）。 */
  show(): HTMLElement {
    requestAnimationFrame(() => {
      if (this.visible()) void this.refresh();
    });
    return this.root;
  }

  private visible(): boolean {
    return this.root.getClientRects().length > 0;
  }

  /** 说一句话。用浮条：设置面板自己没有放提示的那一格，切换完那一下页面又可能停在任何地方。 */
  private say(text: string, bad = false): void {
    this.host.flashToast(text, bad, 8000);
  }

  private async refresh(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // 断一下就接着问：切换时两个脑交接的那一秒没人答话，复制途中也可能撞上重启；进度条停在原处就好。
    const got = await req<StorageSnapshot>("/api/storage").catch((err: unknown) => {
      if (!this.snap) this.panel.replaceChildren(el("div", "notice warn", storageError(err)));
      return null;
    });
    if (got) this.apply(got);
    if (this.snap && isBusy(this.snap) && this.visible()) this.timer = setTimeout(() => void this.refresh(), POLL_MS);
  }

  private apply(snap: StorageSnapshot): void {
    const before = this.snap;
    this.snap = snap;
    const shape = shapeOf(snap);
    if (shape !== this.shape) {
      this.shape = shape;
      this.paint(snap);
    }
    this.paintProgress(snap);
    if (before?.phase === "switching" && snap.phase !== "switching") this.announce(snap);
  }

  /** 切换完的那一下：说清楚搬成没有。 */
  private announce(snap: StorageSnapshot): void {
    const last = snap.last;
    if (!last) return;
    const failed = switchFailure(last);
    if (failed) this.say(failed, true);
    else if (last.failure) this.say(storageError(last.failure), true);
    else if (last.stuck.length) this.say(tr("搬好了，还有 {p1} 个目录没搬过去", { p1: last.stuck.length }), true);
    else this.say(tr("搬好了，现在的数据在 {p1}", { p1: snap.base ?? snap.home }));
  }

  private async act(action: Action, dir?: string | null): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      this.apply(await post<StorageSnapshot>(action, dir));
    } catch (err) {
      this.say(storageError(err), true);
    } finally {
      this.sending = false;
    }
    void this.refresh();
  }

  // ---------------------------------------------------------------- 画

  private paint(snap: StorageSnapshot): void {
    const where = snap.base ?? snap.home;
    this.cards.replaceChildren(this.cardRow(snap, where));
    // 正在选目录就不动这一块：重挂一次节点，路径框的焦点和列表的滚动位置就都没了。
    const choosing = this.chooser !== null && snap.phase === "idle";
    if (!choosing || !this.panel.contains(this.chooser)) {
      this.live = null;
      if (!choosing) this.chooser = null;
      const job = this.chooser ?? this.jobBlock(snap);
      this.panel.replaceChildren(this.placeRow(snap, where), ...(job ? [job] : []), ...this.leftovers(snap));
    }
    this.extra.replaceChildren(
      ...this.usageBlock(snap),
      el(
        "div",
        "st-note",
        tr("只搬会长大的数据。口令、密钥和各种开关一直留在你的用户目录里（{p1}）；pi 自己的会话记录不归这里管。", {
          p1: snap.home,
        }),
      ),
    );
  }

  private cardRow(snap: StorageSnapshot, where: string): HTMLElement {
    const usage = snap.usage;
    return stCards([
      { label: tr("现在的位置"), value: diskOf(where), sub: snap.base ? tr("自己选的位置") : tr("默认位置") },
      {
        label: tr("占用"),
        value: usage ? formatBytes(usage.bytes) : "–",
        sub: usage ? tr("{p1} 个文件", { p1: usage.files.toLocaleString() }) : tr("正在统计…"),
      },
      { label: tr("这块盘还剩"), value: snap.free === null ? "–" : formatBytes(snap.free), sub: diskOf(where) },
    ]);
  }

  private placeRow(snap: StorageSnapshot, where: string): HTMLElement {
    const idle = snap.phase === "idle" && !this.chooser;
    const buttons: HTMLElement[] = [];
    if (idle && snap.base) buttons.push(button(tr("搬回默认位置"), () => void this.act("start", null), "ghost"));
    if (idle) buttons.push(button(tr("换个位置…"), () => this.choose()));
    const row = stRow(tr("存储位置"), tr("索引、上下文日志、用例产物、附件、笔记、内网通收件箱都放在这里"), buttons);
    const path = el("div", "sto-path", where);
    path.title = where;
    row.append(path);
    return row;
  }

  /** 搬到哪一步，就只给这一步能做的事。 */
  private jobBlock(snap: StorageSnapshot): HTMLElement | null {
    const to = snap.target ?? tr("默认位置");
    const drop = button(tr("放弃，删掉副本"), () => void this.discard(), "ghost");
    switch (snap.phase) {
      case "copying":
        return this.job({
          title: tr("正在复制到 {p1}", { p1: to }),
          note: tr("复制期间照常用，会话不受影响。"),
          progress: true,
          buttons: [button(tr("停止"), () => void this.discard(), "ghost")],
        });
      case "interrupted":
        return this.job({
          title: tr("复制停在半路了"),
          note: tr("已经复制过的不用重来，接着复制只补剩下的。"),
          bad: snap.failure ? storageError(snap.failure) : "",
          buttons: [drop, button(tr("接着复制"), () => void this.act("start", snap.target ?? null), "primary")],
        });
      case "copied":
        return this.job({
          title: tr("已经复制好了，还差最后一步"),
          note: tr("切换要停一下服务，一般十几秒。挑个空闲的时候再点；在这之前新产生的数据会自动补上。"),
          bad: switchFailure(snap.last),
          buttons: [drop, button(tr("停下来切换"), () => void this.confirmSwitch(), "primary")],
        });
      case "switching":
        return this.job({
          title: tr("正在切换到 {p1}", { p1: to }),
          note: tr("页面会断开一会儿，做完自己接上。别关机。"),
          progress: true,
        });
      case "purging":
        return this.job({ title: tr("正在删除"), note: tr("可以关掉这一页，它会在后台删完。"), progress: true });
      case "idle":
        return snap.failure ? this.job({ title: tr("上一步没做成"), bad: storageError(snap.failure) }) : null;
    }
  }

  private job(o: {
    title: string;
    note?: string;
    /** 出了什么问题（红字），没有就不画。 */
    bad?: string;
    progress?: boolean;
    buttons?: HTMLElement[];
  }): HTMLElement {
    const box = el("div", "sto-job");
    const text = el("div", "sto-job__text");
    text.append(el("div", "sto-job__title", o.title));
    if (o.progress) {
      const bar = el("div", "sto-bar");
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-label", o.title);
      const fill = el("div", "sto-bar__fill");
      bar.append(fill);
      const meta = el("div", "sto-job__meta");
      text.append(bar, meta);
      this.live = { bar, fill, meta };
    }
    if (o.note) text.append(el("div", "sto-job__note", o.note));
    if (o.bad) text.append(el("div", "sto-job__note bad", o.bad));
    if (this.snap?.aclOk === false && this.snap.target !== undefined)
      text.append(
        el(
          "div",
          "sto-job__note bad",
          tr("那块盘不支持权限控制（exFAT / FAT），这台电脑上的其他账号也读得到这些数据。"),
        ),
      );
    box.append(text);
    if (o.buttons?.length) {
      const ctl = el("div", "sto-job__ctl");
      ctl.append(...o.buttons);
      box.append(ctl);
    }
    return box;
  }

  /** 只改数字和宽度，不换节点。 */
  private paintProgress(snap: StorageSnapshot): void {
    const live = this.live;
    if (!live) return;
    const p = snap.progress;
    const percent = percentOf(p);
    live.bar.classList.toggle("idle", percent === null);
    live.fill.style.width = `${percent ?? 0}%`;
    if (percent === null) live.bar.removeAttribute("aria-valuenow");
    else live.bar.setAttribute("aria-valuenow", String(percent));
    if (!p || percent === null) {
      live.meta.textContent = p?.step === "stopping" ? tr("正在等会话退出…") : tr("正在清点文件…");
      return;
    }
    const parts = [`${percent}%`, `${formatBytes(Math.min(p.bytes, p.totalBytes))} / ${formatBytes(p.totalBytes)}`];
    const left = leftText(secondsLeft(p, snap.now));
    if (left) parts.push(left);
    live.meta.textContent = parts.join(" · ");
  }

  /** 搬完之后还留着的尾巴：旧数据、没搬过去的目录。 */
  private leftovers(snap: StorageSnapshot): HTMLElement[] {
    if (snap.phase !== "idle") return [];
    const rows: HTMLElement[] = [];
    if (snap.stray.length) {
      rows.push(
        stRow(
          tr("还有 {p1} 个目录没搬过去", { p1: snap.stray.length }),
          tr("{p1}：搬的时候正被别的程序占着。关掉占用它的程序再试。", { p1: snap.stray.join(", ") }),
          button(tr("再试一次"), () => void this.act("start", snap.base)),
        ),
      );
    }
    if (snap.old) {
      const size = snap.old.bytes ? formatBytes(snap.old.bytes) : tr("正在统计…");
      const row = stRow(
        tr("旧数据还没删：{p1}", { p1: size }),
        tr("原来那份还留着，以防万一。用一阵没问题就可以删掉，空间这时才真的腾出来。"),
        button(tr("删除旧数据"), () => void this.confirmPurge(snap), "danger"),
      );
      row.append(el("div", "sto-path", snap.old.paths.join("\n")));
      rows.push(row);
    }
    return rows;
  }

  private usageBlock(snap: StorageSnapshot): HTMLElement[] {
    if (!snap.usage?.groups.length) return [];
    const top = snap.usage.groups[0].bytes;
    const list = el("div", "settings-panel sto-use");
    for (const row of snap.usage.groups) {
      const track = el("div", "sto-bar");
      const fill = el("div", "sto-bar__fill");
      fill.style.width = `${Math.max(1, Math.round((row.bytes / top) * 100))}%`;
      track.append(fill);
      list.append(
        el("div", "sto-use__name", groupName(row.group)),
        track,
        el("div", "sto-use__size", formatBytes(row.bytes)),
      );
    }
    return [stSection(tr("占用明细")), list];
  }

  // ---------------------------------------------------------------- 选目录

  private choose(): void {
    const box = el("div", "sto-choose");
    const host = el("div", "sto-choose__list");
    const note = el("div", "sto-choose__note", tr("先挑一块盘，或者直接输入路径。"));
    note.setAttribute("aria-live", "polite");
    const ok = button(tr("开始复制"), () => void this.begin(picked), "primary");
    ok.disabled = true;
    const foot = el("div", "sto-choose__foot");
    foot.append(
      note,
      button(tr("取消"), () => this.closeChooser(), "ghost"),
      ok,
    );
    box.append(host, foot);

    let picked = "";
    let seq = 0;
    /** 每走进一个目录就问一次桥：会放在哪、够不够、行不行。旧的回包不许盖掉新的。 */
    const look = async (dir: string): Promise<void> => {
      const mine = ++seq;
      picked = "";
      ok.disabled = true;
      note.classList.remove("bad");
      if (!dir) {
        note.textContent = tr("先挑一块盘，或者直接输入路径。");
        return;
      }
      try {
        const got = await post<StorageCheck>("check", dir);
        if (mine !== seq) return;
        picked = dir;
        ok.disabled = false;
        note.textContent =
          got.needBytes === null
            ? tr("会放在 {p1} · 那块盘还剩 {p2}", { p1: got.base, p2: formatBytes(got.free) })
            : tr("会放在 {p1} · 要 {p2}，那块盘还剩 {p3}", {
                p1: got.base,
                p2: formatBytes(got.needBytes),
                p3: formatBytes(got.free),
              });
      } catch (err) {
        if (mine !== seq) return;
        note.classList.add("bad");
        note.textContent = storageError(err);
      }
    };
    mountDirPicker(host, { start: "", files: false, pathBox: true, onState: (state) => void look(state.path) });
    this.chooser = box;
    this.repaint();
  }

  private closeChooser(): void {
    this.chooser = null;
    this.repaint();
  }

  private repaint(): void {
    if (this.snap) this.paint(this.snap);
  }

  private async begin(dir: string): Promise<void> {
    if (!dir || this.sending) return;
    this.sending = true;
    try {
      const snap = await post<StorageSnapshot>("start", dir);
      this.chooser = null;
      this.apply(snap);
    } catch (err) {
      this.say(storageError(err), true);
    } finally {
      this.sending = false;
    }
    void this.refresh();
  }

  // ---------------------------------------------------------------- 确认

  private async confirmSwitch(): Promise<void> {
    // 等切换时页面不轮询，画面上的可能是很久以前的：现问一次，别对着刚跑起来的会话说「没有会话在跑」。
    let snap: StorageSnapshot;
    try {
      snap = await req<StorageSnapshot>("/api/storage");
    } catch (err) {
      return this.say(storageError(err), true);
    }
    this.apply(snap);
    if (snap.phase !== "copied") return;
    const lines = [
      snap.busy.running > 0
        ? tr("有 {p1} 个会话正在跑，这一轮会被打断；历史都在，切完接着说就行。", { p1: snap.busy.running })
        : tr("现在没有会话在跑，正合适。"),
    ];
    if (!snap.respawn) lines.push(tr("这份服务停下后不会自己起来：切换要等你手动再启动一次，启动时会先把它做完。"));
    const ok = await askConfirm({ title: tr("停下来切换？"), body: lines.join("\n"), ok: tr("停下来切换") });
    if (ok) await this.act("switch");
  }

  private async confirmPurge(snap: StorageSnapshot): Promise<void> {
    const ok = await askConfirm({
      title: tr("删除旧数据？"),
      body: tr("删掉之后，{p1} 里就是唯一的一份了。", { p1: snap.base ?? snap.home }),
      ok: tr("删除旧数据"),
      danger: true,
    });
    if (ok) await this.act("purge");
  }

  private async discard(): Promise<void> {
    const ok = await askConfirm({
      title: tr("不搬了？"),
      body: tr("已经复制过去的副本会删掉，现在用着的数据不受影响。"),
      ok: tr("放弃，删掉副本"),
      danger: true,
    });
    if (ok) await this.act("cancel");
  }
}
