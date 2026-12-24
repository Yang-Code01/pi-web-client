/**
 * 「截屏自动提问」设置浮层里的「截图后选择提示词」开关与附加提示词列表（#1123）。
 *
 * 独立成模块以免 `scratch-shot.ts` 超 800 行：只画这一块并回调 `sendPatch`，
 * 快照里的 `config.pickPrompt` / `config.prompts` 是唯一真源，列表不做本地乐观残留（桥广播即刷新）。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import {
  DEFAULT_EXTRA_PROMPTS,
  MAX_PROMPT_LENGTH,
  MAX_SHOT_PROMPTS,
  normalizePrompt,
  type ScratchShotConfig,
} from "../../bridge/src/scratch-shot-protocol.ts";

export interface ShotPromptListHost {
  sendPatch(patch: Record<string, unknown>): void;
}

function failureText(code: string): string {
  if (code === "too-long") return tr("提示词太长（最多 {p1} 字）", { p1: MAX_PROMPT_LENGTH });
  if (code === "too-many") return tr("可选提示词最多 {p1} 条", { p1: MAX_SHOT_PROMPTS });
  return tr("提示词不能为空");
}

export class ShotPromptListBlock {
  readonly root: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly subEl: HTMLElement;
  private readonly listBox: HTMLElement;
  private readonly addInput: HTMLInputElement;
  private readonly addBtn: HTMLButtonElement;
  private readonly errEl: HTMLElement;
  private config: ScratchShotConfig | null = null;
  private enabled = false;
  private error: string | null = null;
  private draft = "";
  private readonly host: ShotPromptListHost;

  constructor(host: ShotPromptListHost) {
    this.host = host;
    this.root = el("div", "ss-pick-block");

    const row = el("div", "ss-pick-switch-row");
    const text = el("div", "ss-switch-text");
    this.subEl = el("small", "", tr("截图框选后先弹出提示词选择窗"));
    text.append(el("b", "", tr("截图后选择提示词")), this.subEl);
    this.toggleBtn = el("button", "ss-switch");
    this.toggleBtn.type = "button";
    this.toggleBtn.setAttribute("role", "switch");
    this.toggleBtn.append(el("span", "ss-knob"));
    this.toggleBtn.onclick = () => {
      if (!this.enabled) return;
      this.error = null;
      // 不本地乐观改 pickPrompt，等桥快照回来统一刷新，避免被拒时卡在错误外观。
      this.host.sendPatch({ pickPrompt: !(this.config?.pickPrompt ?? false) });
    };
    row.append(text, this.toggleBtn);

    this.listBox = el("div", "ss-pick-list");
    this.errEl = el("div", "ss-hint danger");
    this.errEl.hidden = true;

    const addRow = el("div", "ss-pick-add");
    this.addInput = el("input", "ss-pick-input");
    this.addInput.type = "text";
    this.addInput.placeholder = tr("新追加一条截图提示词…");
    this.addInput.maxLength = MAX_PROMPT_LENGTH;
    this.addInput.oninput = () => {
      this.draft = this.addInput.value;
    };
    this.addInput.onkeydown = (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        this.submitAdd();
      }
    };
    this.addBtn = el("button", "btn small", tr("添加"));
    this.addBtn.type = "button";
    this.addBtn.onclick = () => this.submitAdd();
    addRow.append(this.addInput, this.addBtn);

    const tools = el("div", "ss-pick-tools");
    const resetBtn = el("button", "btn small ghost", tr("恢复默认可选项"));
    resetBtn.type = "button";
    resetBtn.onclick = () => {
      this.error = null;
      this.host.sendPatch({ prompts: [...DEFAULT_EXTRA_PROMPTS] });
    };
    tools.append(resetBtn, el("span", "ss-hint", tr("默认提示词排在选词列表第 1 位")));

    this.root.append(row, this.listBox, addRow, tools, this.errEl);
  }

  setError(code: string | null): void {
    this.error = code;
  }

  private submitAdd(): void {
    const checked = normalizePrompt(this.draft);
    if (!checked.ok) {
      this.error = checked.code;
      this.paint();
      return;
    }
    const cur = this.config?.prompts ?? [];
    const dup = cur.some((p) => p.toLowerCase() === checked.prompt.toLowerCase());
    const next = dup ? cur : [...cur, checked.prompt];
    if (next.length > MAX_SHOT_PROMPTS) {
      this.error = "too-many";
      this.paint();
      return;
    }
    this.draft = "";
    this.addInput.value = "";
    this.error = null;
    this.host.sendPatch({ prompts: next });
    this.paint();
  }

  paint(config?: ScratchShotConfig, enabled?: boolean): void {
    if (config !== undefined) this.config = { ...config, prompts: [...config.prompts] };
    if (enabled !== undefined) this.enabled = enabled;
    const isEnabled = this.enabled;
    const on = isEnabled && Boolean(this.config?.pickPrompt);
    this.toggleBtn.classList.toggle("on", on);
    this.toggleBtn.disabled = !isEnabled;
    this.toggleBtn.setAttribute("aria-checked", String(on));
    this.subEl.textContent = on ? tr("已开启：框选后先选提示词再发") : tr("已关闭：截图直接用默认提示词发送");
    this.subEl.style.color = "";

    const items = this.config?.prompts ?? [];
    this.listBox.hidden = !on;
    this.listBox.replaceChildren();
    for (let i = 0; i < items.length; i += 1) {
      const text = items[i];
      const item = el("div", "ss-pick-item");
      item.title = text;
      item.append(el("span", "ss-pick-text", text));
      const del = el("button", "ss-pick-del", "×");
      del.type = "button";
      del.title = tr("删除这条提示词");
      del.setAttribute("aria-label", tr("删除这条提示词"));
      del.onclick = () => {
        const next = items.filter((_, idx) => idx !== i);
        this.error = null;
        this.host.sendPatch({ prompts: next });
      };
      item.append(del);
      this.listBox.append(item);
    }

    for (const node of this.root.querySelectorAll<HTMLElement>(".ss-pick-add, .ss-pick-tools")) {
      node.hidden = !on;
    }
    this.errEl.hidden = !this.error;
    this.errEl.textContent = this.error ? failureText(this.error) : "";
  }
}
