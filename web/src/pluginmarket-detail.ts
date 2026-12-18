/**
 * 插件市场的右栏详情（从 pluginmarket.ts 拆出，为了 max-lines 800 线）。
 */
import { tr } from "./i18n/index.ts";
import { createEl as el } from "./chat.ts";
import { markSurface } from "./modal.ts";
import { icon } from "./icons.ts";
import {
  mdBadge,
  mdBtn,
  mdBusyControl,
  mdDetailBody,
  mdDetailHead,
  mdEmpty,
  mdField,
  mdInput,
  mdKv,
  mdNote,
  mdSeg,
  mdSetRow,
  mdSwitch,
  mdTabs,
  mdTags,
} from "./ext-md.ts";
import {
  categoriesOf,
  categoryLabel,
  formatCount,
  pluginDesc,
  howLabel,
  linkNode,
  opBusy,
  opBusyFor,
  scopeLabel,
  type MarketPackage,
  type PluginInstalledPkg,
  type PluginItem,
  type PluginLooseExt,
  type PluginMarketActions,
  type PluginMarketState,
} from "./pluginmarket-shared.ts";

function menuButton(label: string, onclick: () => void): HTMLButtonElement {
  const b = el("button", "", label);
  b.type = "button";
  b.onclick = onclick;
  return b;
}

function pluginMoreMenu(
  pkg: MarketPackage,
  state: PluginMarketState,
  actions: PluginMarketActions,
): HTMLDetailsElement {
  const d = el("details", "md-more");
  const s = el("summary");
  s.title = tr("更多");
  s.append(icon("dots", { size: 15 }));
  d.append(s);
  const menu = markSurface(el("div", "mk-menu md-menu"), "menu");
  d.append(menu);
  d.onclick = (ev) => ev.stopPropagation();
  const fav = state.favorites.has(pkg.name);
  const blk = state.blocked.has(pkg.name);
  menu.append(menuButton(fav ? tr("取消收藏") : tr("收藏"), () => actions.onToggleFavorite(pkg.name)));
  menu.append(
    menuButton(blk ? tr("取消屏蔽") : tr("屏蔽此插件"), () =>
      blk ? actions.onUnblock(pkg.name) : actions.onToggleBlock(pkg.name),
    ),
  );
  if (pkg.link) menu.append(linkNode(pkg.link, tr("在 npm 上查看")));
  if (pkg.repository) menu.append(linkNode(pkg.repository, tr("打开仓库")));
  return d;
}

function pluginBadges(item: PluginItem): HTMLElement[] {
  const { pkg, instPkg, instExt } = item;
  const out: HTMLElement[] = [];
  if (instPkg) {
    out.push(mdBadge(tr("插件包")));
    if (instPkg.disabled) out.push(mdBadge(tr("已停用"), "warn"));
    if (instPkg.update && instPkg.latest) out.push(mdBadge(tr("可更新到 {p1}", { p1: instPkg.latest }), "accent"));
  } else if (instExt) {
    out.push(mdBadge(tr("扩展")));
    if (!instExt.enabled) out.push(mdBadge(tr("已停用"), "warn"));
  } else if (pkg) {
    out.push(mdBadge(tr("未安装")));
  }
  return out;
}

function installedPkgAction(
  instPkg: PluginInstalledPkg,
  state: PluginMarketState,
  actions: PluginMarketActions,
): HTMLElement {
  const key = `pkg:${instPkg.source}`;
  const busy = opBusyFor(state, key, "pkg.update", tr("更新中…"));
  if (instPkg.update) {
    return mdBtn(busy ?? tr("更新到 {p1}", { p1: instPkg.latest ?? "" }), {
      kind: "primary",
      busy: !!busy,
      disabled: state.readOnly || state.ops.some((o) => o.key === key),
      onclick: () => actions.onUpdate(instPkg),
    });
  }
  if (instPkg.disabled) return mdBadge(tr("已停用"), "warn");
  return mdBadge(tr("✓ 已安装"), "ok");
}

