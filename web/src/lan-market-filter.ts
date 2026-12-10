/**
 * 局域网市场的筛选栏与行（D558）：界面这一半 —— 左侧竖排筛选栏 + 右侧「搜索 / 排序 / 行列表」。
 *
 * 筛选与排序的判据在 `lan-market-query.ts`（那边不碰 DOM，能在 node 里单测）；这里只管画。
 * 原始取舍见那份文件头。
 */
import { formatBytes } from "./bytes.ts";
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import {
  filterExceptCats,
  lanCategories,
  LAN_PAGE,
  LAN_TYPES,
  lanTypeLabel,
  SORTS,
  type LanFilter,
  type LanSort,
} from "./lan-market-query.ts";
import type { LanMarketItem } from "./ext-manager.ts";

export * from "./lan-market-query.ts";
export interface LanMarketBodyOpts {
  /** 全部条目（算分类条数用）。 */
  items: LanMarketItem[];
  /** `applyLanFilter` 的结果（已排序）。 */
  filtered: LanMarketItem[];
  filter: LanFilter;
  /** 已经画出来的条数（`LAN_PAGE` 的整数倍）。 */
  visible: number;
  /** 控件改动了筛选：模块已经把 `filter` 改好，调用方负责存盘、重置批次并重画。 */
  onChange: () => void;
  /** 只改批次（「再显示 30 条」）。 */
  onVisible: (n: number) => void;
  /** 一条条目怎么画（行本体还在 ext-manager：安装 / 卸载 / 删除都在那边）。 */
  rowOf: (it: LanMarketItem) => HTMLElement;
}

/**
 * 搭出这一栏：左侧竖排筛选栏（分类 / 类型 / 只看已安装）+ 右侧搜索、排序、计数、行列表。
 * 返回的容器由调用方 `append` 进面板；行列表与分页按钮都已经画好。
 */
export function lanMarketBody(o: LanMarketBodyOpts): HTMLElement {
  // 容器查询要一个能做容器的祖先：`.lan-market-box` 自己 `container-type: inline-size`，
  // 窄到放不下两列时由 `.lan-market` 的 `@container` 规则折成顶部一行（D558 的代价段）。
  const box = el("div", "lan-market-box");
  const root = el("div", "lan-market");
  root.append(lanRail(o), lanList(o));
  box.append(root);
  return box;
}

function lanRail(o: LanMarketBodyOpts): HTMLElement {
  const { filter: f } = o;
  const rail = el("aside", "lan-rail");
  // 分类与「全部」的条数都只数「分类以外」的筛选已经命中的那些，不然切了类型后胶囊条数对不上。
  const scope = filterExceptCats(o.items, f);
  const cats = lanCategories(scope);
  const all = el("button", `lan-pill${f.cats.length ? "" : " on"}`, tr("全部 ({p1})", { p1: scope.length }));
  all.type = "button";
  all.onclick = () => {
    f.cats = [];
    o.onChange();
  };
  // 选中但这次没数据的分类也要有胶囊：条目下线后胶囊消失、筛选项还在，列表会是「没有符合的条目」
  // 却找不到任何被选中的东西。
  const seen = new Set(cats.map((c) => c.name));
  for (const name of f.cats) if (!seen.has(name)) cats.push({ name, n: 0 });
  const catWrap = el("div", "lan-pills");
  catWrap.append(all);
  for (const c of cats) {
    const name = c.name || tr("未分类");
    const on = f.cats.includes(c.name);
    const pill = el("button", `lan-pill${on ? " on" : ""}`, `${name} (${c.n})`);
    pill.type = "button";
    pill.title = c.name ? tr("按一级分类筛选：{p1}", { p1: c.name }) : tr("没有填分类的条目");
    pill.onclick = () => {
      f.cats = on ? f.cats.filter((x) => x !== c.name) : [...f.cats, c.name];
      o.onChange();
    };
    catWrap.append(pill);
  }
  const catGroup = el("div", "lan-rail-group");
  catGroup.append(el("div", "lan-rail-h", tr("分类")), catWrap);
  rail.append(catGroup);

  const typeWrap = el("div", "lan-pills");
  for (const t of LAN_TYPES) {
    const pill = el("button", `lan-pill${f.type === t.id ? " on" : ""}`, tr(t.label));
    pill.type = "button";
    pill.onclick = () => {
      f.type = t.id;
      o.onChange();
    };
    typeWrap.append(pill);
  }
  const typeGroup = el("div", "lan-rail-group");
  typeGroup.append(el("div", "lan-rail-h", tr("类型")), typeWrap);
  rail.append(typeGroup);

  const only = el("label", "lan-only");
  const cb = el("input");
  cb.type = "checkbox";
  cb.checked = f.installed;
  cb.onchange = () => {
    f.installed = cb.checked;
    o.onChange();
  };
  only.append(cb, el("span", "", tr("只看已安装")));
  rail.append(only);
  return rail;
}

