/**
 * 模型配置分享的桥端编排：
 * - 发送：读本机 models.json / auth.json 组装卡片载荷，经内网通逐人发文字消息（带 `providerShare`）；
 * - 导入：从本机收到的那条卡片消息重新校验载荷，写入 models.json（自定义）或 auth.json（内置）。
 * - 本地上下文：给接收端导入确认弹层算同名冲突用（只回 id 名单，不回 key）。
 */
import fs from "node:fs";
import path from "node:path";
import { writeModelsWithBackup } from "./model-refresh.ts";
import { agentDir } from "./paths.ts";
import type { PeerHost } from "./peer.ts";
import { listBuiltinProviderIds, listProviders, saveApiKey } from "./pilogin.ts";
import {
  buildProviderSharePayload,
  mergeProviderShareIntoModelsDoc,
  providerShareFallback,
  readProviderShare,
  PROVIDER_ID_RE,
  PROVIDER_SHARE_LIMITS,
  type ProviderSharePayload,
} from "./provider-share.ts";

export interface ProviderShareRecipient {
  peer: string;
  status: "sent" | "queued" | "failed";
  cardEntryId?: string;
  error?: string;
}

interface CardEntry {
  id: string;
  kind?: string;
  providerShare?: unknown;
}

interface JsonDoc {
  exists: boolean;
  raw: string;
  doc: Record<string, unknown>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function readJsonDoc(file: string, empty: Record<string, unknown>): JsonDoc {
  if (!fs.existsSync(file)) return { exists: false, raw: "{}", doc: empty };
  const raw = fs.readFileSync(file, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error(`${path.basename(file)} 顶层必须是 JSON 对象`);
  return { exists: true, raw, doc: parsed };
}

function writeModelsFile(file: string, current: JsonDoc, nextDoc: Record<string, unknown>): void {
  if (current.exists) {
    writeModelsWithBackup(file, current.raw, nextDoc);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${Date.now().toString(36)}`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(nextDoc, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function stringField(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function targetList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
  return [...new Set(ids)];
}

async function buildLocalPayload(cli: string, providerId: string, includeKey: boolean): Promise<ProviderSharePayload> {
  const dir = agentDir();
  const modelsDoc = readJsonDoc(path.join(dir, "models.json"), { providers: {} }).doc;
  const authDoc = readJsonDoc(path.join(dir, "auth.json"), {}).doc;
  const providers = isRecord(modelsDoc.providers) ? modelsDoc.providers : {};
  if (isRecord(providers[providerId])) {
    return buildProviderSharePayload({ providerId, includeKey, modelsDoc, authDoc });
  }
  const cred = isRecord(authDoc[providerId]) ? authDoc[providerId] : null;
  if (!cred) {
    const view = (await listProviders(cli)).find((p) => p.id === providerId);
    if (!view) throw new Error(`找不到 provider：${providerId}`);
    if (view.stored === "oauth") throw new Error("OAuth 登录凭据不能分享，请让对方自行登录");
    throw new Error("这个 provider 仅靠环境变量等方式配置，没有可分享的配置");
  }
  const view = (await listProviders(cli)).find((p) => p.id === providerId);
  if (!view) throw new Error(`pi 不认识这个 provider：${providerId}`);
  return buildProviderSharePayload({
    providerId,
    includeKey,
    modelsDoc,
    authDoc,
    builtinInfo: { name: view.name, baseUrl: view.baseUrl ?? "" },
  });
}

async function sendOne(
  peer: PeerHost,
  target: string,
  payload: ProviderSharePayload,
  fallback: string,
  online: Set<string>,
  groups: Set<string>,
): Promise<ProviderShareRecipient> {
  try {
    const card = await peer.sendText(target, fallback, undefined, undefined, { providerShare: payload });
    const reached = groups.has(target) || online.has(target);
    return { peer: target, status: reached ? "sent" : "queued", cardEntryId: card.id };
  } catch (err) {
    return { peer: target, status: "failed", error: (err as Error).message };
  }
}

/** 读本机配置组装一份载荷，逐人发卡片；单人失败不影响其他人。 */
export async function sendProviderShare(
  cli: string,
  peer: PeerHost,
  body: Record<string, unknown>,
): Promise<{ recipients: ProviderShareRecipient[] }> {
  const providerId = stringField(body.providerId);
  if (!providerId) throw new Error("缺 providerId");
  const targets = targetList(body.recipients);
  if (!targets.length) throw new Error("至少选一个接收人");
  const payload = await buildLocalPayload(cli, providerId, body.includeKey === true);
  const fallback = providerShareFallback(payload);
  const online = new Set((peer.view().status?.online ?? []).map((p) => p.nodeId));
  const groups = new Set<string>();
  try {
    const data = await peer.groups();
    for (const g of data.groups ?? []) groups.add(g.id);
  } catch {
    /* 群聊列表取不到时按好友在线判断；不影响发送 */
  }
  const recipients: ProviderShareRecipient[] = [];
  for (const target of targets) {
    recipients.push(await sendOne(peer, target, payload, fallback, online, groups));
  }
  return { recipients };
}

async function findCard(peer: PeerHost, thread: string, cardId: string): Promise<ProviderSharePayload> {
  const data = (await peer.history(thread, 500)) as { entries?: unknown[] };
  const entries = (data.entries ?? []) as CardEntry[];
  const card = entries.find((e) => e.id === cardId && e.kind === "text" && e.providerShare);
  if (!card) throw new Error("这条模型配置分享不在了（可能被撤回，或历史里已经翻不到）");
  const payload = readProviderShare(card.providerShare);
  if (!payload) throw new Error("卡片里的模型配置信息不完整");
  return payload;
}

/** 接收方确认导入：自定义写 models.json（带备份），内置走 pi 的 api_key 登录通道写 auth.json。 */
export async function importProviderShare(
  cli: string,
  peer: PeerHost,
  body: Record<string, unknown>,
): Promise<{ id: string; target: "models.json" | "auth.json"; overwrote: boolean }> {
  const thread = stringField(body.peer);
  const cardId = stringField(body.id);
  if (!thread || !cardId) throw new Error("缺 peer 或卡片 id");
  const payload = await findCard(peer, thread, cardId);
  if (payload.builtin) {
    if (!payload.key.included) throw new Error("内置 provider 的卡片没有附带 API key");
    await saveApiKey(cli, payload.provider.id, payload.key.value);
    return { id: payload.provider.id, target: "auth.json", overwrote: true };
  }
  const wanted = stringField(body.providerId) || payload.provider.id;
  if (!wanted || wanted.length > PROVIDER_SHARE_LIMITS.id || !PROVIDER_ID_RE.test(wanted))
    throw new Error("provider id 只能包含字母、数字、点、下划线和连字符");
  const builtinIds = await listBuiltinProviderIds(cli);
  if (builtinIds.has(wanted)) throw new Error(`「${wanted}」是 pi 内置 provider，请换一个 id 再导入`);
  const dir = agentDir();
  const file = path.join(dir, "models.json");
  const current = readJsonDoc(file, { providers: {} });
  const overwrote = isRecord(current.doc.providers) && isRecord(current.doc.providers[wanted]);
  const overwrite = body.overwrite === true;
  if (overwrote && !overwrite) throw new Error(`本机已有同名 provider：${wanted}`);
  const { nextDoc } = mergeProviderShareIntoModelsDoc(current.doc, payload, wanted, overwrite);
  writeModelsFile(file, current, nextDoc);
  return { id: wanted, target: "models.json", overwrote };
}

/** 给导入确认弹层算同名冲突：models.json 里已有的自定义 id + pi 内置 id。 */
export async function localShareContext(cli: string): Promise<{ ids: string[]; builtinIds: string[] }> {
  const dir = agentDir();
  const doc = readJsonDoc(path.join(dir, "models.json"), { providers: {} }).doc;
  const ids = isRecord(doc.providers) ? Object.keys(doc.providers) : [];
  const builtinIds = [...(await listBuiltinProviderIds(cli))];
  return { ids, builtinIds };
}
