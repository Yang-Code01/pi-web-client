/**
 * 会话管理器（管理 / 垃圾箱两页）：筛选、分组、排序、批量置顶 / 归档 / 删除，以及垃圾箱的还原与彻底删除。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 1 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `SessionManagerHost` 里，
 * 数据项是 getter，搬过来的方法体里的类型收窄照旧成立。`mgrPicked` / `mgrNote` / `mgrRefresh` 是公开字段：
 * 桥的回包（删除 / 还原 / 清空的结果、会话消失）在 App 的 `onMessage` 里处理，要读写它们。
 * `deleteBlocked` / `deleteWhy` 是公开的静态方法：左栏卡片的删除按钮也用。
 */
import { face, icon, type IconName } from "./icons.ts";
import { createEl as el } from "./chat.ts";
import type { DeleteReport, ManageState, SessionState, TrashItem } from "./types.ts";
import type { SessionBadge } from "./session-badge.ts";
import { fmtDate, fmtRelative, fmtTime, tr } from "./i18n/index.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { fmtSize } from "./fmtsize.ts";
import type { SheetHost } from "./sheet-host.ts";
import { type ServerFrameType } from "./frames.ts";

type TimeBucket = "today" | "week" | "older";

interface MgrView {
  q: string;
  origin: "all" | "web" | "cli";
  status: "all" | "active" | "pin" | "normal" | "archived";
  time: "all" | TimeBucket;
  cwd: string;
  group: "none" | "cwd" | "origin" | "status" | "time";
  sort: "updated" | "created" | "name" | "cwd";
  desc: boolean;
}

function defaultMgrView(): MgrView {
  return { q: "", origin: "all", status: "all", time: "all", cwd: "", group: "none", sort: "updated", desc: true };
}

function loadMgrView(): MgrView {
  try {
    const raw = JSON.parse(localStorage.getItem("pi.mgr") ?? "null");
    if (raw && typeof raw === "object") return { ...defaultMgrView(), ...raw };
  } catch {
    /* corrupt or unavailable */
  }
  return defaultMgrView();
}

function loadCollapsedGroups(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem("pi.mgrCollapsed") ?? "[]");
    if (Array.isArray(raw)) return raw.filter((k): k is string => typeof k === "string");
  } catch {
    /* corrupt or unavailable */
  }
  return [];
}

/** 本周 starts on Monday, local time. */
function timeBucket(ts: number): TimeBucket {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  if (ts >= day.getTime()) return "today";
  const monday = new Date(day);
  monday.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return ts >= monday.getTime() ? "week" : "older";
}

/** 会话列表的时间戳：一分钟内「刚刚」，其余交给 Intl（D110）。 */
export function relativeTime(ts: number): string {
  return fmtRelative(ts);
}

export interface SessionManagerHost {
  sheet: SheetHost;
  send(msg: unknown): void;
  /** 写操作先过 step-up（公网页面），过了才执行 `run`。 */
  act(run: () => void): void;
  readonly manage: ManageState;
  readonly sessions: SessionState[];
  /** 垃圾箱，桥上次报的那份。 */
  readonly trash: TrashItem[];
  readonly currentId: string | null;
  pinIds(ids: string[], on: boolean): void;
  archiveIds(ids: string[], on: boolean): void;
  applyRename(id: string, raw: string): void;
  /** 重画左栏会话列表。 */
  renderSessions(): void;
  badgeOf(s: SessionState): SessionBadge | null;
  badgeChip(s: SessionState): HTMLElement | null;
  openFromList(id: string): void;
}

export class SessionManager {
  /** Delete is two-step: the last click arms it, the next one within 4s sends it. */
  private mgr: MgrView = loadMgrView();
  mgrPicked = new Set<string>();
  private mgrCollapsed = new Set<string>(loadCollapsedGroups());
  private mgrRename: { id: string; draft: string } | null = null;
  private mgrDelArm: { key: string; at: number } | null = null;
  /** Which half of the manager sheet is showing: the session list or the bin. */
  private mgrView: "list" | "trash" = "list";
  private mgrTrashPick = new Set<string>();
  /** Outcome of the last delete, shown above the manager's footer (the transcript is behind the sheet). */
  mgrNote = "";
  mgrRefresh: (() => void) | null = null;
  private mgrPainting = false;

  private readonly host: SessionManagerHost;

  constructor(host: SessionManagerHost) {
    this.host = host;
  }

  static deleteBlocked(s: SessionState): boolean {
    // Only a terminal's pi still blocks the button: its pid is not ours, so nothing on this side can
    // hand its lock back. Running / claimed / pending-approval sessions are released by the bridge
    // as part of the delete (sessions.ts trash(): close the turn down first, then move the file).
    return Boolean(s.locked);
  }

