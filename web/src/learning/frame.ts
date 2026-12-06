/**
 * 主站 ↔ Learning 子应用之间的跨帧消息（#864 / #865）。
 *
 * 两边同源，所以只认三件事：来源窗口、`origin`、白名单里的 `type`。这里只放**形状与校验**，
 * 不碰 DOM —— 于是它能在 node 里单测（`web/tests/learning-frame-unit.mjs`），不必起浏览器。
 *
 * 现在有六条：
 * - `learning:init` 主站 → 子应用：界面语言 + 当前工作区（学习台按工作区分开存）。主题与字号倍率
 *   不走这条 —— 同源 `localStorage` 与父窗口的 `zoom` 已经是第二份真相，再送一份就会漂。
 * - `learning:esc` 子应用 → 主站：焦点在 iframe 里时主文档收不到 keydown，由子页面转达「按了 Esc」。
 * - `learning:open-model-sheet` / `learning:model-picked` / `learning:model-cancelled` 子应用 ↔ 主站：
 *   点模型按钮要开的是**主站那扇真的模型窗**，不是子页面自己画一个下拉。两份 UI 一定会漂（主站改分组、
 *   加档位、换排序，子页面不知道），代价就是这三条消息。`reqId` 是一次性凭据：一问一答，过期的答复丢。
 * - `learning:closing` 主站 → 子应用：这扇窗要关了。子页面把在途的那一句停掉、冻结流 ——
 *   不然关窗那一刻正在跑的那条链只能靠「iframe 没了 → 连接断」兜底（真跑证明过那条不稳）。
 */

/**
 * 没开会话时的工作区 key（顶栏按钮在没会话的页面上也在）。带上 `~` 就不会撞到任何真实路径，
 * 也不会被 `..` 校验误伤。
 */
export const NO_WORKSPACE = "~no-workspace";

/** 主站 → 子应用的初始化载荷。 */
export interface LearningInit {
  type: "learning:init";
  /** 界面语言：`zh-Hans` / `en` / `ja`。 */
  lang: string;
  /** 当前工作区的 key（归一化 cwd）；没有会话时是 `NO_WORKSPACE`。 */
  ws: string;
}

/** 子应用 → 主站：这一下 Esc 该关窗。 */
export interface LearningEsc {
  type: "learning:esc";
}

/**
 * 一个模型的身份：**两段**都要（`provider` + `id`）。
 *
 * 只按 id 认会指错来源 —— 本机 `wb2api` 与 `wb2_mac` 都卖 `cn:glm-5.4`（D454）。`level` 是思考档位，
 * 没选过就是空串。`provider` 可以是空串（老记录只存了 id），那不是「任意来源」，是「这边不知道」。
 */
export interface LearningModelRef {
  provider: string;
  id: string;
  level: string;
}

/** 子应用 → 主站：开模型窗。`model` 是当下的选择（没有就 `null`，模型窗从「全部模型」挑起）。 */
export interface LearningOpenModelSheet {
  type: "learning:open-model-sheet";
  reqId: string;
  model: LearningModelRef | null;
}

/** 主站 → 子应用：选了这一个。 */
export interface LearningModelPicked {
  type: "learning:model-picked";
  reqId: string;
  model: LearningModelRef;
}

/** 主站 → 子应用：这扇窗被取消了（取消 / 关闭 / Esc / 被下一扇顶掉）。子应用保持原值。 */
export interface LearningModelCancelled {
  type: "learning:model-cancelled";
  reqId: string;
}

/** 主站 → 子应用：这扇窗要关了（取消在途请求、冻结流）。 */
export interface LearningClosing {
  type: "learning:closing";
}

export type FrameMessage =
  LearningInit | LearningEsc | LearningOpenModelSheet | LearningModelPicked | LearningModelCancelled | LearningClosing;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** `reqId` 的上限：一个随机串，没有理由更长。超了当坏消息 —— 截断会让两个请求撞成一个。 */
const MAX_REQ = 80;

function reqIdOf(value: unknown): string | null {
  const id = text(value);
  return id && id.length <= MAX_REQ ? id : null;
}

/**
 * 归一一个模型引用；`id` 是硬要求（没有 id 的「模型」等于没选），来源与档位缺了给空串。
 * 不是对象 / 是数组一律当没有 —— `postMessage` 那头可以给任何东西。
 */
function refOf(value: unknown): LearningModelRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const model = value as Record<string, unknown>;
  const id = text(model.id);
  if (!id) return null;
  return { provider: text(model.provider) ?? "", id, level: text(model.level) ?? "" };
}

