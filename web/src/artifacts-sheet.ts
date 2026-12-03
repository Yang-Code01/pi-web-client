import { ChatView, createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import {
  type ArtifactDiff,
  type ArtifactDiffLine,
  type ArtifactHunk,
  type ArtifactList,
  type ArtifactRow,
  type ArtifactWhy,
  type SessionState,
} from "./types.ts";
import { stCards, stSection } from "./st-kit.ts";
import { api } from "./api.ts";
import { fileNameOf } from "./dirpicker.ts";
import { fileIcon, icon } from "./icons.ts";
import { fmtSize } from "./fmtsize.ts";
import { type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { type SheetKind } from "./sheet-host.ts";

export interface ArtifactsHost {
  readonly chat: ChatView;
  closeSheet: () => void;
  closeSubSheet: () => void;
  readonly currentId: string | null;
  mountSubSheet: (kind: "policy" | "handoff" | "diff", back: HTMLElement) => void;
  openPreview: (path: string, sessionId?: string | null, replace?: boolean) => Promise<boolean>;
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  readonly session: SessionState | null;
  setSheet: (back: HTMLElement) => void;
  settingsSegButton: (name: "scope" | "tab", id: string, label: string, on: boolean) => HTMLButtonElement;
  readonly sheet: HTMLElement | null;
  sheetKind: SheetKind | null;
  readonly subSheet: HTMLElement | null;
}

export class ArtifactsSheet {
  private readonly host: ArtifactsHost;

  constructor(host: ArtifactsHost) {
    this.host = host;
  }

  // ---------------------------------------------------------------- file preview
  /**
   * D208: 产物弹窗（方案 A「设置式分组」，原型 web/prototype/artifacts-console.html 的 A）。
   * 外壳同设置页 .st-console：左栏「状态 / 来源」分组带计数；右栏是统计卡 + 排序与路径预览栏 + 清单。
   * 「状态不是工具名」—— 每行的 新增/修改 来自桥对「写入前的原文」和现在的文件的比较，所以 write 覆盖一个已有文件会显示「修改」。
   * 点一行就在查看器里预览那个文件（键盘 Enter / 空格落在行上也一样，和行里的「预览」同一条路）；
   * 要对比写入前后的差异点行里的「看改动」（C 方案独立 diff 弹窗）—— 行管「看文件」，按钮管「看改了什么」。
   */
  async openArtifactsSheet(): Promise<void> {
    if (!this.host.currentId) return;
    // 已经开着就别重建：会把筛选与滚动位置打回去（`/artifacts` 与那颗按钮都走这里）。
    if (this.host.sheet?.querySelector(".art-sheet")) return;
    const sessionId = this.host.currentId;
    const cwd = (this.host.session?.cwd ?? "").trim();
    this.host.closeSheet();
    this.host.sheetKind = "display";
    const back = el("div", "st-back");
    const sheet = el("section", "st-console settings-sheet art-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", tr("本会话的产物"));

    // 顶栏：小字眉 + 大标题 + 徽章行；右边「刷新 / 关闭」。
    const head = el("header", "st-head");
    const headMain = el("div", "st-head__main");
    const sub = el("div", "st-sub");
    const badges = el("div", "st-badges");
    headMain.append(
      el("div", "st-eyebrow", tr("产物 · 本会话")),
      el("h2", "st-title", tr("本会话的产物")),
      sub,
      badges,
    );
    const actions = el("div", "st-head__actions");
    const refresh = el("button", "btn ghost", tr("刷新")) as HTMLButtonElement;
    refresh.type = "button";
    const close = el("button", "btn ghost", tr("关闭")) as HTMLButtonElement;
    close.type = "button";
    close.onclick = () => this.host.closeSheet();
    actions.append(refresh, close);
    head.append(headMain, actions);

    const main = el("div", "st-main");
    const nav = el("nav", "st-nav");
    nav.setAttribute("aria-label", tr("筛选"));
    const pane = el("div", "st-pane");
    main.append(nav, pane);

    const foot = el("footer", "st-foot");
    const defaultHint = tr("左栏按状态 / 来源筛选；点一行在查看器里预览，行里的「看改动」对比写入前后的差异");
    const hint = el("span", "st-foot__hint", defaultHint);
    foot.append(hint, el("span", "st-foot__meta", "pi-web-client"));
    sheet.append(head, main, foot);
    back.append(sheet);
    attachWindowGeom("artifacts", {
      back,
      panel: sheet,
      min: [560, 420],
    });
    this.host.overlay(back);
    this.host.setSheet(back);

    // 工具条：排序段 + 路径预览。整条只建一次，换筛选不重建，输入到一半的字不丢。
    const bar = el("div", "st-scopebar art-bar");
    const seg = el("div", "st-seg");
    seg.setAttribute("role", "group");
    const input = el("input", "ns-input mono") as HTMLInputElement;
    input.placeholder = tr("输入路径预览（相对会话工作目录，或绝对路径）");
    input.spellcheck = false;
    const go = el("button", "btn", tr("预览")) as HTMLButtonElement;
    go.type = "button";
    const submit = (): void => {
      const p = input.value.trim();
      if (!p) return;
      // 保持产物面板在底，从这里打开的预览按「←」或 Esc 可回到产物面板（D308）。
      void this.host.openPreview(p);
    };
    go.onclick = submit;
    input.onkeydown = (ev) => {
      if (ev.key === "Enter") submit();
    };
    bar.append(seg, input, go);
    const cardsHost = el("div", "art-cards");
    const groupHost = el("div", "art-group");
    const panelHost = el("div", "settings-panel art-panel");
    pane.append(bar, cardsHost, groupHost, panelHost);

    type Item = { key: string; label: string; test: (r: ArtifactRow) => boolean };
    const srcOf = (r: ArtifactRow): "write" | "deliver" | "mentioned" =>
      r.tool === "mentioned" ? "mentioned" : r.tool === "open_preview" ? "deliver" : "write";
    const groups = (): { label: string; items: Item[] }[] => [
      {
        label: tr("状态"),
        items: [
          { key: "all", label: tr("全部"), test: () => true },
          { key: "new", label: tr("新增"), test: (r) => r.status === "new" },
          { key: "modified", label: tr("修改"), test: (r) => r.status === "modified" },
          { key: "deleted", label: tr("已删除"), test: (r) => r.status === "deleted" },
          { key: "unknown", label: tr("未知"), test: (r) => r.status === "unknown" },
          { key: "same", label: tr("未变"), test: (r) => r.status === "same" },
        ],
      },
      {
        label: tr("来源"),
        items: [
          { key: "src:write", label: tr("工具写入"), test: (r) => srcOf(r) === "write" },
          { key: "src:deliver", label: tr("在预览里打开"), test: (r) => srcOf(r) === "deliver" },
          { key: "src:mentioned", label: tr("回复里提到"), test: (r) => srcOf(r) === "mentioned" },
        ],
      },
    ];

    let data: ArtifactList | null = null;
    let sel = "all";
    let sort: "recent" | "path" = "recent";

    const paintHead = (): void => {
      sub.replaceChildren(tr("会话工作目录") + " ", el("span", "mono", cwd || "—"));
      badges.replaceChildren();
      if (!data) return;
      const s = data.summary;
      badges.append(
        el("span", "st-badge", tr("{p1} 个文件", { p1: data.items.length })),
        el("span", "st-badge", `+${s.added} −${s.removed}`),
      );
      if (s.unknown) badges.append(el("span", "st-badge warn", tr("{p1} 个没有写入前原文", { p1: s.unknown })));
      else if (data.baseline !== "exact") badges.append(el("span", "st-badge warn", tr("部分文件没有写入前的原文")));
    };
    const paintSort = (): void => {
      const mk = (id: "recent" | "path", label: string): HTMLButtonElement => {
        const b = this.host.settingsSegButton("scope", id, label, sort === id);
        b.onclick = () => {
          if (sort === id) return;
          sort = id;
          paintAll();
        };
        return b;
      };
      seg.replaceChildren(mk("recent", tr("按最近")), mk("path", tr("按路径")));
    };
    const paintNav = (): void => {
      const all = data?.items ?? [];
      nav.replaceChildren();
      for (const g of groups()) {
        nav.append(el("div", "st-nav__group", g.label));
        for (const it of g.items) {
          const on = sel === it.key;
          const b = el("button", `st-nav__item${on ? " on" : ""}`) as HTMLButtonElement;
          b.type = "button";
          if (on) b.setAttribute("aria-current", "true");
          b.append(el("span", "st-nav__label", it.label));
          const n = all.filter(it.test).length;
          if (n > 0) b.append(el("span", "st-nav__count", String(n)));
          b.onclick = () => {
            sel = it.key;
            paintAll();
          };
          nav.append(b);
        }
      }
    };
    const paintCards = (): void => {
      const s = data?.summary;
      cardsHost.replaceChildren(
        stCards([
          { label: tr("新增"), value: String(s?.new ?? 0), sub: tr("会话开始前不存在") },
          { label: tr("修改"), value: String(s?.modified ?? 0), sub: tr("写入前后可逐行对比") },
          { label: tr("行数变化"), value: `+${s?.added ?? 0} −${s?.removed ?? 0}`, sub: tr("全部文件合计") },
          { label: tr("未知"), value: String(s?.unknown ?? 0), sub: tr("没有写入前原文，只能猜"), cls: "warn" },
        ]),
      );
    };
    const paintList = (): void => {
      const cur =
        groups()
          .flatMap((g) => g.items)
          .find((i) => i.key === sel) ?? groups()[0]!.items[0]!;
      const rows = (data?.items ?? []).filter(cur.test);
      if (sort === "path") rows.sort((a, b) => a.path.localeCompare(b.path));
      // 「全部」与各分类的计数跟着这一类走；排序段决定同一类里的先后。
      groupHost.replaceChildren(
        stSection(
          cur.label,
          tr("{p1} 个 · {p2}", { p1: rows.length, p2: sort === "path" ? tr("按路径") : tr("最近写入在前") }),
        ),
      );
      panelHost.replaceChildren();
      if (!data) {
        panelHost.append(el("div", "empty", tr("正在比对产物…")));
        return;
      }
      if (!data.items.length) {
        panelHost.append(el("div", "empty", tr("这个会话还没写过文件。AI 回复里提到的路径也可以直接点开预览。")));
        return;
      }
      if (!rows.length) {
        panelHost.append(el("div", "empty", tr("这一类里没有文件。")));
        return;
      }
      for (const r of rows) panelHost.append(this.artifactRow(sessionId, r, data));
    };
    const paintAll = (): void => {
      paintHead();
      paintSort();
      paintNav();
      paintCards();
      paintList();
    };

    // 刷新是 stale-while-revalidate：拿到新数据前不动已经显示的列表，只把光标改成 progress（同设置页的静默重取）。
    const load = async (): Promise<void> => {
      refresh.disabled = true;
      back.style.cursor = "progress";
      try {
        const next = await api.artifactsList(sessionId, this.host.chat.artifacts());
        if (this.host.sheet !== back) return;
        data = next;
        hint.textContent = defaultHint;
      } catch (err: any) {
        if (this.host.sheet !== back) return;
        const msg = String(err?.message ?? err);
        if (data) hint.textContent = tr("刷新失败：{p1}", { p1: msg });
        else panelHost.replaceChildren(el("div", "empty", tr("读不到产物列表：{p1}", { p1: msg })));
        return;
      } finally {
        back.style.cursor = "";
        refresh.disabled = false;
      }
      // 比对是异步的：弹窗可能已经关了，或者已经换成了别的弹窗 —— 上面的守卫已经挡住了。
      paintAll();
    };
    refresh.onclick = () => void load();
    paintAll();
    void load();
  }

  /**
   * 清单里的一行：左边文件名 + 路径（没有可比改动时多一行原因）｜ 行数 · 工具×次数 · 操作｜ 状态徽章。
   * `writes` 是「这个会话写过它几次」，不是行数。
   */
  artifactRow(sessionId: string, r: ArtifactRow, data: ArtifactList): HTMLElement {
    // 行是 div 而不是 <button>：里面要并排放「看改动」和「预览」两颗按钮，button 不能套 button。
    // 键盘可达性照抄分支工作台那条（D289）：role + tabIndex + Enter / 空格。
    const row = el("div", `settings-row art-row st-${r.status}`);
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.title = r.path;
    row.onkeydown = (ev: KeyboardEvent) => {
      if (ev.target !== row) return; // 里面那两颗按钮自己收键
      if (ev.repeat) return; // 按住不放不连发（预览 / 差分都是「开一次」的动作）
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      row.click();
    };
    const label = el("span", "settings-label");
    label.append(el("span", "settings-name art-name", fileNameOf(r.path)));
    const hint = el("span", "settings-hint");
    hint.append(el("span", "art-path", r.path));
    if (!r.diffable && r.why) hint.append(el("span", "art-why", this.artifactWhyText(r.why)));
    const ctl = el("span", "settings-ctl");
    if (r.added || r.removed) ctl.append(el("span", "art-count", `+${r.added} −${r.removed}`));
    ctl.append(el("span", "art-tools", r.tool === "mentioned" ? tr("回复提及") : `${r.tool}×${r.writes}`));
    if (r.estimate) ctl.append(el("span", "art-est", tr("按 git 估算")));
    if (r.diffable) {
      const go = el("button", "art-go") as HTMLButtonElement;
      go.type = "button";
      go.textContent = tr("看改动");
      go.onclick = (ev) => {
        ev.stopPropagation();
        void this.openDiffSheet(sessionId, r.path, data);
      };
      ctl.append(go);
    }
    // 预览对每一行都给：有可比改动的行也要能直接看文件本身（m00341），
    // 不必先进差分、再把差分关掉。D308：预览会压在产物列表上（`.viewer.hi`），关掉它列表还在。
    const open = el("button", "art-open") as HTMLButtonElement;
    open.type = "button";
    open.textContent = tr("预览");
    open.onclick = (ev) => {
      ev.stopPropagation();
      void this.host.openPreview(r.path);
    };
    ctl.append(open);
    // 点行本身 = 预览（不关产物面板，D308）；diff 只留「看改动」那颗按钮 ——
    // 以前点行是「有可比改动就看改动」，用户看着这一行只想要文件本身。
    // 例外：已删除的行磁盘上已经不在了，预览只会是一屏报错；那种行点开仍是删除的 diff。
    row.onclick = () => {
      if (r.status === "deleted" && r.diffable) void this.openDiffSheet(sessionId, r.path, data);
      else void this.host.openPreview(r.path);
    };
    row.append(label, hint, ctl, el("span", `art-badge st-${r.status}`, this.artStatusLabel(r.status)));
    return row;
  }

  private artStatusLabel(status: ArtifactRow["status"]): string {
    if (status === "new") return tr("新增");
    if (status === "modified") return tr("修改");
    if (status === "same") return tr("未变");
    if (status === "deleted") return tr("已删除");
    return tr("未知");
  }

  /**
   * C 方案：独立 diff 弹窗 —— 左边换文件，右边左右对照，键盘 j/k 换文件、←/→ 跳 hunk。
   * 和查看器分开是故意的：查看器负责「看文件」，这里负责「看这次改了什么」，各占一个全屏。
   */
  private async openDiffSheet(sessionId: string, path: string, known?: ArtifactList): Promise<void> {
    // m00341：从产物列表点进来时不再关掉列表 —— 差分压成它的子层，关掉（关闭 / Esc）
    // 回到原来那份列表，筛选和滚动位置都还在。今天唯一的调用方是产物列表，一定有父层；
    // 没有父层时（比如以后改成从聊天直接开差分）走下面那条「自己就是一页面板」的老路，
    // 两条路的关闭行为一样（都只退自己）：所以这里的 if / else 是两种落点，不是兜底。
    const overSheet = Boolean(this.host.sheet);
    if (overSheet) this.host.closeSubSheet();
    else {
      this.host.closeSheet();
      this.host.sheetKind = "display";
    }
    const back = el("div", overSheet ? "sheet-sub-back" : "sheet-back");
    back.tabIndex = -1;
    const alive = (): boolean => (overSheet ? this.host.subSheet === back : this.host.sheet === back);
    const dismiss = (): void => {
      if (overSheet) this.host.closeSubSheet();
      else this.host.closeSheet();
    };
    const sheet = el("div", "sheet diff-sheet");
    const head = el("div", "sheet-head");
    const title = el("div", "sheet-title diff-title");
    const hint = el("div", "diff-hint", tr("j / k 换文件 · ← / → 换 hunk · Esc 关闭"));
    const close = el("button", "btn ghost", tr("关闭"));
    close.onclick = () => dismiss();
    head.append(title, hint, close);
    const rail = el("div", "diff-rail");
    const main = el("div", "diff-main");
    const body = el("div", "diff-body");
    body.append(rail, main);
    sheet.append(head, body);
    back.append(sheet);
    attachWindowGeom("diff", {
      back,
      panel: sheet,
      min: [520, 360],
    });
    this.host.overlay(back, "window", { enter: "drawer" });
    if (overSheet) this.host.mountSubSheet("diff", back);
    else this.host.setSheet(back);
    back.focus();

    let data = known;
    if (!data) {
      try {
        data = await api.artifactsList(sessionId, this.host.chat.artifacts());
      } catch {
        data = undefined;
      }
      if (!alive()) return;
    }
    const files = (data?.items ?? []).filter((r) => r.diffable);
    if (!files.length) {
      main.replaceChildren(el("div", "empty", tr("这个会话没有可以对比改动的文件。")));
      return;
    }
    let current = files.findIndex((r) => r.path === path);
    if (current < 0) current = 0;
    let hunkEls: HTMLElement[] = [];
    let hunkIdx = 0;

    const paintRail = (): void => {
      rail.replaceChildren();
      for (let i = 0; i < files.length; i++) {
        const r = files[i]!;
        const b = el("button", `diff-file st-${r.status}`);
        if (i === current) b.classList.add("on");
        const nm = fileNameOf(r.path);
        b.append(
          el("span", `diff-dot st-${r.status}`),
          el("span", "diff-file-name", nm),
          el("span", "diff-file-count", `+${r.added} −${r.removed}`),
        );
        b.title = r.path;
        b.onclick = () => {
          current = i;
          paintRail();
          void loadInto();
        };
        rail.append(b);
      }
    };

    const loadInto = async (): Promise<void> => {
      const row = files[current];
      if (!row) return;
      const nm = fileNameOf(row.path);
      const artIc = el("span", "art-ico");
      artIc.append(icon(fileIcon(row.path), { size: 14 }));
      title.replaceChildren(artIc, el("span", "diff-name", nm));
      title.append(
        el("span", `art-badge st-${row.status}`, this.artStatusLabel(row.status)),
        el("span", "art-count", `+${row.added} −${row.removed}`),
      );
      if (row.estimate) title.append(el("span", "art-est", tr("按 git 估算")));
      main.replaceChildren(el("div", "empty", tr("正在读改动…")));
      let d: ArtifactDiff;
      try {
        d = await api.artifactDiff(sessionId, row.path);
      } catch (err: any) {
        if (alive()) main.replaceChildren(el("div", "empty", String(err?.message ?? err)));
        return;
      }
      if (!alive()) return;
      hunkEls = [];
      hunkIdx = 0;
      const bar = el("div", "diff-bar");
      bar.append(el("span", "diff-path", d.path));
      const open = el("button", "btn ghost", tr("在查看器里打开"));
      open.onclick = () => void this.host.openPreview(d.path);
      bar.append(open);
      const scroll = el("div", "diff-scroll");
      if (d.reason || !d.hunks.length) {
        scroll.append(el("div", "empty", this.diffReasonText(d)));
        main.replaceChildren(bar, scroll);
        return;
      }
      // 整份只有新增（或只有删除）时没有「对比」可看：单栏铺满，别把一半地方留给空白。
      const only = this.onlySide(d);
      const pad = el("div", "diff-pad");
      for (const h of d.hunks) {
        const hh = el("div", "diff-hunk", h.header);
        hunkEls.push(hh);
        pad.append(hh, only ? this.unifiedTable(h, only) : this.sideBySide(h));
      }
      if (d.truncated) pad.append(el("div", "diff-note", tr("改动太多，只显示了前面一部分。")));
      scroll.append(pad);
      main.replaceChildren(bar, scroll);
    };

    back.addEventListener("keydown", (ev) => {
      if (!alive()) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        dismiss();
        return;
      }
      if (ev.key === "j" || ev.key === "k") {
        const next = current + (ev.key === "j" ? 1 : -1);
        if (next < 0 || next >= files.length) return;
        ev.preventDefault();
        current = next;
        paintRail();
        void loadInto();
        return;
      }
      if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
        const next = hunkIdx + (ev.key === "ArrowRight" ? 1 : -1);
        if (next < 0 || next >= hunkEls.length) return;
        ev.preventDefault();
        hunkIdx = next;
        hunkEls[hunkIdx]?.scrollIntoView({ block: "start" });
      }
    });

    paintRail();
    void loadInto();
  }

  /** `why` 是桥发的码（D208），句子在这边 —— 桥不拼界面文案。 */
  private artifactWhyText(why: ArtifactWhy): string {
    switch (why) {
      case "no-baseline":
        return tr("会话开始时没有留下原文（桥没在运行或扩展被关了），文件也不在 git 的 HEAD 里");
      case "delivered-only":
        return tr("这个文件不是写入工具写的（脚本 / 程序生成的），没有写入前的原文；点开就是看它现在的样子");
      case "mentioned-only":
        return tr("从回复提及的路径补收（非写入工具直接写入），点开看当前内容");
      case "git-head-missing":
        return tr("这个文件在 git 的 HEAD 里读不出来");
      case "snapshot-too-big":
        return tr("写入前那份原文超过 2 MB，只记了大小");
      case "size-only":
        return tr("写入前那份原文超过 2 MB，只能比较大小");
      case "binary-size-only":
        return tr("二进制文件，只能比较大小");
      case "built-then-deleted":
        return tr("建过又删掉了");
      case "diff-too-large":
        return tr("文件太大，没有逐行比对（只比了大小）");
      case "diff-rewrite":
        return tr("改动太大，按「整体重写」统计");
      default:
        return "";
    }
  }

  private diffReasonText(d: ArtifactDiff): string {
    if (d.reason === "no-baseline")
      return tr("这个文件没有写入前的原文，读不出改了什么。点「在查看器里打开」看现在的样子。");
    if (d.reason === "binary")
      return tr("二进制文件，只记了大小：{p1} → {p2}", {
        p1: fmtSize(d.sizeBefore ?? 0),
        p2: fmtSize(d.sizeAfter ?? 0),
      });
    if (d.reason === "too-large") return tr("文件太大，没有逐行比对（只比了大小）。");
    if (d.reason === "rewrite") return tr("改动太大，按「整体重写」处理，没有逐行比对。");
    return tr("和写入前相比没有变化。");
  }

  /**
   * 整份改动只有一种行（全是 `+` 或全是 `-`，典型是新建文件）时没有两边可比 ——
   * 返回该用哪一边的行号来决定单栏；混着改的照旧左右对照。
   */
  private onlySide(d: ArtifactDiff): "new" | "old" | null {
    let plus = false;
    let minus = false;
    for (const h of d.hunks) {
      for (const ln of h.lines) {
        if (ln.kind === "+") plus = true;
        else if (ln.kind === "-") minus = true;
        if (plus && minus) return null;
      }
    }
    return plus ? "new" : minus ? "old" : null;
  }

  /**
   * 单栏：一行「号 + 代码」铺满宽度。给整份只有新增 / 只有删除的文件用 ——
   * 另一边整列都是空的，左右对照只会把代码挤进半屏（新建文件尤其明显）。
   */
  private unifiedTable(h: ArtifactHunk, side: "old" | "new"): HTMLElement {
    const table = el("div", "diff-table unified");
    for (const ln of h.lines) {
      const row = el("div", "diff-row");
      const no = el("span", "diff-no", String((side === "old" ? ln.oldNo : ln.newNo) ?? ""));
      const text = el("span", "diff-text");
      text.textContent = ln.text;
      const kind = ln.kind === "-" ? "minus" : ln.kind === "+" ? "plus" : "same";
      no.classList.add(kind);
      text.classList.add(kind);
      row.append(no, text);
      table.append(row);
    }
    return table;
  }

  /**
   * 把一个 unified hunk 摊成左右两列：连续的 - 和 + 先配对成一行一行，中间垫空行保持对齐。
   * 上下文行两边都画 —— 左右对照最容易读的就是「同一行原来是什么、现在是什么」。
   */
  private sideBySide(h: ArtifactHunk): HTMLElement {
    const table = el("div", "diff-table");
    const pairs: { left?: ArtifactDiffLine; right?: ArtifactDiffLine }[] = [];
    let dels: ArtifactDiffLine[] = [];
    let adds: ArtifactDiffLine[] = [];
    const flush = (): void => {
      const n = Math.max(dels.length, adds.length);
      for (let i = 0; i < n; i++) pairs.push({ left: dels[i], right: adds[i] });
      dels = [];
      adds = [];
    };
    for (const ln of h.lines) {
      if (ln.kind === "-") dels.push(ln);
      else if (ln.kind === "+") adds.push(ln);
      else {
        flush();
        pairs.push({ left: ln, right: ln });
      }
    }
    flush();
    const cell = (row: HTMLElement, ln: ArtifactDiffLine | undefined, side: "old" | "new"): void => {
      const no = el("span", "diff-no", ln ? String((side === "old" ? ln.oldNo : ln.newNo) ?? "") : "");
      const text = el("span", "diff-text");
      text.textContent = ln ? ln.text : "";
      const kind = !ln ? "blank" : ln.kind === "-" ? "minus" : ln.kind === "+" ? "plus" : "same";
      no.classList.add(kind);
      text.classList.add(kind);
      row.append(no, text);
    };
    for (const p of pairs) {
      const row = el("div", "diff-row");
      cell(row, p.left, "old");
      cell(row, p.right, "new");
      table.append(row);
    }
    return table;
  }
}
