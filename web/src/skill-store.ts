import { type InstalledSkill, type Me, type SessionState, type SkillSourceItem, type SkillStoreItem } from "./types.ts";
import { createEl as el } from "./chat.ts";
import { errText, fmtNum, tr } from "./i18n/index.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { type SheetKind } from "./sheet-host.ts";
import { type ServerFrameType } from "./frames.ts";

export interface SkillStoreHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  closeSheet: () => void;
  closeSkillPalette: () => void;
  readonly currentId: string | null;
  readonly me: Me;
  openPreview: (path: string, sessionId?: string | null, replace?: boolean) => Promise<boolean>;
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  readonly session: SessionState | null;
  setSheet: (back: HTMLElement) => void;
  readonly sheet: HTMLElement | null;
  sheetKind: SheetKind | null;
}

export class SkillStore {
  private readonly host: SkillStoreHost;

  constructor(host: SkillStoreHost) {
    this.host = host;
  }

  /** D126 技能商店: the search tab, the 已安装 list, the 「按地址」 box, and the ops in flight. */
  private skillTab: "store" | "installed" = "store";

  private skillStore: { query: string; limit: number; items: SkillStoreItem[] | null; error?: string; note?: string } =
    { query: "", limit: 20, items: null };

  private skillInv: InstalledSkill[] | null = null;

  private skillInvError: string | null = null;

  private skillScope: "global" | "project" = "global";

  private skillSource: {
    input: string;
    label: string;
    kind: "repo" | "local" | null;
    items: SkillSourceItem[] | null;
    loading: boolean;
    open: boolean;
    error?: string;
  } = { input: "", label: "", kind: null, items: null, loading: false, open: false };

  private skillOps = new Map<string, { key: string; running: string }>();

  private skillArm: { key: string; until: number } | null = null;

  private skillDirty = false;

  private skillNote: { text: string; bad: boolean } | null = null;

  // ---------------------------------------------------------------- 技能商店 (D126)

  /**
   * The store dialog: skills.sh search, the skills installed on this machine, and install from an
   * address (`owner/repo`, a GitHub link, a local directory). Writes go through the bridge, which
   * asks for the passphrase again and refuses the public tunnel (same shelf as the 扩展 manager).
   */
  openSkillStore(tab: "store" | "installed" = "store"): void {
    this.host.closeSkillPalette();
    this.host.closeSheet();
    this.host.sheetKind = "skillstore";
    this.skillTab = tab;
    this.skillNote = null;
    const back = el("div", "sheet-back");
    const sheet = el("div", "sheet settings-sheet ext-sheet skill-sheet");
    const head = el("div", "sheet-head");
    head.append(el("div", "sheet-title", tr("技能商店")));
    const close = el("button", "btn ghost", tr("关闭"));
    close.onclick = () => this.host.closeSheet();
    head.append(close);
    const body = el("div", "settings-body");
    const host = el("div", "ext-host skill-host");
    body.append(host);
    sheet.append(head, el("div", "settings-tabs"), el("div", "settings-note"), body);
    back.append(sheet);
    attachWindowGeom("skillstore", {
      back,
      panel: sheet,
      min: [520, 380],
    });
    this.host.overlay(back, "window", { enter: "drawer" });
    this.host.setSheet(back);
    // The installed list is a local disk scan; the store waits for a query (its API needs 2 chars).
    this.loadSkillInventory();
    this.paintSkillSheet(host);
  }

  /** Repaint in place, keeping the scroll position and the focused box (as `paintExtIfOpen` does). */
  private paintSkillIfOpen(): void {
    if (this.host.sheetKind !== "skillstore") return;
    const host = this.host.sheet?.querySelector<HTMLElement>(".skill-host");
    if (!host) return;
    const body = host.parentElement;
    const top = body?.scrollTop ?? 0;
    const focused =
      document.activeElement instanceof HTMLInputElement && host.contains(document.activeElement)
        ? document.activeElement.placeholder
        : null;
    const caret = focused ? (document.activeElement as HTMLInputElement).selectionStart : null;
    this.paintSkillSheet(host);
    if (body) body.scrollTop = top;
    if (focused) {
      const again = [...host.querySelectorAll<HTMLInputElement>("input")].find((i) => i.placeholder === focused);
      again?.focus();
      if (again && caret !== null) again.setSelectionRange(caret, caret);
    }
  }

  private loadSkillInventory(): void {
    this.skillInvError = null;
    this.host.send({ type: "skill.installed", ...(this.host.session?.cwd ? { cwd: this.host.session.cwd } : {}) });
  }

