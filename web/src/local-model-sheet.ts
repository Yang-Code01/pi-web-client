/**
 * 「添加 / 编辑本地模型」居中 3 步向导弹窗（从设置 → 登录·凭据打开，A 方案）。
 *
 * - 预设覆盖 Ollama / LM Studio / vLLM / SGLang / 硅基流动 / llama.cpp 路由 / 自定义兼容。
 * - `llama.cpp 路由` 选中下一步后转调既有 `auth.login`（写 `~/.pi/agent/auth.json`）。
 * - 其余预设走 `customProvider.*` WS 帧（合并写入 `~/.pi/agent/models.json`，明文 `apiKey` 不回显、留空保留原值）。
 */
import { createEl as el } from "./chat.ts";
import { type ServerFrameType } from "./frames.ts";
import { tr } from "./i18n/index.ts";
import {
  API_TYPES,
  buildApiKeyField,
  buildModelAdv,
  buildPreviewPayload,
  makeBtn,
  makeDraftFromPreset,
  PRESETS,
  strOf,
  validateStep2,
  type ApiKeyMeta,
  type DraftModelRow,
  type DraftState,
} from "./local-model-parts.ts";

export interface LocalModelHost {
  send(msg: unknown): void;
  act(run: () => void): void;
  flashSettings(text: string, bad?: boolean): void;
  startLlamaLogin(): void;
  mountTarget(): HTMLElement | null;
}

export interface DeleteTargetInfo {
  id: string;
  isDefault?: boolean;
  hasAuth?: boolean;
  isCopilotProxy?: boolean;
}

function modelNumStr(v: unknown): string {
  return typeof v === "number" ? String(v) : "";
}

export class LocalModelSheet {
  private readonly host: LocalModelHost;
  private open = false;
  private step: 1 | 2 | 3 = 1;
  private editingId: string | null = null;
  private loadingEdit = false;
  private draft: DraftState = makeDraftFromPreset("ollama");
  private deleteTarget: DeleteTargetInfo | null = null;
  private fetchSeq = 0;
  private pendingFetchReq = "";
  private root: HTMLElement | null = null;

  constructor(host: LocalModelHost) {
    this.host = host;
  }

  openCreate(presetKey = "ollama"): void {
    this.editingId = null;
    this.loadingEdit = false;
    this.step = 1;
    this.draft = makeDraftFromPreset(presetKey);
    this.open = true;
    this.render();
  }

  openEdit(id: string): void {
    this.editingId = id;
    this.loadingEdit = true;
    this.step = 2;
    this.draft = makeDraftFromPreset("custom");
    this.draft.id = id;
    this.open = true;
    this.render();
    this.host.send({ type: "customProvider.get", id });
  }

  requestDelete(info: DeleteTargetInfo): void {
    this.deleteTarget = info;
    this.render();
  }

  /** 将弹窗与确认框挂在设置控制台内部（随 `--st-zoom` 缩放，无需裸 `vh`/`vw`）。 */
  render(): void {
    const target = this.host.mountTarget();
    if (!target || (!this.open && !this.deleteTarget)) {
      this.unmount();
      return;
    }
    if (this.root?.parentElement !== target) {
      this.unmount();
      this.root = el("div", "lm-overlay-host");
      target.append(this.root);
    }
    this.root.replaceChildren();
    if (this.open) this.root.append(this.buildWizardBackdrop());
    if (this.deleteTarget) this.root.append(this.buildDeleteConfirm(this.deleteTarget));
  }

  private unmount(): void {
    this.root?.remove();
    this.root = null;
  }

  private buildWizardBackdrop(): HTMLElement {
    const back = el("div", "lm-backdrop");
    const modal = el("div", "lm-modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", this.editingId ? tr("编辑本地模型") : tr("添加本地模型"));

    const head = el("div", "lm-modal__head");
    head.append(
      el("span", "lm-modal__title", this.editingId ? tr("编辑 {p1}", { p1: this.editingId }) : tr("添加本地模型")),
    );
    const closeBtn = makeBtn("btn ghost lm-icon-btn", "", "M18 6L6 18M6 6l12 12");
    closeBtn.title = tr("关闭");
    closeBtn.onclick = () => {
      this.open = false;
      this.render();
    };
    head.append(closeBtn);

    modal.append(head, this.buildStepper(), this.buildBody(), this.buildFoot());
    back.append(modal);
    return back;
  }