function marketPkgAction(pkg: MarketPackage, state: PluginMarketState, actions: PluginMarketActions): HTMLElement {
  const busy = opBusy(state, `install:${pkg.name}`, tr("安装中…"));
  return mdBtn(busy ?? tr("安装"), {
    kind: "primary",
    busy: !!busy,
    disabled: state.readOnly || !!busy,
    onclick: () => actions.onInstall(pkg),
  });
}

function pluginActions(item: PluginItem, state: PluginMarketState, actions: PluginMarketActions): HTMLElement[] {
  const { pkg, instPkg, instExt } = item;
  const out: HTMLElement[] = [];
  if (instPkg) out.push(installedPkgAction(instPkg, state, actions));
  else if (instExt) {
    out.push(mdBadge(instExt.enabled ? tr("✓ 已启用") : tr("已停用"), instExt.enabled ? "ok" : "warn"));
  } else if (pkg) out.push(marketPkgAction(pkg, state, actions));
  if (pkg) out.push(pluginMoreMenu(pkg, state, actions));
  return out;
}

function pluginHead(item: PluginItem, state: PluginMarketState, actions: PluginMarketActions): HTMLElement {
  const sub = item.pkg
    ? `${item.pkg.owner ?? item.pkg.publisher ?? "—"} · ${item.pkg.version} · ${formatCount(item.pkg.monthly)}`
    : item.instPkg
      ? `${item.instPkg.version ?? "—"} · ${scopeLabel(item.instPkg.scope)}`
      : item.instExt
        ? `${howLabel(item.instExt.how)} · ${scopeLabel(item.instExt.scope)}`
        : "";
  return mdDetailHead({
    iconName: item.instExt ? "layers" : "box",
    iconKind: item.instExt ? "ext" : "plugin",
    title: item.name,
    sub,
    badges: pluginBadges(item),
    actions: pluginActions(item, state, actions),
  });
}

