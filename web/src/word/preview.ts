/**
 * WPS 文字预览 · web 入口：取字节（.docx 直读 /raw；老格式桥端 WPS COM 转 docx）
 * → parseWordDoc → layoutWord → 每页 DOM。app.ts 只留一行转调（体积棘轮顶格），
 * loading/兑底/竞态护全在这。host 是 app.ts 的结构性子集（reveal / openInApp）。
 */
import { createEl as el } from "../chat.ts";
import { errText, tr } from "../i18n/index.ts";
import { rawUrl } from "../preview-paths.ts";
import { layoutWord } from "./layout.ts";
import { parseWordDoc } from "./parse.ts";
import { buildWordView, makeMeasurer } from "./render.ts";
import type { PreviewInfo } from "../types.ts";

/** app.ts 传 this：只要这两颗兑底钮要的能力（结构兼容，不反向 import app）。 */
export interface WordPreviewHost {
  reveal(abs: string): void;
  openInApp(token: string): void;
}

/** 同屏多份预览的竞态护：后开的接管，旧异步落地时丢弃。 */
let gen = 0;

function bytesUrl(info: PreviewInfo): string {
  // .docx 是 zip+OOXML，web 端直解（零桥延迟）；其余老格式走桥端 COM 转换端点
  return /\.docx$/i.test(info.name) ? rawUrl(info) : `/api/word/docx?token=${encodeURIComponent(info.token)}`;
}

function failCard(body: HTMLElement, err: unknown, host: WordPreviewHost, info: PreviewInfo): void {
  const box = el("div", "word-fail");
  box.style.cssText =
    "position:absolute;inset:0;display:flex;flex-direction:column;gap:10px;align-items:center;justify-content:center;padding:20px;text-align:center;";
  const msg = el("span");
  msg.textContent = tr("站内预览打不开：{p1}", { p1: errText(err) });
  msg.style.cssText = "max-width:420px;line-height:1.6;";
  box.append(msg);
  const row = el("div");
  row.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;justify-content:center;";
  const rev = el("button", "btn");
  rev.textContent = tr("在文件管理器中显示");
  rev.addEventListener("click", () => host.reveal(info.abs));
  const sys = el("button", "btn");
  sys.textContent = tr("使用默认程序打开");
  sys.addEventListener("click", () => host.openInApp(info.token));
  row.append(rev, sys);
  box.append(row);
  body.replaceChildren(box);
}

/** 挂进 viewer body：loading → 分页视图；失败兑底卡（默认程序 / 文件管理器）。
 *  body 先挂 `.word` 类（见 styles.css `.viewer-body.word`）：三个态的容器都是
 *  absolute:inset:0，body 不定位就会锚到 .viewer（fixed）上、把顶栏一起盖住。 */
export function mountWordPreview(body: HTMLElement, info: PreviewInfo, host: WordPreviewHost): void {
  body.classList.add("word");
  const my = ++gen;
  const loading = el("div", "word-loading");
  loading.textContent = tr("正在准备预览…");
  loading.style.cssText =
    "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--faint, #9a9a9a);";
  body.replaceChildren(loading);
  void (async () => {
    try {
      const res = await fetch(bytesUrl(info));
      if (!res.ok) throw new Error(tr("取文档字节失败：{p1}", { p1: res.status }));
      const buf = await res.arrayBuffer();
      const doc = await parseWordDoc(buf);
      const pages = layoutWord(doc, makeMeasurer());
      if (my !== gen || !body.isConnected) return;
      const scroll = el("div", "word-scroll");
      scroll.style.cssText =
        "position:absolute;inset:0;overflow:auto;display:flex;flex-direction:column;align-items:center;padding:18px;background:var(--sunken, #17181c);";
      scroll.append(buildWordView(doc, pages));
      // 「使用默认程序打开」常驻钮：顶栏那颗面板窄时会折进溢出菜单，这里补一颗悬浮在预览右上角的，
      // 锚在 body（.word 已 position:relative）上不随滚动走。复用 failCard 的 i18n 键与 host.openInApp。
      const openBtn = el("button", "btn word-open-in-app");
      openBtn.textContent = tr("使用默认程序打开");
      openBtn.style.cssText = "position:absolute;top:10px;right:12px;z-index:2;";
      openBtn.addEventListener("click", () => host.openInApp(info.token));
      body.replaceChildren(scroll, openBtn);
    } catch (err) {
      if (my !== gen || !body.isConnected) return;
      failCard(body, err, host, info);
    }
  })();
}