  private buildStepper(): HTMLElement {
    const bar = el("div", "lm-stepper");
    const items: [1 | 2 | 3, string][] = [
      [1, tr("选预设")],
      [2, tr("连接与模型")],
      [3, tr("核对并保存")],
    ];
    items.forEach(([num, label], idx) => {
      const cls = `lm-step${this.step === num ? " on" : this.step > num ? " done" : ""}`;
      const btn = el("button", cls);
      btn.type = "button";
      btn.disabled = Boolean(this.editingId && num === 1) || this.loadingEdit;
      btn.append(el("span", "lm-step__num", String(num)), el("span", "", label));
      btn.onclick = () => {
        if (num === 3 && !validateStep2(this.draft, this.editingId)) {
          this.step = 2;
          this.render();
          return;
        }
        this.step = num;
        this.render();
      };
      bar.append(btn);
      if (idx < items.length - 1) bar.append(el("span", "lm-step__line"));
    });
    return bar;
  }

  private buildBody(): HTMLElement {
    const body = el("div", "lm-modal__body");
    if (this.loadingEdit) {
      body.append(el("div", "empty", tr("读取中…")));
      return body;
    }
    if (this.step === 1) body.append(this.buildPresetStep());
    else if (this.step === 2) body.append(this.buildConnectionStep(), this.buildModelsSection());
    else body.append(this.buildReviewStep());
    return body;
  }

  private buildPresetStep(): HTMLElement {
    const wrap = el("div", "lm-stack");
    wrap.append(
      el(
        "div",
        "settings-hint",
        tr("选择本地或云端兼容服务类型，会自动填入默认地址与协议；本地服务预填占位密钥，云端需填写真实 API Key。"),
      ),
    );
    const grid = el("div", "lm-presets");
    for (const p of PRESETS) {
      const card = el("button", `lm-preset${this.draft.presetKey === p.key ? " on" : ""}`);
      card.type = "button";
      card.append(
        el("span", "lm-preset__name", tr(p.label)),
        el("span", "lm-preset__sub mono", p.baseUrl || tr("自定义 baseUrl")),
        el("span", "lm-preset__tag", tr(p.desc)),
      );
      card.onclick = () => {
        this.draft = makeDraftFromPreset(p.key);
        this.render();
      };
      grid.append(card);
    }
    wrap.append(grid);
    return wrap;
  }

  private buildConnectionStep(): HTMLElement {
    const wrap = el("div", "lm-form");
    wrap.append(
      this.buildIdField(),
      this.buildNameField(),
      this.buildBaseUrlField(),
      this.buildApiField(),
      buildApiKeyField(this.draft, this.editingId),
    );
    if (this.draft.preservedKeys.length) {
      wrap.append(
        el("div", "lm-alert info", tr("保存时会无损保留高级字段：{p1}", { p1: this.draft.preservedKeys.join(", ") })),
      );
    }
    if (this.draft.conflict?.type === "custom") {
      const conflictId = this.draft.conflict.id;
      const box = el("div", "lm-alert warn");
      box.append(el("span", "", tr("「{p1}」已存在于 models.json 中，不能重复新建。", { p1: conflictId })));
      const sw = makeBtn("btn", tr("改为编辑它"));
      sw.onclick = () => this.openEdit(conflictId);
      box.append(sw);
      wrap.append(box);
    }
    if (this.draft.conflict?.type === "builtin") {
      wrap.append(
        el(
          "div",
          "lm-alert danger",
          tr("「{p1}」属于内置云端 provider，新建时禁止覆盖，请换一个自定义 ID。", { p1: this.draft.conflict.id }),
        ),
      );
    }
    return wrap;
  }

  private buildIdField(): HTMLElement {
    const field = el("div", "lm-field");
    const label = el("div", "lm-field__label");
    label.append(el("span", "", "Provider ID *"));
    if (this.editingId) label.append(el("span", "lm-pill", tr("编辑锁定")));
    const input = el("input", "ns-input mono");
    input.value = this.draft.id;
    input.disabled = Boolean(this.editingId);
    input.placeholder = tr("例如 ollama / vllm-local");
    input.oninput = () => {
      this.draft.id = input.value;
      delete this.draft.errors.id;
      this.draft.conflict = null;
    };
    field.append(label, input);
    if (this.draft.errors.id) field.append(el("div", "lm-err", this.draft.errors.id));
    return field;
  }

