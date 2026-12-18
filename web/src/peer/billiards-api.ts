/** 中八面板的 HTTP 小工具：统一 JSON 请求与回包解包。 */
import { tr } from "../i18n/index.ts";
import type { BilliardsWireState } from "./billiards-shared.ts";

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}

export interface ApiReply {
  status: number;
  data: unknown;
}

export function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
export function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}
export function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
export function stateOf(data: unknown): BilliardsWireState | null {
  const s = rec(data).state;
  return s && typeof s === "object" ? (s as BilliardsWireState) : null;
}
export function errText(data: unknown): string {
  return str(rec(data).error);
}

export async function billiardsApi(path: string, body?: unknown): Promise<ApiReply> {
  try {
    const res = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data: unknown = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } catch {
    return { status: 0, data: { error: tr("连不上本机的内网通") } };
  }
}
