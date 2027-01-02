/**
 * 提示词模板的「编辑 / 追加」居中弹层（issue #1209，版面定自样张 A）。
 *
 * 遮罩 + 实心 `--panel` + 12px 圆角 + `--mac-shadow-window`，沿用 `.choose` 那套 alert 形；
 * 挂在 `#app` 里跟着外观「字号」缩放。Esc / 取消返回 null，保存（按钮或 Ctrl/Cmd+Enter）
 * 返回 { title, text }；点遮罩不关（表单，误触不丢内容 —— 遮罩轻弹由 modal.ts 全局兜底）。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "./modal.ts";
import { MAX_TEMPLATE_TEXT, MAX_TEMPLATE_TITLE } from "../../bridge/src/scratch-prompts-protocol.ts";

export interface TemplateSheetInput {
  mode: "edit" | "create";
  title: string;
  text: string;
}

export interface TemplateSheetResult {
  title: string;
  text: string;
}

function buildField(label: string, control: HTMLElement): HTMLElement {
  const wrap = el("div", "tpl-sheet-field");
  wrap.append(el("div", "tpl-sheet-label", label), control);
  return wrap;
}

/** 打开弹层；保存 resolve 结果，取消 / Esc resolve null。 */
export function openTemplateSheet(input: TemplateSheetInput): Promise<TemplateSheetResult | null> {
  return new Promise((resolve) => {
    const heading = input.mode === "edit" ? tr("编辑模板") : tr("追加模板");
    // dialog-geom: 不装抓手 —— 居中表单弹层，几行字段
    const back = markSurface(el("div", "tpl-sheet-back"), "window", { enter: "alert" });
    const box = el("div", "tpl-sheet");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", heading);
    box.append(el("div", "tpl-sheet-head", heading));

    const titleInput = el("input", "tpl-sheet-input");
    titleInput.value = input.title;
    titleInput.maxLength = MAX_TEMPLATE_TITLE;
    titleInput.spellcheck = false;
    const textInput = el("textarea", "tpl-sheet-text");
    textInput.value = input.text;
    textInput.rows = 8;
    textInput.maxLength = MAX_TEMPLATE_TEXT;
    textInput.spellcheck = false;
    const counter = el("span", "tpl-sheet-count");
    const syncCount = (): void => {
      counter.textContent = tr("正文 {p1} / {p2} 字", {
        p1: String(textInput.value.length),
        p2: String(MAX_TEMPLATE_TEXT),
      });
    };
    textInput.oninput = syncCount;
    syncCount();

    const body = el("div", "tpl-sheet-body");
    body.append(buildField(tr("名称"), titleInput), buildField(tr("正文"), textInput));
    box.append(body);

    const foot = el("div", "tpl-sheet-foot");
    const cancel = el("button", "btn ghost", tr("取消"));
    const save = el("button", "btn primary", tr("保存"));
    cancel.type = "button";
    save.type = "button";
    foot.append(counter, cancel, save);
    box.append(foot);
    back.append(box);

    let settled = false;
    let popEsc: (() => void) | null = null;
    const done = (result: TemplateSheetResult | null): void => {
      if (settled) return;
      settled = true;
      window.removeEventListener("keydown", onWinKey, true);
      popEsc?.();
      retireOverlay(back);
      resolve(result);
    };
    const submit = (): void => {
      const text = textInput.value.trim();
      if (!text) {
        textInput.focus();
        return;
      }
      done({ title: titleInput.value.trim(), text });
    };
    cancel.onclick = () => done(null);
    save.onclick = submit;

    // Esc / Ctrl(Cmd)+Enter 在 window 捕获阶段截住（同 confirm.ts 的 D531 处理）。
    const onWinKey = (ev: KeyboardEvent): void => {
      if (ev.isComposing || settled) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        done(null);
        return;
      }
      if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        ev.stopPropagation();
        submit();
      }
    };

    mountOverlay(back);
    popEsc = pushEscLayer({ el: back, onEsc: () => done(null) });
    window.addEventListener("keydown", onWinKey, true);
    // 先落焦点：新建时正文是主字段；编辑时若已有名称则从名称开始。
    (input.title ? titleInput : textInput).focus();
  });
}