/**
 * 防抖窗口里已经敲进输入框、还没落进 `f.q` 的字：整栏重画时靠它把内容带过去。
 * 计时器也不能挂在元素上 —— 重画会换掉输入框，旧计时器醒来读到的是已经脱离文档的旧值。
 */
let pendingQuery: string | null = null;
let searchTimer = 0;

/**
 * 搜索框。面板每次 onChange 都整栏重建，所以这里要管两件容易被忘掉的事：
 * - 输入法合成中（中文 / 日文选词）既不提交也不排期 —— 一重画元素就被摘掉，选词面板跟着消失；
 * - 普通打字防抖 250ms：逐字重画整栏 + 逐字同步写一次 localStorage 太费。
 * 焦点与光标的接回由调用方 `paintExtIfOpen()` 统一做，这里不重复一套。
 */
function lanSearchBox(o: LanMarketBodyOpts): HTMLElement {
  const { filter: f } = o;
  const search = el("label", "lan-search");
  const input = el("input");
  input.type = "search";
  input.placeholder = tr("搜索名称、描述、发布者、分类…");
  // 还没提交的输入优先：重画时把字带过来，别让用户看着搜索词自己清空。
  input.value = pendingQuery ?? f.q;
  input.spellcheck = false;
  const apply = (): void => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    if (pendingQuery === null) return;
    f.q = pendingQuery;
    pendingQuery = null;
    o.onChange();
  };
  input.oninput = (ev: Event) => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    // 合成中也要记着当前的字：外部重画（market.list / 进度帧）会换掉这个输入框，靠它带过去。
    pendingQuery = input.value;
    if ((ev as InputEvent).isComposing) return; // 但不提交、也不排期
    searchTimer = window.setTimeout(apply, 250);
  };
  input.addEventListener("compositionend", () => {
    pendingQuery = input.value;
    apply();
  });
  search.append(input);
  if (f.q) {
    const clear = el("button", "lan-clear", "×");
    clear.type = "button";
    clear.title = tr("清除搜索");
    clear.onclick = () => {
      f.q = "";
      pendingQuery = null;
      window.clearTimeout(searchTimer);
      searchTimer = 0;
      input.value = "";
      o.onChange();
    };
    search.append(clear);
  }
  return search;
}

function lanList(o: LanMarketBodyOpts): HTMLElement {
  const { filter: f } = o;
  const body = el("div", "lan-body");
  const tools = el("div", "lan-tools");
  const search = lanSearchBox(o);
  const sort = el("select", "lan-sort");
  sort.title = tr("排序");
  for (const s of SORTS) {
    const opt = el("option", "", tr(s.label));
    opt.value = s.id;
    sort.append(opt);
  }
  sort.value = f.sort;
  sort.onchange = () => {
    f.sort = sort.value as LanSort;
    o.onChange();
  };
  tools.append(search, sort);

  const total = o.filtered.length;
  const shown = Math.min(o.visible, total);
  const count = el(
    "div",
    "lan-count",
    total > shown
      ? tr("已加载 {p1} / 共 {p2}（再显示 {p3} 条）", {
          p1: shown,
          p2: total,
          p3: Math.min(LAN_PAGE, total - shown),
        })
      : tr("共 {p1} 条", { p1: total }),
  );
  tools.append(count);
  body.append(tools);

  if (!total) {
    body.append(el("div", "settings-hint", tr("没有符合筛选的条目")));
    return body;
  }
  const list = el("div", "login-list");
  for (const it of o.filtered.slice(0, shown)) list.append(o.rowOf(it));
  body.append(list);
  if (shown < total) {
    const more = el("button", "btn", tr("再显示 {p1} 条", { p1: Math.min(LAN_PAGE, total - shown) }));
    more.type = "button";
    more.onclick = () => o.onVisible(shown + LAN_PAGE);
    body.append(more);
  }
  return body;
}

/** 一行上的动作全由 `ExtManager` 提供：这一栏只管画，不碰桥、不碰装 / 卸的逻辑。 */
export interface LanRowActions {
  /** 只读（公网 / 非本机）：所有写动作禁掉。 */
  ro: boolean;
  /** 有写操作在飞：按钮一律禁用。 */
  busy: boolean;
  /** 自己的节点 id（等于发布者的条目多一颗「删除」）。 */
  selfNodeId: string | null;
  install: (it: LanMarketItem) => void;
  uninstall: (it: LanMarketItem) => void;
  remove: (it: LanMarketItem) => void;
}

