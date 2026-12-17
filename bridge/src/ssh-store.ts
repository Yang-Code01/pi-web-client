/**
 * SSH 服务器清单与凭据（`<state>/ssh/`）。
 *
 * - 三台 AI 推理服务器写死在这里（与 `ai-study/gpu_monitor_20261201_v2` 的固定清单一致）：
 *   它们带 `monitor: true`，只有它们在 SSH 对话框里有「监视」子页；不可删除。
 * - 用户自己加的服务器落 `servers.json`；密码 / sudo 密码走 `dpapi.ts` 的 secret 文件
 *   （Windows DPAPI，其余平台 0600 明文），回给页面的视图永远只有 `has*` 标记。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { readSecret, removeSecret, writeSecret } from "./dpapi.ts";
import { readJsonChecked, statePath, writeJson } from "./paths.ts";

export type SshOs = "linux" | "windows" | "auto";
export type SshAuth = "password" | "key";

export interface SshCustomCommand {
  id: string;
  label: string;
  cmd: string;
  confirm: boolean;
}

export interface SshServerView {
  id: string;
  name: string;
  label: string;
  user: string;
  host: string;
  port: number;
  os: SshOs;
  monitor: boolean;
  auth: SshAuth;
  keyPath: string;
  hasPassword: boolean;
  hasSudoPassword: boolean;
  /** 每台服务器的自定义命令（存在 `ssh/commands.json`，写死的 AI 服务器也能加）。 */
  commands?: SshCustomCommand[];
  kind?: string;
  logPath?: string;
  modelUrl?: string;
  modelKind?: string;
}

export interface SshServerInput {
  id?: string;
  name?: string;
  label?: string;
  host?: string;
  user?: string;
  port?: number;
  os?: SshOs;
  auth?: SshAuth;
  keyPath?: string;
  password?: string;
  sudoPassword?: string;
  clearPassword?: boolean;
  clearSudoPassword?: boolean;
}

export interface SshCredentials {
  password: string;
  sudoPassword: string;
}

export class SshStoreError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** 写死的三台 AI 服务器（与参考工具 `monitor.py` 的 SERVERS 一致）。 */
const AI_SERVERS: readonly SshServerView[] = [
  {
    id: "ai-33",
    name: "172.28.1.33",
    label: "AI 推理",
    user: "root",
    host: "172.28.1.33",
    port: 22,
    os: "linux",
    monitor: true,
    auth: "key",
    keyPath: "~/.ssh/gpu_monitor_key",
    hasPassword: false,
    hasSudoPassword: false,
    kind: "ninfer",
    logPath: "/root/ninfer.log",
    modelUrl: "http://127.0.0.1:8000",
    modelKind: "ninfer",
  },
  {
    id: "ai-73",
    name: "172.28.1.73",
    label: "AI 推理",
    user: "ubuntu",
    host: "172.28.1.73",
    port: 22,
    os: "linux",
    monitor: true,
    auth: "key",
    keyPath: "~/.ssh/gpu_monitor_key",
    hasPassword: false,
    hasSudoPassword: false,
    kind: "ninfer",
    logPath: "/home/ubuntu/ninfer.log",
    modelUrl: "http://127.0.0.1:8000",
    modelKind: "ninfer",
  },
  {
    id: "ai-192",
    name: "10.6.2.192",
    label: "AI 推理",
    user: "ubuntu",
    host: "10.6.2.192",
    port: 22,
    os: "linux",
    monitor: true,
    auth: "key",
    keyPath: "~/.ssh/gpu_monitor_key",
    hasPassword: false,
    hasSudoPassword: false,
    kind: "strata",
    logPath: "/home/ubuntu/strata/server-iq3_s.log",
    modelUrl: "http://127.0.0.1:8000",
    modelKind: "strata",
  },
];

interface StoredFile {
  servers?: unknown;
}

const serverFile = (): string => statePath("ssh", "servers.json");
const commandsFile = (): string => statePath("ssh", "commands.json");
const secretFile = (id: string): string => statePath("ssh", "secrets", `${id}.json`);

