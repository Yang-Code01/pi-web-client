/**
 * 「已存到资料」的阅读面板（#873）：点回答里那一行，就地看看存了什么。
 *
 * 只读、只渲染纯文本：资料是模型写的（不可信），所以不用 markdown 渲染器，`<pre>` 里原样铺开。
 * 路径校验在桥那边（`store.readFile` 只认 `files/` 下的相对路径），这里只把失败翻成一句人话。
 */
import { tr } from "../i18n/index.ts";
import { readFile } from "./api.ts";
import { el } from "./dom.ts";

/** 打开一份资料。`path` 是块里写的那一串（通常是 `files/…`）。 */
export function openSaved(host: { ws(): string; slug: string }, path: string): void {
  const close = (): void => {
    node.remove();
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape") return;
    // 先收面板，而不是把整扇 Learning 关掉（主站那条 Esc 在 `main.ts` 里往下传）。
    ev.preventDefault();
    ev.stopPropagation();
    close();
  };

  const node = el("div", "lp-saved-panel");
  const box = el("section", "lp-saved-box");
  const head = el("header", "lp-saved-head");
  head.append(el("span", "lp-saved-path", path));
  const shut = el("button", "ln-btn lp-saved-close", tr("关闭"));
  shut.type = "button";
  shut.onclick = close;
  head.append(shut);
  const body = el("pre", "lp-saved-body", tr("正在读…"));
  box.append(head, body);
  node.append(box);
  node.onclick = (ev) => {
    if (ev.target === node) close();
  };
  document.body.append(node);
  document.addEventListener("keydown", onKey, true);

  void readFile({ ws: host.ws(), slug: host.slug, path })
    .then((got) => {
      body.textContent = got.text || tr("（这份资料是空的）");
    })
    .catch((err: Error) => {
      body.textContent = tr("读不出来：{why}", { why: err.message });
    });
}
