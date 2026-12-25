/**
 * 内网通里的模型配置分享卡（`providerShare`）：摘要卡 → 预览弹层（明文载荷）→ 导入确认弹层。
 *
 * 卡片仍是一条 `kind:"text"` 的消息；旧客户端只看到 fallback 文字。弹层一律走 `openPeerDialog`
 * （内网通弹层唯一入口）；载荷落盘调桥端 `/api/peer/provider-share/import`，页面不算 key。
 */
import { errText, tr } from "../i18n/index.ts";
import { h } from "./dom.ts";
import { openPeerDialog } from "./dialog-shell.ts";
import { ic } from "./icons.ts";

export type ProviderShareKey =
  | { included: true; value: string }
  | { included: false; mode: "literal" | "none" }
  | { included: false; mode: "env" | "command"; ref: string };

export interface ProviderSharePayload {
  v: 1;
  builtin: boolean;
  provider: {
    id: string;
    name?: string;
    baseUrl: string;
    api?: string;
    models: { id: string; [key: string]: unknown }[];
    [key: string]: unknown;
  };
  key: ProviderShareKey;
  createdAt: number;
}

export interface ProviderShareEntry {
  id: string;
  at: number;
  from: { nodeId: string; nickname?: string; hostname?: string };
}

export interface ProviderShareThread {
  nodeId: string;
  hostname?: string;
}

export interface ProviderShareHost {
  layer: HTMLElement;
  closeLayer(): void;
  getJson<T>(url: string): Promise<T>;
  toast(text: string): void;
  nameOf(id: string, fallback?: string): string;
}