function readCommandsMap(): Record<string, SshCustomCommand[]> {
  const one = readJsonChecked<{ commands?: unknown }>(commandsFile(), {});
  const raw = one.ok ? one.value.commands : null;
  if (!isRecord(raw)) return {};
  const out: Record<string, SshCustomCommand[]> = {};
  for (const [id, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const parsed = list.map(normalizeCommand).filter((c): c is SshCustomCommand => !!c);
    if (parsed.length) out[id] = parsed;
  }
  return out;
}

function writeCommandsMap(map: Record<string, SshCustomCommand[]>): void {
  writeJson(commandsFile(), { commands: map });
}

function normalizeCommand(raw: unknown): SshCustomCommand | null {
  if (!isRecord(raw) || typeof raw.id !== "string") return null;
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  const cmd = typeof raw.cmd === "string" ? raw.cmd.trim() : "";
  if (!label || !cmd) return null;
  return { id: raw.id, label, cmd, confirm: raw.confirm !== false };
}

function withCommands(s: SshServerView, map: Record<string, SshCustomCommand[]>): SshServerView {
  return { ...cloneView(s), commands: (map[s.id] ?? []).map((c) => ({ ...c })) };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function asOs(v: unknown, fallback: SshOs): SshOs {
  return v === "linux" || v === "windows" || v === "auto" ? v : fallback;
}

function asAuth(v: unknown, fallback: SshAuth): SshAuth {
  return v === "password" || v === "key" ? v : fallback;
}

function normalizeStored(raw: unknown): SshServerView | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.host !== "string") return null;
  const port = Number(raw.port);
  return {
    id: raw.id,
    name: typeof raw.name === "string" ? raw.name : raw.host,
    label: typeof raw.label === "string" ? raw.label : "",
    user: typeof raw.user === "string" ? raw.user : "",
    host: raw.host,
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 22,
    os: asOs(raw.os, "auto"),
    monitor: false,
    auth: asAuth(raw.auth, "password"),
    keyPath: typeof raw.keyPath === "string" ? raw.keyPath : "",
    hasPassword: raw.hasPassword === true,
    hasSudoPassword: raw.hasSudoPassword === true,
  };
}

function readStored(): SshServerView[] {
  const one = readJsonChecked<StoredFile>(serverFile(), {});
  if (!one.ok || !Array.isArray(one.value.servers)) return [];
  return one.value.servers.map(normalizeStored).filter((s): s is SshServerView => !!s);
}

function writeStored(servers: SshServerView[]): void {
  writeJson(serverFile(), { servers });
}

function cloneView(s: SshServerView): SshServerView {
  return { ...s };
}

function findServer(id: string): SshServerView | null {
  return AI_SERVERS.find((s) => s.id === id) ?? readStored().find((s) => s.id === id) ?? null;
}

export function listSshServers(): SshServerView[] {
  const map = readCommandsMap();
  return [...AI_SERVERS, ...readStored()].map((s) => withCommands(s, map));
}

export function getSshServer(id: string): SshServerView | null {
  const found = findServer(id);
  return found ? withCommands(found, readCommandsMap()) : null;
}

export function listSshCommands(serverId: string): SshCustomCommand[] {
  return getSshServer(serverId)?.commands ?? [];
}

export function saveSshCommand(
  serverId: string,
  input: { id?: string; label?: string; cmd?: string; confirm?: boolean },
): SshCustomCommand {
  if (!findServer(serverId)) throw new SshStoreError("missing", "找不到这台服务器");
  const label = (input.label ?? "").trim();
  const cmd = (input.cmd ?? "").trim();
  if (!label || !cmd) throw new SshStoreError("invalid", "请填命令名称和命令");
  const map = readCommandsMap();
  const list = map[serverId] ?? [];
  const at = input.id ? list.findIndex((c) => c.id === input.id) : -1;
  if (input.id && at < 0) throw new SshStoreError("missing", "找不到这条命令");
  const rec: SshCustomCommand = {
    id: at >= 0 ? list[at].id : crypto.randomUUID(),
    label,
    cmd,
    confirm: input.confirm !== false,
  };
  if (at >= 0) list[at] = rec;
  else list.push(rec);
  map[serverId] = list;
  writeCommandsMap(map);
  return { ...rec };
}

export function deleteSshCommand(serverId: string, id: string): void {
  const map = readCommandsMap();
  const list = map[serverId] ?? [];
  const next = list.filter((c) => c.id !== id);
  if (next.length === list.length) return;
  if (next.length) map[serverId] = next;
  else delete map[serverId];
  writeCommandsMap(map);
}

