import { attachWindowGeom } from "./dialoggeom.ts";
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import "./filesearch.css";
import { markSurface } from "./modal.ts";

/**
 * D321：整机文件搜索面板（控制台式）。
 *
 * 外壳复用「设置 → 本机管理」的 `.sys-*`，与附件弹层同一套骨架：左栏是索引范围与状态，
 * 右栏是四列表格。真正干活的是 bridge 侧的 `fileindex.ts` —— 这里只发查询、画结果，
 * 一次查询最多 200 行，搜索框每个键都发（后端前缀段是 0.4 ms 级）。
 *
 * **检索期有一块自己的地方**（D581）：查询发出去到回包之间，表格里既不该留着上一个词的
 * 200 行冒充这次的结果（用户看着就像「查过了，没找到」），也不该闪一个空态就完事。
 * 所以发查询那一刻就清表 + 画检索中占位，超过 SLOW_MS 还没回包就换一句说清「桥可能被占住」。
 */

type SortKey = "name" | "size" | "mtime";
type SortDir = "asc" | "desc";

/** 排序状态永远有值：表头是开关，不是筛选项（#777）。 */
interface SortState {
  col: SortKey;
  dir: SortDir;
}

interface Row {
  path: string;
  name: string;
  dir: string;
  size: number;
  mtime: number;
  isDir: boolean;
  vol: string;
}

interface VolumeView {
  id: string;
  count: number;
  enabled: boolean;
}

interface StatusView {
  state: "off" | "scanning" | "paused" | "ready" | "error";
  indexed: number;
  scanned: number;
  currentPath: string;
  volumes: VolumeView[];
  dbBytes: number;
  lastScanAt: number;
  message: string;
  /** 目录 mtime 的后台补数进度（#777）；老桥不送，所以是可选的。 */
  dirBackfill?: { done: number; total: number } | null;
}

export interface FileSearchOpts {
  /** 会话工作目录：只用来在「空查询」时把这一层排前面，不限制搜索范围。 */
  cwd: string;
  send: (msg: unknown) => void;
  /** 行 = 引用：把绝对路径插进输入框。 */
  onQuote: (abs: string) => void;
  /** 行 = 打开：文件在预览里打开；目录直接进文件管理器。 */
  onOpen: (abs: string, isDir: boolean) => void;
  /** 行尾「位置」：文件在这台电脑的资源管理器里选中；目录直接进去看。 */
  onReveal: (abs: string, isDir: boolean) => void;
  onClose: () => void;
}

export interface FileSearchHandle {
  root: HTMLElement;
  focus: () => void;
  /** app 把 `filesearch.*` 的帧转进来。 */
  push: (msg: any) => void;
}

const LIMIT = 200;
const DEBOUNCE_MS = 120;
/** 过了这么久还没回包，就把提示换成「仍在检索」并说清桥可能被那次同步查询占住（D581）。 */
const SLOW_MS = 2000;
const QUERY_STORAGE_KEY = "pi.filesearch.query";
const SORT_STORAGE_KEY = "pi.filesearch.sort";
const SORT_COLS: SortKey[] = ["name", "size", "mtime"];
/** 第一次点某一列往哪个方向排：名字升序、大小与时间倒序（点「大小」的人不是要看最小文件）。 */
const FIRST_DIR: Record<SortKey, SortDir> = { name: "asc", size: "desc", mtime: "desc" };
/** 从没选过时：最新改动的在上面（Everything / 文件管理器的默认）。 */
const DEFAULT_SORT: SortState = { col: "mtime", dir: "desc" };

function isSortKey(v: unknown): v is SortKey {
  return typeof v === "string" && (SORT_COLS as string[]).includes(v);
}

/** 存成 `"mtime:desc"`。读不出来就回落默认，且不回写（#777）。 */
function loadSort(): SortState {
  try {
    const [col, dir] = (localStorage.getItem(SORT_STORAGE_KEY) ?? "").split(":");
    if (isSortKey(col) && (dir === "asc" || dir === "desc")) return { col, dir };
  } catch {
    /* 隐私模式或存储受限时忽略 */
  }
  return { ...DEFAULT_SORT };
}

function saveSort(sort: SortState): void {
  try {
    localStorage.setItem(SORT_STORAGE_KEY, `${sort.col}:${sort.dir}`);
  } catch {
    // 隐私模式或存储受限时写不进去：这一次排序偏好就不记了，下一次开面板回默认排序。
    // 不往上抛 —— 存一个排序偏好不值得把整张表的渲染一起拘掉。
    return;
  }
}