interface LocalCtx {
  ids: string[];
  builtinIds: string[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** 卡片的载荷必须是 v1 且带 provider / key；缺一块就退回普通文字。 */
export function providerShareOf(e: unknown): ProviderSharePayload | null {
  const raw = isRecord(e) ? e.providerShare : null;
  if (!isRecord(raw) || raw.v !== 1 || typeof raw.builtin !== "boolean") return null;
  const provider = raw.provider;
  if (!isRecord(provider) || typeof provider.id !== "string" || !provider.id) return null;
  if (!Array.isArray(provider.models) || !isRecord(raw.key)) return null;
  // SAFETY: 上面已逐项核对 v / builtin / provider.id / models / key 形状，与本函数返回类型一致。
  return raw as unknown as ProviderSharePayload;
}

function providerName(payload: ProviderSharePayload): string {
  return payload.provider.name ?? payload.provider.id;
}

function keyBadge(payload: ProviderSharePayload): { cls: string; text: string } {
  if (payload.key.included) return { cls: "psc-ok", text: tr("含 API key") };
  if (payload.key.mode === "env") {
    return { cls: "psc-info", text: tr("仅带变量名 {p1}", { p1: payload.key.ref }) };
  }
  if (payload.key.mode === "command") return { cls: "psc-info", text: tr("仅带命令引用") };
  if (payload.key.mode === "literal") return { cls: "", text: tr("不含 API key") };
  return { cls: "", text: tr("未配置密钥") };
}

function metaLine(payload: ProviderSharePayload): string {
  const models = payload.provider.models;
  const modelText = payload.builtin
    ? tr("内置 provider · 模型定义由 pi 自带")
    : `${tr("{p1} 个模型", { p1: String(models.length) })}${
        models.length
          ? ` · ${models
              .slice(0, 2)
              .map((m) => m.id)
              .join(tr("、"))}`
          : ""
      }`;
  return `${modelText} · ${keyBadge(payload).text}`;
}

function kvRow(k: string, v: string): HTMLElement {
  const row = h("div", "psc-kv");
  row.append(h("span", "psc-kv__k", k), h("span", "psc-kv__v", v));
  return row;
}

function kvRows(payload: ProviderSharePayload): HTMLElement {
  const info = payload.provider;
  const models = info.models.length;
  const box = h("div", "psc-kvs");
  box.append(
    kvRow(tr("名称"), providerName(payload)),
    kvRow("provider id", info.id),
    kvRow(tr("来源"), payload.builtin ? tr("pi 内置 provider") : tr("models.json 自定义")),
    kvRow("baseUrl", info.baseUrl || tr("（无）")),
    kvRow(
      tr("模型"),
      models
        ? tr("{p1} 个（{p2} 等）", {
            p1: String(models),
            p2: info.models
              .slice(0, 2)
              .map((m) => m.id)
              .join(tr("、")),
          })
        : tr("pi 内置模型定义"),
    ),
    kvRow(tr("密钥"), keyBadge(payload).text),
  );
  return box;
}

/** 摘要卡：名称 / 标签 / baseUrl / 模型数 / 预览。 */
export function providerShareCard(
  e: ProviderShareEntry,
  t: ProviderShareThread,
  mine: boolean,
  host: ProviderShareHost,
): HTMLElement {
  const payload = providerShareOf(e);
  if (!payload) return h("div", "scard");
  const badge = keyBadge(payload);
  const who = host.nameOf(e.from.nodeId, e.from.nickname);
  const card = h("div", "scard pscard");
  const top = h("div", "scard-top");
  const ico = h("div", "scard-ico");
  ico.append(ic("cards"));
  const main = h("div", "scard-main");
  const title = h("div", "scard-title");
  title.append(providerName(payload), h("span", "psc-id", payload.provider.id));
  main.append(title);
  const tags = h("div", "scard-tags");
  tags.append(
    h("span", "nchip", tr("模型配置")),
    h("span", `nchip ${badge.cls}`, badge.text),
    h("span", "nchip", payload.builtin ? tr("内置") : tr("自定义")),
  );
  main.append(tags);
  top.append(ico, main);
  card.append(top);
  card.append(h("div", "psc-url mono", payload.provider.baseUrl || tr("（无 baseUrl）")));
  card.append(h("div", "psc-meta", metaLine(payload)));
  const foot = h("div", "scard-foot");
  foot.append(
    h(
      "span",
      "nfrom",
      [who, e.from.hostname ?? t.hostname, new Date(e.at).toLocaleTimeString().slice(0, 5)].filter(Boolean).join(" · "),
    ),
  );
  const acts = h("div", "nacts");
  const prev = h("button", "link", tr("预览"));
  prev.type = "button";
  prev.addEventListener("click", () => showPreview(e, t, mine, host));
  acts.append(prev);
  foot.append(acts);
  card.append(foot);
  return card;
}

function showPreview(e: ProviderShareEntry, t: ProviderShareThread, mine: boolean, host: ProviderShareHost): void {
  const payload = providerShareOf(e);
  if (!payload) return;
  host.closeLayer();
  const dialog = openPeerDialog({
    layer: host.layer,
    close: () => host.closeLayer(),
    title: tr("预览 · {p1}", { p1: providerName(payload) }),
    cls: "psc-peek",
    min: [520, 380],
  });
  dialog.body.classList.add("psc-body");
  dialog.body.append(kvRows(payload));
  if (payload.builtin) {
    dialog.body.append(
      h("div", "psc-note", tr("内置 provider：模型定义由 pi 自带，导入只会把 API key 写进 auth.json。")),
    );
  } else {
    dialog.body.append(
      h("div", "psc-note", tr("定义里的 headers 等额外字段会原样带出（headers 可能包含其他令牌），导入前请确认。")),
    );
  }
  dialog.body.append(
    h("div", "psc-sec", tr("卡片载荷（明文预览）")),
    h("pre", "psc-json", JSON.stringify(payload, null, 2)),
  );
  const closeBtn = h("button", "btn", tr("关闭"));
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => host.closeLayer());
  dialog.foot.append(h("span", "grow"), closeBtn);
  if (!mine) {
    const imp = h("button", "btn pri", tr("导入配置"));
    imp.type = "button";
    imp.addEventListener("click", () => showImport(e, t, host));
    dialog.foot.append(imp);
  }
  dialog.mount();
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(isRecord(data) && typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
  // SAFETY: 调用方按桥端 /import 的返回契约消费 { id, target }；错误分支已在这里转成异常。
  return data as T;
}

function showImport(e: ProviderShareEntry, t: ProviderShareThread, host: ProviderShareHost): void {
  const payload = providerShareOf(e);
  if (!payload) return;
  host.closeLayer();
  const dialog = openPeerDialog({
    layer: host.layer,
    close: () => host.closeLayer(),
    title: tr("导入配置 · {p1}", { p1: providerName(payload) }),
    cls: "psc-import",
    min: [520, 400],
  });
  dialog.body.classList.add("psc-body");
  dialog.body.append(h("div", "psc-loading", tr("正在读取本机配置…")));
  const cancel = h("button", "btn", tr("取消"));
  cancel.type = "button";
  cancel.addEventListener("click", () => host.closeLayer());
  dialog.foot.append(h("span", "grow"), cancel);
  dialog.mount();
  host
    .getJson<LocalCtx>("/api/peer/provider-share/local")
    .then((ctx) => {
      if (!dialog.body.isConnected) return;
      dialog.body.replaceChildren();
      dialog.foot.replaceChildren();
      fillImportForm(dialog, e, t, payload, ctx, host);
    })
    .catch((err: unknown) => {
      if (!dialog.body.isConnected) return;
      dialog.body.replaceChildren(h("div", "psc-warn", tr("读取本机配置失败：{p1}", { p1: errText(err) })));
    });
}

function confirmLabel(builtin: boolean): string {
  return builtin ? tr("写入 auth.json") : tr("确认导入");
}

function keyNoteOnOverwrite(payload: ProviderSharePayload): string {
  if (payload.key.included) return tr("卡片附带明文 API key：会覆盖本机原来的 key。");
  if (payload.key.mode === "env") return tr("卡片自带 apiKey 引用：会写成 {p1}。", { p1: payload.key.ref });
  return tr("卡片没附带 API key：覆盖时保留本机原有的 key。");
}

function paintImportConflict(
  slot: HTMLElement,
  payload: ProviderSharePayload,
  ctx: LocalCtx,
  st: { overwrite: boolean },
  id: string,
  refresh: () => void,
): boolean {
  const builtin = payload.builtin;
  const origId = payload.provider.id;
  slot.replaceChildren();
  if (builtin) {
    const known = ctx.builtinIds.includes(origId);
    if (known) {
      slot.append(
        h(
          "div",
          "psc-note",
          tr("内置 provider：id 不可改，导入会把 API key 写入本机 auth.json（已存同名凭据会被覆盖）。"),
        ),
      );
    } else {
      slot.append(h("div", "psc-warn", tr("本机 pi 不认识内置 provider「{p1}」，可能需要先升级 pi。", { p1: origId })));
    }
    return !known;
  }
  if (!id) {
    slot.append(h("div", "psc-warn", tr("provider id 不能为空")));
    return true;
  }
  if (ctx.builtinIds.includes(id)) {
    slot.append(h("div", "psc-warn", tr("「{p1}」是 pi 内置 provider，请换一个 id。", { p1: id })));
    return true;
  }
  if (!ctx.ids.includes(id)) {
    st.overwrite = false;
    slot.append(h("div", "psc-note", tr("将新增到本机 ~/.pi/agent/models.json。")));
    return false;
  }
  if (!st.overwrite) {
    slot.append(h("div", "psc-warn", tr("本机已有同名 provider「{p1}」：改个 id，或勾选覆盖。", { p1: id })));
  } else {
    slot.append(h("div", "psc-warn", tr("将覆盖本机已有的「{p1}」配置。", { p1: id })));
  }
  const ow = h("label", "psc-ow");
  const cb = h("input");
  cb.type = "checkbox";
  cb.checked = st.overwrite;
  cb.onchange = () => {
    st.overwrite = cb.checked;
    refresh();
  };
  ow.append(cb, h("span", "", tr("覆盖本机的「{p1}」配置", { p1: id })));
  slot.append(ow);
  if (st.overwrite) slot.append(h("div", "psc-note", keyNoteOnOverwrite(payload)));
  return !st.overwrite;
}

function fillImportForm(
  dialog: ReturnType<typeof openPeerDialog>,
  e: ProviderShareEntry,
  t: ProviderShareThread,
  payload: ProviderSharePayload,
  ctx: LocalCtx,
  host: ProviderShareHost,
): void {
  const builtin = payload.builtin;
  const origId = payload.provider.id;
  const taken = (id: string): boolean => ctx.ids.includes(id) || ctx.builtinIds.includes(id);
  const initial = builtin ? origId : taken(origId) ? `${origId}-2` : origId;
  const st = { overwrite: false };
  const modeText = builtin ? tr("（内置 provider，不可改）") : tr("（可改）");
  dialog.body.append(kvRows(payload));
  const field = h("div", "psc-field");
  field.append(h("div", "psc-sec", tr("写入的 provider id{p1}", { p1: modeText })));
  const input = h("input", "ns-input mono psc-input");
  input.value = initial;
  input.readOnly = builtin;
  field.append(input);
  dialog.body.append(field);
  const slot = h("div", "psc-slot");
  const error = h("div", "psc-warn");
  error.hidden = true;
  dialog.body.append(slot, error);
  const confirm = h("button", "btn pri", confirmLabel(builtin));
  confirm.type = "button";
  const cancel = h("button", "btn", tr("取消"));
  cancel.type = "button";
  cancel.addEventListener("click", () => host.closeLayer());
  dialog.foot.append(h("span", "grow"), cancel, confirm);
  const refresh = (): void => {
    const id = input.value.trim();
    confirm.disabled = paintImportConflict(slot, payload, ctx, st, id, refresh);
  };
  input.oninput = refresh;
  confirm.addEventListener("click", () => {
    const id = input.value.trim();
    if (!id) return;
    confirm.disabled = true;
    confirm.textContent = tr("导入中…");
    error.hidden = true;
    const body: Record<string, unknown> = { peer: t.nodeId, id: e.id };
    if (!builtin) {
      body.providerId = id;
      body.overwrite = st.overwrite;
    }
    postJson<{ id: string; target: string }>("/api/peer/provider-share/import", body)
      .then((res) => {
        host.closeLayer();
        host.toast(tr("已导入 {p1} → {p2}", { p1: res.id, p2: res.target }));
      })
      .catch((err: unknown) => {
        error.textContent = tr("导入失败：{p1}", { p1: errText(err) });
        error.hidden = false;
        confirm.disabled = false;
        confirm.textContent = confirmLabel(builtin);
      });
  });
  refresh();
}