/** 市场里的一行：左边是说明（名字 / 标签 / 描述 / 原发布者 / 依赖与备注），右边三个动作。 */
export function lanMarketRow(it: LanMarketItem, a: LanRowActions): HTMLElement {
  const row = el("div", "login-row");
  row.append(rowName(it), rowActs(it, a));
  return row;
}

function rowName(it: LanMarketItem): HTMLElement {
  const name = el("div", "login-name");
  const tags: string[] = [tr(lanTypeLabel(it.type)), `v${it.version}`];
  if (it.needsNetwork) tags.push(tr("需联网"));
  if (it.needsVars) tags.push(tr("需填变量"));
  if (it.installed) tags.push(it.hasUpdate ? tr("有新版本") : tr("已安装"));
  name.append(el("strong", "", it.name || it.id), el("span", "ext-kind", ` · ${tags.join(" · ")}`));
  name.append(
    el(
      "div",
      "ext-desc",
      [
        it.description,
        it.category ? tr("分类：{p1}", { p1: it.category }) : "",
        it.delivery === "archive" ? formatBytes(it.size) : tr("无实体包"),
      ]
        .filter(Boolean)
        .join(" · "),
    ),
  );
  name.append(
    el(
      "div",
      "ext-desc",
      tr("原发布者：{p1} · 提供字节：{p2} · sha256 {p3}", {
        p1: `${it.nickname || it.hostname} · ${it.publisher.slice(0, 8)}`,
        p2: it.providerLabel || tr("本机"),
        p3: it.sha256.slice(0, 12),
      }),
    ),
  );
  if (it.dependencies) name.append(el("div", "ext-desc", tr("依赖：{p1}", { p1: it.dependencies })));
  if (it.notes) name.append(el("div", "ext-desc", tr("备注：{p1}", { p1: it.notes })));
  return name;
}

function rowActs(it: LanMarketItem, a: LanRowActions): HTMLElement {
  const acts = el("div", "login-acts");
  const install = el(
    "button",
    it.installed && !it.hasUpdate ? "btn" : "btn primary",
    it.installed && it.hasUpdate ? tr("更新") : tr("安装"),
  );
  install.disabled = a.ro || a.busy || (it.delivery === "archive" && !it.providers.length);
  install.onclick = () => a.install(it);
  acts.append(install);
  if (it.installed)
    acts.append(actButton(tr("卸载"), tr("确认卸载？"), a, () => a.uninstall(it), `uninstall:${it.key}`));
  // 自己发布的条目才能删（别人发布的删不掉，桥那边也会拒）。
  if (a.selfNodeId === it.publisher)
    acts.append(actButton(tr("删除"), tr("确认删除？"), a, () => a.remove(it), `remove:${it.key}`));
  return acts;
}

/**
 * 两步确认的告警态：记在模块上（`键 → 过期时间`）。不能只放在按钮闭包里 —— 面板整栏重画
 * （市场回包 / 进度帧）会换掉按钮，闭包里的状态跟着没，用户第二次点只是重新告警、永远点不成。
 */
const armedAt = new Map<string, number>();

/** 第一次点把按钮变成「确认…？」，3 秒内再点才真跑；状态在 `armedAt` 里，重画之后照样在。 */
function actButton(label: string, confirm: string, a: LanRowActions, run: () => void, key: string): HTMLButtonElement {
  const armed = (): boolean => {
    const until = armedAt.get(key) ?? 0;
    if (Date.now() < until) return true;
    armedAt.delete(key);
    return false;
  };
  const hot = armed();
  const b = el("button", "btn ghost", hot ? confirm : label);
  if (hot) b.classList.add("danger");
  b.disabled = a.ro || a.busy;
  const show = (hot: boolean): void => {
    b.textContent = hot ? confirm : label;
    b.classList.toggle("danger", hot);
  };
  b.onclick = () => {
    if (!armed()) {
      armedAt.set(key, Date.now() + 3000);
      show(true);
      // 3 秒内没再点就把按钮变回原样：不靠「下一次恰好有重画」，否则过期了还写着「确认…？」，
      // 用户点下去只是重新告警，看着像点了没反应。
      window.setTimeout(() => {
        if (!armed()) show(false);
      }, 3050);
      return;
    }
    armedAt.delete(key);
    run();
  };
  return b;
}