function loadSavedQuery(): string {
  try {
    return localStorage.getItem(QUERY_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveQuery(q: string): void {
  try {
    if (q) localStorage.setItem(QUERY_STORAGE_KEY, q);
    else localStorage.removeItem(QUERY_STORAGE_KEY);
  } catch {
    /* 隐私模式或存储受限时忽略 */
  }
}

export function openFileSearch(opts: FileSearchOpts): FileSearchHandle {
  const back = markSurface(el("div", "sys-back fse-back"), "window");

  const shell = el("section", "sys-console fse-console");
  shell.setAttribute("role", "dialog");
  shell.setAttribute("aria-modal", "true");
  shell.setAttribute("aria-label", tr("Everything|搜索面板"));

  // ---------------------------------------------------------------- head
  const head = el("header", "sys-head");
  const headMain = el("div", "sys-head__main");
  headMain.append(
    el("div", "sys-eyebrow", tr("Everything|搜索面板")),
    el("h2", "sys-title", tr("在这台电脑上找文件")),
    el("div", "sys-sub", tr("输入名字的一段就行 · 点一行 = 引用到输入框 · Ctrl+Enter = 在预览里打开")),
  );
  const badges = el("div", "sys-badges");
  // 顶栏那枚计数徽章：检索期写成「检索中…」（D581）—— 余光就能看到，不必盯着表头。
  const countBadge = el("span", "sys-badge", tr("0 项"));
  const stateBadge = el("span", "sys-badge", tr("读取索引…"));
  badges.append(countBadge, stateBadge, el("span", "sys-badge", tr("Esc 关闭")));
  headMain.append(badges);

  const headActions = el("div", "sys-head__actions");
  const scanBtn = el("button", "btn ghost", tr("重建索引")) as HTMLButtonElement;
  scanBtn.type = "button";
  const closeBtn = el("button", "btn ghost", tr("关闭")) as HTMLButtonElement;
  closeBtn.type = "button";
  // 关面板前拆定时器（见 stopTimers）：面板拆了之后闭包里的定时器照旧会触发，
  // 对着一个已经不在页面上的节点改文案（D581）。
  closeBtn.onclick = () => {
    stopTimers();
    opts.onClose();
  };
  headActions.append(scanBtn, closeBtn);
  head.append(headMain, headActions);

  // ---------------------------------------------------------------- search row
  const searchRow = el("div", "fse-search");
  const input = el("input", "fse-input") as HTMLInputElement;
  input.type = "search";
  input.placeholder = tr("搜索文件名或路径…");
  input.spellcheck = false;
  input.autocomplete = "off";
  input.value = loadSavedQuery();
  const clearBtn = el("button", "fse-clear", "×") as HTMLButtonElement;
  clearBtn.type = "button";
  clearBtn.title = tr("清空");
  clearBtn.hidden = !input.value;
  // 排序入口只剩表头这一处：以前这里还有三颗 chip，跟着表头双重高亮、两边得同步（#777）。
  searchRow.append(input, clearBtn);

  // ---------------------------------------------------------------- body
  const nav = el("nav", "sys-nav fse-nav");
  const pane = el("div", "sys-pane fse-pane");
  const main = el("div", "sys-main");
  main.append(nav, pane);

  const table = el("div", "fse-table");
  // 带 role=table 的是里面这层（只装表头与列表）：空态（.fse-empty）留在外面 ——
  // table 的直接子节点只允许 row / rowgroup，把空态挂进去会被读屏器当非法节点丢掉。
  const grid = el("div", "fse-grid");
  grid.setAttribute("role", "table");
  // 表头是 role=row 而不是 grid：只有 columnheader 的上下文是 row 时，读屏器才当它是表头，
  // aria-sort 也才有意义（孤立写一个 columnheader 等于什么都没有）。
  const thead = el("div", "fse-headrow");
  thead.setAttribute("role", "row");
  // 三列可选、位置列不可选。没选中的列也常驻一个 ⇅（灰的）：只靠悬停或三角号，
  // 用户看不出「这列能点」（#777 的验收口径）。字形自己占位，所以这列变宽不再挤别的列。
  const headButtons = new Map<SortKey, HTMLButtonElement>();
  const headCells = new Map<SortKey, HTMLElement>();
  const headCell = (key: SortKey, cls: string, label: string): HTMLElement => {
    // aria-sort 只认 role="columnheader" 的元素，挂在 <button> 上读屏器不理（评审提的，WAI-ARIA 表头语义）。
    const cell = el("div", `fse-hcell ${cls}`);
    cell.setAttribute("role", "columnheader");
    const b = el("button", "fse-hbtn") as HTMLButtonElement;
    b.type = "button";
    b.dataset.sort = key;
    b.append(el("span", "fse-hbtn__label", label), el("span", "fse-sort-ic", "⇅"));
    b.title = tr("按{p1}排序", { p1: label });
    b.onclick = () => {
      // 同列再点 = 反向；换列 = 这列的默认方向。
      if (sort.col === key) sort = { col: key, dir: sort.dir === "asc" ? "desc" : "asc" };
      else sort = { col: key, dir: FIRST_DIR[key] };
      saveSort(sort);
      paintHead();
      run();
    };
    cell.append(b);
    headButtons.set(key, b);
    headCells.set(key, cell);
    return cell;
  };
  const posCell = el("div", "fse-hcell fse-c2");
  posCell.setAttribute("role", "columnheader");
  posCell.append(el("span", "fse-hbtn--static", tr("位置")));
  thead.append(
    headCell("name", "fse-c1", tr("名称")),
    // 位置列没有 path 索引，按它排 = 2M 行临时 B 树（D324 的同步阻塞），所以不渲染成按钮。
    posCell,
    headCell("size", "fse-c3", tr("大小")),
    headCell("mtime", "fse-c4", tr("修改时间")),
    el("span", "fse-c5", ""),
  );
  // 检索期的进度条贴在表头正下方（D581）：不知道进度，但「正在跑」这件事必须看得见。
  // 它是 .fse-grid 的直接子节点、不是 table 的行，所以不违反 role=table 的子节点约束。
  const bar = el("div", "fse-bar");
  bar.hidden = true;
  bar.setAttribute("aria-hidden", "true");
  const body = el("div", "fse-body");
  body.setAttribute("role", "rowgroup");
  const empty = el("div", "fse-empty");
  empty.setAttribute("aria-live", "polite");
  grid.append(thead, bar, body);
  table.append(grid, empty);
  pane.append(table);

  const foot = el("footer", "sys-foot");
  const footHint = el("span", "sys-foot__hint", tr("↑↓ 选 · Enter 引用 · Ctrl+Enter 预览"));
  const footMeta = el("span", "sys-foot__meta", tr("索引还没就绪"));
  foot.append(footHint, footMeta);

  shell.append(head, searchRow, main, foot);
  back.append(shell);
  attachWindowGeom("filesearch", { back, panel: shell, min: [560, 420] });

  // ---------------------------------------------------------------- state
  let status: StatusView | null = null;
  let rows: Row[] = [];
  let sel = -1;
  let sort: SortState = loadSort();
  let qid = 0;
  let lastMs = 0;
  let volumeSig = "";
  /** 最近一次查询的编号与发出的词：回包按 id 认领，慢查询兜底按词换文案（D581）。 */
  let pendingId = 0;
  let pendingQ = "";
  /** SLOW_MS 的到期句柄：每次发查询重开，回包 / 换词 / 关面板时清掉。 */
  let slowTimer = 0;
  // 补目录时间的进度单独一个节点：#777 的补数每 200 行 publish 一次，把它拼进 volumeSig
  // 就会让整个左栏（卷列表、按钮）跟着重画一遍，跟“卷列表变了”是两码事。
  const backfillNote = el("div", "fse-nav-note dim");
  backfillNote.hidden = true;
  const active = new Set<string>();
  // 卷集合是「显式清单」：空集 = 用户把卷全勾掉了（后端也是这么理解的），不是「不限范围」。
  // 第一次收到 status 时按机器上的卷填满，之后只跟着用户点。
  let activeReady = false;
  // 打开面板后是否已经列过一遍（首次 ready 时自动跑一次空查询）。
  let seeded = false;
  const allVolIds = (): string[] => (status?.volumes ?? []).map((v) => v.id);
  let timer = 0;

  /** 表头状态：选中列亮起 + ▲/▼，其余列常驻灰 ⇅（一眼看出哪几列能点、现在按什么排）。 */
  function paintHead(): void {
    for (const [key, b] of headButtons) {
      const on = sort.col === key;
      b.classList.toggle("on", on);
      const ic = b.querySelector(".fse-sort-ic");
      if (ic) {
        if (!on) ic.textContent = "⇅";
        else ic.textContent = sort.dir === "asc" ? "▲" : "▼";
      }
      // 只有选中的那一列带状态：三列都写 aria-sort 会让读屏器以为排了三遍。
      const cell = headCells.get(key);
      if (!cell) continue;
      if (on) cell.setAttribute("aria-sort", sort.dir === "asc" ? "ascending" : "descending");
      else cell.removeAttribute("aria-sort");
    }
  }

  const countText = (n: number): string => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} M`;
    if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  };

  function paintNav(): void {
    nav.replaceChildren();
    const group = (label: string): HTMLElement => el("div", "fse-nav-group", label);
    const item = (o: {
      icon: string;
      label: string;
      count?: string;
      on?: boolean;
      title?: string;
    }): HTMLButtonElement => {
      const b = el("button", "sys-nav__item") as HTMLButtonElement;
      b.type = "button";
      b.classList.toggle("on", o.on === true);
      const row = el("span", "fse-nav-main");
      row.append(el("span", "fse-nav-ico", o.icon), el("span", "sys-nav__label", o.label));
      b.append(row);
      if (o.count !== undefined) b.append(el("span", "sys-nav__count", o.count));
      if (o.title) b.title = o.title;
      return b;
    };

    nav.append(group(tr("搜索范围")));
    // 扫描期还没有分卷计数，用已扫数代替：显示 0 会让人以为索引是空的。
    const totalText = (): string | undefined => {
      if (!status) return undefined;
      const busy = status.state === "scanning" || status.state === "paused";
      return countText(busy ? status.scanned : status.indexed);
    };
    const all = item({
      icon: "▣",
      label: tr("所有卷"),
      on: active.size > 0 && active.size === allVolIds().length,
      count: totalText(),
      title: tr("不限制盘符；下面勾掉的卷不参与索引"),
    });
    all.onclick = () => {
      active.clear();
      for (const id of allVolIds()) active.add(id);
      activeReady = true;
      sendVolumes();
    };
    nav.append(all);

    for (const vol of status?.volumes ?? []) {
      // 扫描期 count 还是 0（分卷计数扫完才采），照样列出来，数字位置留个破折号。
      const on = active.has(vol.id);
      const b = item({
        icon: "▤",
        label: vol.id,
        on,
        count: vol.count ? countText(vol.count) : "—",
        title: on ? tr("点一下：这一卷不参与索引（会重扫）") : tr("点一下：把这一卷加回索引（会重扫）"),
      });
      b.onclick = () => {
        if (active.has(vol.id)) active.delete(vol.id);
        else active.add(vol.id);
        activeReady = true;
        sendVolumes();
      };
      nav.append(b);
    }

    nav.append(group(tr("索引")));
    const st = status;
    const line = el("div", "fse-nav-note");
    if (!st) line.textContent = tr("连接中…");
    else if (st.state === "off") line.textContent = tr("还没建立索引");
    else if (st.state === "scanning") line.textContent = tr("正在扫描：{p1} 项", { p1: countText(st.scanned) });
    else if (st.state === "paused") line.textContent = tr("已暂停（{p1} 项）", { p1: countText(st.scanned) });
    else if (st.state === "error") line.textContent = st.message || tr("索引不可用");
    else line.textContent = tr("就绪 · {p1} 项", { p1: countText(st.indexed) });
    nav.append(line);
    nav.append(backfillNote);
    paintBackfillNote();
    if (st && st.dbBytes) nav.append(el("div", "fse-nav-note dim", tr("索引文件 {p1}", { p1: fmtSize(st.dbBytes) })));
    if (st?.currentPath) nav.append(el("div", "fse-nav-note dim", st.currentPath));
  }

  /** 老库升级：目录的 mtime 正在后台补（#777）。不挡搜索，只是告诉人「时间列还在齐」。 */
  function paintBackfillNote(): void {
    const dirBackfill = status?.dirBackfill;
    if (!dirBackfill || dirBackfill.total <= 0) {
      backfillNote.hidden = true;
      return;
    }
    const pct = Math.min(100, Math.round((dirBackfill.done / dirBackfill.total) * 100));
    backfillNote.hidden = false;
    backfillNote.textContent = tr("补目录时间 {p1}%", { p1: String(pct) });
  }

  function paintStatus(): void {
    const st = status;
    if (st && !activeReady && st.volumes.length) {
      for (const v of st.volumes) if (v.enabled) active.add(v.id);
      activeReady = true;
    }
    if (st) {
      stateBadge.textContent =
        st.state === "off"
          ? tr("未建索引")
          : st.state === "scanning"
            ? tr("扫描中 {p1}", { p1: countText(st.scanned) })
            : st.state === "paused"
              ? tr("已暂停")
              : st.state === "error"
                ? tr("出错")
                : tr("就绪");
      stateBadge.dataset.state = st.state;
      scanBtn.textContent = st.state === "scanning" ? tr("暂停") : st.state === "paused" ? tr("继续") : tr("重建索引");
      // 页脚那行只属于「没在查的时候」：检索期它写的是「正在检索…」，被索引状态帧抢回去
      // 就等于提示一闪而过（D581）。
      if (!pendingId) {
        footMeta.textContent = tr("索引 {p1} 卷 · {p2} 项 · {p3} ms", {
          p1: String(st.volumes.filter((v) => v.count > 0).length),
          p2: countText(st.indexed),
          p3: String(lastMs),
        });
      }
    }
    const sig =
      (status?.volumes ?? []).map((v) => `${v.id}:${v.count}:${v.enabled ? 1 : 0}`).join("|") + `|${active.size}`;
    if (sig !== volumeSig) {
      volumeSig = sig;
      paintNav();
    }
    // 第一次 ready 就自己列一遍（按修改时间倒序）：样张 A 是「推开门就有一张表」，
    // 不是「先看一句提示、非要你输字才肯干活」。
    if (status?.state === "ready" && !seeded) {
      seeded = true;
      run();
    }
  }

  // ---------------------------------------------------------------- query
  function sendVolumes(): void {
    opts.send({ type: "filesearch.volumes", volumes: [...active] });
    volumeSig = "";
    paintStatus();
  }

  /** 发一次查询但不动滚动位置：用于「重查一遍但不动界面」（#777 补目录时间）。 */
  let requeryKeep: { id: number; path: string | null } | null = null;
  function requery(): void {
    // 行重排之后下标已经没意义了，盯住原来选中的那个路径，回包时按路径找到它的新位置。
    // 带上 id：这条回包被丢掉（用户此刻又改词了）时，下一次普通查询不会误用它。
    qid += 1;
    requeryKeep = { id: qid, path: rows[sel]?.path ?? null };
    opts.send({
      type: "filesearch.query",
      id: qid,
      q: input.value,
      volumes: [...active],
      sort: sort.col,
      dir: sort.dir,
      limit: LIMIT,
    });
  }

  // 同步函数：发请求就完事，回包在 opts.onMessage 里处理（早先这里有个永远不成立的
  // `if (id !== qid) return;`，把 async 撑成「看着像有竞态防护」）。
  function run(): void {
    qid += 1;
    pendingId = qid;
    pendingQ = input.value;
    // 换了搜索词 / 换了排序就是一张新表：回到顶部（放在发请求这一步，而不是 paintRows 里 ——
    // 索引状态一刷新就重画一遍，那不该把用户挑好的滚动位置抢走）。
    body.scrollTop = 0;
    rows = [];
    sel = -1;
    paintPending();
    opts.send({
      type: "filesearch.query",
      id: qid,
      q: input.value,
      volumes: [...active],
      sort: sort.col,
      dir: sort.dir,
      limit: LIMIT,
    });
    clearBtn.hidden = !input.value;
  }

  function schedule(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => run(), DEBOUNCE_MS);
  }

  // ---------------------------------------------------------------- 检索中（D581）

  /**
   * 查询发出去了、回包还没到：清表、画占位、开进度条，并挂一个 SLOW_MS 的兜底。
   *
   * 为什么连旧结果一起清掉（跟 D316「已显示的内容不许变暗、不许先清空」不是一回事）：
   * D316 防的是「新数据没到就把旧的抹掉」，这里恰恰相反 —— 旧行属于**上一个词**，
   * 留着它等于拿旧答案冒充这次的答案，用户看到的正是「检索中显示没找到 / 检索完直接出结果」。
   */
  function paintPending(): void {
    window.clearTimeout(slowTimer);
    const id = pendingId;
    slowTimer = window.setTimeout(() => {
      // 只认自己这一条：期间用户又改词了（pendingId 已经换新）就不该再说这句话。
      if (pendingId !== id) return;
      paintBusy(true);
    }, SLOW_MS);
    paintBusy(false);
  }

  /**
   * 检索中的样子：进度条常驻；表体换成一块占位（spinner + 一句话）；顶标那枚计数与页脚
   * 同时改口。`slow` 只换文案 —— 进度条不假装有百分比（后端是一次同步 SQL，没有进度可报）。
   */
  function paintBusy(slow: boolean): void {
    const needle = pendingQ.trim();
    body.replaceChildren();
    bar.hidden = false;
    countBadge.textContent = slow ? tr("仍在检索…") : tr("检索中…");
    footMeta.textContent = slow
      ? tr("仍在检索：桥端的索引查询是同步跑的，这一条可能正占着它")
      : tr("正在检索 {p1}", { p1: needle || tr("全部") });
    // 占位统一画在空态那一块里（.fse-empty）：它已经是「居中的一块」的现成容器，
    // 不必在表体里再养第二套居中布局；检索期它不能被隐藏。
    empty.hidden = false;
    empty.replaceChildren(el("div", "fse-spin"));
    if (slow) {
      // 2 秒还没回包：文案自己写清是「慢」而不是「没找到」。
      empty.append(
        el("div", "fse-empty__title", needle ? tr("还在查「{p1}」…", { p1: needle }) : tr("还在列…")),
        el("div", "fse-empty__sub", tr("慢的通常是带路径的那类词：它得顺序读完整张索引表。")),
      );
      return;
    }
    empty.append(
      el("div", "fse-empty__sub", needle ? tr("正在检索「{p1}」…", { p1: needle }) : tr("正在按修改时间列出…")),
    );
  }

  /** 回包到了 / 面板要关了：收掉进度条与兜底定时器。 */
  function settle(): void {
    window.clearTimeout(slowTimer);
    slowTimer = 0;
    pendingId = 0;
    bar.hidden = true;
  }

  /**
   * 面板要关了：两枚定时器一起拆。
   *
   * 只拆 SLOW_MS 那枚是不够的 —— `schedule()` 的 DEBOUNCE_MS 防抖定时器还在：输入之后
   * 120ms 内关面板，`run()` 照样会在面板卸载之后执行，重新挂上 slowTimer 并改已卸载的节点。
   */
  function stopTimers(): void {
    window.clearTimeout(timer);
    timer = 0;
    window.clearTimeout(slowTimer);
    slowTimer = 0;
  }

  // ---------------------------------------------------------------- render
  function paintRows(): void {
    body.replaceChildren();
    countBadge.textContent = rows.length ? tr("{p1} 项", { p1: String(rows.length) }) : tr("0 项");
    if (!rows.length) {
      paintEmpty();
      return;
    }
    empty.hidden = true;
    const needle = input.value.trim();
    rows.forEach((row, i) => {
      const node = el("div", "fse-row");
      node.setAttribute("role", "row");
      node.dataset.abs = row.path;
      node.classList.toggle("on", i === sel);
      const name = el("span", "fse-c1 fse-name");
      // 图标先分「目录 / 文件」两类，名称后面的徽章再说清是什么类型（用户 2026-11-19：
      // 光看一行 `10581` 分不清是文件夹还是文件）。
      name.prepend(el("span", "fse-ico", row.isDir ? "▤" : "▪"));
      // 高亮片段包在单独一层里：`.fse-name` 是 flex（图标与名字留 6px），
      // 若让 `<mark>` 直接当 flex 子项，每段文字之间都会多出一道 gap，名字看起来像断成几截。
      const label = el("span", "fse-label");
      label.append(marked(row.name, needle));
      name.append(label, el("span", "fse-kind", kindText(row)));
      const dir = el("span", "fse-c2 fse-dir", row.dir);
      dir.title = row.path;
      // 行尾三颗：引用 / 打开 / 所在位置（和文件弹层 `.fc-acts` 同一套做法）。
      // 都先 `stopPropagation()`：整行点击仍然是「引用并关面板」，按钮自己说清楚自己干什么。
      const acts = el("span", "fse-acts");
      const act = (label: string, title: string, run: () => void): HTMLButtonElement => {
        const b = el("button", "fse-act", label) as HTMLButtonElement;
        b.type = "button";
        b.title = title;
        b.tabIndex = -1;
        b.onclick = (ev) => {
          ev.stopPropagation();
          select(i);
          run();
        };
        return b;
      };
      acts.append(
        // 和文件弹层同序：先收回面板，再把焦点交还给输入框 / 预览。
        act(tr("引用"), tr("把 {p1} 的路径引用到输入框", { p1: row.name }), () => {
          stopTimers();
          opts.onClose();
          opts.onQuote(row.path);
        }),
        // 目录没有「预览」这回事：用户 2026-11-18 要求目录直接就打开目录，所以文案也跟着变。
        // 不关搜索面板：浮窗压在面板之上，点「←」或 Esc 回到 Everything 搜索结果（「从哪来，回哪去」）。
        act(
          row.isDir ? tr("打开目录") : tr("打开"),
          row.isDir ? tr("进到 {p1} 里面看", { p1: row.name }) : tr("在预览里打开 {p1}", { p1: row.name }),
          () => {
            opts.onOpen(row.path, row.isDir);
          },
        ),
      );
      // 第三颗「位置」：文件和目录都有 —— 文件在系统文件管理器里选中，目录直接在系统文件管理器里打开
      // （区别于第二颗「打开目录」：那是留在网页客户端内建的文件浏览器里看；用户 2026-11-20）。
      acts.append(
        act(
          tr("位置"),
          row.isDir
            ? tr("在这台电脑的文件管理器里打开 {p1}", { p1: row.name })
            : tr("在这台电脑的文件管理器里显示 {p1}", { p1: row.name }),
          () => opts.onReveal(row.path, row.isDir),
        ),
      );
      node.append(
        name,
        dir,
        el("span", "fse-c3", row.isDir ? "—" : fmtSize(row.size)),
        el("span", "fse-c4", fmtTime(row.mtime)),
        acts,
      );
      // 网格的每一格都是 cell：row 的子元素不带 role 时，读屏器会把整行读成一串散字。
      for (const c of node.children) c.setAttribute("role", "cell");
      node.onclick = () => {
        select(i);
        // 整行点击还是样张 A 的规矩「点一行 = 引用到输入框」，顺序同文件弹层：先收面板再插入。
        stopTimers();
        opts.onClose();
        opts.onQuote(row.path);
      };
      body.append(node);
    });
  }

  function paintEmpty(): void {
    // 检索中不归空态管（D581）：占位由 paintBusy() 自己画，慢查询兜底时也不该冒出「没找到」。
    // 守卫必须在清空之前 —— 否则这一句就把 paintBusy() 画的 spinner 整块抹掉了（评审意见）：
    // 检索期 rows 已被 run() 置空，此时来一帧索引状态，push() 里的 `if (!rows.length) paintEmpty()`
    // 就会走到这里，把「正在检索」换回上一个词的「没找到 / 输入点什么」。
    if (pendingId) return;
    empty.hidden = false;
    empty.replaceChildren();
    const st = status;
    if (!st || st.state === "off") {
      empty.append(
        el("div", "fse-empty__title", tr("还没有索引")),
        el("div", "fse-empty__sub", tr("建一次索引之后，搜索是毫秒级的；首次扫描这台电脑要几十秒到几分钟。")),
      );
      const go = el("button", "btn primary", tr("开始扫描")) as HTMLButtonElement;
      go.type = "button";
      go.onclick = () => opts.send({ type: "filesearch.scan" });
      empty.append(go);
      return;
    }
    if (st.state === "error") {
      empty.append(el("div", "fse-empty__title", tr("索引不可用")), el("div", "fse-empty__sub", st.message));
      return;
    }
    if (st.state === "scanning" || st.state === "paused") {
      empty.append(
        el("div", "fse-empty__title", tr("正在建索引")),
        el("div", "fse-empty__sub", tr("已扫 {p1} 项，扫完就能搜。", { p1: countText(st.scanned) })),
        el("div", "fse-empty__path", st.currentPath || ""),
      );
      return;
    }
    if (input.value.trim()) {
      // 走到这里就是「这个查询真的回来了、一条也没命中」（检索期已被上面那条 return 拦住）。
      empty.append(
        el("div", "fse-empty__title", tr("没找到")),
        el("div", "fse-empty__sub", tr("换个词试试：文件名的一段、路径里的目录名都行。")),
      );
      return;
    }
    empty.append(
      el("div", "fse-empty__title", tr("输入点什么")),
      el("div", "fse-empty__sub", tr("索引里有 {p1} 项；直接按修改时间列着。", { p1: countText(st.indexed) })),
    );
  }

  function select(i: number): void {
    sel = i;
    const nodes = body.querySelectorAll<HTMLElement>(".fse-row");
    nodes.forEach((n, k) => n.classList.toggle("on", k === i));
    nodes[i]?.scrollIntoView({ block: "nearest" });
  }

  function current(): Row | null {
    return rows[sel] ?? null;
  }

  // ---------------------------------------------------------------- events
  input.oninput = () => {
    saveQuery(input.value);
    clearBtn.hidden = !input.value;
    sel = -1;
    schedule();
  };
  input.onkeydown = (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!rows.length) return;
      const next = ev.key === "ArrowDown" ? Math.min(rows.length - 1, sel + 1) : Math.max(0, sel - 1);
      select(next);
      return;
    }
    if (ev.key === "Enter") {
      const row = current() ?? rows[0];
      if (!row) return;
      ev.preventDefault();
      if (ev.ctrlKey || ev.metaKey) {
        opts.onOpen(row.path, row.isDir);
        return;
      }
      opts.onQuote(row.path);
      stopTimers();
      opts.onClose();
    }
  };
  clearBtn.onclick = () => {
    input.value = "";
    saveQuery("");
    clearBtn.hidden = true;
    input.focus();
    run();
  };
  scanBtn.onclick = () => {
    if (status?.state === "scanning") opts.send({ type: "filesearch.pause" });
    else if (status?.state === "paused") opts.send({ type: "filesearch.resume" });
    else opts.send({ type: "filesearch.scan" });
  };
  back.onkeydown = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      stopTimers();
      opts.onClose();
    }
  };

  paintHead();
  paintNav();
  paintStatus();
  // 打开面板就可能是一次查询（status 到点 seeded 会自己 run()，点表头排序也是）：
  // 先把「检索中」摆好，别让人对着上一屏的旧结果等。
  paintEmpty();
  opts.send({ type: "filesearch.status" });

  return {
    root: back,
    focus: () => {
      input.focus();
      input.select();
    },
    push: (msg: any) => {
      if (msg?.type === "filesearch.status") {
        // 补目录时间刚跑完：不管现在按哪列排都重查一遍 —— 顺序只有「按修改时间」会变，但目录的
        // 时间格子（记 0 时渲染成空白）每一列都在显示，不重查就得等用户改词才刷。
        const wasFilling = Boolean(status?.dirBackfill && status.dirBackfill.total > 0);
        status = msg.status as StatusView;
        const filled = wasFilling && !(status.dirBackfill && status.dirBackfill.total > 0);
        paintStatus();
        paintBackfillNote();
        if (!rows.length) paintEmpty();
        if (filled) requery();
        return;
      }
      if (msg?.type === "filesearch.result") {
        if (msg.id !== qid) return;
        settle();
        rows = Array.isArray(msg.rows) ? (msg.rows as Row[]) : [];
        lastMs = Number(msg.ms ?? 0);
        // 静默重查（补数跑完）不该把键盘选中行踢回第一行：按原来的路径找回它的新下标。
        // 只认自己那条回包：用户又输词了的话，这次查询的回包会带着旧 id 被丢掉。
        const keep = requeryKeep && requeryKeep.id === msg.id ? requeryKeep : null;
        requeryKeep = null;
        const kept = keep?.path ? rows.findIndex((r) => r.path === keep.path) : -1;
        if (kept >= 0) sel = kept;
        else sel = rows.length ? 0 : -1;
        paintRows();
        paintStatus();
      }
    },
  };
}

/** 命中片段包 `<mark>`：用 indexOf 切片，不拼正则（路径里的括号 / 方括号会把正则打坏）。 */
function marked(text: string, query: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const needle = query.trim().toLowerCase();
  if (!needle) {
    frag.append(document.createTextNode(text));
    return frag;
  }
  const hay = text.toLowerCase();
  let at = 0;
  for (;;) {
    const hit = hay.indexOf(needle, at);
    if (hit < 0) break;
    if (hit > at) frag.append(document.createTextNode(text.slice(at, hit)));
    frag.append(el("mark", "fse-hit", text.slice(hit, hit + needle.length)));
    at = hit + needle.length;
  }
  if (at < text.length) frag.append(document.createTextNode(text.slice(at)));
  return frag;
}

/** 名称列尾的类型徽章：目录「文件夹」，文件给后缀（大写），没有后缀就是「文件」。 */
function kindText(row: Row): string {
  if (row.isDir) return tr("文件夹");
  return extOf(row.name) || tr("文件");
}

/** `a.tar.gz` → `GZ`；dotfile（`.gitignore`）与没有后缀都算没有。 */
function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot >= name.length - 1) return "";
  return name.slice(dot + 1).toUpperCase();
}

function fmtSize(n: number): string {
  if (!n) return "0 B";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function fmtTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const p = (v: number): string => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
