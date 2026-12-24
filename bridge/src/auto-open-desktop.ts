/**
 * 待答自动呼出的薄桌面 IO 适配（#1117）。
 *
 * 生产 `focusWindow` 调 T2 的一次性窗口置前脚本 `focusBrowserWindow`（非 Windows 直接返回 false 走深链）。
 * 测试专用缝（环境变量 `PI_WEB_AUTO_OPEN_TEST_LOG` 非空时启用，CI 绝不弹真浏览器）：
 * - `openPage` 只往 JSONL 记录 `{ t: "open", url }`；
 * - `focusWindow` 往 JSONL 记录 `{ t: "focus", itemId, sessionId }`，按控制文件
 *   （`PI_WEB_AUTO_OPEN_TEST_CONTROL`，JSON `{ focusResult?: boolean, focusDelayMs?: number }`）
 *   延迟后返回配置的 `focusResult`（默认 false）。
 */
import fs from "node:fs";
import path from "node:path";
import { openPage } from "./openbrowser.ts";
import { focusBrowserWindow, parseWindowTitlePrefix } from "./auto-open-focus.ts";
import type { AutoOpenClient, AutoOpenFocusHint, AutoOpenHost } from "./auto-open.ts";
import { statePath } from "./paths.ts";
import { anyLocalPresent, lastPresentAt } from "./presence.ts";

interface TestControl {
  focusResult?: boolean;
  focusDelayMs?: number;
}

function readControl(file: string | undefined): TestControl {
  if (!file) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as TestControl;
  } catch {
    return {};
  }
}

function appendJsonl(file: string, record: Record<string, unknown>): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  } catch {
    /* 测试记录写失败不拖垮桥 */
  }
}

/** 桥默认 `openPage`：启用测试记录缝时只落记录不开真浏览器。 */
export function autoOpenPageUrl(url: string): void {
  const logFile = (process.env.PI_WEB_AUTO_OPEN_TEST_LOG ?? "").trim();
  if (logFile) {
    appendJsonl(logFile, { t: "open", url });
    return;
  }
  openPage(url);
}

/** 桥默认 `focusWindow`：测试缝可控延迟与返回值；生产调 T2 的一次性 Windows 置前脚本。 */
export async function autoOpenFocusWindow(hint: AutoOpenFocusHint): Promise<boolean> {
  const logFile = (process.env.PI_WEB_AUTO_OPEN_TEST_LOG ?? "").trim();
  if (!logFile) return focusBrowserWindow({ windowTitlePrefix: parseWindowTitlePrefix() });
  const controlFile = (process.env.PI_WEB_AUTO_OPEN_TEST_CONTROL ?? "").trim();
  const before = readControl(controlFile);
  const delayMs = Math.max(0, Number(before.focusDelayMs ?? 0) || 0);
  if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  const after = readControl(controlFile);
  appendJsonl(logFile, { t: "focus", itemId: hint.itemId, sessionId: hint.sessionId, delayMs });
  return after.focusResult === true;
}

/** 组装桥端 AutoOpenHost（放独立模块，避免 index.ts 超 size-budget）。 */
export function createAutoOpenDesktopHost(deps: {
  pagePort: () => number;
  isMuted: (sid: string) => boolean;
  canOpenSession: (sid: string) => boolean;
  isItemStillPending: (sid: string, id: string) => boolean;
  sessionName: (sid: string) => string | undefined;
  clients: () => readonly AutoOpenClient[];
  isLocalClient: (c: AutoOpenClient) => boolean;
  send: (c: AutoOpenClient, frame: Record<string, unknown>) => void;
  broadcast: (frame: Record<string, unknown>) => void;
}): AutoOpenHost {
  return {
    configFile: statePath("auto-open.json"),
    pagePort: deps.pagePort,
    openPage: autoOpenPageUrl,
    focusWindow: autoOpenFocusWindow,
    isMuted: deps.isMuted,
    canOpenSession: deps.canOpenSession,
    isItemStillPending: deps.isItemStillPending,
    sessionName: deps.sessionName,
    clients: deps.clients,
    isLocalClient: deps.isLocalClient,
    anyLocalPresent,
    lastPresentAt,
    send: deps.send,
    broadcast: deps.broadcast,
    forceDisabled: process.env.PI_WEB_AUTO_OPEN === "0",
  };
}
