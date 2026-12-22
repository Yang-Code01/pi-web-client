/**
 * 新建会话弹层：挑工作目录（目录选择器 + 左栏的工作区 / 最近目录）、名字与「高级」启动参数，确认后发 `create`。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 1 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `NewSessionHost` 里；
 * 数据项是 getter，搬过来的方法体里的类型收窄照旧成立。`creating` / `newSheetPicks` / `newSheetWsCreating`
 * 是公开字段：桥的回包（会话起来了 / 启动失败 / 工作区建好了）在 App 的 `onMessage` 里处理，要读写它们。
 */
import { createEl as el } from "./chat.ts";
import { mountDirPicker, type DirPicker } from "./dirpicker.ts";
import { appendModelOptions } from "./modelgroups.ts";
import { shortModelName } from "./model-sheet.ts";
import { buildTree } from "./tree.ts";
import { cleanDirPath, dirBaseName } from "./wsmanage.ts";
import type { ManageState, ModelInfo, SessionState, WorkspaceState } from "./types.ts";
import { errText, tr } from "./i18n/index.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import type { SheetHost } from "./sheet-host.ts";

/** #278：桥的 hello `caps` 里表示「ws.create 带 dir 能按目录建组」。旧桥没有这项。 */
export const WS_CREATE_DIR_CAP = "ws.create.dir";

function firstPath(...values: (string | undefined)[]): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

/** 最近用过的工作目录（新建会话弹层与内网通新会话预选共用同一份 localStorage 列表）。 */
export function readRecentCwds(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem("pi.recentCwds") ?? "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export interface NewSessionSource {
  /** 「内网通兼容 mac 主题」——分享卡片的标题。 */
  title: string;
  /** 一句话说明来源 / 原目录，显示在标题下面。 */
  note?: string;
  /** 打开弹层时默认选中的目标目录（通常是分享里的原目录，或上次用过的目录）。 */
  cwd?: string;
  /** 点「新建会话」时真正执行接受；`done` 传错误文案，成功时弹层自己关。 */
  accept(cwd: string, name: string, done: (error?: string) => void): void;
}

export interface NewSessionHost {
  sheet: SheetHost;
  send(msg: unknown): void;
  /** 写操作先过 step-up（公网页面），过了才执行 `run`。 */
  act(run: () => void): void;
  flashToast(text: string, bad: boolean, ms: number): void;
  readonly session: SessionState | null;
  readonly sessions: SessionState[];
  readonly models: ModelInfo[];
  readonly manage: ManageState;
  readonly workspaces: WorkspaceState;
  /** 桥 hello 里报的能力。 */
  readonly bridgeCaps: string[];
  /** 新建文件夹 / 新建文件共用的等待表（App 的 `onMessage` 收到结果时取出回调）。 */
  readonly mkWaits: Map<string, (res: { path?: string; error?: string }) => void>;
  currentWsId(): string | null;
  /** 目录选择器旁边的「主目录」按钮。 */
  dirHome(getCwd: () => string): { node: HTMLButtonElement; bind: (picker: DirPicker) => void };
  openFromList(id: string): void;
  switchToWsGroup(id: string): void;
}

export class NewSessionSheet {
  /** The new-session dialog stays up until the bridge answers with the started session (or an error). */
  creating: { finish: (error?: string) => void } | null = null;
  /** #499：新会话弹层左栏里那颗「用这个目录新建工作区」，建完原地补一行（不关弹层、不切走）。 */
  newSheetPicks: (() => void) | null = null;
  newSheetWsCreating = false;

  private readonly host: NewSessionHost;

  constructor(host: NewSessionHost) {
    this.host = host;
  }

  /**
   * 新会话对话框的默认工作目录：**先看现在开着的会话**——在 A 会话里点 ＋ 就该默认 A 的目录，
   * 换到 B 会话点 ＋ 就默认 B 的（D59）。`pi.lastCwd` 只在上次创建时写过，切会话不会更新，
   * 放在它前面会把「当前在哪」这个更强的信号盖掉，所以顺序是 当前会话 → 上次用的 → 最近更新的会话。
   */
  private defaultCwd(): string {
    const open = (this.host.session?.cwd ?? "").trim();
    if (open) return open;
    const latest = [...this.host.sessions].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.cwd;
    return localStorage.getItem("pi.lastCwd") || latest || "";
  }

