/**
 * 局域网市场 →「回归用例」子页（D566 / Issue #1021）：
 * 顶部工具条（分类胶囊 + 搜索 + 排序 + 上传用例包）+ 下方与「我的用例库」同构的三栏分组视图
 * （左栏按发布者+组名聚合与子组树 / 中栏按依赖排序的用例流 + 整组安装与删除 / 右栏详情与单条操作）。
 */
import { formatBytes } from "./bytes.ts";
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { paintBusyButton } from "./busy-label.ts";
import {
  applyLanE2eFilter,
  E2E_DEFAULT_CATS,
  e2eCatLabel,
  lanE2eCategories,
  lanE2eGroupCases,
  lanE2eGroups,
  SORTS,
  type LanE2eFilter,
  type LanMarketE2eGroup,
  type LanSort,
} from "./lan-market-query.ts";
import { lanSearchBox, type LanRowActions } from "./lan-market-filter.ts";
import { dependentsMap } from "./e2e/order.ts";
import { pushEscLayer } from "./modal.ts";
import type { LanMarketItem } from "./ext-manager.ts";

export interface LanE2eSelection {
  groupKey: string | null;
  suite: string | null;
  caseKey: string | null;
}

export interface LanE2eNotice {
  text: string;
  group?: string;
  name?: string;
  bad?: boolean;
}

export interface LanE2eBodyOpts {
  /** 只含 `type: "e2e"` 的条目（调用方已经滤过）。 */
  items: LanMarketItem[];
  filter: LanE2eFilter;
  sel: LanE2eSelection;
  acts: LanRowActions;
  notice?: LanE2eNotice | null;
  onDismissNotice?: () => void;
  onGoLibrary?: (group?: string, name?: string) => void;
  /** 控件改过筛选或选中态：调用方负责存盘与重画。 */
  onChange: () => void;
  onRepaint: () => void;
  /** 打开「上传用例包」对话框。 */
  onUpload: () => void;
  /** 批量安装整组（或当前子组）。 */
  onInstallGroup: (group: LanMarketE2eGroup, items: LanMarketItem[]) => void;
  /** 批量删除自己发布的整组。 */
  onDeleteGroup: (group: LanMarketE2eGroup, items: LanMarketItem[]) => void;
  /** 公网只读：上传与写动作禁掉。 */
  ro: boolean;
}

const armedAt = new Map<string, number>();

function isArmed(key: string): boolean {
  const until = armedAt.get(key) ?? 0;
  if (Date.now() < until) return true;
  armedAt.delete(key);
  return false;
}

function twoStepButton(
  label: string,
  confirm: string,
  disabled: boolean,
  key: string,
  run: () => void,
  busyLabel: string | null = null,
): HTMLButtonElement {
  const hot = isArmed(key);
  const btn = el("button", hot && !busyLabel ? "btn ghost danger" : "btn ghost");
  btn.type = "button";
  btn.disabled = disabled;
  if (busyLabel) paintBusyButton(btn, busyLabel, true);
  else btn.textContent = hot ? confirm : label;
  btn.onclick = () => {
    if (busyLabel) return;
    if (!isArmed(key)) {
      armedAt.set(key, Date.now() + 3000);
      btn.textContent = confirm;
      btn.classList.add("danger");
      window.setTimeout(() => {
        if (!isArmed(key)) {
          btn.textContent = label;
          btn.classList.remove("danger");
        }
      }, 3050);
      return;
    }
    armedAt.delete(key);
    run();
  };
  return btn;
}

