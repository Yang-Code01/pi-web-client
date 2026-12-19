/**
 * 局域网市场「确认安装」弹窗（从 ext-manager.ts 搬出来给体积预算腾空间；标题字号按 UI-STYLE 七档收为 15px）。
 *
 * v1 条目照旧列原发布者 / 镜像 / sha256；git 技能多列仓库 URL、当前 commit 与协作者设置入口。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { pushEscLayer } from "./modal.ts";
import type { LanMarketItem } from "./ext-manager.ts";

export interface LanInstallDialogOpts {
  item: LanMarketItem;
  row: (label: string, input: HTMLElement) => HTMLElement;
  overlay: (node: HTMLElement) => void;
  onConfirm: (item: LanMarketItem, vars: Record<string, string>) => void;
}

function gitCollaboratorUrl(cloneUrl: string): string {
  try {
    const u = new URL(cloneUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const base = `${u.origin}${u.pathname.replace(/\/+$/, "").replace(/\.git$/, "")}`;
    return `${base}/settings/collaboration`;
  } catch {
    return "";
  }
}

function factsOf(it: LanMarketItem): string[] {
  const facts = [tr("原发布者：{p1}", { p1: `${it.nickname || it.hostname} · ${it.publisher}` })];
  if (it.delivery === "git" && it.git) {
    facts.push(tr("git 仓库：{p1}", { p1: it.git.url }));
    facts.push(tr("当前提交：{p1}", { p1: it.git.commit }));
  } else {
    facts.push(tr("提供字节：{p1}", { p1: it.providerLabel || tr("本机") }));
    facts.push(tr("版本：{p1} · 类型：{p2} · 校验：{p3}", { p1: it.version, p2: it.type, p3: it.sha256.slice(0, 16) }));
  }
  facts.push(tr("风险：局域网内没有签名验证，包字节只用清单里的 sha256 与大小核对。只装你信得过的。"));
  if (it.gitStale === "mirror") facts.push(tr("已安装版本来自镜像载体，可能陈旧；主载体恢复后更新即可。"));
  if (it.gitStale === "offline") facts.push(tr("已安装版本来自离线缓存，可能不是最新。"));
  if (it.dependencies) facts.push(tr("依赖：{p1}", { p1: it.dependencies }));
  if (it.notes) facts.push(tr("备注：{p1}", { p1: it.notes }));
  if (it.needsNetwork && it.delivery !== "git") facts.push(tr("这个条目要联网安装包，镜像不提供字节。"));
  return facts;
}

export function openLanInstallDialog(o: LanInstallDialogOpts): void {
  const it = o.item;
  const modal = el("div", "modal hi");
  const form = el("form");
  const vars: Record<string, string> = {};
  const err = el("div", "err");
  const foot = el("div", "settings-foot");
  const cancel = el("button", "btn ghost", tr("取消"));
  cancel.type = "button";
  cancel.onclick = () => modal.remove();
  const goBtn = el("button", "btn primary", it.installed && it.hasUpdate ? tr("确认更新") : tr("确认安装"));
  goBtn.type = "submit";
  const go = (): void => {
    for (const v of it.requiredVars ?? []) {
      if (!vars[v]?.trim()) {
        err.textContent = tr("请填完所有变量再安装。");
        return;
      }
    }
    goBtn.disabled = true;
    modal.remove();
    o.onConfirm(it, vars);
  };
  form.onsubmit = (ev) => {
    ev.preventDefault();
    go();
  };
  const title = el("h2", "", tr("确认安装「{p1}」", { p1: it.name || it.id }));
  title.style.margin = "0";
  title.style.fontSize = "15px";
  form.append(title, ...factsOf(it).map((t) => el("p", "settings-hint", t)));
  if (it.delivery === "git" && it.git) {
    const web = gitCollaboratorUrl(it.git.url);
    if (web) {
      const link = el("a", "settings-hint", tr("在 Gitea 打开仓库与协作者设置"));
      link.href = web;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      form.append(link);
    }
  }
  for (const v of it.requiredVars ?? []) {
    const input = el("input");
    input.type = "text";
    input.placeholder = tr("{p1}（只写进本机的配置）", { p1: v });
    input.oninput = () => (vars[v] = input.value);
    form.append(o.row(v, input));
  }
  foot.append(err, el("span", "spacer"), cancel, goBtn);
  form.append(foot);
  modal.append(form);
  // dialog-geom: 不装抓手 —— alert 形确认：同上（安装变量的表单）
  o.overlay(modal);
  pushEscLayer({ el: modal, onEsc: () => modal.remove() });
}