function pkgOverviewRows(pkg: MarketPackage, instPkg: PluginInstalledPkg | null): [string, string | Node][] {
  const rows: [string, string | Node][] = [
    [tr("作者"), pkg.owner ?? pkg.publisher ?? "—"],
    [tr("版本"), instPkg?.version ?? pkg.version],
    [tr("月下载"), formatCount(pkg.monthly)],
    [tr("分类"), categoryLabel(categoriesOf(pkg)[0] ?? "other")],
  ];
  if (pkg.link) rows.push([tr("来源"), linkNode(pkg.link, pkg.link.replace(/^https?:\/\//, ""))]);
  return rows;
}

function pluginOverviewRows(item: PluginItem): [string, string | Node][] {
  if (item.pkg) return pkgOverviewRows(item.pkg, item.instPkg);
  if (item.instPkg) {
    return [
      [tr("版本"), item.instPkg.version ?? "—"],
      [tr("来源"), item.instPkg.source],
      [tr("安装位置"), scopeLabel(item.instPkg.scope)],
    ];
  }
  if (!item.instExt) return [];
  return [
    [tr("类型"), howLabel(item.instExt.how)],
    [tr("位置"), scopeLabel(item.instExt.scope)],
    [tr("标识"), item.instExt.id],
  ];
}

function pluginOverview(item: PluginItem): HTMLElement {
  const nodes: Node[] = [el("p", "md-desc", pluginDesc(item))];
  const rows = pluginOverviewRows(item);
  if (rows.length) nodes.push(mdKv(rows));
  const keywords = item.pkg?.keywords;
  if (keywords?.length) nodes.push(mdTags(keywords.slice(0, 12)));
  if (item.pkg && item.instPkg?.update && item.instPkg.latest) {
    nodes.push(mdNote(tr("可更新到 {p1}", { p1: item.instPkg.latest }), "accent"));
  }
  return mdDetailBody(...nodes);
}

function scopeSeg(state: PluginMarketState, actions: PluginMarketActions): HTMLElement {
  const opts = [{ label: tr("全局"), value: "global" }];
  if (state.canProject) opts.push({ label: tr("当前项目"), value: "project" });
  return mdSeg(opts, state.scope, (v) => actions.onScope(v === "project" ? "project" : "global"));
}

function pkgVersionHint(p: PluginInstalledPkg, state: PluginMarketState): string {
  if (p.update && p.latest) return tr("可更新到 {p1}", { p1: p.latest });
  if (p.pinned) return tr("已固定版本");
  if (p.checkError) return tr("没查到最新版：{p1}", { p1: p.checkError });
  if (state.checking) return tr("正在检查最新版…");
  return tr("已是最新");
}

function installedPkgSettings(
  p: PluginInstalledPkg,
  state: PluginMarketState,
  actions: PluginMarketActions,
): HTMLElement[] {
  const key = `pkg:${p.source}`;
  const busy = opBusy(state, key, tr("处理中…"));
  const toggleBusy = opBusyFor(state, key, "pkg.toggle", p.disabled ? tr("启用中…") : tr("停用中…"));
  const removeBusy = opBusyFor(state, key, "pkg.remove", tr("卸载中…"));
  const locked = state.readOnly || !!busy;
  const armed = state.armedKey === key;
  const rows: HTMLElement[] = [];
  rows.push(
    mdSetRow(
      tr("启用 {p1}", { p1: p.name ?? p.source }),
      tr("停用后 pi 不再加载这个包，配置与文件保留。"),
      mdBusyControl(
        mdSwitch(!p.disabled, () => actions.onTogglePkg(p), locked),
        toggleBusy,
      ),
    ),
  );
  const where = p.scope === "project" ? tr("只在这个项目里生效。") : tr("全局：所有项目都会加载。");
  rows.push(mdSetRow(tr("安装位置"), where, mdBadge(scopeLabel(p.scope))));
  rows.push(mdSetRow(tr("自动更新"), tr("有新版本时提示，不静默替换。"), mdBadge(tr("仅提示"))));
  rows.push(mdSetRow(tr("版本 {p1}", { p1: p.version ?? "—" }), pkgVersionHint(p, state), null));
  rows.push(mdSetRow(tr("来源"), p.source, null));
  rows.push(
    mdSetRow(
      tr("卸载"),
      tr("卸载后 pi 不再加载这个包。"),
      mdBtn(removeBusy ?? (armed ? tr("确认卸载？") : tr("卸载")), {
        kind: "danger",
        busy: !!removeBusy,
        disabled: locked,
        onclick: () => actions.onRemovePkg(p),
      }),
    ),
  );
  return rows;
}

function looseExtSettings(x: PluginLooseExt, state: PluginMarketState, actions: PluginMarketActions): HTMLElement[] {
  const key = `ext:${x.id}`;
  const busy = opBusy(state, key, tr("处理中…"));
  const toggleBusy = opBusyFor(state, key, "ext.toggle", x.enabled ? tr("停用中…") : tr("启用中…"));
  const locked = state.readOnly || !!busy;
  const where =
    x.scope === "builtin"
      ? tr("随 pi 一起发布。")
      : x.scope === "project"
        ? tr("只在这个项目里生效。")
        : tr("全局：所有项目都会加载。");
  const rows: HTMLElement[] = [
    mdSetRow(
      tr("启用"),
      tr("停用后 pi 启动时不再加载这个扩展。"),
      mdBusyControl(
        mdSwitch(x.enabled, () => actions.onToggleExt(x), locked),
        toggleBusy,
      ),
    ),
    mdSetRow(tr("位置"), where, mdBadge(scopeLabel(x.scope))),
    mdSetRow(tr("加载方式"), howLabel(x.how), null),
    mdSetRow(tr("标识"), x.id, null),
  ];
  if (x.scope === "builtin") rows.push(mdNote(tr("内置扩展随 pi 一起发布，不能卸载。")));
  return rows;
}

function pluginSettings(item: PluginItem, state: PluginMarketState, actions: PluginMarketActions): HTMLElement {
  const nodes: Node[] = [];
  if (state.readOnly) nodes.push(mdNote(tr("当前会话是只读的，不能改动插件。"), "warn"));
  if (item.instPkg) nodes.push(...installedPkgSettings(item.instPkg, state, actions));
  else if (item.instExt) nodes.push(...looseExtSettings(item.instExt, state, actions));
  else if (item.pkg) {
    nodes.push(mdSetRow(tr("安装位置"), tr("安装到全局，或只装进当前项目。"), scopeSeg(state, actions)));
    nodes.push(mdNote(tr("安装之后可以在这里启用、停用或卸载。")));
  }
  return mdDetailBody(...nodes);
}

function sourceDetailNodes(state: PluginMarketState, actions: PluginMarketActions): Node[] {
  const head = mdDetailHead({
    iconName: "plus",
    iconKind: "manual",
    title: tr("按来源安装插件"),
    sub: tr("把 npm 包名、git 地址或本地目录交给 pi install 安装。"),
  });
  const busy = opBusy(state, "install:source", tr("安装中…"));
  const input = mdInput(state.sourceDraft, tr("npm 包名、git 地址或本地路径"), true, (v) => actions.onSourceDraft(v));
  const btn = mdBtn(busy ?? tr("安装"), {
    kind: "primary",
    busy: !!busy,
    disabled: state.readOnly || !!busy || !state.sourceDraft.trim(),
    onclick: () => actions.onInstallSource(state.sourceDraft.trim()),
  });
  const acts = el("div", "md-form-acts");
  acts.append(btn);
  const form = el("div", "md-form");
  form.append(
    el("div", "md-form-title", tr("安装来源")),
    mdField(tr("来源"), input),
    mdSetRow(tr("安装位置"), tr("安装到全局，或只装进当前项目。"), scopeSeg(state, actions)),
    acts,
  );
  const body = mdDetailBody(form);
  if (state.readOnly) body.prepend(mdNote(tr("当前会话是只读的，不能改动插件。"), "warn"));
  return [head, body];
}

function blockedDetailNodes(item: PluginItem, state: PluginMarketState, actions: PluginMarketActions): Node[] {
  const head = mdDetailHead({
    iconName: "shield",
    iconKind: "ext",
    title: item.name,
    sub: item.pkg ? (item.pkg.description ?? "") : tr("已屏蔽"),
    badges: [mdBadge(tr("已屏蔽"), "warn")],
    actions: [mdBtn(tr("取消屏蔽"), { kind: "primary", onclick: () => actions.onUnblock(item.name) })],
  });
  const body = mdDetailBody(mdNote(tr("被屏蔽的插件不会出现在列表和搜索结果里。")));
  if (item.pkg) {
    body.append(
      mdKv([
        [tr("版本"), item.pkg.version],
        [tr("月下载"), formatCount(item.pkg.monthly)],
      ]),
    );
  }
  return [head, body];
}

export function fillPluginDetail(
  detail: HTMLElement,
  state: PluginMarketState,
  actions: PluginMarketActions,
  item: PluginItem | null,
  sourceOpen: boolean,
): void {
  if (sourceOpen) {
    detail.replaceChildren(...sourceDetailNodes(state, actions));
    return;
  }
  if (!item) {
    const empty = mdEmpty(state.loading ? tr("正在加载插件目录…") : tr("没有找到匹配的插件。"));
    empty.classList.add("fill");
    detail.replaceChildren(empty);
    return;
  }
  if (item.blocked) {
    detail.replaceChildren(...blockedDetailNodes(item, state, actions));
    return;
  }
  const tabs = mdTabs(
    [
      { id: "overview", label: tr("概览"), active: state.detailTab === "overview" },
      { id: "settings", label: tr("设置"), active: state.detailTab === "settings" },
    ],
    (id) => actions.onDetailTab(id === "settings" ? "settings" : "overview"),
  );
  const body = state.detailTab === "settings" ? pluginSettings(item, state, actions) : pluginOverview(item);
  detail.replaceChildren(pluginHead(item, state, actions), tabs, body);
}