  private buildNameField(): HTMLElement {
    const field = el("div", "lm-field");
    field.append(el("div", "lm-field__label", tr("显示名称（可选）")));
    const input = el("input", "ns-input");
    input.value = this.draft.name;
    input.placeholder = tr("例如 Ollama (本机)");
    input.oninput = () => {
      this.draft.name = input.value;
    };
    field.append(input);
    return field;
  }

  private buildBaseUrlField(): HTMLElement {
    const field = el("div", "lm-field full");
    field.append(el("div", "lm-field__label", "Base URL *"));
    const row = el("div", "lm-inline-row");
    const input = el("input", "ns-input mono");
    input.value = this.draft.baseUrl;
    input.placeholder = "http://localhost:11434/v1";
    input.oninput = () => {
      this.draft.baseUrl = input.value;
      delete this.draft.errors.baseUrl;
    };
    const fetchBtn = makeBtn(
      "btn",
      this.draft.fetchBusy ? tr("拉取中…") : tr("拉取模型"),
      "M20 11a8 8 0 1 0 2.3 5.7M20 5v6h-6",
    );
    fetchBtn.disabled = this.draft.fetchBusy;
    fetchBtn.onclick = () => this.doFetch();
    row.append(input, fetchBtn);
    field.append(row);
    if (this.draft.errors.baseUrl) field.append(el("div", "lm-err", this.draft.errors.baseUrl));
    return field;
  }

  private buildApiField(): HTMLElement {
    const field = el("div", "lm-field full");
    field.append(el("div", "lm-field__label", tr("API 协议")));
    const sel = el("select", "ns-input mono");
    for (const api of API_TYPES) {
      const opt = el("option", "", api);
      opt.value = api;
      opt.selected = this.draft.api === api;
      sel.append(opt);
    }
    sel.onchange = () => {
      this.draft.api = sel.value;
    };
    field.append(sel);
    return field;
  }

  private buildModelsSection(): HTMLElement {
    const wrap = el("div", "lm-stack");
    if (this.draft.fetchError) wrap.append(el("div", "lm-alert danger", this.draft.fetchError));
    if (this.draft.fetched.length) wrap.append(this.buildFetchedBox());

    const box = el("div", "lm-model-box");
    const head = el("div", "lm-model-box__head");
    head.append(el("span", "", tr("模型列表（{p1}）", { p1: this.draft.models.length })));
    const addBtn = makeBtn("btn", tr("手动添加一行"), "M12 5v14M5 12h14");
    addBtn.onclick = () => {
      this.draft.models.push({
        id: "",
        name: "",
        contextWindow: "",
        maxTokens: "",
        reasoning: false,
        image: false,
        expanded: false,
      });
      this.render();
    };
    head.append(addBtn);
    box.append(head);

    const list = el("div", "lm-model-list");
    if (!this.draft.models.length) list.append(el("div", "empty", tr("还没有模型，点「拉取模型」或「手动添加一行」")));
    else this.draft.models.forEach((m, i) => list.append(this.buildModelRow(m, i)));
    box.append(list);
    wrap.append(box);
    if (this.draft.errors.models) wrap.append(el("div", "lm-err", this.draft.errors.models));
    wrap.append(el("div", "settings-hint", tr("高级项留空时不写入字段，沿用 pi 默认值（128k / 16k）。")));
    return wrap;
  }

  private buildFetchedBox(): HTMLElement {
    const box = el("div", "lm-fetched");
    const head = el("div", "lm-fetched__head");
    head.append(el("span", "", tr("/v1/models 候选（点击勾选加入或移除）")));
    const hide = makeBtn("btn ghost", tr("收起候选"));
    hide.onclick = () => {
      this.draft.fetched = [];
      this.render();
    };
    head.append(hide);
    const chips = el("div", "lm-fetched__chips");
    const selected = new Set(this.draft.models.map((m) => m.id.trim()));
    for (const item of this.draft.fetched) {
      const on = selected.has(item.id);
      const chip = makeBtn(`lm-chip${on ? " on" : ""}`, item.id, on ? "M20 6L9 17l-5-5" : "M12 5v14M5 12h14");
      chip.onclick = () => {
        const idx = this.draft.models.findIndex((m) => m.id.trim() === item.id);
        if (idx >= 0) this.draft.models.splice(idx, 1);
        else {
          this.draft.models.push({
            id: item.id,
            name: item.name ?? "",
            contextWindow: "",
            maxTokens: "",
            reasoning: false,
            image: false,
            expanded: false,
          });
          delete this.draft.errors.models;
        }
        this.render();
      };
      chips.append(chip);
    }
    box.append(head, chips);
    return box;
  }

