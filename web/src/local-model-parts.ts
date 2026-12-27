/**
 * 本地模型向导（`web/src/local-model-sheet.ts`）的预设定义、校验、脱敏预览与纯表单构件。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";

export interface PresetDef {
  key: string;
  label: string;
  kind: "models_json" | "llama_auth";
  defaultId: string;
  name: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  desc: string;
}

export interface DraftModelRow {
  id: string;
  /** 编辑前原有的模型 ID，供后端在改名时无损继承高级字段。 */
  origId?: string;
  name: string;
  contextWindow: string;
  maxTokens: string;
  reasoning: boolean;
  image: boolean;
  expanded: boolean;
}

export interface ApiKeyMeta {
  mode: "none" | "env" | "command" | "literal";
  display: string;
}

export interface DraftState {
  presetKey: string;
  kind: "models_json" | "llama_auth";
  id: string;
  name: string;
  baseUrl: string;
  api: string;
  apiKeyInput: string;
  clearApiKey: boolean;
  keyMeta: ApiKeyMeta;
  preservedKeys: string[];
  isDefault: boolean;
  hasAuth: boolean;
  isCopilotProxy: boolean;
  models: DraftModelRow[];
  fetched: { id: string; name?: string }[];
  fetchError: string;
  fetchBusy: boolean;
  errors: Record<string, string>;
  conflict: { type: "builtin" | "custom"; id: string } | null;
  saveError: string;
  saving: boolean;
}

export const PRESETS: readonly PresetDef[] = [
  {
    key: "ollama",
    label: "Ollama",
    kind: "models_json",
    defaultId: "ollama",
    name: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    api: "openai-completions",
    apiKey: "ollama",
    desc: "本机 GGUF 与常用模型服务",
  },
  {
    key: "lmstudio",
    label: "LM Studio",
    kind: "models_json",
    defaultId: "lm-studio",
    name: "LM Studio",
    baseUrl: "http://localhost:1234/v1",
    api: "openai-completions",
    apiKey: "lm-studio",
    desc: "桌面 GUI 本地 OpenAI 兼容服务",
  },
  {
    key: "vllm",
    label: "vLLM",
    kind: "models_json",
    defaultId: "vllm",
    name: "vLLM",
    baseUrl: "http://localhost:8000/v1",
    api: "openai-completions",
    apiKey: "vllm",
    desc: "GPU 高吞吐 OpenAI 兼容服务",
  },
  {
    key: "sglang",
    label: "SGLang",
    kind: "models_json",
    defaultId: "sglang",
    name: "SGLang",
    baseUrl: "http://localhost:30000/v1",
    api: "openai-completions",
    apiKey: "sglang",
    desc: "前缀缓存与结构化输出加速服务",
  },
  {
    key: "siliconflow",
    label: "硅基流动",
    kind: "models_json",
    defaultId: "siliconflow",
    name: "SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    api: "openai-completions",
    apiKey: "",
    desc: "OpenAI 兼容云端模型服务（DeepSeek / Qwen / GLM 等）",
  },
  {
    key: "llama.cpp",
    label: "llama.cpp 路由",
    kind: "llama_auth",
    defaultId: "llama.cpp",
    name: "llama.cpp",
    baseUrl: "http://127.0.0.1:9931",
    api: "openai-completions",
    apiKey: "",
    desc: "pi 内置 /llama 路由（写 auth.json）",
  },
  {
    key: "custom",
    label: "自定义兼容",
    kind: "models_json",
    defaultId: "",
    name: "",
    baseUrl: "",
    api: "openai-completions",
    apiKey: "",
    desc: "任意 OpenAI / Anthropic / Google 兼容地址",
  },
];

export const API_TYPES: readonly string[] = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
];

export function strOf(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

export function svgIcon(pathD: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "lm-ico");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", pathD);
  svg.append(p);
  return svg;
}

export function makeBtn(cls: string, label: string, iconD?: string): HTMLButtonElement {
  const b = el("button", cls);
  b.type = "button";
  if (iconD) b.append(svgIcon(iconD));
  if (label) b.append(el("span", "", label));
  return b;
}