  /** What a row's button says while its own install / uninstall is in flight (null = clickable). */
  private skillOpLabel(key: string): string | null {
    for (const op of this.skillOps.values()) if (op.key === key) return op.running;
    return null;
  }

  private skillInstall(req: Record<string, unknown>, key: string): void {
    const reqId = `sk_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    this.skillOps.set(reqId, { key, running: tr("安装中…") });
    this.host.act(() => {
      this.host.send({
        type: "skill.install",
        reqId,
        scope: this.skillScope === "project" ? "project" : "user",
        ...(this.host.session?.cwd ? { cwd: this.host.session.cwd } : {}),
        ...req,
      });
      this.paintSkillIfOpen();
    });
  }

  /** Four seconds to change your mind, like the 扩展 manager's 卸载 (D81). */
  private skillArmed(key: string): boolean {
    if (this.skillArm && this.skillArm.key === key && Date.now() < this.skillArm.until) {
      this.skillArm = null;
      return true;
    }
    this.skillArm = { key, until: Date.now() + 4000 };
    setTimeout(() => {
      if (this.skillArm?.key === key && Date.now() >= this.skillArm.until) {
        this.skillArm = null;
        this.paintSkillIfOpen();
      }
    }, 4100);
    return false;
  }

  private skillRemove(entry: InstalledSkill): void {
    const key = `remove:${entry.path}`;
    if (!this.skillArmed(key)) {
      this.paintSkillIfOpen();
      return;
    }
    const reqId = `sk_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    this.skillOps.set(reqId, { key, running: tr("卸载中…") });
    this.host.act(() => {
      this.host.send({ type: "skill.remove", reqId, path: entry.path });
      this.paintSkillIfOpen();
    });
  }

  private paintSkillSheet(host: HTMLElement): void {
    host.replaceChildren();
    const tabs = el("div", "settings-tabs ext-tabs");
    const def: ["store" | "installed", string][] = [
      ["store", tr("商店")],
      ["installed", this.skillInv ? tr("已安装（{p1}）", { p1: this.skillInv.length }) : tr("已安装")],
    ];
    for (const [id, label] of def) {
      const b = el("button", `chip${this.skillTab === id ? " on" : ""}`, label) as HTMLButtonElement;
      b.onclick = () => {
        this.skillTab = id;
        this.skillNote = null;
        if (id === "installed") this.loadSkillInventory();
        this.paintSkillIfOpen();
      };
      tabs.append(b);
    }
    host.append(tabs);
    if (this.host.me.public)
      host.append(
        el("div", "takeover warn", tr("通过公网访问：这里只能查看，安装 / 卸载 / 更新 / 启停请在本机或局域网操作。")),
      );
    if (this.skillDirty) {
      const bar = el("div", "takeover ext-reload");
      bar.append(el("span", "", tr("改动要「重新加载」后，正在运行的会话才看得到（新开的会话直接生效）。")));
      if (this.host.session?.owned) {
        const b = el("button", "btn", tr("重新加载当前会话")) as HTMLButtonElement;
        b.disabled = Boolean(this.host.session.running);
        b.title = this.host.session.running ? tr("这一轮结束后再重新加载") : "/reload";
        b.onclick = () => {
          const sessionId = this.host.currentId;
          if (!sessionId) return;
          this.host.act(() => this.host.send({ type: "reload", sessionId }));
          this.skillDirty = false;
          this.paintSkillIfOpen();
        };
        bar.append(b);
      }
      host.append(bar);
    }
    if (this.skillNote) host.append(el("div", `login-result${this.skillNote.bad ? " bad" : ""}`, this.skillNote.text));
    if (this.skillTab === "store") this.paintSkillStore(host);
    else this.paintSkillInstalled(host);
  }

