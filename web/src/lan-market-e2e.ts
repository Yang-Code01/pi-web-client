/**
 * 局域网市场 →「回归用例」子页（D566）。
 *
 * 为什么单独一页而不是一个「类型」筛选项：技能 / 插件的分享要的是「检索 + 排序 + 详情」，
 * 回归用例要的是「按 jira / 其他组 分类、能上传用例包」——两件事的控件不一样，混在一个列表里
 * 只会让类型筛选栏变成一堆互斥的开关。这一页只画 UI，判据在 `lan-market-query.ts`。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import {
  applyLanE2eFilter,
  E2E_DEFAULT_CATS,
  e2eCatLabel,
  LAN_PAGE,
  lanE2eCategories,
  SORTS,
  type LanE2eFilter,
  type LanSort,
} from "./lan-market-query.ts";
import { lanMarketRow, lanSearchBox, type LanRowActions } from "./lan-market-filter.ts";
import { pushEscLayer } from "./modal.ts";
import type { LanMarketItem } from "./ext-manager.ts";

export interface LanE2eBodyOpts {
  /** 只含 `type: "e2e"` 的条目（调用方已经滤过）。 */
  items: LanMarketItem[];
  filter: LanE2eFilter;
  visible: number;
  rowOf: (it: LanMarketItem) => HTMLElement;
  /** 控件改过筛选：调用方负责存盘、批次归零、重画。 */
  onChange: () => void;
  onVisible: (n: number) => void;
  /** 打开「上传用例包」对话框。 */
  onUpload: () => void;
  /** 公网只读：上传按钮禁掉。 */
  ro: boolean;
}

export function lanE2eBody(o: LanE2eBodyOpts): HTMLElement {
  const filtered = applyLanE2eFilter(o.items, o.filter);
  const box = el("div", "lan-market-box");
  const root = el("div", "lan-market");
  root.append(lanE2eRail(o), lanE2eList(o, filtered));
  box.append(root);
  return box;
}

/** 左栏：分类（jira / 其他组 永远在最前，其余按条数）—— 这一页没有「类型」，类型恒为 e2e。 */
function lanE2eRail(o: LanE2eBodyOpts): HTMLElement {
  const f = o.filter;
  const rail = el("aside", "lan-rail");
  const cats = lanE2eCategories(o.items);
  const all = el("button", `lan-pill${f.cats.length ? "" : " on"}`, tr("全部 ({p1})", { p1: o.items.length }));
  all.type = "button";
  all.onclick = () => {
    f.cats = [];
    o.onChange();
  };
  // 选中了但这次没条目的分类也要有胶囊：条目下线后胶囊消失、筛选还在，列表会空且看不出为什么。
  const seen = new Set(cats.map((c) => c.name));
  for (const name of f.cats) if (!seen.has(name)) cats.push({ name, n: 0 });
  const wrap = el("div", "lan-pills");
  wrap.append(all);
  for (const c of cats) {
    const on = f.cats.includes(c.name);
    const pill = el("button", `lan-pill${on ? " on" : ""}`, `${e2eCatLabel(c.name)} (${c.n})`);
    pill.type = "button";
    pill.onclick = () => {
      f.cats = on ? f.cats.filter((x) => x !== c.name) : [...f.cats, c.name];
      o.onChange();
    };
    wrap.append(pill);
  }
  const group = el("div", "lan-rail-group");
  group.append(el("div", "lan-rail-h", tr("分类")), wrap);
  rail.append(group);
  return rail;
}

function lanE2eList(o: LanE2eBodyOpts, filtered: LanMarketItem[]): HTMLElement {
  const f = o.filter;
  const body = el("div", "lan-body");
  const tools = el("div", "lan-tools");
  tools.append(
    lanSearchBox({
      value: f.q,
      placeholder: tr("搜索用例名、期望、发布者…"),
      onCommit: (q) => {
        f.q = q;
        o.onChange();
      },
    }),
  );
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
  const upload = el("button", "btn", tr("上传用例包…"));
  upload.type = "button";
  upload.disabled = o.ro;
  upload.title = o.ro
    ? tr("通过公网访问时只能看")
    : tr("选 .zip 传到市场：包里放 CASE.md 与 case.json，可以平铺，也可以套一层目录");
  upload.onclick = () => o.onUpload();
  tools.append(sort, upload);
  body.append(tools);

  const total = filtered.length;
  const shown = Math.min(o.visible, total);
  body.append(
    el(
      "div",
      "lan-count",
      total > shown
        ? tr("已加载 {p1} / 共 {p2}（再显示 {p3} 条）", {
            p1: shown,
            p2: total,
            p3: Math.min(LAN_PAGE, total - shown),
          })
        : tr("共 {p1} 条", { p1: total }),
    ),
  );
  if (!total) {
    body.append(el("div", "settings-hint", tr("这个分类下还没有回归用例")));
    return body;
  }
  const list = el("div", "login-list");
  for (const it of filtered.slice(0, shown)) list.append(o.rowOf(it));
  body.append(list);
  if (shown < total) {
    const more = el("button", "btn", tr("再显示 {p1} 条", { p1: Math.min(LAN_PAGE, total - shown) }));
    more.type = "button";
    more.onclick = () => o.onVisible(shown + LAN_PAGE);
    body.append(more);
  }
  return body;
}

