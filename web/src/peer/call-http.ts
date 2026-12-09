import { tr } from "../i18n/index.ts";

export interface CallHttpError extends Error {
  status?: number;
}

export const POST = async <T>(url: string, body?: unknown): Promise<T> => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    const err = new Error(data.error ?? `HTTP ${res.status}`) as CallHttpError;
    err.status = res.status;
    throw err;
  }
  return data;
};

export const GET = async <T>(url: string): Promise<T> => {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
};

export function callStatusText(state?: string): string {
  if (state === "dnd") return tr("对方勿扰");
  if (state === "busy") return tr("对方正在通话中");
  if (state === "declined" || state === "missed") return tr("对方未接听");
  return tr("通话已结束");
}