  /** 商店 tab: skills.sh search + 按地址安装; the scope picker decides where a click writes. */
  private paintSkillStore(host: HTMLElement): void {
    const store = this.skillStore;
    const run = (): void => {
      if (store.query.trim().length < 2) return;
      store.items = null;
      store.error = undefined;
      this.host.send({ type: "skill.store", query: store.query, limit: store.limit });
      this.paintSkillIfOpen();
    };
    const bar = el("div", "info-compact");
    const q = el("input", "ns-input") as HTMLInputElement;
    q.placeholder = tr("搜索技能（skills.sh，至少 2 个字）");
    q.value = store.query;
    q.spellcheck = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    q.oninput = () => {
      // #308: same as the extension store — a repaint restores `q.value` from `store.query`.
      store.query = q.value;
      if (timer) clearTimeout(timer);
      timer = setTimeout(run, 350);
    };
    q.onkeydown = (ev) => {
      if (ev.key === "Enter" && store.query.trim().length >= 2) run();
    };
    bar.append(q);
    host.append(bar);
    host.append(this.skillScopeRow());
    const chips = el("div", "settings-trust-opts");
    chips.append(el("span", "settings-hint", store.query ? tr("搜索结果，按安装量排：") : tr("热度前")));
    for (const n of [10, 20, 50]) {
      const b = el("button", `chip${store.limit === n ? " on" : ""}`, String(n)) as HTMLButtonElement;
      b.onclick = () => {
        store.limit = n;
        run();
      };
      chips.append(b);
    }
    host.append(chips);
    host.append(
      el(
        "div",
        "settings-hint",
        tr(
          "来源是 skills.sh（社区技能目录，按安装次数排序）；每条技能的说明读自它仓库里的 SKILL.md。装进来的技能落在上面选的位置，pi 启动时自动发现。",
        ),
      ),
    );
    if (store.note) host.append(el("div", "settings-hint", store.note));
    if (!store.query) host.append(el("div", "empty", tr("输入至少 2 个字再搜。")));
    else if (store.error) host.append(el("div", "empty", store.error));
    else if (!store.items) host.append(el("div", "empty", tr("查询中…")));
    else if (!store.items.length) host.append(el("div", "empty", tr("没有找到")));

    const installedNames = new Set((this.skillInv ?? []).map((s) => s.name));
    const ro = Boolean(this.host.me.public);
    const list = el("div", "login-list");
    (store.items ?? []).forEach((item, i) => {
      const row = el("div", "login-row");
      const name = el("div", "login-name");
      name.append(
        el("span", "ext-rank", `${i + 1}`),
        el("span", "", item.name),
        el("span", "settings-hint", ` ${item.source}`),
      );
      name.title = item.id;
      row.append(
        name,
        el("span", "login-status", item.installs ? tr("{p1} 次安装", { p1: fmtNum(item.installs) }) : ""),
      );
      const acts = el("div", "login-acts");
      if (item.description) acts.append(el("span", "settings-hint ext-desc", item.description));
      else if (item.note) acts.append(el("span", "settings-hint", tr("说明没查到：{p1}", { p1: item.note })));
      if (installedNames.has(item.name)) acts.append(el("span", "login-status ok", tr("已安装")));
      else if (!item.resolved) {
        // Stage one has the rank already; where it lives in the repo is still being worked out.
        acts.append(el("span", "settings-hint", tr("正在确认目录和说明…")));
        const wait = el("button", "btn", this.skillInstallLabel()) as HTMLButtonElement;
        wait.disabled = true;
        acts.append(wait);
      } else if (!item.dir) acts.append(el("span", "login-status warn", tr("仓库里没找到这个技能的目录")));
      else {
        const key = `install:${item.id}`;
        const label = this.skillOpLabel(key);
        const b = el("button", "btn primary", label ?? this.skillInstallLabel()) as HTMLButtonElement;
        b.disabled = ro || Boolean(label);
        b.onclick = () =>
          this.skillInstall({ source: item.source, dir: item.dir, skillId: item.name, name: item.name }, key);
        acts.append(b);
      }
      row.append(acts);
      list.append(row);
    });
    host.append(list);
    host.append(this.skillAddBySource(ro));
  }

  /** 「安装到全局 / 安装到当前项目」 — the label has to name where the click lands. */
  private skillInstallLabel(): string {
    return tr("安装到{p1}", { p1: this.skillScope === "project" ? tr("当前项目") : tr("全局") });
  }

  /** The scope picker: where a click in this tab writes. */
  private skillScopeRow(): HTMLElement {
    const box = el("div", "settings-foot skill-scope");
    box.append(el("span", "settings-hint", tr("装到：")));
    const scope = el("select", "ns-input") as HTMLSelectElement;
    scope.append(new Option(tr("全局（用户技能目录）"), "global"), new Option(tr("当前项目（.pi/skills）"), "project"));
    scope.value = this.skillScope;
    scope.style.width = "auto";
    scope.disabled = !this.host.session?.cwd;
    scope.title = this.host.session?.cwd ? "" : tr("没打开会话，不知道项目目录：只能装到全局");
    scope.onchange = () => {
      this.skillScope = scope.value === "project" ? "project" : "global";
      this.paintSkillIfOpen();
    };
    box.append(scope);
    return box;
  }

