/** 记录面板的两颗小零件（D529 拆出来给体积让路）：关闭按钮、把文件读成 data URL。 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";

export function closeButton(text: string, run: () => void): HTMLElement {
  const b = el("button", "btn ghost", text);
  b.onclick = run;
  return b;
}

export function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error(tr("读不出这张图")));
    reader.readAsDataURL(file);
  });
}