export interface LanUploadOpts {
  /** 市场里已经出现过的分类（含默认两颗），给人当候选。 */
  categories: string[];
  /** 公网只读时整块不给开。 */
  ro: boolean;
  /** 挂到 App 的浮层上（与「确认安装」那扇同一套）。 */
  overlay: (node: HTMLElement) => void;
  /** 真正发出去：zips 是 `{ name, b64 }`，category 是选好的分类名。 */
  send: (zips: { name: string; b64: string }[], category: string) => void;
}

/**
 * 「上传用例包」对话框（D566）：选几个 zip + 选分类（默认 jira，可以新建）。
 *
 * 页面只读文件字节、不做解析：组名 / 用例名 / id 全由桥从包里推导（与 D561「页面不传路径」同一条理由）。
 */
export function openLanUpload(o: LanUploadOpts): void {
  if (o.ro) return;
  if (document.querySelector(".modal.lan-upload")) return;
  const modal = el("div", "modal hi lan-upload");
  const form = el("form");
  const title = el("h2", "", tr("上传回归用例包"));
  title.style.margin = "0";
  title.style.fontSize = "16px";
  const hint = el(
    "div",
    "settings-hint",
    tr(
      "选 .zip 传到市场：包里放 CASE.md 与 case.json（可以平铺，也可以套一层目录）。传上去的是市场条目，本机库里不会多一份。",
    ),
  );

  const cats = [...new Set([...E2E_DEFAULT_CATS, ...o.categories.map((c) => c.trim()).filter(Boolean)])];
  const cat = el("select", "ns-input");
  for (const name of cats) cat.append(new Option(e2eCatLabel(name), name));
  cat.value = cats.includes("jira") ? "jira" : cats[0];
  const newCat = el("input", "ns-input");
  newCat.placeholder = tr("新分类的名字");
  newCat.style.display = "none";
  cat.append(new Option(tr("＋ 新建分类…"), "__new"));
  cat.onchange = () => {
    const isNew = cat.value === "__new";
    newCat.style.display = isNew ? "" : "none";
    if (isNew) newCat.focus();
  };

  const file = el("input");
  file.type = "file";
  file.accept = ".zip";
  file.multiple = true;

  const row = (label: string, node: HTMLElement): HTMLElement => {
    const line = el("div", "ext-form-row");
    line.append(el("label", "", label), node);
    return line;
  };

  const err = el("div", "settings-hint err");
  const cancel = el("button", "btn", tr("取消"));
  cancel.type = "button";
  cancel.onclick = () => modal.remove();
  const go = el("button", "btn primary", tr("上传"));
  go.type = "submit";
  const foot = el("div", "settings-foot");
  foot.append(err, el("span", "spacer"), cancel, go);

  form.append(title, hint, row(tr("分类"), cat), newCat, row(tr("用例包"), file), foot);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const files = [...(file.files ?? [])];
    if (!files.length) {
      err.textContent = tr("先选一个 .zip");
      return;
    }
    const category = cat.value === "__new" ? newCat.value.trim() : cat.value;
    if (!category) {
      err.textContent = tr("给新分类起个名字");
      newCat.focus();
      return;
    }
    go.disabled = true;
    err.textContent = "";
    try {
      const zips = await Promise.all(files.map(async (f) => ({ name: f.name, b64: await base64Of(f) })));
      modal.remove();
      o.send(zips, category);
    } catch (e) {
      go.disabled = false;
      err.textContent = (e as Error)?.message ?? tr("读不了这个文件");
    }
  };
  modal.append(form);
  // dialog-geom: 不装抓手 —— alert 形确认（选包 + 选分类），与「确认安装」同一形制。
  o.overlay(modal);
  pushEscLayer({ el: modal, onEsc: () => modal.remove() });
}

/** 文件 → base64（`readAsDataURL` 的逗号后面那截，省得自己分块转）。 */
function base64Of(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(tr("读不了这个文件")));
    reader.onload = () => {
      const result = reader.result;
      // `result` 也可能是 ArrayBuffer：只认字符串，其余一律当读不出来（`String(…)` 会得到 "[object ArrayBuffer]"）。
      if (typeof result !== "string") {
        reject(new Error(tr("读不了这个文件")));
        return;
      }
      const comma = result.indexOf(",");
      if (comma < 0) reject(new Error(tr("读不了这个文件")));
      else resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(f);
  });
}

/** 行怎么画与「技能与插件」那一页是同一个函数：这一页只决定「哪些行」，不管动作。 */
export type LanE2eRowOf = (it: LanMarketItem, a: LanRowActions) => HTMLElement;

export { lanMarketRow };