export function makeDraftFromPreset(presetKey: string): DraftState {
  const p = PRESETS.find((x) => x.key === presetKey) ?? PRESETS[0];
  return {
    presetKey: p.key,
    kind: p.kind,
    id: p.defaultId,
    name: p.name,
    baseUrl: p.baseUrl,
    api: p.api,
    apiKeyInput: p.apiKey,
    clearApiKey: false,
    keyMeta: { mode: "none", display: "" },
    preservedKeys: [],
    isDefault: false,
    hasAuth: false,
    isCopilotProxy: false,
    models: [],
    fetched: [],
    fetchError: "",
    fetchBusy: false,
    errors: {},
    conflict: null,
    saveError: "",
    saving: false,
  };
}

export function validateStep2(draft: DraftState, editingId: string | null): boolean {
  const errors: Record<string, string> = {};
  const id = (editingId ?? draft.id).trim();
  if (!id) errors.id = tr("请填写 provider ID");
  else if (!/^[a-zA-Z0-9._-]+$/.test(id)) errors.id = tr("ID 仅支持字母、数字、点、短横线、下划线");
  const url = draft.baseUrl.trim();
  if (!url || !/^https?:\/\/.+/.test(url)) errors.baseUrl = tr("请填写合法的 http(s):// baseUrl");
  const valid = draft.models.filter((m) => m.id.trim());
  if (!valid.length) errors.models = tr("至少需要 1 个模型 ID（拉取失败时可手填）");
  const seen = new Set<string>();
  for (const row of valid) {
    const mid = row.id.trim();
    if (seen.has(mid)) errors.models = tr("存在重复的模型 ID：{p1}", { p1: mid });
    seen.add(mid);
  }
  draft.errors = errors;
  return Object.keys(errors).length === 0;
}

export function buildPreviewPayload(draft: DraftState, editingId: string | null): string {
  const id = (editingId ?? draft.id).trim();
  const keyIn = draft.apiKeyInput.trim();
  const keyPreview = draft.clearApiKey
    ? tr("（将清除原 apiKey）")
    : keyIn
      ? /^(?:\$|!)/.test(keyIn)
        ? keyIn
        : tr("***（已填写，不回显）***")
      : draft.keyMeta.mode === "literal"
        ? tr("***（保留原明文密钥）***")
        : draft.keyMeta.mode === "env" || draft.keyMeta.mode === "command"
          ? draft.keyMeta.display
          : tr("（不设置 apiKey）");
  const models = draft.models
    .filter((m) => m.id.trim())
    .map((m) => {
      const item: Record<string, unknown> = { id: m.id.trim() };
      if (m.name.trim()) item.name = m.name.trim();
      if (Number(m.contextWindow) > 0) item.contextWindow = Math.round(Number(m.contextWindow));
      if (Number(m.maxTokens) > 0) item.maxTokens = Math.round(Number(m.maxTokens));
      if (m.reasoning) item.reasoning = true;
      if (m.image) item.input = ["text", "image"];
      return item;
    });
  const doc: Record<string, unknown> = {
    ...(draft.name.trim() ? { name: draft.name.trim() } : {}),
    baseUrl: draft.baseUrl.trim(),
    api: draft.api,
    apiKey: keyPreview,
    models,
  };
  const notes = [tr("将写入 ~/.pi/agent/models.json → providers.{p1}（自动备份 .bak）", { p1: id })];
  if (draft.preservedKeys.length) notes.push(tr("无损保留高级字段：{p1}", { p1: draft.preservedKeys.join(", ") }));
  return `${notes.map((n) => `// ${n}`).join("\n")}\n${JSON.stringify(doc, null, 2)}`;
}

