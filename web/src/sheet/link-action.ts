/**
 * #438 / D641 表格浮窗里点单元格超链接的去处：外链（网页 / 邮件）、本机文件、页内 `#表!A1`。
 *
 * 从 `dialog.ts` 拆出来（D498 行数棘轮）：它只管「该走哪条路」，真正切表 / 跳格的几条回调由浮窗给。
 * 本机文件在主界面走全局 `pi-preview` 出口（和 md / 产物卡同一扇预览门），内网通那扇浮窗没订阅它。
 */
import { tr } from "../i18n/index.ts";
import { matchSheetName, parseHyperlink } from "./links.ts";

export interface SheetLinkHost {
  /** xlsx 自己的绝对路径：相对超链接按它的目录解析。 */
  docAbs: string;
  sheets: { name: string }[];
  activeSheet: string;
  /** 浮窗根：挂在 `#app` 里的是主界面（有会话预览），内网通页面自己 append 到 body。 */
  root: HTMLElement;
  pickSheet: (name: string) => Promise<void>;
  /** 切表后真的到了目标表（被未保存改动挡住 / 表太大只给清单时是 false）。 */
  arrived: (name: string) => boolean;
  /** 有未保存改动时拦下会拆掉当前浮窗的动作（打开另一张表格）；返回 true 表示已拦住。 */
  guardLeave?: (path: string) => boolean;
  jump: (ref: string) => void;
  focus: () => void;
  flash: (text: string) => void;
}

function openExternalTab(raw: string, flash: (text: string) => void): void {
  // 只走真实 `<a target=_blank rel=noopener>`：跟 window.open 等价，又只认 http(s) / mailto，
  // 不给 `javascript:` 这类 scheme 递出口（链接串是文件 / 模型给的）。
  const href = /^(?:https?:|mailto:)/i.test(raw) ? raw : "";
  if (!href) {
    flash(tr("这个超链接指向的位置打不开"));
    return;
  }
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.click();
}

export async function followSheetLink(lnk: string, host: SheetLinkHost): Promise<void> {
  const target = parseHyperlink(lnk, host.docAbs);
  if (target.kind === "url") {
    openExternalTab(target.url, host.flash);
    return;
  }
  if (target.kind === "file") {
    if (!host.root.closest("#app")) {
      host.flash(tr("这个超链接指向的位置打不开"));
      return;
    }
    // 指向另一张表格（xlsx / csv）时 openPreview 会直接拆掉当前浮窗：有未保存改动先拦住，别静默丢改动。
    if (/\.(?:xlsx|xlsm|csv|tsv)$/i.test(target.path) && host.guardLeave?.(target.path)) return;
    window.dispatchEvent(new CustomEvent("pi-preview", { detail: { path: target.path } }));
    return;
  }
  if (target.kind !== "sheet") {
    host.flash(tr("这个超链接指向的位置打不开"));
    return;
  }
  const { sheet, ref } = target.link;
  const from = host.activeSheet;
  const dest = sheet ? matchSheetName(host.sheets, sheet) : from;
  if (!dest) {
    host.flash(tr("找不到工作表「{p1}」", { p1: sheet ?? "" }));
    return;
  }
  if (dest !== from) {
    await host.pickSheet(dest);
    // 有未保存改动会被 pickSheet 挡住，或者目标表太大只给清单：这时别跳一半。
    if (!host.arrived(dest)) return;
  }
  host.jump(ref);
  host.focus();
}