  /** 按地址安装: paste `owner/repo`, a GitHub link, or a folder on this machine → pick a skill. */
  private skillAddBySource(ro: boolean): HTMLElement {
    const more = el("details", "ns-advanced");
    // Repaints replace this subtree, so whether it is unfolded has to live in state, not in the DOM.
    more.open = this.skillSource.open;
    more.ontoggle = () => (this.skillSource.open = more.open);
    more.append(el("summary", "", tr("按地址安装（GitHub 仓库或本机目录）")));
    const grid = el("div", "ns-adv-grid");
    const src = el("input", "ns-input mono") as HTMLInputElement;
    src.placeholder = tr("owner/repo · https://github.com/… · 或本机目录");
    src.value = this.skillSource.input;
    src.oninput = () => (this.skillSource.input = src.value);
    const go = el("button", "btn", this.skillSource.loading ? tr("列出中…") : tr("列出技能")) as HTMLButtonElement;
    go.disabled = ro || this.skillSource.loading;
    go.onclick = () => {
      const input = src.value.trim();
      if (!input) return;
      this.skillSource = { input, label: "", kind: null, items: null, loading: true, open: true };
      this.host.send({ type: "skill.source", source: input });
      this.paintSkillIfOpen();
    };
    const row = el("div", "info-compact");
    row.append(src, go);
    grid.append(row);
    if (this.skillSource.error) grid.append(el("div", "login-result bad", this.skillSource.error));
    const items = this.skillSource.items ?? [];
    if (items.length) {
      grid.append(
        el("div", "settings-hint", tr("来自 {p1}（{p2} 个技能）：", { p1: this.skillSource.label, p2: items.length })),
      );
      const list = el("div", "login-list");
      for (const item of items) {
        const line = el("div", "login-row");
        line.append(el("div", "login-name", item.name));
        const acts = el("div", "login-acts");
        acts.append(el("span", "skill-path", item.path));
        if (item.description) acts.append(el("span", "settings-hint ext-desc", item.description));
        const key = `install:${item.local ? item.path : `${this.skillSource.label}#${item.path}`}`;
        const label = this.skillOpLabel(key);
        const b = el("button", "btn primary", label ?? this.skillInstallLabel()) as HTMLButtonElement;
        b.disabled = ro || Boolean(label);
        b.onclick = () =>
          this.skillInstall(
            item.local ? { local: item.path } : { source: this.skillSource.label, dir: item.path, name: item.name },
            key,
          );
        acts.append(b);
        line.append(acts);
        list.append(line);
      }
      grid.append(list);
    }
    more.append(grid);
    return more;
  }

  private paintSkillInstalled(host: HTMLElement): void {
    const top = el("div", "settings-foot");
    top.append(
      el(
        "span",
        "settings-hint",
        tr("扫描的是本机技能目录（和 pi 启动时读的是同一批）。用户技能可以卸载，项目技能跟着仓库走。"),
      ),
    );
    top.append(el("span", "spacer"));
    const refresh = el("button", "btn ghost", tr("刷新")) as HTMLButtonElement;
    refresh.onclick = () => {
      this.loadSkillInventory();
      this.paintSkillIfOpen();
    };
    top.append(refresh);
    host.append(top);
    if (this.skillInvError) {
      host.append(el("div", "empty", this.skillInvError));
      return;
    }
    if (!this.skillInv) {
      host.append(el("div", "empty", tr("读取本机技能目录…")));
      return;
    }
    if (!this.skillInv.length) {
      host.append(el("div", "empty", tr("本机还没有装任何技能，去「商店」看看。")));
      return;
    }
    const ro = Boolean(this.host.me.public);
    const groups: [string, InstalledSkill[]][] = [
      [tr("用户技能（可以卸载）"), this.skillInv.filter((s) => s.removable)],
      [tr("项目技能（只读，跟着仓库走）"), this.skillInv.filter((s) => !s.removable)],
    ];
    for (const [label, entries] of groups) {
      if (!entries.length) continue;
      host.append(el("div", "settings-label", label));
      const list = el("div", "login-list");
      for (const entry of entries) {
        const row = el("div", "login-row");
        const name = el("div", "login-name");
        name.append(el("span", "", entry.name));
        if (entry.link) name.append(el("span", "ext-kind", tr("链接")));
        row.append(name);
        const acts = el("div", "login-acts");
        acts.append(el("span", "skill-path", entry.path));
        if (entry.description) acts.append(el("span", "settings-hint ext-desc", entry.description));
        if (entry.from) acts.append(el("span", "settings-hint", tr("来自 {p1}", { p1: entry.from })));
        // 商店这一行用它自己那份路径：同名技能可能被遮蔽，按名字去解析会开到别的目录里那份。
        const view = el("button", "btn ghost sk-view", tr("查看")) as HTMLButtonElement;
        // D308：预览浮在商店上一（`.viewer.hi` 63），关掉预览回到这一页，而不是把商店一起关掉。
        view.onclick = () => void this.host.openPreview(`${entry.path}/SKILL.md`);
        acts.append(view);
        if (entry.removable) {
          const key = `remove:${entry.path}`;
          const label = this.skillOpLabel(key);
          const armed = this.skillArm?.key === key && Date.now() < this.skillArm.until;
          const b = el(
            "button",
            `btn${armed ? " danger" : ""}`,
            label ?? (armed ? tr("确认卸载？") : tr("卸载")),
          ) as HTMLButtonElement;
          b.disabled = ro || Boolean(label);
          b.onclick = () => this.skillRemove(entry);
          acts.append(b);
        } else {
          acts.append(el("span", "settings-hint", tr("只读：项目技能跟着仓库走，要删就直接删这个目录")));
        }
        row.append(acts);
        list.append(row);
      }
      host.append(list);
    }
  }