  private buildModelRow(m: DraftModelRow, idx: number): HTMLElement {
    const row = el("div", "lm-model-row");
    const main = el("div", "lm-model-row__main");
    const idIn = el("input", "ns-input mono");
    idIn.value = m.id;
    idIn.placeholder = tr("模型 ID（必填）");
    idIn.oninput = () => {
      m.id = idIn.value;
      delete this.draft.errors.models;
    };
    const nameIn = el("input", "ns-input");
    nameIn.value = m.name;
    nameIn.placeholder = tr("显示名（可选）");
    nameIn.oninput = () => {
      m.name = nameIn.value;
    };
    const advBtn = makeBtn(
      "btn ghost",
      m.expanded ? tr("收起") : tr("高级"),
      "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
    );
    advBtn.onclick = () => {
      m.expanded = !m.expanded;
      this.render();
    };
    const delBtn = makeBtn("btn ghost lm-icon-btn", "", "M18 6L6 18M6 6l12 12");
    delBtn.title = tr("移除该模型");
    delBtn.onclick = () => {
      this.draft.models.splice(idx, 1);
      this.render();
    };
    main.append(idIn, nameIn, advBtn, delBtn);
    row.append(main);
    if (m.expanded) row.append(buildModelAdv(m));
    return row;
  }

  private buildReviewStep(): HTMLElement {
    const wrap = el("div", "lm-stack");
    wrap.append(el("div", "lm-alert ok", tr("确认后将合并写入 models.json、生成 .bak 备份，并自动刷新模型目录。")));
    if (this.draft.saveError) wrap.append(el("div", "lm-alert danger", this.draft.saveError));
    if (!this.editingId && this.draft.kind === "models_json" && !this.draft.apiKeyInput.trim()) {
      wrap.append(
        el(
          "div",
          "lm-alert warn",
          tr("尚未填写 API Key：云端服务保存后调用会失败（No API key），可稍后在「编辑」里补填。"),
        ),
      );
    }
    wrap.append(el("pre", "lm-preview mono", buildPreviewPayload(this.draft, this.editingId)));
    return wrap;
  }

  private buildFoot(): HTMLElement {
    const foot = el("div", "lm-modal__foot");
    const left = el("div", "lm-foot-group");
    const right = el("div", "lm-foot-group");
    if (this.step === 1) this.fillStep1Foot(left, right);
    else if (this.step === 2) this.fillStep2Foot(left, right);
    else this.fillStep3Foot(left, right);
    foot.append(left, right);
    return foot;
  }

  private cancelBtn(): HTMLButtonElement {
    const b = makeBtn("btn ghost", tr("取消"));
    b.onclick = () => {
      this.open = false;
      this.render();
    };
    return b;
  }

  private fillStep1Foot(left: HTMLElement, right: HTMLElement): void {
    left.append(this.cancelBtn());
    const next = makeBtn(
      "btn primary",
      this.draft.kind === "llama_auth" ? tr("进入 llama.cpp 连接配置") : tr("下一步：连接与模型"),
    );
    next.onclick = () => {
      if (this.draft.kind === "llama_auth") {
        this.open = false;
        this.render();
        this.host.startLlamaLogin();
        return;
      }
      this.step = 2;
      this.render();
    };
    right.append(next);
  }