async function readSecretJson(id: string): Promise<SshCredentials> {
  let raw: { secret: string } | null;
  try {
    raw = await readSecret(secretFile(id));
  } catch {
    raw = null;
  }
  if (!raw) return { password: "", sudoPassword: "" };
  try {
    const parsed = JSON.parse(raw.secret) as { password?: unknown; sudoPassword?: unknown };
    return {
      password: typeof parsed.password === "string" ? parsed.password : "",
      sudoPassword: typeof parsed.sudoPassword === "string" ? parsed.sudoPassword : "",
    };
  } catch {
    return { password: "", sudoPassword: "" };
  }
}

export async function readSshCredentials(id: string): Promise<SshCredentials | null> {
  if (!findServer(id)) return null;
  return readSecretJson(id);
}

async function writeCredentials(id: string, cred: SshCredentials): Promise<void> {
  if (!cred.password && !cred.sudoPassword) {
    removeSecret(secretFile(id));
    return;
  }
  await writeSecret(secretFile(id), JSON.stringify(cred));
}

function validateInput(input: SshServerInput): void {
  const host = (input.host ?? "").trim();
  const user = (input.user ?? "").trim();
  if (!host) throw new SshStoreError("invalid", "请填服务器地址");
  if (!user) throw new SshStoreError("invalid", "请填用户名");
  if (input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)) {
    throw new SshStoreError("invalid", "端口要在 1–65535 之间");
  }
}

function mergeCredentials(input: SshServerInput, prev: SshCredentials): SshCredentials {
  const next: SshCredentials = { ...prev };
  if (typeof input.password === "string" && input.password !== "") next.password = input.password;
  if (typeof input.sudoPassword === "string" && input.sudoPassword !== "") next.sudoPassword = input.sudoPassword;
  if (input.clearPassword) next.password = "";
  if (input.clearSudoPassword) next.sudoPassword = "";
  return next;
}

function pickName(input: SshServerInput, existing: SshServerView | null, host: string): string {
  const raw = input.name ?? existing?.name ?? host;
  return raw.trim() || host;
}

function pickUser(input: SshServerInput, existing: SshServerView | null): string {
  return (input.user ?? existing?.user ?? "").trim();
}

function pickAuth(input: SshServerInput, existing: SshServerView | null, keyPath: string): SshAuth {
  const fallback = existing?.auth ?? (keyPath ? "key" : "password");
  return asAuth(input.auth, fallback);
}

function pickOs(input: SshServerInput, existing: SshServerView | null): SshOs {
  return asOs(input.os, existing?.os ?? "auto");
}

function buildRecord(input: SshServerInput, existing: SshServerView | null, cred: SshCredentials): SshServerView {
  const host = (input.host ?? existing?.host ?? "").trim();
  const keyPath = (input.keyPath ?? existing?.keyPath ?? "").trim();
  return {
    id: existing?.id ?? crypto.randomUUID(),
    name: pickName(input, existing, host),
    label: (input.label ?? existing?.label ?? "").trim(),
    user: pickUser(input, existing),
    host,
    port: input.port ?? existing?.port ?? 22,
    os: pickOs(input, existing),
    monitor: false,
    auth: pickAuth(input, existing, keyPath),
    keyPath,
    hasPassword: cred.password !== "",
    hasSudoPassword: cred.sudoPassword !== "",
  };
}

export async function saveSshServer(input: SshServerInput): Promise<SshServerView> {
  if (input.id && AI_SERVERS.some((s) => s.id === input.id)) {
    throw new SshStoreError("monitored", "三台 AI 服务器是写死的，不能改");
  }
  validateInput(input);
  const stored = readStored();
  const at = input.id ? stored.findIndex((s) => s.id === input.id) : -1;
  if (input.id && at < 0) throw new SshStoreError("missing", "找不到这台服务器");
  const existing = at >= 0 ? stored[at] : null;
  const prev = existing
    ? await readSecretJson(existing.id).catch(() => ({ password: "", sudoPassword: "" }))
    : { password: "", sudoPassword: "" };
  const cred = mergeCredentials(input, prev);
  const record = buildRecord(input, existing, cred);
  if (record.id) await writeCredentials(record.id, cred);
  if (at >= 0) stored[at] = record;
  else stored.push(record);
  writeStored(stored);
  return cloneView(record);
}

export function deleteSshServer(id: string): Promise<void> {
  if (AI_SERVERS.some((s) => s.id === id)) {
    return Promise.reject(new SshStoreError("monitored", "三台 AI 服务器是写死的，不能删"));
  }
  const stored = readStored();
  const next = stored.filter((s) => s.id !== id);
  if (next.length !== stored.length) writeStored(next);
  if (fs.existsSync(secretFile(id))) removeSecret(secretFile(id));
  return Promise.resolve();
}