export function lanE2eBody(o: LanE2eBodyOpts): HTMLElement {
  const filtered = applyLanE2eFilter(o.items, o.filter);
  const groups = lanE2eGroups(filtered, o.acts.selfNodeId);
  const curGroup = resolveGroup(groups, o.sel);
  const visibleItems = curGroup ? lanE2eGroupCases(curGroup, o.sel.suite) : [];
  const curItem = resolveItem(visibleItems, o.sel);

  const page = el("div", "lan-e2e-page");
  page.append(lanE2eToolbar(o));
  if (o.notice) page.append(noticeBanner(o.notice, o.onGoLibrary, o.onDismissNotice));

  const consoleEl = el("div", "e2e-console lan-e2e-console");
  consoleEl.append(
    paintGroupCol(o, groups, curGroup),
    paintCaseCol(o, curGroup, visibleItems, curItem),
    paintDetailCol(o, curItem),
  );
  page.append(consoleEl);
  return page;
}

function resolveGroup(groups: LanMarketE2eGroup[], sel: LanE2eSelection): LanMarketE2eGroup | null {
  const hit = sel.groupKey ? groups.find((g) => g.key === sel.groupKey) : undefined;
  const cur = hit ?? groups[0] ?? null;
  if (cur) {
    if (sel.groupKey !== cur.key) sel.suite = null;
    sel.groupKey = cur.key;
    if (sel.suite !== null && !cur.suites.some((s) => s.suite === sel.suite)) sel.suite = null;
  } else {
    sel.groupKey = null;
    sel.suite = null;
  }
  return cur;
}

function resolveItem(items: LanMarketItem[], sel: LanE2eSelection): LanMarketItem | null {
  const hit = sel.caseKey ? items.find((it) => it.key === sel.caseKey) : undefined;
  const cur = hit ?? items[0] ?? null;
  sel.caseKey = cur?.key ?? null;
  return cur;
}

function noticeBanner(
  notice: LanE2eNotice,
  onGoLibrary?: (group?: string, name?: string) => void,
  onDismiss?: () => void,
): HTMLElement {
  const bar = el("div", `lan-e2e-notice${notice.bad ? " bad" : ""}`);
  bar.append(el("span", "lan-e2e-notice-text", notice.text), el("span", "spacer"));
  if (!notice.bad && notice.group && onGoLibrary) {
    const go = el("button", "btn primary", tr("去我的用例库"));
    go.type = "button";
    go.onclick = () => onGoLibrary(notice.group, notice.name);
    bar.append(go);
  }
  if (onDismiss) {
    const close = el("button", "btn ghost", "×");
    close.type = "button";
    close.title = tr("关闭");
    close.onclick = () => onDismiss();
    bar.append(close);
  }
  return bar;
}

function lanE2eToolbar(o: LanE2eBodyOpts): HTMLElement {
  const f = o.filter;
  const bar = el("div", "lan-e2e-toolbar");
  const catsWrap = el("div", "lan-pills");
  const cats = lanE2eCategories(o.items);
  const all = el("button", `lan-pill${f.cats.length ? "" : " on"}`, tr("全部 ({p1})", { p1: o.items.length }));
  all.type = "button";
  all.onclick = () => {
    f.cats = [];
    o.onChange();
  };
  const seen = new Set(cats.map((c) => c.name));
  for (const name of f.cats) if (!seen.has(name)) cats.push({ name, n: 0 });
  catsWrap.append(all);
  for (const c of cats) {
    const on = f.cats.includes(c.name);
    const pill = el("button", `lan-pill${on ? " on" : ""}`, `${e2eCatLabel(c.name)} (${c.n})`);
    pill.type = "button";
    pill.onclick = () => {
      f.cats = on ? f.cats.filter((x) => x !== c.name) : [...f.cats, c.name];
      o.onChange();
    };
    catsWrap.append(pill);
  }

  const tools = el("div", "lan-e2e-tools");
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
  bar.append(catsWrap, tools);
  return bar;
}