  /** 技能商店的回包（从 App.onMessage 搬来，docs/PLAN-app-split.md 第 3 阶段）；认领了返回 true，否则交回 App。
   *  `msg: any` 与 App.onMessage / scratch.handle 同一约定：帧只有类型名表，字段没有逐帧类型；case 标签仍由 `ServerFrameType` 检查。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      // ------------------------------------------------ 技能商店 (D126)
      case "skill.store":
        // A stale answer (the box moved on while this search was in flight) would flash the old list back.
        if (String(msg.query ?? "") !== this.skillStore.query) break;
        this.skillStore.items = Array.isArray(msg.items) ? (msg.items as SkillStoreItem[]) : [];
        this.skillStore.error = msg.error ? errText(msg) : undefined;
        this.skillStore.note = msg.note ? String(msg.note) : undefined;
        this.paintSkillIfOpen();
        break;
      case "skill.store.meta": {
        // Second stage of the same search (D126): dirs and descriptions, merged by id.
        if (String(msg.query ?? "") !== this.skillStore.query || !this.skillStore.items) break;
        const more = new Map((Array.isArray(msg.items) ? (msg.items as SkillStoreItem[]) : []).map((i) => [i.id, i]));
        this.skillStore.items = this.skillStore.items.map((item) => more.get(item.id) ?? item);
        this.skillStore.note = msg.note ? String(msg.note) : this.skillStore.note;
        this.paintSkillIfOpen();
        break;
      }
      case "skill.installed":
        this.skillInv = Array.isArray(msg.items) ? (msg.items as InstalledSkill[]) : [];
        this.skillInvError = msg.error ? errText(msg) : null;
        this.paintSkillIfOpen();
        break;
      case "skill.source": {
        const src = this.skillSource;
        src.loading = false;
        src.kind = msg.kind === "local" ? "local" : "repo";
        src.label = String(msg.source ?? "");
        src.items = Array.isArray(msg.items) ? (msg.items as SkillSourceItem[]) : [];
        src.error = msg.error ? errText(msg) : undefined;
        this.paintSkillIfOpen();
        break;
      }
      case "skill.install.done": {
        const reqId = String(msg.reqId ?? "");
        const mine = this.skillOps.get(reqId);
        if (mine) this.skillOps.delete(reqId);
        if (msg.ok) {
          // A new folder only shows up in the next pi process: say so, and refresh both lists now.
          this.skillDirty = true;
          this.skillNote = { text: tr("已装好 {p1}", { p1: String(msg.name ?? "") }), bad: false };
          this.loadSkillInventory();
          this.host.send({ type: "skills", sessionId: this.host.currentId });
        } else {
          this.skillNote = { text: tr("没有装上：{p1}", { p1: errText(msg) }), bad: true };
        }
        this.paintSkillIfOpen();
        break;
      }
      case "skill.remove.done": {
        const reqId = String(msg.reqId ?? "");
        const mine = this.skillOps.get(reqId);
        if (mine) this.skillOps.delete(reqId);
        if (msg.ok) {
          this.skillDirty = true;
          this.skillNote = { text: tr("已卸载 {p1}", { p1: String(msg.name ?? "") }), bad: false };
          this.loadSkillInventory();
        } else {
          this.skillNote = { text: tr("没有卸载：{p1}", { p1: errText(msg) }), bad: true };
        }
        this.paintSkillIfOpen();
        break;
      }
      default:
        return false;
    }
    return true;
  }
}
