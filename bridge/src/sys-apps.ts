import type http from "node:http";
import { handleMeal } from "./meal.ts";
import { handleRms } from "./rms.ts";

/** 本机管理里自成一套的公司系统（`/api/sys/<名字>*`）。返回 true 表示归它们管。 */
export async function handleSysApps(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  publicReq: boolean,
): Promise<boolean> {
  return (await handleRms(req, res, url, publicReq)) || (await handleMeal(req, res, url, publicReq));
}