  private fillStep2Foot(left: HTMLElement, right: HTMLElement): void {
    if (this.editingId) {
      const targetId = this.editingId;
      const del = makeBtn("btn lm-danger-btn", tr("删除"), "M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6");
      del.onclick = () =>
        this.requestDelete({
          id: targetId,
          isDefault: this.draft.isDefault,
          hasAuth: this.draft.hasAuth,
          isCopilotProxy: this.draft.isCopilotProxy,
        });
      left.append(del);
    } else {
      const prev = makeBtn("btn ghost", tr("上一步"));
      prev.onclick = () => {
        this.step = 1;
        this.render();
      };
      left.append(prev);
    }
    const next = makeBtn("btn primary", tr("下一步：核对并保存"));
    next.disabled = this.loadingEdit;
    next.onclick = () => {
      if (validateStep2(this.draft, this.editingId)) this.step = 3;
      this.render();
    };
    right.append(this.cancelBtn(), next);
  }

  private fillStep3Foot(left: HTMLElement, right: HTMLElement): void {
    const prev = makeBtn("btn ghost", tr("上一步"));
    prev.onclick = () => {
      this.step = 2;
      this.render();
    };
    left.append(prev);
    const save = makeBtn(
      "btn primary",
      this.draft.saving ? tr("保存中…") : this.editingId ? tr("保存修改") : tr("确认添加"),
      "M20 6L9 17l-5-5",
    );
    save.disabled = this.draft.saving;
    save.onclick = () => this.doSave();
    right.append(this.cancelBtn(), save);
  }

  private buildDeleteConfirm(info: DeleteTargetInfo): HTMLElement {
    const back = el("div", "lm-backdrop lm-backdrop--top");
    const box = el("div", "lm-confirm");
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-modal", "true");
    box.append(
      el("div", "lm-modal__title", tr("删除自定义 provider「{p1}」？", { p1: info.id })),
      el(
        "div",
        "settings-hint",
        tr("只从 ~/.pi/agent/models.json 删除该条目并生成 .bak 备份，不自动修改 settings.json 或 auth.json。"),
      ),
    );
    if (info.isDefault) {
      box.append(
        el(
          "div",
          "lm-alert warn",
          tr("全局 defaultProvider 当前正指向 {p1}，删除后请手动切换默认模型。", { p1: info.id }),
        ),
      );
    }
    if (info.hasAuth) {
      box.append(el("div", "lm-alert warn", tr("auth.json 中存有同名凭据，删除后仍会保留，如需清理请手动登出。")));
    }
    if (info.isCopilotProxy) {
      box.append(el("div", "lm-alert info", tr("该项是 copilot 代理同步条目，删除后模型面板的本地代理刷新会失效。")));
    }
    const foot = el("div", "lm-foot-group lm-confirm__foot");
    const cancel = makeBtn("btn ghost", tr("取消"));
    cancel.onclick = () => {
      this.deleteTarget = null;
      this.render();
    };
    const ok = makeBtn("btn lm-danger-btn", tr("确认删除"), "M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6");
    ok.onclick = () => {
      const targetId = info.id;
      this.deleteTarget = null;
      this.render();
      this.host.act(() => this.host.send({ type: "customProvider.delete", id: targetId }));
    };
    foot.append(cancel, ok);
    box.append(foot);
    back.append(box);
    return back;
  }

  private doFetch(): void {
    this.host.act(() => {
      const reqId = `cp-fetch-${++this.fetchSeq}`;
      this.pendingFetchReq = reqId;
      this.draft.fetchBusy = true;
      this.draft.fetchError = "";
      this.render();
      this.host.send({
        type: "customProvider.fetchModels",
        reqId,
        baseUrl: this.draft.baseUrl,
        apiKeyInput: this.draft.apiKeyInput,
        editingId: this.editingId,
      });
    });
  }

  private doSave(): void {
    this.host.act(() => {
      this.draft.saving = true;
      this.draft.saveError = "";
      this.render();
      this.host.send({
        type: "customProvider.save",
        editingId: this.editingId,
        input: {
          id: this.draft.id,
          name: this.draft.name,
          baseUrl: this.draft.baseUrl,
          api: this.draft.api,
          apiKeyInput: this.draft.clearApiKey ? "" : this.draft.apiKeyInput,
          clearApiKey: this.draft.clearApiKey,
          models: this.draft.models.map((m) => ({
            id: m.id,
            ...(m.origId ? { origId: m.origId } : {}),
            name: m.name,
            contextWindow: m.contextWindow,
            maxTokens: m.maxTokens,
            reasoning: m.reasoning,
            image: m.image,
          })),
        },
      });
    });
  }

