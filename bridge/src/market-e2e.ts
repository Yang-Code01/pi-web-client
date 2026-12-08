/**
 * `type: "e2e"` 的那一段市场逻辑（D555）：公告里的索引对象、发布取包、装进用例库、卸载。
 *
 * 为什么单独一个模块：`market-lan.ts` 登记在 `size-budget.json` 里只许变小，而这段是
 * 「另一种包类型」的完整分派（发布 / 安装 / 卸载 + 索引对象收口），塞回去会把那个文件撑大。
 *
 * 落盘仍归用例库自己的存储（`bridge/src/e2e/store.ts`，D553）：这里只负责把 zip 变成
 * `<state>/e2e/<组>/<用例>/` 下的文件，名字合法性沿用 `checkName`（D554：名字就是身份）。
 */
import fs from "node:fs";
import path from "node:path";
import { readJson } from "./paths.ts";
import { caseDir, checkName } from "./e2e/model.ts";
import { e2eRoot, saveCase } from "./e2e/store.ts";
import { extractPayload, writePayload, zipDirectory } from "./market-zip.ts";

/**
 * `type: "e2e"` 公告里的那个**可选** `e2e` 子对象（D555 / 协议 §6）：只为了让「没装也能浏览」。
 * 落盘以 zip 里的 `case.json` 为准，它不是权威。
 */
export interface MarketE2e {
  group: string;
  name: string;
  command: string;
  expect: string;
  cwd: string;
  jira: string;
}

function str(v: unknown, max = 2000): string {
  if (typeof v !== "string") return "";
  return v.length > max ? v.slice(0, max) : v;
}

export function normalizeE2e(raw: unknown): MarketE2e | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  return {
    group: str(o.group, 120),
    name: str(o.name, 120),
    command: str(o.command, 4000),
    expect: str(o.expect, 4000),
    cwd: str(o.cwd, 1000),
    jira: str(o.jira, 40),
  };
}

/** 发布时要的最小条目形状（`MarketItem` / `MarketRecord` 都满足它，省得两个模块互相 import）。 */
export interface E2eAnnouncedItem {
  id: string;
  name: string;
  category: string;
  e2e?: MarketE2e;
}

/**
 * 定位一条可发布的用例：组 / 用例由**桥**按名字找（页面不传路径，免得变成一条能读任意目录的通道）。
 * 名字不合法直接拒 —— 不做 slug 化（D554）。
 */
export function readE2eCase(group: string, name: string): { abs: string; e2e: MarketE2e } {
  const err = checkName("组", group) ?? checkName("用例", name);
  if (err) throw new Error(err);
  const abs = caseDir(e2eRoot(), group, name);
  if (!fs.existsSync(path.join(abs, "CASE.md"))) throw new Error("这条用例没有 CASE.md，发不了");
  const raw = readJson<Record<string, unknown>>(path.join(abs, "case.json"), {});
  return {
    abs,
    e2e: {
      group,
      name,
      command: str(raw?.command, 4000).trim(),
      expect: str(raw?.expect, 4000).trim(),
      cwd: str(raw?.cwd, 1000).trim(),
      jira: str(raw?.jira, 40).trim(),
    },
  };
}

/** payload 里唯一的那层「用例名」目录；平铺或混着多层时返回空串。 */
function payloadTop(files: Map<string, Uint8Array>): string {
  const tops = new Set([...files.keys()].map((k) => (k.includes("/") ? k.split("/")[0] : "")));
  if (tops.size !== 1) return "";
  for (const t of tops) return t;
  return "";
}

/** 非空白的第一个；全空时给空串。名字候选链用它，少几层 `||`。 */
function firstFilled(...vals: (string | undefined)[]): string {
  for (const v of vals) if (v?.trim()) return v.trim();
  return "";
}

/** `category` 是发布者自由填的字符串（`公司/售后/Jira`，D552）：当组名兜底时只取第一段。 */
function firstSegment(s: string | undefined): string {
  return String(s ?? "")
    .split("/")[0]
    .trim();
}

/** 去掉 payload 里那层用例名目录前缀。 */
function stripTop(files: Map<string, Uint8Array>, prefix: string): Map<string, Uint8Array> {
  if (!prefix) return files;
  const out = new Map<string, Uint8Array>();
  for (const [rel, data] of files) out.set(rel.startsWith(prefix) ? rel.slice(prefix.length) : rel, data);
  return out;
}

/** 把一条用例打成市场包（`payload/<用例名>/**`）并推导公告字段（D555）。 */
export function packE2eCase(
  group: string,
  name: string,
): { zip: Buffer<ArrayBufferLike>; supplied: Record<string, unknown> } {
  const one = readE2eCase(group, name);
  return {
    zip: zipDirectory(one.abs, `payload/${one.e2e.name}/`),
    supplied: {
      delivery: "archive",
      type: "e2e",
      name: one.e2e.name,
      description: one.e2e.expect,
      category: one.e2e.group,
      e2e: one.e2e,
    },
  };
}

/**
 * 装一条回归用例：payload 里可能带一层用例名目录，也可能平铺。
 * 组名取公告的 `e2e.group`，退到 `category`，再退到「未分组」。
 */
export function installE2eCase(item: E2eAnnouncedItem, zip: Buffer): string {
  const files = extractPayload(zip);
  if (!files.size) throw new Error("payload/ 里没有文件");
  const top = payloadTop(files);
  const group = firstFilled(item.e2e?.group, firstSegment(item.category)) || "未分组";
  const name = firstFilled(top, item.e2e?.name, item.name, item.id);
  const err = checkName("组", group) ?? checkName("用例", name);
  if (err) throw new Error(err);
  const abs = path.join(e2eRoot(), group, name);
  fs.rmSync(abs, { recursive: true, force: true });
  writePayload(stripTop(files, top ? `${top}/` : ""), abs);
  // 目录名就是身份：把 case.json 里的组名 / 用例名改齐（缺正文时 store 会补骨架）。
  saveCase({ group, name });
  return abs;
}

/** 撤掉一条装的用例：只动用例库根下面那一条；组空了顺手收掉（D554：没有空组）。 */
export function removeE2eCase(dir: string | null | undefined): void {
  const root = path.resolve(e2eRoot());
  const abs = path.resolve(String(dir ?? ""));
  if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) return;
  fs.rmSync(abs, { recursive: true, force: true });
  const groupDir = path.dirname(abs);
  if (groupDir !== root && fs.existsSync(groupDir) && !fs.readdirSync(groupDir).length)
    fs.rmSync(groupDir, { recursive: true, force: true });
}