function paintGroupCol(o: LanE2eBodyOpts, groups: LanMarketE2eGroup[], cur: LanMarketE2eGroup | null): HTMLElement {
  const col = el("aside", "e2e-col e2e-groups");
  const head = el("div", "e2e-col-h");
  head.append(el("span", "", tr("组")), el("span", "spacer"), el("span", "e2e-count", String(groups.length)));
  col.append(head);
  if (!groups.length) {
    col.append(el("div", "e2e-empty", tr("这个分类下还没有回归用例")));
    return col;
  }
  const list = el("div", "e2e-list");
  for (const g of groups) {
    const on = cur?.key === g.key && o.sel.suite === null;
    const row = el("button", `e2e-row${on ? " on" : ""}`);
    row.type = "button";
    const main = el("span", "e2e-row-main");
    main.append(el("span", "e2e-row-name", g.group), el("span", "lan-e2e-pub", g.publisherLabel));
    row.append(main, el("span", "e2e-count", String(g.items.length)));
    row.title = `${g.group} · ${g.publisherLabel}`;
    row.onclick = () => {
      o.sel.groupKey = g.key;
      o.sel.suite = null;
      o.sel.caseKey = g.items[0]?.key ?? null;
      o.onRepaint();
    };
    list.append(row);
    if (cur?.key === g.key && g.suites.length) {
      const sub = el("div", "e2e-suites");
      for (const s of g.suites) {
        const sRow = el("button", `e2e-suite-row${o.sel.suite === s.suite ? " on" : ""}`);
        sRow.type = "button";
        sRow.append(el("span", "e2e-row-name", s.suite || tr("未分子组")), el("span", "e2e-count", String(s.count)));
        sRow.onclick = () => {
          o.sel.suite = s.suite;
          o.sel.caseKey = lanE2eGroupCases(g, s.suite)[0]?.key ?? null;
          o.onRepaint();
        };
        sub.append(sRow);
      }
      list.append(sub);
    }
  }
  col.append(list);
  return col;
}

function caseDisplayName(it: LanMarketItem): string {
  const n = it.e2e?.name?.trim() ?? "";
  return n || it.name || it.id;
}

function installedBadge(it: LanMarketItem): HTMLElement | null {
  if (!it.installed) return null;
  return el("span", `e2e-tag${it.hasUpdate ? " warn" : " ok"}`, it.hasUpdate ? tr("有新版本") : tr("已安装"));
}

function paintCaseCol(
  o: LanE2eBodyOpts,
  curGroup: LanMarketE2eGroup | null,
  items: LanMarketItem[],
  curItem: LanMarketItem | null,
): HTMLElement {
  const col = el("section", "e2e-col e2e-cases");
  const head = el("div", "e2e-col-h");
  const title = curGroup ? (o.sel.suite ? `${curGroup.group} / ${o.sel.suite}` : curGroup.group) : tr("用例");
  head.append(el("span", "e2e-row-name", title), el("span", "e2e-count", String(items.length)));
  col.append(head);
  if (!curGroup || !items.length) {
    col.append(el("div", "e2e-empty", tr("先在左边选一个组")));
    return col;
  }
  const orderable = items.map((it) => ({
    name: caseDisplayName(it),
    dependsOn: it.e2e?.dependsOn ?? [],
  }));
  const depCounts = dependentsMap(orderable);
  const orderOf = new Map(orderable.map((r, i) => [r.name, i + 1]));
  const list = el("div", "e2e-list");
  items.forEach((it, idx) => list.append(paintCaseRow(o, it, idx, curItem, depCounts, orderOf)));
  col.append(list, paintGroupFoot(o, curGroup, items));
  return col;
}

function caseDepsRow(downCount: number, validDeps: string[], orderOf: Map<string, number>): HTMLElement | null {
  if (downCount <= 0 && !validDeps.length) return null;
  const sub = el("span", "e2e-row-deps");
  if (downCount > 0) sub.append(el("span", "e2e-dep-chip root", tr("前置 · {p1} 条依赖", { p1: downCount })));
  if (validDeps.length > 0)
    sub.append(el("span", "e2e-dep-chip", tr("依赖 #{p1}", { p1: orderOf.get(validDeps[0]) ?? 1 })));
  return sub;
}