  handleMsg(msg: Record<string, unknown>): boolean {
    if (msg.type === "need-stepup") {
      if (this.draft.fetchBusy || this.draft.saving) {
        this.draft.fetchBusy = false;
        this.draft.saving = false;
        this.render();
      }
      return false;
    }
    switch (msg.type as ServerFrameType) {
      case "customProvider.get.result":
        this.onGetResult(msg);
        return true;
      case "customProvider.fetchModels.result":
        this.onFetchResult(msg);
        return true;
      case "customProvider.save.result":
        this.onSaveResult(msg);
        return true;
      case "customProvider.delete.result":
        this.onDeleteResult(msg);
        return true;
      default:
        return false;
    }
  }

  private onGetResult(msg: Record<string, unknown>): void {
    this.loadingEdit = false;
    if (!msg.ok || !msg.provider || typeof msg.provider !== "object") {
      this.open = false;
      this.host.flashSettings(strOf(msg.error, tr("读取自定义 provider 失败")), true);
      this.render();
      return;
    }
    const p = msg.provider as Record<string, unknown>;
    const keyMeta = (p.keyMeta as ApiKeyMeta | undefined) ?? { mode: "none", display: "" };
    const models = Array.isArray(p.models) ? p.models : [];
    this.draft = {
      ...makeDraftFromPreset("custom"),
      id: strOf(p.id, this.editingId ?? ""),
      name: strOf(p.name),
      baseUrl: strOf(p.baseUrl),
      api: strOf(p.api, "openai-completions"),
      apiKeyInput: keyMeta.mode === "env" || keyMeta.mode === "command" ? keyMeta.display : "",
      keyMeta,
      preservedKeys: Array.isArray(p.preservedKeys) ? (p.preservedKeys as string[]) : [],
      isDefault: Boolean(p.isDefault),
      hasAuth: Boolean(p.hasAuth),
      isCopilotProxy: Boolean(p.isCopilotProxy),
      models: models.map((row) => {
        const m = row as Record<string, unknown>;
        const id = strOf(m.id);
        return {
          id,
          origId: id,
          name: strOf(m.name),
          contextWindow: modelNumStr(m.contextWindow),
          maxTokens: modelNumStr(m.maxTokens),
          reasoning: Boolean(m.reasoning),
          image: Boolean(m.image),
          expanded: false,
        };
      }),
    };
    this.render();
  }

  private onFetchResult(msg: Record<string, unknown>): void {
    if (msg.reqId && msg.reqId !== this.pendingFetchReq) return;
    this.draft.fetchBusy = false;
    if (!msg.ok) {
      this.draft.fetched = [];
      this.draft.fetchError = strOf(msg.error, tr("拉取模型失败"));
      this.render();
      return;
    }
    this.draft.fetched = Array.isArray(msg.models) ? (msg.models as { id: string; name?: string }[]) : [];
    this.draft.fetchError = "";
    this.render();
  }

  private onSaveResult(msg: Record<string, unknown>): void {
    this.draft.saving = false;
    if (msg.ok) {
      const preserved = Array.isArray(msg.preservedKeys) ? (msg.preservedKeys as string[]) : [];
      const extra = preserved.length ? tr("（已保留 {p1}）", { p1: preserved.join(", ") }) : "";
      this.open = false;
      this.host.flashSettings(tr("已保存 {p1}{p2}", { p1: strOf(msg.id), p2: extra }));
      this.render();
      return;
    }
    if (msg.validation && typeof msg.validation === "object") {
      const v = msg.validation as {
        errors?: Record<string, string>;
        conflict?: { type: "builtin" | "custom"; id: string } | null;
      };
      this.draft.errors = v.errors ?? {};
      this.draft.conflict = v.conflict ?? null;
      this.step = 2;
    } else {
      this.draft.saveError = strOf(msg.error, tr("保存失败"));
    }
    this.render();
  }

  private onDeleteResult(msg: Record<string, unknown>): void {
    if (msg.ok) {
      const id = strOf(msg.id);
      if (this.editingId === id) this.open = false;
      this.host.flashSettings(tr("已从 models.json 删除 {p1}", { p1: id }));
    } else {
      this.host.flashSettings(strOf(msg.error, tr("删除失败")), true);
    }
    this.render();
  }
}