  /** Hover copy: why it is greyed out, or what the second click will actually do. */
  static deleteWhy(s: SessionState, armed: boolean, idle: string): string {
    if (s.locked) return tr("终端正在使用这个会话，先在那边退出再删");
    if (armed) return tr("再点一次：移入垃圾箱");
    if (s.running || s.owned || s.approvals > 0) return tr("删除（运行中：先停止这一轮再移入垃圾箱，可还原）");
    return idle;
  }

  private mgrMatches(s: SessionState): boolean {
    const v = this.mgr;
    const archived = this.host.manage.archived.includes(s.id);
    const pinned = this.host.manage.pin.includes(s.id);
    if (v.origin !== "all" && (s.origin === "web" ? "web" : "cli") !== v.origin) return false;
    if (v.status === "pin" && !(pinned && !archived)) return false;
    if (v.status === "normal" && (pinned || archived)) return false;
    if (v.status === "archived" && !archived) return false;
    if (v.status === "active" && archived) return false;
    if (v.time !== "all" && timeBucket(s.updatedAt) !== v.time) return false;
    if (v.cwd && s.cwd !== v.cwd) return false;
    const words = v.q.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) {
      const hay = `${s.name}\n${s.cwd}\n${s.preview ?? ""}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  }

  private mgrCompare(a: SessionState, b: SessionState): number {
    const created = (s: SessionState) => Date.parse(s.startedAt ?? "") || s.updatedAt;
    let d = 0;
    switch (this.mgr.sort) {
      case "updated":
        d = a.updatedAt - b.updatedAt;
        break;
      case "created":
        d = created(a) - created(b);
        break;
      case "name":
        d = (a.name || "").localeCompare(b.name || "", "zh-CN");
        break;
      case "cwd":
        d = a.cwd.localeCompare(b.cwd, "zh-CN") || a.updatedAt - b.updatedAt;
        break;
    }
    return this.mgr.desc ? -d : d;
  }

  /** Groups in display order; "none" is a single headless group. */
  private mgrGroups(list: SessionState[]): { key: string; label: string; items: SessionState[] }[] {
    const g = this.mgr.group;
    if (g === "none") return [{ key: "", label: "", items: list }];
    const keyOf = (s: SessionState): [string, string] => {
      if (g === "cwd") return [`cwd:${s.cwd}`, s.cwd];
      if (g === "origin")
        return s.origin === "web" ? ["origin:web", tr("网页创建")] : ["origin:cli", tr("pi CLI 创建")];
      if (g === "status") {
        if (this.host.manage.archived.includes(s.id)) return ["status:archived", tr("已归档")];
        return this.host.manage.pin.includes(s.id) ? ["status:pin", tr("置顶")] : ["status:normal", tr("普通")];
      }
      const t = timeBucket(s.updatedAt);
      return [`time:${t}`, t === "today" ? tr("今天") : t === "week" ? tr("本周") : tr("更早")];
    };
    const map = new Map<string, { key: string; label: string; items: SessionState[] }>();
    for (const s of list) {
      const [key, label] = keyOf(s);
      let grp = map.get(key);
      if (!grp) map.set(key, (grp = { key, label, items: [] }));
      grp.items.push(s);
    }
    const fixed = [
      "status:pin",
      "status:normal",
      "status:archived",
      "time:today",
      "time:week",
      "time:older",
      "origin:web",
      "origin:cli",
    ];
    const groups = [...map.values()];
    if (g === "cwd") {
      const latest = (x: { items: SessionState[] }) => Math.max(...x.items.map((s) => s.updatedAt));
      groups.sort((a, b) => latest(b) - latest(a));
    } else groups.sort((a, b) => fixed.indexOf(a.key) - fixed.indexOf(b.key));
    return groups;
  }

  private saveMgr(): void {
    try {
      localStorage.setItem("pi.mgr", JSON.stringify(this.mgr));
    } catch {
      /* private mode */
    }
  }

  /** Collapsed groups are part of the view, not of a single visit: keep them across sessions. */
  private saveMgrCollapsed(): void {
    try {
      localStorage.setItem("pi.mgrCollapsed", JSON.stringify([...this.mgrCollapsed]));
    } catch {
      /* private mode */
    }
  }

  private mgrArm(key: string): boolean {
    if (this.mgrDelArm?.key === key && Date.now() - this.mgrDelArm.at < 4000) {
      this.mgrDelArm = null;
      return true;
    }
    this.mgrDelArm = { key, at: Date.now() };
    setTimeout(() => {
      if (this.mgrDelArm?.key === key && Date.now() - this.mgrDelArm.at >= 4000) {
        this.mgrDelArm = null;
        this.mgrRefresh?.();
      }
    }, 4100);
    return false;
  }

  open(view: "list" | "trash" = "list"): void {
    this.host.sheet.begin("manage");
    this.mgrPicked.clear();
    this.mgrRename = null;
    this.mgrDelArm = null;
    this.mgrNote = "";
    this.mgrView = view;
    this.mgrTrashPick.clear();
    // Q-035: the left column's 🗑 opens straight into the bin, so ask for the list right away.
    if (view === "trash") this.host.send({ type: "manage", action: "trash.list" });
    const back = el("div", "sheet-back center");
    back.onkeydown = (ev) => {
      if (ev.key === "Escape") this.host.sheet.close();
    };
    const sheet = el("div", "sheet mgr-sheet");
    const head = el("div", "sheet-head");
    const titleEl = el("div", "sheet-title", tr("会话管理"));
    // The bin is a second view of the same sheet: same width, same footer, one click away.
    // It lives in the toolbar (right of 重置) rather than the title bar, and the row stays put
    // even in the bin view, so it doubles as the way back.
    const bin = el("button", "btn ghost mgr-bin") as HTMLButtonElement;
    bin.onclick = () => {
      this.mgrView = this.mgrView === "trash" ? "list" : "trash";
      this.mgrNote = "";
      if (this.mgrView === "trash") this.host.send({ type: "manage", action: "trash.list" });
      paint();
    };
    const close = el("button", "btn ghost", tr("关闭"));
    close.onclick = () => this.host.sheet.close();
    head.append(titleEl, close);

    // The toolbar is built once so the search box keeps focus while the body repaints.
    const tools = el("div", "mgr-tools");
    const q = el("input", "mgr-search") as HTMLInputElement;
    q.type = "search";
    q.placeholder = tr("搜索 名字 / 目录 / 首条消息（空格分隔多个词）");
    q.value = this.mgr.q;
    q.oninput = () => {
      this.mgr.q = q.value;
      this.saveMgr();
      paint();
    };
    // 下拉框给的是任意字符串：只认 opts 里列出的值（按字段的类型），别的不写进 this.mgr（它会存进 localStorage）。
    // 「目录」的选项是后来按会话动态填的，它自己传 pick。
    const select = <K extends keyof MgrView>(
      key: K,
      label: string,
      opts: [MgrView[K] & string, string][],
      pick: (v: string) => MgrView[K] | undefined = (v) => opts.find(([o]) => o === v)?.[0],
    ) => {
      const wrap = el("label", "mgr-field");
      wrap.append(el("span", "", label));
      const s = el("select", "") as HTMLSelectElement;
      for (const [v, t] of opts) {
        const o = el("option", "", t) as HTMLOptionElement;
        o.value = v;
        s.append(o);
      }
      s.value = String(this.mgr[key]);
      s.onchange = () => {
        const v = pick(s.value);
        if (v === undefined) return;
        this.mgr[key] = v;
        if (key === "sort") {
          this.mgr.desc = s.value === "updated" || s.value === "created";
          syncDir();
        }
        this.saveMgr();
        paint();
      };
      wrap.append(s);
      return { wrap, s };
    };
    const origin = select("origin", tr("来源"), [
      ["all", tr("全部")],
      ["web", tr("网页")],
      ["cli", "CLI"],
    ]);
    const status = select("status", tr("状态"), [
      ["all", tr("全部")],
      ["active", tr("未归档")],
      ["pin", tr("置顶")],
      ["normal", tr("普通")],
      ["archived", tr("已归档")],
    ]);
    const time = select("time", tr("更新"), [
      ["all", tr("全部")],
      ["today", tr("今天")],
      ["week", tr("本周")],
      ["older", tr("更早")],
    ]);
    const cwd = select("cwd", tr("目录"), [["", tr("全部")]], (v) => v);
    const group = select("group", tr("分组"), [
      ["none", tr("不分组")],
      ["cwd", tr("按目录")],
      ["origin", tr("按来源")],
      ["status", tr("按状态")],
      ["time", tr("按时间")],
    ]);
    const sort = select("sort", tr("排序"), [
      ["updated", tr("最近更新")],
      ["created", tr("创建时间")],
      ["name", tr("名称")],
      ["cwd", tr("工作目录")],
    ]);
    const dir = el("button", "btn ghost mgr-dir") as HTMLButtonElement;
    const syncDir = () => {
      dir.textContent = this.mgr.desc ? tr("↓ 降序") : tr("↑ 升序");
    };
    syncDir();
    dir.onclick = () => {
      this.mgr.desc = !this.mgr.desc;
      syncDir();
      this.saveMgr();
      paint();
    };
    const reset = el("button", "btn ghost", tr("重置"));
    reset.onclick = () => {
      this.mgr = defaultMgrView();
      this.saveMgr();
      q.value = "";
      for (const [k, x] of [
        ["origin", origin],
        ["status", status],
        ["time", time],
        ["cwd", cwd],
        ["group", group],
        ["sort", sort],
      ] as const) {
        x.s.value = String(this.mgr[k]);
      }
      syncDir();
      paint();
    };
    const filters = el("div", "mgr-filters");
    const binHint = el("span", "mgr-bin-hint", tr("删掉的会话在这里，可以还原或彻底删除"));
    binHint.hidden = true;
    filters.append(origin.wrap, status.wrap, time.wrap, cwd.wrap, group.wrap, sort.wrap, dir, reset, binHint, bin);
    tools.append(q, filters);

    const body = el("div", "mgr-body");
    const noteBox = el("div", "mgr-note");
    noteBox.hidden = true;
    const foot = el("div", "mgr-foot");
    sheet.append(head, tools, body, noteBox, foot);
    back.append(sheet);

    let cwdKey = "";
    const fillCwds = () => {
      const counts = new Map<string, number>();
      for (const s of this.host.sessions) counts.set(s.cwd, (counts.get(s.cwd) ?? 0) + 1);
      const list = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], "zh-CN"));
      if (this.mgr.cwd && !counts.has(this.mgr.cwd)) list.push([this.mgr.cwd, 0]);
      const key = list.map(([c, n]) => `${c}\u0000${n}`).join("\u0001");
      if (key === cwdKey) return;
      cwdKey = key;
      const keep = this.mgr.cwd;
      cwd.s.replaceChildren();
      for (const [v, t] of [
        ["", tr("全部（{p1} 个目录）", { p1: counts.size })],
        ...list.map(([c, n]) => [c, tr("{p1}（{p2}）", { p1: c, p2: n })]),
      ]) {
        const o = el("option", "", t as string) as HTMLOptionElement;
        o.value = v as string;
        cwd.s.append(o);
      }
      cwd.s.value = keep;
    };

    const paintList = () => {
      fillCwds();
      const scrollTop = body.scrollTop;
      const shown = this.host.sessions.filter((s) => this.mgrMatches(s)).sort((a, b) => this.mgrCompare(a, b));
      const shownIds = new Set(shown.map((s) => s.id));
      for (const id of [...this.mgrPicked]) if (!shownIds.has(id)) this.mgrPicked.delete(id);
      this.mgrPainting = true;
      body.replaceChildren();
      this.mgrPainting = false;
      if (!shown.length)
        body.append(el("div", "empty", this.host.sessions.length ? tr("没有符合条件的会话。") : tr("还没有会话。")));
      for (const grp of this.mgrGroups(shown)) {
        const sec = el("div", "mgr-group");
        if (grp.key) {
          const collapsed = this.mgrCollapsed.has(grp.key);
          const gh = el("div", `mgr-group-head${collapsed ? " collapsed" : ""}`);
          const all = grp.items.every((s) => this.mgrPicked.has(s.id));
          const box = el("input", "") as HTMLInputElement;
          box.type = "checkbox";
          box.checked = all;
          box.indeterminate = !all && grp.items.some((s) => this.mgrPicked.has(s.id));
          box.title = tr("选中本组");
          box.onclick = (ev) => ev.stopPropagation();
          box.onchange = () => {
            for (const s of grp.items) {
              if (box.checked) this.mgrPicked.add(s.id);
              else this.mgrPicked.delete(s.id);
            }
            paint();
          };
          gh.append(
            box,
            el("span", "caret", collapsed ? "▸" : "▾"),
            el("span", "label", grp.label),
            el("span", "count", String(grp.items.length)),
          );
          gh.title = grp.label;
          gh.onclick = () => {
            if (collapsed) this.mgrCollapsed.delete(grp.key);
            else this.mgrCollapsed.add(grp.key);
            this.saveMgrCollapsed();
            paint();
          };
          sec.append(gh);
          if (collapsed) {
            body.append(sec);
            continue;
          }
        }
        for (const s of grp.items) sec.append(this.mgrRow(s, paint));
        body.append(sec);
      }
      body.scrollTop = scrollTop;
      paintFoot(shown);
      const input = body.querySelector<HTMLInputElement>(".mgr-rename");
      if (input && document.activeElement !== input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    };

    const trashRow = (it: TrashItem, repaint: () => void): HTMLElement => {
      const picked = this.mgrTrashPick.has(it.id);
      const row = el("div", `mgr-row trash-row${picked ? " picked" : ""}`);
      const box = el("input", "") as HTMLInputElement;
      box.type = "checkbox";
      box.checked = picked;
      box.onchange = () => {
        if (box.checked) this.mgrTrashPick.add(it.id);
        else this.mgrTrashPick.delete(it.id);
        repaint();
      };
      const main = el("div", "mgr-main");
      const line = el("div", "mgr-name-line");
      const name = el("span", "mgr-name", it.name || it.id.slice(0, 8));
      name.title = it.file;
      line.append(name);
      const sub = el("div", "mgr-sub");
      sub.append(
        el("span", "", it.cwd || tr("未知目录")),
        el("span", "", tr("删除于 {p1}", { p1: relativeTime(it.deletedAt) })),
        el("span", "", fmtSize(it.size || 0)),
      );
      main.append(line, sub);
      const acts = el("div", "mgr-acts");
      const restore = el("button", "btn ghost mgr-open", tr("还原")) as HTMLButtonElement;
      restore.onclick = (ev) => {
        ev.stopPropagation();
        this.host.act(() => this.host.send({ type: "manage", action: "restore", ids: [it.id] }));
      };
      const armKey = `purge1:${it.id}`;
      const armed = this.mgrDelArm?.key === armKey;
      const del = el(
        "button",
        `card-act del${armed ? " armed" : ""}`,
        armed ? tr("删?") : tr("删"),
      ) as HTMLButtonElement;
      del.title = armed ? tr("再点一次：真的销毁这个文件") : tr("彻底删除（不可恢复）");
      del.setAttribute("aria-label", del.title);
      del.onclick = (ev) => {
        ev.stopPropagation();
        if (this.mgrArm(armKey)) this.host.act(() => this.host.send({ type: "manage", action: "purge", ids: [it.id] }));
        repaint();
      };
      acts.append(restore, del);
      row.append(box, main, acts);
      row.onclick = (ev) => {
        const t = ev.target as HTMLElement;
        if (t.closest("button, input, a")) return;
        box.checked = !box.checked;
        box.onchange?.(new Event("change"));
      };
      return row;
    };

    const trashFoot = (items: TrashItem[]) => {
      foot.replaceChildren();
      const ids = items.filter((it) => this.mgrTrashPick.has(it.id)).map((it) => it.id);
      const allBox = el("input", "") as HTMLInputElement;
      allBox.type = "checkbox";
      allBox.checked = items.length > 0 && ids.length === items.length;
      allBox.indeterminate = ids.length > 0 && ids.length < items.length;
      allBox.disabled = !items.length;
      allBox.onchange = () => {
        if (allBox.checked) for (const it of items) this.mgrTrashPick.add(it.id);
        else this.mgrTrashPick.clear();
        paint();
      };
      const allLabel = el("label", "mgr-all");
      allLabel.append(allBox, el("span", "", tr("全选")));
      const total = items.reduce((n, it) => n + (it.size || 0), 0);
      const info = el(
        "span",
        "mgr-count",
        tr("已选 {p1} · 共 {p2} 个 · 占 {p3}", { p1: ids.length, p2: items.length, p3: fmtSize(total) }),
      );
      const restoreBtn = el("button", "btn", tr("还原所选")) as HTMLButtonElement;
      restoreBtn.disabled = !ids.length;
      restoreBtn.onclick = () => this.host.act(() => this.host.send({ type: "manage", action: "restore", ids }));
      const pickedArm = `purge:${ids.join(",")}`;
      const pickedArmed = this.mgrDelArm?.key === pickedArm;
      const purgeBtn = el(
        "button",
        `btn danger${pickedArmed ? " armed" : ""}`,
        pickedArmed ? tr("再点一次：销毁 {p1} 个", { p1: ids.length }) : tr("彻底删除所选"),
      ) as HTMLButtonElement;
      purgeBtn.disabled = !ids.length;
      purgeBtn.onclick = () => {
        if (this.mgrArm(pickedArm)) this.host.act(() => this.host.send({ type: "manage", action: "purge", ids }));
        paint();
      };
      foot.append(allLabel, info, el("span", "spacer"), restoreBtn, purgeBtn);
    };

    const paintTrash = () => {
      const items = [...this.host.trash].sort((a, b) => b.deletedAt - a.deletedAt);
      const live = new Set(items.map((it) => it.id));
      for (const id of this.mgrTrashPick) if (!live.has(id)) this.mgrTrashPick.delete(id);
      const scrollTop = body.scrollTop;
      body.replaceChildren();
      if (!items.length) {
        body.append(el("div", "empty", tr("垃圾箱是空的。删掉的会话会先放到这里，清空才真的销毁。")));
      } else {
        const total = items.reduce((n, it) => n + (it.size || 0), 0);
        const bar = el("div", "trash-head");
        bar.append(
          el("span", "", tr("最近删除 {p1} 个", { p1: items.length })),
          el("span", "faint", tr(" · 占 {p1}", { p1: fmtSize(total) })),
          el("span", "spacer"),
        );
        // One button for the whole bin, so clearing never needs a select-all first.
        const allArmed = this.mgrDelArm?.key === "purge:all";
        const empty = el(
          "button",
          `btn danger${allArmed ? " armed" : ""}`,
          allArmed ? tr("再点一次：清空 {p1} 个", { p1: items.length }) : tr("一键清空"),
        ) as HTMLButtonElement;
        empty.title = tr("垃圾箱里的文件会被真的删掉，无法还原");
        empty.onclick = () => {
          if (this.mgrArm("purge:all"))
            this.host.act(() => this.host.send({ type: "manage", action: "purge", ids: [] }));
          paint();
        };
        bar.append(empty);
        body.append(bar);
        for (const it of items) body.append(trashRow(it, paint));
      }
      body.scrollTop = scrollTop;
      trashFoot(items);
    };

    const paint = () => {
      const inTrash = this.mgrView === "trash";
      titleEl.textContent = inTrash ? tr("垃圾箱") : tr("会话管理");
      if (inTrash) bin.textContent = tr("← 会话列表");
      else
        bin.replaceChildren(
          icon("trash", { size: 14 }),
          el("span", "", this.host.trash.length ? tr("垃圾箱 ({p1})", { p1: this.host.trash.length }) : tr("垃圾箱")),
        );
      bin.classList.toggle("on", inTrash);
      bin.title = inTrash ? tr("回到会话列表") : tr("最近删除的会话都在这里，清空才真的销毁");
      // The toolbar itself stays (it carries the bin toggle); only the filters go away,
      // because filtering and sorting the bin is not a thing anyone asked for.
      for (const node of [q, origin.wrap, status.wrap, time.wrap, cwd.wrap, group.wrap, sort.wrap, dir, reset]) {
        node.style.display = inTrash ? "none" : "";
      }
      binHint.hidden = !inTrash;
      if (inTrash) paintTrash();
      else paintList();
      noteBox.textContent = this.mgrNote;
      noteBox.hidden = !this.mgrNote;
    };

    const paintFoot = (shown: SessionState[]) => {
      foot.replaceChildren();
      const ids = shown.filter((s) => this.mgrPicked.has(s.id)).map((s) => s.id);
      const picked = shown.filter((s) => this.mgrPicked.has(s.id));
      const allBox = el("input", "") as HTMLInputElement;
      allBox.type = "checkbox";
      allBox.checked = shown.length > 0 && ids.length === shown.length;
      allBox.indeterminate = ids.length > 0 && ids.length < shown.length;
      allBox.disabled = !shown.length;
      allBox.onchange = () => {
        if (allBox.checked) for (const s of shown) this.mgrPicked.add(s.id);
        else this.mgrPicked.clear();
        paint();
      };
      const allLabel = el("label", "mgr-all");
      allLabel.append(allBox, el("span", "", tr("全选")));
      const info = el(
        "span",
        "mgr-count",
        tr("已选 {p1} · 显示 {p2} / 共 {p3}", { p1: ids.length, p2: shown.length, p3: this.host.sessions.length }),
      );
      const btn = (text: string, fn: () => void, cls = "btn") => {
        const b = el("button", cls, text) as HTMLButtonElement;
        b.disabled = !ids.length;
        b.onclick = fn;
        return b;
      };
      const deletable = picked.filter((s) => !SessionManager.deleteBlocked(s)).map((s) => s.id);
      const delKey = `bulk:${deletable.join(",")}`;
      const armed = this.mgrDelArm?.key === delKey;
      const del = btn(
        armed
          ? tr("再点一次：移入垃圾箱 {p1} 个", { p1: deletable.length })
          : deletable.length < ids.length
            ? tr("删除（{p1} 个可删）", { p1: deletable.length })
            : tr("删除"),
        () => {
          if (this.mgrArm(delKey)) {
            // No optimistic clear: the bridge reports what it actually removed, and the paint() below
            // prunes picked ids against the list that is really left.
            this.host.act(() => this.host.send({ type: "manage", action: "delete", ids: deletable }));
          }
          paint();
        },
        `btn danger${armed ? " armed" : ""}`,
      );
      del.disabled = !deletable.length;
      if (deletable.length < ids.length)
        del.title = tr("终端正在占用其中 {p1} 个会话，先在终端退出再删", { p1: ids.length - deletable.length });
      const spacer = el("span", "spacer");
      foot.append(
        allLabel,
        info,
        spacer,
        btn(tr("置顶"), () => this.host.pinIds(ids, true)),
        btn(tr("取消置顶"), () => this.host.pinIds(ids, false)),
        btn(tr("归档"), () => this.host.archiveIds(ids, true)),
        btn(tr("恢复"), () => this.host.archiveIds(ids, false)),
        del,
      );
    };

    this.mgrRefresh = paint;
    attachWindowGeom("manager", {
      back,
      panel: sheet,
      min: [520, 380],
    });
    this.host.sheet.mount(back);
    paint();
    q.focus();
  }

  private mgrRow(s: SessionState, repaint: () => void): HTMLElement {
    const archived = this.host.manage.archived.includes(s.id);
    const pinned = this.host.manage.pin.includes(s.id);
    const picked = this.mgrPicked.has(s.id);
    const row = el(
      "div",
      `mgr-row${picked ? " picked" : ""}${archived ? " archived" : ""}${s.id === this.host.currentId ? " current" : ""}`,
    );
    const box = el("input", "") as HTMLInputElement;
    box.type = "checkbox";
    box.checked = picked;
    box.onchange = () => {
      if (box.checked) this.mgrPicked.add(s.id);
      else this.mgrPicked.delete(s.id);
      repaint();
    };
    row.onclick = (ev) => {
      const t = ev.target as HTMLElement;
      if (t.closest("button, input, a")) return;
      box.checked = !box.checked;
      box.onchange?.(new Event("change"));
    };

    const main = el("div", "mgr-main");
    const line = el("div", "mgr-name-line");
    if (this.mgrRename?.id === s.id) {
      const input = el("input", "mgr-rename") as HTMLInputElement;
      input.value = this.mgrRename.draft;
      input.maxLength = 120;
      input.oninput = () => {
        if (this.mgrRename) this.mgrRename.draft = input.value;
      };
      const finish = (save: boolean) => {
        const r = this.mgrRename;
        if (!r || r.id !== s.id) return;
        this.mgrRename = null;
        if (save) this.host.applyRename(s.id, r.draft);
        this.host.renderSessions();
      };
      input.onkeydown = (ev) => {
        if (ev.key === "Enter") finish(true);
        else if (ev.key === "Escape") {
          ev.stopPropagation();
          finish(false);
        }
      };
      input.onblur = () => {
        // A repaint replaces the row; that is not the user leaving the field.
        if (!this.mgrPainting) finish(true);
      };
      line.append(input);
    } else {
      const name = el("span", "mgr-name", s.name || tr("(未命名)"));
      name.title = s.name;
      line.append(name);
    }
    const tag = (cls: string, text: string, title = "") => {
      const t = el("span", `mgr-tag ${cls}`, text);
      if (title) t.title = title;
      line.append(t);
    };
    if (pinned && !archived) tag("pin", tr("置顶"));
    if (archived) tag("arch", tr("已归档"));
    tag(
      s.origin === "web" ? "web" : "cli",
      s.origin === "web" ? tr("网页") : "CLI",
      s.origin === "web" ? tr("在网页里新建的会话") : tr("在终端 pi CLI 里创建的会话"),
    );
    const badge = this.host.badgeOf(s);
    // D170 / D453：两枚可点的徽标（后台、评审中）在管理面板里也要点得开，
    // 不然同一枚徽标在左栏能点、到这里突然不能。
    if (badge?.clickable) {
      const chip = this.host.badgeChip(s);
      if (chip) line.append(chip);
    } else if (badge) tag(badge.cls, badge.text, badge.title);
    else if (s.owned) tag("live", tr("已接管"), tr("这个会话由网页接管着"));
    main.append(line);
    const sub = el("div", "mgr-sub");
    const cwdEl = el("span", "mgr-cwd", s.cwd);
    cwdEl.title = s.cwd;
    sub.append(cwdEl);
    if (s.preview) {
      const p = el("span", "mgr-preview", s.preview);
      p.title = s.preview;
      sub.append(p);
    }
    main.append(sub);

    const times = el("div", "mgr-times");
    const created = Date.parse(s.startedAt ?? "");
    const up = el("span", "", tr("更新 {p1}", { p1: relativeTime(s.updatedAt) }));
    up.title = `${fmtDate(s.updatedAt)} ${fmtTime(s.updatedAt)}`;
    times.append(up);
    if (created) {
      const c = el("span", "", tr("创建 {p1}", { p1: fmtDate(created) }));
      c.title = `${fmtDate(created)} ${fmtTime(created)}`;
      times.append(c);
    }

    const acts = el("div", "mgr-acts");
    const act = (f: IconName | string, title: string, fn: () => void, cls = "card-act") => {
      const b = el("button", cls) as HTMLButtonElement;
      b.append(face(f));
      b.title = title;
      b.setAttribute("aria-label", title);
      b.onclick = (ev) => {
        ev.stopPropagation();
        fn();
      };
      acts.append(b);
      return b;
    };
    const open = el("button", "btn ghost mgr-open", tr("打开")) as HTMLButtonElement;
    open.onclick = (ev) => {
      ev.stopPropagation();
      this.host.sheet.close();
      this.host.openFromList(s.id);
    };
    acts.append(open);
    act(
      pinned ? "★" : "☆",
      pinned ? tr("取消置顶") : tr("置顶"),
      () => this.host.pinIds([s.id], !pinned),
      `card-act${pinned ? " pinned" : ""}`,
    );
    act("pencil", tr("重命名"), () => {
      this.mgrRename = { id: s.id, draft: s.name || "" };
      repaint();
    });
    act(
      archived ? "unarchive" : "archive",
      archived ? tr("恢复（取消归档）") : tr("归档（文件不动，只是收起来）"),
      () => this.host.archiveIds([s.id], !archived),
    );
    const key = `one:${s.id}`;
    const armed = this.mgrDelArm?.key === key;
    const held = SessionManager.deleteBlocked(s);
    const del = act(
      armed ? tr("删除?") : "trash",
      SessionManager.deleteWhy(s, armed, tr("删除（先进垃圾箱，可还原）")),
      () => {
        if (this.mgrArm(key)) this.host.act(() => this.host.send({ type: "manage", action: "delete", ids: [s.id] }));
        repaint();
      },
      `card-act del${armed ? " armed" : ""}`,
    );
    del.disabled = held;

    row.append(box, main, times, acts);
    return row;
  }

  /** 桥对删除 / 还原 / 彻底删除的回执（从 App.onMessage 搬来，docs/PLAN-app-split.md 第 2 阶段）；认领了返回 true，否则交回 App。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      case "delete.result": {
        // The sheet covers the transcript, so a failed/skipped delete is reported inside the sheet.
        const removed: string[] = Array.isArray(msg.removed) ? msg.removed.map(String) : [];
        const skipped: DeleteReport["skipped"] = Array.isArray(msg.skipped) ? msg.skipped : [];
        const parts: string[] = [];
        // 旧桥没有 binned：那时候 removed 里的都搬进了箱。
        const binned: string[] = Array.isArray(msg.binned) ? msg.binned.map(String) : removed;
        if (binned.length) parts.push(tr("已移入垃圾箱 {p1} 个", { p1: binned.length }));
        const released: string[] = Array.isArray(msg.released) ? msg.released.map(String) : [];
        if (released.length) parts.push(tr("其中 {p1} 个已先停止", { p1: released.length }));
        // 刚建、还没说话的会话没有文件可搬：它真的没了，别让「已移入垃圾箱」替它撒谎。
        if (removed.length > binned.length)
          parts.push(tr("另有 {p1} 个还没有内容，已直接删除", { p1: removed.length - binned.length }));
        if (skipped.length) {
          const names = skipped
            .slice(0, 3)
            .map((s: DeleteReport["skipped"][number]) => tr("{p1}（{p2}）", { p1: s.name, p2: s.reason }))
            .join(tr("、"));
          parts.push(
            tr("{p1} 个没删：{p2}{p3}", { p1: skipped.length, p2: names, p3: skipped.length > 3 ? " 等" : "" }),
          );
        }
        this.mgrNote = parts.join(" · ");
        this.mgrRefresh?.();
        break;
      }
      case "restore.result": {
        const restored: string[] = Array.isArray(msg.restored) ? msg.restored.map(String) : [];
        const skipped: { id: string; reason: string }[] = Array.isArray(msg.skipped) ? msg.skipped : [];
        const parts: string[] = [];
        if (restored.length) parts.push(tr("已还原 {p1} 个", { p1: restored.length }));
        if (skipped.length)
          parts.push(
            tr("{p1} 个没还原：{p2}", {
              p1: skipped.length,
              p2: skipped
                .slice(0, 3)
                .map((s) => s.reason)
                .join("、"),
            }),
          );
        this.mgrNote = parts.join(" · ");
        this.mgrRefresh?.();
        break;
      }
      case "purge.result": {
        const purged: string[] = Array.isArray(msg.purged) ? msg.purged.map(String) : [];
        this.mgrNote = purged.length ? tr("已彻底删除 {p1} 个", { p1: purged.length }) : tr("垃圾箱里没有可删除的东西");
        this.mgrRefresh?.();
        break;
      }
      default:
        return false;
    }
    return true;
  }
}