function paintCaseRow(
  o: LanE2eBodyOpts,
  it: LanMarketItem,
  idx: number,
  curItem: LanMarketItem | null,
  depCounts: Map<string, number>,
  orderOf: Map<string, number>,
): HTMLElement {
  const name = caseDisplayName(it);
  const validDeps = (it.e2e?.dependsOn ?? []).filter((d) => orderOf.has(d));
  const downCount = depCounts.get(name) ?? 0;
  const row = el("button", `e2e-row${curItem?.key === it.key ? " on" : ""}${validDeps.length ? " dep-child" : ""}`);
  row.type = "button";
  const main = el("span", "e2e-row-main");
  main.append(el("span", "e2e-row-name", name));
  const depsEl = caseDepsRow(downCount, validDeps, orderOf);
  if (depsEl) main.append(depsEl);
  const tags = el("span", "e2e-tags");
  const badge = installedBadge(it);
  if (badge) tags.append(badge);
  if (!it.e2e?.command?.trim()) tags.append(el("span", "e2e-tag", tr("手工")));
  row.append(el("span", `e2e-order-num${downCount > 0 ? " root" : ""}`, String(idx + 1)), main, tags);
  row.onclick = () => {
    o.sel.caseKey = it.key;
    o.onRepaint();
  };
  return row;
}

function paintGroupFoot(o: LanE2eBodyOpts, group: LanMarketE2eGroup, items: LanMarketItem[]): HTMLElement {
  const foot = el("div", "e2e-publish-foot lan-e2e-foot");
  const disabled = o.acts.ro || o.acts.busy;
  if (group.isMine) {
    foot.append(
      twoStepButton(
        tr("删除整组"),
        tr("确认删除整组？"),
        disabled,
        `del-group:${group.key}`,
        () => o.onDeleteGroup(group, items),
        o.acts.busyKey === `delete-group:${group.key}` ? tr("删除中…") : null,
      ),
      el("span", "spacer"),
    );
  }
  const installable = items.filter((it) => it.delivery !== "archive" || it.providers.length > 0);
  const pending = installable.filter((it) => !it.installed || it.hasUpdate);
  const hasUpdates = installable.some((it) => it.installed && it.hasUpdate);
  const label = !pending.length
    ? tr("重装整组（{p1} 条）", { p1: installable.length })
    : hasUpdates
      ? tr("安装/更新整组（{p1}/{p2}）", { p1: pending.length, p2: installable.length })
      : tr("安装整组（{p1} 条）", { p1: pending.length });
  const installing =
    o.acts.busyKey === `install-group:${group.key}` ? (hasUpdates ? tr("更新中…") : tr("安装中…")) : null;
  const btn = el("button", pending.length ? "btn primary" : "btn");
  btn.type = "button";
  paintBusyButton(btn, installing ?? label, Boolean(installing));
  btn.disabled = disabled || !installable.length;
  btn.onclick = () => o.onInstallGroup(group, pending.length ? pending : installable);
  foot.append(btn);
  return foot;
}

function paintDetailCol(o: LanE2eBodyOpts, it: LanMarketItem | null): HTMLElement {
  const col = el("section", "e2e-col e2e-pane");
  if (!it) {
    col.append(el("div", "e2e-empty", tr("选一条用例查看详情")));
    return col;
  }
  const view = el("div", "e2e-view");
  view.append(detailHead(o, it), detailMeta(it));
  if (it.dependencies || it.notes) {
    const extra = el("div", "lan-e2e-notes");
    if (it.dependencies) extra.append(el("div", "ext-desc", tr("依赖：{p1}", { p1: it.dependencies })));
    if (it.notes) extra.append(el("div", "ext-desc", tr("备注：{p1}", { p1: it.notes })));
    view.append(extra);
  }
  view.append(el("div", "settings-hint", tr("安装后将加入「我的用例库」，请在「我的用例库」中执行。")));
  col.append(view);
  return col;
}

