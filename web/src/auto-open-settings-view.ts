/**
 * 待答自动呼出「设置 → 外观 → 对话」变体 D 卡片渲染器（#1120）。
 *
 * 由 `main.ts` 通过 `registerAutoOpenSettingsRenderer` 挂到 `.ao-settings` 根节点：
 * - 首次挂载发 `auto.open.get`，DOM 只建一次，后续 `auto.open.state` 原地更新 checked / hidden / 文案，
 *   不 replaceChildren，避免开关焦点丢失；
 * - 开关复用 `stSwitch`（原生 checkbox + `.st-switch__track` 拨杆）；公网隧道页禁用并注明需在本机修改。
 */
import "./auto-open-settings.css";
import { tr } from "./i18n/index.ts";
import { stSwitch } from "./st-kit.ts";
import type { AutoOpenActionMsg } from "./auto-open-model.ts";
import type { AutoOpenSettingsContext } from "./auto-open.ts";

type SendSet = (msg: Omit<AutoOpenActionMsg, "type">) => void;

interface CondRowRefs {
  row: HTMLElement;
  btn: HTMLButtonElement;
}

let publicPagePromise: Promise<boolean> | null = null;

function isPublicPage(): Promise<boolean> {
  publicPagePromise ??= fetch("/api/me", { credentials: "same-origin" })
    .then((r) => {
      if (!r.ok) throw new Error(`api/me ${r.status}`);
      return r.json();
    })
    .then((me: { public?: boolean }) => Boolean(me?.public))
    .catch((err) => {
      // 首次请求失败不永久缓存 false（防公网页误判成本机页开放编辑控件）；下次打开设置时重试
      publicPagePromise = null;
      throw err;
    });
  return publicPagePromise;
}

function el(tag: string, cls: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeSwitch(onChange: (next: boolean) => void): { wrap: HTMLElement; input: HTMLInputElement } {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.addEventListener("change", () => onChange(input.checked));
  return { wrap: stSwitch(input), input };
}

function buildRow(rowKey: string, title: string, onToggle: (next: boolean) => void) {
  const sw = makeSwitch(onToggle);
  const sub = el("span", "ao-set-sub");
  const label = el("span", "ao-set-label");
  label.append(el("span", "ao-set-name", title), sub);
  const row = el("div", "ao-set-row");
  row.dataset.aoRow = rowKey;
  const ctl = el("span", "ao-set-ctl");
  ctl.append(sw.wrap);
  row.append(label, ctl);
  return { row, sub, input: sw.input };
}

interface PanelRefs {
  r1: ReturnType<typeof buildRow>;
  r1b: CondRowRefs;
  r2: ReturnType<typeof buildRow>;
  r2b: CondRowRefs;
  r3: CondRowRefs;
  publicNote: HTMLElement;
}

function buildCondRow(
  rowKey: string,
  text: string,
  btnLabel: string,
  actionKey: "resume-today" | "explain-resume-today" | "explain-reset",
  send: SendSet,
  extraCls = "",
): CondRowRefs {
  const row = el("div", `ao-set-cond${extraCls ? ` ${extraCls}` : ""}`);
  row.dataset.aoRow = rowKey;
  const btn = el("button", "ao-set-btn", btnLabel) as HTMLButtonElement;
  btn.type = "button";
  btn.dataset.aoAction = actionKey;
  btn.onclick = () => send({ action: actionKey });
  row.append(el("span", "ao-set-cond-text", text), btn);
  return { row, btn };
}

function paintPanel(refs: PanelRefs, s: ReturnType<AutoOpenSettingsContext["getState"]>, publicOnly: boolean): void {
  const enabled = s?.enabled ?? false;
  const today = s?.today ?? "";
  const mutedToday = Boolean(s?.mutedDay && s.mutedDay === today);
  const explainNever = s?.explainNever ?? false;
  const explainMutedToday = Boolean(s?.explainMutedDay && s.explainMutedDay === today);

  refs.r1.input.checked = enabled;
  refs.r2.input.checked = !explainNever;
  for (const input of [refs.r1.input, refs.r2.input]) input.disabled = publicOnly;
  for (const b of [refs.r1b.btn, refs.r2b.btn, refs.r3.btn]) b.disabled = publicOnly;
  refs.publicNote.hidden = !publicOnly;

  refs.r1.sub.textContent = statusLine1(enabled, mutedToday);
  refs.r2.sub.textContent =
    !explainNever && !explainMutedToday ? tr("每次自动打开都会说明原因。") : statusLine2(explainNever);
  refs.r1b.row.hidden = !mutedToday;
  refs.r2b.row.hidden = !explainMutedToday;
}

function statusLine1(enabled: boolean, mutedToday: boolean): string {
  if (!enabled) return mutedToday ? tr("已永久关闭；今日临时关闭也同时生效中。") : tr("已永久关闭。");
  if (mutedToday) return tr("今日临时关闭中：今天不会自动呼出。");
  return tr("当前生效中：满足条件时会自动呼出。");
}

function statusLine2(explainNever: boolean): string {
  return explainNever ? tr("已关闭原因说明（自动打开仍开启）。") : tr("今日暂停原因说明（明天自动恢复）。");
}

export function renderAutoOpenSettingsPanel(root: HTMLElement, ctx: AutoOpenSettingsContext): () => void {
  root.replaceChildren();
  root.dataset.aoBound = "1";
  const send: SendSet = (msg) => ctx.send({ type: "auto.open.set", ...msg });

  const head = el("div", "ao-set-head");
  head.append(
    el("h3", "ao-set-title", tr("待答自动呼出")),
    el("p", "ao-set-desc", tr("当没有本机页面正被看着时，会话里出现问卷 / 审批就自动把浏览器带过来。")),
  );
  const r1 = buildRow("enabled", tr("需要回答或批准时自动打开页面"), (next) => send({ enabled: next }));
  const r1b = buildCondRow(
    "muted-today",
    tr("今日临时关闭中：今天不会再自动打开浏览器，明天自动恢复。"),
    tr("立即恢复今日自动打开"),
    "resume-today",
    send,
  );
  const r2 = buildRow("explain", tr("自动打开时弹出原因说明"), (next) =>
    send({ action: next ? "explain-reset" : "explain-never" }),
  );
  const r2b = buildCondRow(
    "explain-muted-today",
    tr("今日已选择不再显示原因说明。"),
    tr("今日恢复说明"),
    "explain-resume-today",
    send,
  );
  const r3 = buildCondRow(
    "reset",
    tr("之前选过『以后不再提示』？一键找回第一次的完整说明弹窗。"),
    tr("恢复首次说明提示"),
    "explain-reset",
    send,
    "ao-set-reset",
  );
  const publicNote = el("div", "ao-set-public", tr("自动呼出设置需在本机修改"));
  publicNote.hidden = true;
  const refs: PanelRefs = { r1, r1b, r2, r2b, r3, publicNote };
  root.append(head, r1.row, r1b.row, r2.row, r2b.row, r3.row, publicNote);

  let pub = false;
  const offState = ctx.onState((s) => paintPanel(refs, s, pub));
  paintPanel(refs, ctx.getState(), pub);
  ctx.sendGet();
  let disposed = false;
  void isPublicPage()
    .then((isPub) => {
      if (disposed || !root.isConnected) return;
      pub = isPub;
      paintPanel(refs, ctx.getState(), pub);
    })
    .catch(() => {
      /* 请求失败时 isPublicPage 已清缓存，下次打开设置会重试 */
    });

  return () => {
    if (disposed) return;
    disposed = true;
    offState();
  };
}