  private createSession(cwd: string, name: string, onSent: () => void, options?: Record<string, unknown>): void {
    this.rememberCwd(cwd);
    this.host.act(() => {
      onSent();
      this.host.send({
        type: "create",
        cwd,
        ...(name ? { name } : {}),
        ...(options && Object.keys(options).length ? { options } : {}),
      });
    });
  }

  /** 记住这次用的目录：接受一段分享和普通新建共用同一份「最近」。 */
  private rememberCwd(cwd: string): void {
    localStorage.setItem("pi.lastCwd", cwd);
    const recent = readRecentCwds().filter((c) => c !== cwd);
    localStorage.setItem("pi.recentCwds", JSON.stringify([cwd, ...recent].slice(0, 12)));
  }

  /**
   * #28 「高级」: the pi CLI flags for one session (--model, --thinking, --tools, -e, --skill,
   * --append-system-prompt, -ne, -nc, --no-mcp, --offline). The bridge validates and remembers them,
   * so taking the session over again later starts pi with the same flags.
   */
  private launchOptionsBox(): { node: HTMLElement; read: () => Record<string, unknown> } {
    const box = el("details", "ns-advanced");
    box.append(el("summary", "", tr("高级：启动参数（相当于 pi 的命令行选项）")));
    const grid = el("div", "ns-adv-grid");
    const field = (label: string, input: HTMLElement, hint?: string) => {
      const wrap = el("label", "ns-adv-field");
      wrap.append(el("span", "ns-adv-label", label), input);
      if (hint) wrap.append(el("span", "ns-adv-hint", hint));
      grid.append(wrap);
    };
    const model = el("select", "ns-input") as HTMLSelectElement;
    model.append(new Option(tr("（用默认模型）"), ""));
    appendModelOptions(
      model,
      this.host.models,
      undefined,
      (m) => shortModelName(m.name),
      tr("当前使用"),
      tr("最近使用"),
    );
    field(tr("模型 --model"), model);
    const thinking = el("select", "ns-input") as HTMLSelectElement;
    for (const lv of ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"])
      thinking.append(new Option(lv || tr("（默认）"), lv));
    field(tr("思考 --thinking"), thinking);
    const tools = el("input", "ns-input mono") as HTMLInputElement;
    tools.placeholder = tr("例如 read,grep,find,ls 或 +codemode,-write");
    field(tr("工具 --tools"), tools, tr("普通名字＝只用这些；+x / -x＝在默认基础上增减（两种不能混用）"));
    const ext = el("textarea", "ns-input mono") as HTMLTextAreaElement;
    ext.rows = 2;
    ext.placeholder = tr("一行一个扩展文件或目录");
    field(tr("额外扩展 -e"), ext);
    const skills = el("textarea", "ns-input mono") as HTMLTextAreaElement;
    skills.rows = 2;
    skills.placeholder = tr("一行一个技能文件或目录");
    field(tr("额外技能 --skill"), skills);
    const prompt = el("textarea", "ns-input") as HTMLTextAreaElement;
    prompt.rows = 3;
    prompt.placeholder = tr("追加到系统提示词的文字（或一个文件路径）");
    field(tr("追加系统提示词"), prompt);
    const flags = el("div", "ns-adv-flags");
    const flag = (key: string, label: string, title: string) => {
      const wrap = el("label", "ns-adv-flag");
      const box = el("input") as HTMLInputElement;
      box.type = "checkbox";
      box.dataset.key = key;
      wrap.title = title;
      wrap.append(box, el("span", "", label));
      flags.append(wrap);
    };
    flag("noBuiltinTools", tr("不要内置工具"), tr("--no-builtin-tools：关掉 read/bash/edit/write 等，只留扩展工具"));
    flag("noExtensions", tr("不加载扩展"), tr("-ne：不加载已发现 / 配置 / 内置的扩展（审批门禁照样加载）"));
    flag("noContextFiles", tr("不读 AGENTS.md"), tr("-nc：不读 AGENTS.md / CLAUDE.md"));
    flag("noMcp", tr("不连 MCP"), "--no-mcp");
    flag("offline", tr("离线"), tr("--offline：不做自动联网（例如刷新模型目录）"));
    grid.append(flags);
    box.append(grid);
    const read = () => {
      const out: Record<string, unknown> = {};
      if (model.value) out.model = model.value;
      if (thinking.value) out.thinking = thinking.value;
      if (tools.value.trim()) out.tools = tools.value.trim();
      if (ext.value.trim())
        out.extensions = ext.value
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter(Boolean);
      if (skills.value.trim())
        out.skills = skills.value
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter(Boolean);
      if (prompt.value.trim()) out.appendSystemPrompt = prompt.value.trim();
      for (const cb of flags.querySelectorAll<HTMLInputElement>("input[type=checkbox]"))
        if (cb.checked && cb.dataset.key) out[cb.dataset.key] = true;
      return out;
    };
    return { node: box, read };
  }

  // eslint-disable-next-line complexity -- 来源预设只加一层分支；方法原本贴着上限，拆开会把目录状态抬出去
  open(preset?: { cwd?: string; note?: string; name?: string; source?: NewSessionSource }): void {
    this.host.sheet.begin("new");
    const back = el("div", "sheet-back center");
    const sheet = el("div", "sheet ws-new-sheet new-sheet");
    sheet.classList.toggle("has-source", Boolean(preset?.source));
    const head = el("div", "sheet-head");
    head.append(el("div", "sheet-title", preset?.source ? tr("基于这段会话新建") : tr("开新会话")));
    const close = el("button", "btn ghost", tr("关闭")) as HTMLButtonElement;
    close.type = "button";
    close.onclick = () => this.host.sheet.close();
    head.append(close);

    // #499：名字整行、默认值就是「新会话」—— 写在占位里，用户不用先删掉它再打字。
    const nameField = el("input", "ns-input ns-name") as HTMLInputElement;
    nameField.id = "ns-new-name";
    nameField.placeholder = tr("新会话");
    nameField.maxLength = 120;
    // #487：交接过来的名字先填上，可改可清；空串等于不填（票号取完是空的时候）。
    // `maxLength` 只管打字、管不到程序赋值，所以自己截：120 个 UTF-16 码元（桥在 `sessions.ts:1409`
    // 也是按单位数拒的），切点正落在代理对中间时少收一个，否则名字里会留半个 emoji。
    const presetName = preset?.name?.trim() ?? "";
    const budget =
      presetName.length > nameField.maxLength && /[\uD800-\uDBFF]/.test(presetName.charAt(nameField.maxLength - 1))
        ? nameField.maxLength - 1
        : nameField.maxLength;
    nameField.value = presetName.slice(0, budget);
    // 名字旁边给它一个标签：这排三个框（名字 / 路径 / 筛选）以前长得一模一样，分不出哪个是必填的。
    const nameLabel = el("label", "ns-namelbl", tr("名字"));
    nameLabel.htmlFor = nameField.id;
    // 右端写「将在哪儿新建」：以前只藏在底栏那句说明里，跟按钮挤在一行。
    const whereHint = el("span", "ns-where");
    const nameRow = el("div", "ns-namerow");
    nameRow.append(nameLabel, nameField, whereHint);

    const body = el("div", "ws-new-body");
    const side = el("div", "ws-new-side");
    const dirHost = el("div", "ws-new-dir");
    body.append(side, dirHost);

    let current = cleanDirPath(firstPath(preset?.cwd, this.defaultCwd()));
    let picker: DirPicker | null = null;
    const sameDir = (a: string, b: string): boolean =>
      a !== "" && b !== "" && cleanDirPath(a).toLowerCase() === cleanDirPath(b).toLowerCase();
    /** 这个目录下已经开着的会话（归档的不算：它们不是「打开」的候选）。 */
    const sessionsHere = (): SessionState[] =>
      current
        ? this.host.sessions.filter((s) => !this.host.manage.archived.includes(s.id) && sameDir(s.cwd ?? "", current))
        : [];

    // 左栏：已经在列表里的工作区（手动组不算）+「用这个目录新建工作区」+ 最近用过的目录。
    const sideRows: { key: string; node: HTMLButtonElement; here: boolean }[] = [];
    const addSide = (key: string, name: string, color: string | null, here = false, into?: HTMLElement): void => {
      if (!key || sideRows.some((r) => sameDir(r.key, key))) return;
      const row = el("button", "model-row ws-new-pick") as HTMLButtonElement;
      row.type = "button";
      row.dataset.ws = key;
      row.title = key;
      const dot = el("span", "ws-dot");
      if (color) dot.style.background = color;
      else dot.classList.add("ws-dot-ghost");
      const label = el("span", "m-name", name);
      row.append(dot, label);
      if (here) row.append(el("span", "ws-here", tr("这里")));
      row.onclick = () => void picker?.go(key);
      (into ?? picks).append(row);
      sideRows.push({ key, node: row, here });
    };
    const paintSide = (): void => {
      for (const row of sideRows) row.node.classList.toggle("on", sameDir(row.key, current));
    };
    // 左栏可能很长（组 + 最近）：标题和列表进可滚的那一层，底下的「新建工作区」钉住不跟着滚。
    const sideScroll = el("div", "ws-new-scroll");
    side.append(sideScroll);
    sideScroll.append(el("div", "ws-new-side-title", tr("已经在列表里")));
    const picks = el("div", "ws-new-picks");
    sideScroll.append(picks);
    // 「最近」自己一层：标题和行都跟着每次重绘重算，不然它们会留在 DOM 里、脱出 sideRows。
    const recentTitle = el("div", "ws-new-side-title", tr("最近"));
    const recentPicks = el("div", "ws-new-picks");
    recentTitle.hidden = true;
    sideScroll.append(recentTitle, recentPicks);
    /** 手动组不进这一栏：它们不是「按目录」的，点了也对不上一个路径。 */
    const pickGroups = () =>
      buildTree(this.host.sessions, this.host.manage, this.host.workspaces, "").groups.filter((group) => !group.manual);
    // #499：新建工作区的入口就摆在组行下面 —— 用户在弹层里挑到一个新目录，不必先关掉弹层去建组。
    const wsAdd = el("button", "model-row ws-new-add") as HTMLButtonElement;
    wsAdd.type = "button";
    wsAdd.append(el("span", "ico", "+"), el("span", "m-name", tr("用这个目录新建工作区")));
    wsAdd.title = tr("把这个目录加成工作区（名字取目录名），建完还在这个弹层里");
    wsAdd.onclick = () => {
      if (this.newSheetWsCreating) return;
      if (!current) {
        this.host.flashToast(tr("先挑一个工作目录"), false, 3200);
        return;
      }
      if (!this.host.bridgeCaps.includes(WS_CREATE_DIR_CAP)) {
        this.host.flashToast(tr("这个 pi 还不支持按目录建工作区，请升级 pi-web-client"), false, 4000);
        return;
      }
      const have = pickGroups().find((group) => sameDir(group.key, current));
      if (have) {
        this.host.flashToast(tr("这个目录已经在「{p1}」里了", { p1: have.name }), false, 3600);
        return;
      }
      this.newSheetWsCreating = true;
      wsAdd.disabled = true;
      this.host.act(() => this.host.send({ type: "manage", action: "ws.create", dir: current }));
    };
    /** 「最近」：先用过又没进上面那组的目录，再按会话更新时间补，最长 6 条。 */
    const paintRecent = (): void => {
      const recentDirs: string[] = [];
      for (const dir of [
        ...readRecentCwds(),
        ...[...this.host.sessions].sort((a, b) => b.updatedAt - a.updatedAt).map((s) => s.cwd),
      ]) {
        const abs = cleanDirPath(dir ?? "");
        if (!abs || recentDirs.some((d) => sameDir(d, abs))) continue;
        recentDirs.push(abs);
        if (recentDirs.length >= 6) break;
      }
      recentPicks.replaceChildren();
      const fresh = recentDirs.filter((dir) => !sideRows.some((r) => sameDir(r.key, dir)) && !sameDir(dir, current));
      recentTitle.hidden = fresh.length === 0;
      for (const dir of fresh) addSide(dir, dirBaseName(dir), null, false, recentPicks);
    };
    const paintPicks = (): void => {
      picks.replaceChildren();
      sideRows.length = 0;
      const hereWs = this.host.currentWsId();
      const groups = pickGroups();
      for (const group of groups) addSide(group.key, group.name, group.color, group.id === hereWs);
      if (!groups.length) picks.append(el("div", "empty", tr("还没有按目录分的工作区")));
      wsAdd.disabled = this.newSheetWsCreating || !current || !this.host.bridgeCaps.includes(WS_CREATE_DIR_CAP);
      // 先重算最近那一组（刚建好的工作区要从这里消失），高亮最后统一上。
      paintRecent();
      paintSide();
    };
    this.newSheetPicks = paintPicks;
    paintPicks();
    side.append(wsAdd);

    const mkBtn = el("button", "btn ghost dir-mk", tr("＋ 新建文件夹")) as HTMLButtonElement;
    mkBtn.title = tr("在当前目录下新建一个文件夹");
    const mkRow = el("div", "dir-mkrow");
    mkRow.hidden = true;
    const mkInput = el("input", "ns-input mono") as HTMLInputElement;
    mkInput.placeholder = tr("新文件夹名");
    mkInput.maxLength = 255;
    const mkOk = el("button", "btn primary", tr("创建")) as HTMLButtonElement;
    const mkCancel = el("button", "btn ghost", tr("取消")) as HTMLButtonElement;
    const mkErr = el("div", "ns-error dir-mkerr");
    const mkFields = el("div", "ns-row");
    mkFields.append(mkInput, mkOk, mkCancel);
    mkRow.append(mkFields, mkErr);
    const home = this.host.dirHome(() => current);

    const err = el("div", "ns-error");
    const status = el("div", "ns-status");
    status.hidden = true;
    status.append(el("span", "act-spin"), el("span", "", tr("正在启动会话…（拉起 pi 进程，通常要几秒）")));
    const foot = el("div", "sheet-foot");
    const note = el("div", "ws-new-note");
    const openExisting = el("button", "btn ghost", tr("打开已有的")) as HTMLButtonElement;
    openExisting.type = "button";
    const ok = el("button", "btn primary", preset?.source ? tr("新建会话") : tr("新会话")) as HTMLButtonElement;
    ok.type = "button";
    foot.append(note, openExisting, ok);
    const advanced = this.launchOptionsBox();

    /** 底栏说明和「打开已有的」跟着当前目录走；名字框右边的目标路径也一起刷。 */
    const paintFoot = (): void => {
      const here = sessionsHere();
      whereHint.textContent = current ? tr("将在 {p1} 新建", { p1: current }) : "";
      if (!current) note.textContent = tr("先挑一个工作目录");
      else if (here.length) note.textContent = tr("这个目录已有 {p1} 个会话", { p1: String(here.length) });
      else note.textContent = "";
      openExisting.hidden = here.length === 0;
      ok.disabled = !current;
    };

    // 目录浏览只有一份实现（dirpicker.ts），这里只多做三件事：定位回工作目录 + 新建文件夹 + 走目录就等于选目录。
    picker = mountDirPicker(dirHost, {
      start: current,
      files: false,
      // #499：右栏常显浏览（不再有「📁 浏览」开合），路径框、筛选、排序都在里面。
      filter: true,
      pathBox: true,
      sortable: true,
      defaultSort: { key: "name", dir: "asc" },
      head: [home.node, mkBtn],
      beforeList: [mkRow],
      fallback: true,
      onState: (state) => {
        current = state.path;
        mkBtn.hidden = !state.path || !!state.error;
        paintSide();
        paintFoot();
        closeMk();
      },
    });
    home.bind(picker);

    const sourceBox = preset?.source
      ? (() => {
          const box = el("div", "ns-source");
          box.append(
            el("div", "ns-source-title", preset.source.title),
            el(
              "div",
              "ns-source-sub",
              preset.source.note ?? tr("会复制历史，不会改动原会话；原目录不在这台机器上时，换成你选的目录。"),
            ),
          );
          return box;
        })()
      : null;
    sheet.append(
      head,
      ...(sourceBox ? [sourceBox] : []),
      ...(preset?.note ? [el("div", "ns-note", preset.note)] : []),
      nameRow,
      body,
      advanced.node,
      err,
      status,
      foot,
    );
    back.append(sheet);
    attachWindowGeom("new-session", {
      back,
      panel: sheet,
    });
    this.host.sheet.mount(back);
    paintSide();
    paintFoot();

    let mkBusy = false;
    const setMkBusy = (busy: boolean): void => {
      mkBusy = busy;
      mkInput.disabled = busy;
      mkOk.disabled = busy;
      mkOk.textContent = busy ? tr("创建中…") : tr("创建");
    };
    function closeMk(): void {
      mkRow.hidden = true;
      mkErr.textContent = "";
      mkInput.value = "";
    }
    mkBtn.onclick = () => {
      if (!current) return;
      mkRow.hidden = false;
      mkErr.textContent = "";
      mkInput.focus();
    };
    mkCancel.onclick = () => {
      if (!mkBusy) closeMk();
    };
    const submitMk = (): void => {
      const name = mkInput.value.trim();
      const parent = current;
      if (!name || !parent || mkBusy) return;
      if (/[\\/]/.test(name)) {
        mkErr.textContent = tr("文件夹名里不能有 / 或 \\（一次只建一层）");
        return;
      }
      this.host.act(() => {
        const reqId = `mk:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        setMkBusy(true);
        mkErr.textContent = "";
        const timer = setTimeout(() => {
          if (!this.host.mkWaits.delete(reqId)) return;
          setMkBusy(false);
          mkErr.textContent = tr("服务端没有响应，稍后再试");
        }, 15000);
        this.host.mkWaits.set(reqId, (res) => {
          clearTimeout(timer);
          if (!this.host.sheet.isCurrent(back)) return;
          setMkBusy(false);
          if (res.error || !res.path) {
            mkErr.textContent = res.error ? errText(res) : tr("创建失败");
            mkInput.focus();
            return;
          }
          // Step into the new folder: that also makes it the chosen working directory.
          void picker?.go(res.path);
        });
        this.host.send({ type: "mkdir", reqId, parent, name });
      });
    };
    mkOk.onclick = submitMk;
    mkInput.onkeydown = (ev) => {
      if (ev.isComposing) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        submitMk();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        if (!mkBusy) closeMk();
      }
    };

    openExisting.onclick = (): void => {
      const here = sessionsHere();
      if (!here.length) return;
      this.host.sheet.close();
      if (here.length === 1) {
        this.host.openFromList(here[0].id);
        return;
      }
      // 多个：把左栏滚到那一组，让用户自己挑（和「新建工作区 → 带你过去」同一个出口）。
      const group = buildTree(this.host.sessions, this.host.manage, this.host.workspaces, "").groups.find(
        (g) => !g.manual && sameDir(g.key, current),
      );
      if (group) this.host.switchToWsGroup(group.id);
      else this.host.flashToast(tr("这个目录有 {p1} 个会话，在左栏里挑一个", { p1: String(here.length) }), false, 4000);
    };

    const setBusy = (busy: boolean): void => {
      status.hidden = !busy;
      for (const node of [nameField, ok, close] as (HTMLInputElement | HTMLButtonElement)[]) node.disabled = busy;
      body.classList.toggle("disabled", busy);
      ok.textContent = busy ? tr("启动中…") : preset?.source ? tr("新建会话") : tr("新会话");
    };
    const submit = (): void => {
      if (this.creating) return;
      const cwd = current.trim();
      if (!cwd) {
        err.textContent = tr("先选一个工作目录");
        return;
      }
      err.textContent = "";
      if (preset?.source) {
        this.rememberCwd(cwd);
        setBusy(true);
        const timer = setTimeout(() => this.creating?.finish(tr("等了 60 秒还没建好，看看服务端日志")), 60000);
        this.creating = {
          finish: (error) => {
            clearTimeout(timer);
            this.creating = null;
            if (!this.host.sheet.isCurrent(back)) return;
            if (!error) {
              this.host.sheet.close();
              return;
            }
            setBusy(false);
            err.textContent = error;
          },
        };
        preset.source.accept(cwd, nameField.value.trim(), (error) => this.creating?.finish(error));
        return;
      }
      this.createSession(
        cwd,
        nameField.value.trim(),
        () => {
          setBusy(true);
          const timer = setTimeout(() => this.creating?.finish(tr("等了 60 秒还没启动起来，看看服务端日志")), 60000);
          this.creating = {
            finish: (error) => {
              clearTimeout(timer);
              this.creating = null;
              if (!this.host.sheet.isCurrent(back)) return;
              if (!error) {
                this.host.sheet.close();
                return;
              }
              setBusy(false);
              err.textContent = error;
            },
          };
        },
        advanced.read(),
      );
    };
    ok.onclick = submit;
    nameField.onkeydown = (ev) => {
      if (ev.key === "Enter" && !ev.isComposing) {
        ev.preventDefault();
        submit();
      }
    };
    queueMicrotask(() => {
      nameField.focus();
      // #487：预填的名字把光标放末尾 —— 接着补两个字，而不是一打字就覆盖整段。
      if (nameField.value) nameField.setSelectionRange(nameField.value.length, nameField.value.length);
    });
  }
}
