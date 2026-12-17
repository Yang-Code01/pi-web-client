/** SSH 对话框的 DOM 小工具：转义、图标占位（渲染后统一换成 icons.ts 的线性 SVG）。 */
import { icon, isIconName, type IconName } from "./icons.ts";
import { tr } from "./i18n/index.ts";

export function esc(v: unknown): string {
  const s =
    typeof v === "string"
      ? v
      : typeof v === "number" || typeof v === "boolean"
        ? String(v)
        : v === null || v === undefined
          ? ""
          : (JSON.stringify(v) ?? "");
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
}

/** 不用 innerHTML：解析成文档片段再 adopt，只拷节点不执行脚本。 */
export function setHtml(node: Element, html: string): void {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const host = doc.body.firstElementChild;
  const nodes = Array.from(host?.childNodes ?? []);
  node.replaceChildren(...nodes.map((n) => document.adoptNode(n)));
}

export function svg(name: IconName, size = 16): string {
  return `<span class="ssh-ico" data-ico="${name}" data-ico-size="${size}"></span>`;
}

export function hydrateIcons(root: ParentNode): void {
  for (const node of root.querySelectorAll<HTMLElement>("[data-ico]")) {
    const name = node.dataset.ico ?? "";
    if (!isIconName(name)) continue;
    node.replaceChildren(icon(name, { size: Number(node.dataset.icoSize) || 16 }));
  }
}

/** 密码框旁边的眼睛：切换 password / text（title / aria 跟着变）。 */
export function togglePasswordField(target: Element): boolean {
  const btn = target.closest<HTMLElement>("[data-pwd-toggle]");
  if (!btn) return false;
  const input = btn.parentElement?.querySelector<HTMLInputElement>("input");
  if (!input) return false;
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  btn.classList.toggle("on", show);
  const label = show ? tr("隐藏密码") : tr("显示密码");
  btn.title = label;
  btn.setAttribute("aria-label", label);
  return true;
}

/** epoch 秒 → `HH:MM:SS`（本地时区）。 */
export function hhmmss(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