export function buildModelAdv(m: DraftModelRow): HTMLElement {
  const adv = el("div", "lm-model-row__adv");
  const ctxField = el("div", "lm-field");
  ctxField.append(el("div", "lm-field__label", "contextWindow"));
  const ctxIn = el("input", "ns-input mono");
  ctxIn.type = "number";
  ctxIn.placeholder = tr("默认 128000");
  ctxIn.value = m.contextWindow;
  ctxIn.oninput = () => {
    m.contextWindow = ctxIn.value;
  };
  ctxField.append(ctxIn);

  const maxField = el("div", "lm-field");
  maxField.append(el("div", "lm-field__label", "maxTokens"));
  const maxIn = el("input", "ns-input mono");
  maxIn.type = "number";
  maxIn.placeholder = tr("默认 16384");
  maxIn.value = m.maxTokens;
  maxIn.oninput = () => {
    m.maxTokens = maxIn.value;
  };
  maxField.append(maxIn);

  const rLbl = el("label", "lm-chk");
  const rChk = el("input");
  rChk.type = "checkbox";
  rChk.checked = m.reasoning;
  rChk.onchange = () => {
    m.reasoning = rChk.checked;
  };
  rLbl.append(rChk, el("span", "", tr("思考")));

  const iLbl = el("label", "lm-chk");
  const iChk = el("input");
  iChk.type = "checkbox";
  iChk.checked = m.image;
  iChk.onchange = () => {
    m.image = iChk.checked;
  };
  iLbl.append(iChk, el("span", "", tr("识图")));

  adv.append(ctxField, maxField, rLbl, iLbl);
  return adv;
}

export function buildApiKeyField(draft: DraftState, editingId: string | null): HTMLElement {
  const field = el("div", "lm-field full");
  const label = el("div", "lm-field__label");
  label.append(el("span", "", "API Key"));
  const meta = draft.keyMeta;
  if (editingId) {
    if (meta.mode === "literal") label.append(el("span", "lm-pill ok", tr("已保存明文密钥（不回显）")));
    else if (meta.mode === "env") label.append(el("span", "lm-pill info", tr("环境变量引用")));
    else if (meta.mode === "command") label.append(el("span", "lm-pill info", tr("命令引用")));
    else label.append(el("span", "lm-pill", tr("未设置")));
  }
  const row = el("div", "lm-inline-row");
  const input = el("input", "ns-input mono");
  input.type = meta.mode === "env" || meta.mode === "command" ? "text" : "password";
  input.autocomplete = "off";
  input.value = draft.apiKeyInput;
  input.disabled = draft.clearApiKey;
  input.placeholder =
    editingId && meta.mode === "literal"
      ? tr("留空则保留原密钥，输入新值才覆盖")
      : tr("API Key（本地服务可填占位值）、$ENV_VAR 或 !command");
  const missingKeyWarn = el(
    "div",
    "lm-alert warn",
    tr("尚未填写 API Key：云端服务保存后调用会失败（No API key），可稍后在「编辑」里补填。"),
  );
  const syncKeyWarn = () => {
    missingKeyWarn.hidden =
      Boolean(editingId) || draft.kind !== "models_json" || draft.clearApiKey || Boolean(draft.apiKeyInput.trim());
  };
  syncKeyWarn();
  input.oninput = () => {
    draft.apiKeyInput = input.value;
    syncKeyWarn();
  };
  row.append(input);
  if (editingId && meta.mode !== "none") {
    const wrapChk = el("label", "lm-chk");
    const chk = el("input");
    chk.type = "checkbox";
    chk.checked = draft.clearApiKey;
    chk.onchange = () => {
      draft.clearApiKey = chk.checked;
      input.disabled = chk.checked;
    };
    wrapChk.append(chk, el("span", "", tr("清除")));
    row.append(wrapChk);
  }
  field.append(label, row);
  field.append(
    el(
      "div",
      "settings-hint",
      editingId && meta.mode === "literal"
        ? tr("bridge 永不回显明文；留空点「拉取模型」由服务端代取原 key。")
        : tr("支持明文、$ENV_VAR、${ENV_VAR} 或 !command。"),
    ),
  );
  field.append(missingKeyWarn);
  return field;
}