function detailTitle(it: LanMarketItem): HTMLElement {
  const title = el("div", "e2e-pane-title");
  title.append(el("span", "e2e-pane-name", caseDisplayName(it)));
  if (it.e2e?.group) title.append(el("span", "e2e-pane-group", it.e2e.group));
  if (it.e2e?.suite) title.append(el("span", "e2e-pane-group", it.e2e.suite));
  title.append(el("span", "e2e-tag", `v${it.version}`));
  const badge = installedBadge(it);
  if (badge) title.append(badge);
  return title;
}

function busyLabelFor(a: LanRowActions, key: string, label: string): string | null {
  return a.busyKey === key ? label : null;
}

function installBusyText(a: LanRowActions, it: LanMarketItem, updating: boolean): string | null {
  return a.busyKey === `install:${it.key}` ? (updating ? tr("更新中…") : tr("安装中…")) : null;
}

function detailActs(it: LanMarketItem, a: LanRowActions): HTMLElement {
  const acts = el("div", "e2e-acts");
  const isUp = it.installed && it.hasUpdate;
  const installBusy = installBusyText(a, it, isUp);
  const install = el("button", it.installed && !it.hasUpdate ? "btn" : "btn primary");
  install.type = "button";
  paintBusyButton(install, installBusy ?? (isUp ? tr("更新") : tr("安装")), Boolean(installBusy));
  install.disabled = a.ro || a.busy || (it.delivery === "archive" && !it.providers.length);
  install.onclick = () => a.install(it);
  acts.append(install);
  if (it.installed) {
    acts.append(
      twoStepButton(
        tr("卸载"),
        tr("确认卸载？"),
        a.ro || a.busy,
        `uninstall:${it.key}`,
        () => a.uninstall(it),
        busyLabelFor(a, `uninstall:${it.key}`, tr("卸载中…")),
      ),
    );
  }
  if (a.selfNodeId === it.publisher) {
    acts.append(
      twoStepButton(
        tr("删除"),
        tr("确认删除？"),
        a.ro || a.busy,
        `remove:${it.key}`,
        () => a.remove(it),
        busyLabelFor(a, `remove:${it.key}`, tr("删除中…")),
      ),
    );
  }
  return acts;
}

function detailHead(o: LanE2eBodyOpts, it: LanMarketItem): HTMLElement {
  const head = el("div", "e2e-pane-h");
  head.append(detailTitle(it), el("span", "spacer"), detailActs(it, o.acts));
  return head;
}

function metaRowsOf(it: LanMarketItem): [string, string, boolean][] {
  const e2e = it.e2e;
  const expectText = (e2e?.expect ?? "") || it.description || "—";
  const cmd = e2e?.command ?? "";
  const who = it.nickname || it.hostname;
  const sizeText = it.delivery === "archive" ? formatBytes(it.size) : tr("无实体包");
  const rows: [string, string, boolean][] = [
    [tr("期望"), expectText, false],
    [tr("命令"), cmd || tr("手工用例（无脚本命令）"), Boolean(cmd)],
    [tr("原发布者"), `${who} · ${it.publisher.slice(0, 8)}`, false],
    [tr("提供字节"), `${it.providerLabel || tr("本机")} · ${sizeText}`, false],
    [tr("分类"), it.category ? e2eCatLabel(it.category) : "—", false],
    [tr("校验"), it.sha256.slice(0, 12), true],
  ];
  if (e2e?.dependsOn?.length) rows.push([tr("前置依赖"), e2e.dependsOn.join(", "), false]);
  return rows;
}

function detailMeta(it: LanMarketItem): HTMLElement {
  const grid = el("div", "lan-e2e-meta-grid");
  for (const [k, v, mono] of metaRowsOf(it)) {
    const card = el("div", "lan-e2e-meta-card");
    card.append(el("div", "lan-e2e-meta-k", k), el("div", `lan-e2e-meta-v${mono ? " mono" : ""}`, v));
    grid.append(card);
  }
  return grid;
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
  title.style.fontSize = "15px";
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
      if (typeof result !== "string") return reject(new Error(tr("读不了这个文件")));
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(f);
  });
}