/**
 * 把一条 `MessageEvent` 的 `data` 归一成已知消息；不认识的返回 `null`（调用方直接丢）。
 *
 * 只做形状校验：来源与窗口的比对需要 DOM，留在调用处（那里才有 `iframe.contentWindow`）。
 * 工作区缺了不算坏消息 —— 「没有会话」本身就是一种合法状态，兜底成 `NO_WORKSPACE`。
 */
export function parseFrame(data: unknown): FrameMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  const type = typeof msg.type === "string" ? msg.type : "";
  if (type === "learning:esc") return { type: "learning:esc" };
  if (type === "learning:closing") return { type: "learning:closing" };
  const model = modelFrame(msg, type);
  if (model) return model;
  if (type !== "learning:init") return null;
  const lang = text(msg.lang);
  if (!lang) return null;
  return { type: "learning:init", lang, ws: text(msg.ws) ?? NO_WORKSPACE };
}

/**
 * 模型窗那三条（都带一个一次性的 `reqId`）。不认识 / 载荷不全都返回 `null` —— 调用方据此整条丢掉。
 *
 * 拆出来是因为「认得三种类型 + 各自校验」把 `parseFrame` 顶到复杂度上限了（15）；
 * 变成两个小函数之后每一段都读得出来。
 */
function modelFrame(msg: Record<string, unknown>, type: string): FrameMessage | null {
  if (type === "learning:model-picked") {
    const reqId = reqIdOf(msg.reqId);
    const model = refOf(msg.model);
    return reqId && model ? { type: "learning:model-picked", reqId, model } : null;
  }
  if (type === "learning:model-cancelled") {
    const reqId = reqIdOf(msg.reqId);
    return reqId ? { type: "learning:model-cancelled", reqId } : null;
  }
  if (type !== "learning:open-model-sheet") return null;
  const reqId = reqIdOf(msg.reqId);
  // 模型坏了不是坏消息：这次只是从「全部模型」挑起，不开窗才是错的。
  return reqId ? { type: "learning:open-model-sheet", reqId, model: refOf(msg.model) } : null;
}

/** 主站那边拼初始化消息：语言给空了就用默认，工作区给空了就用 `NO_WORKSPACE`。 */
export function initMessage(lang: string, ws?: string): LearningInit {
  return { type: "learning:init", lang: text(lang) ?? "zh-Hans", ws: text(ws) ?? NO_WORKSPACE };
}

/** 主站关窗前发这条（子应用据此停掉在途那一句）。 */
export function closingMessage(): LearningClosing {
  return { type: "learning:closing" };
}

/** 子应用点模型按钮时拼这条。 */
export function openModelSheetMessage(reqId: string, model: LearningModelRef | null): LearningOpenModelSheet {
  return { type: "learning:open-model-sheet", reqId, model };
}

/** 主站把选中的模型回给子应用。 */
export function modelPickedMessage(reqId: string, model: LearningModelRef): LearningModelPicked {
  return { type: "learning:model-picked", reqId, model };
}

/** 主站把「这扇窗被取消了」回给子应用。 */
export function modelCancelledMessage(reqId: string): LearningModelCancelled {
  return { type: "learning:model-cancelled", reqId };
}

/**
 * 两段拼成 pi `--model` 认的那一串（`provider/id`）；只是 id 的老记录就原样给 id。
 *
 * 这一串同时是 `settings.json` 里 `model` 的存法：`--model` 直接吃得下它，桥那边不必再拆一次。
 */
export function modelKeyOf(model: LearningModelRef): string {
  return model.provider ? `${model.provider}/${model.id}` : model.id;
}

/**
 * 反过来：把 `provider/id` 拆回两段，`level` 由调用方给（存在 `settings.thinking`，不塞进这一串）。
 *
 * 按**第一个**斜杠切：provider 是注册表里的短名，模型 id 自己可以带斜杠（`openrouter/google/gemini`）。
 * 没有斜杠（手改过 `settings.json`、老版本只存了 id）就当来源不知道，交给模型目录按 id 认那一行。
 */
export function modelRefOfKey(key: string, level = ""): LearningModelRef | null {
  const raw = text(key);
  if (!raw) return null;
  const cut = raw.indexOf("/");
  // 开头就是斜杠：来源那段是空的，这条记录已经坏了，别猜。
  if (cut === 0) return null;
  const provider = cut > 0 ? raw.slice(0, cut) : "";
  const id = cut > 0 ? raw.slice(cut + 1) : raw;
  return id ? { provider, id, level: text(level) ?? "" } : null;
}
