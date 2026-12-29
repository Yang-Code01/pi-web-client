// 子代理是另起的 pi 子进程，拿不到桥用 `-e` 带给主会话的扩展（D647）。
// pi-subagents 的「宿主必带扩展」登记表是进程内全局的，这里调它的官方入口登记一下。
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** 没装 pi-subagents、或它拒绝登记：什么都不做 —— 不能因此让主会话起不来。返回撤销函数。 */
export async function requireInSubagents(sessionManager, id, extensionPath) {
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  const api = join(agentDir, "npm", "node_modules", "pi-subagents", "bundle", "required-child-extensions.js");
  const handles = [];
  const dispose = () => handles.splice(0).forEach((h) => h.dispose());
  if (!existsSync(api)) return dispose;
  try {
    const { registerRequiredChildExtensions } = await import(pathToFileURL(api).href);
    // 前台子代理按会话 id 查，后台的按会话文件路径查。
    for (const sessionId of new Set([sessionManager.getSessionId(), sessionManager.getSessionFile()])) {
      if (!sessionId) continue;
      handles.push(registerRequiredChildExtensions({ sessionId, extensions: [{ id, path: extensionPath }] }));
    }
  } catch (err) {
    console.error(`子代理扩展登记失败：${err.message}`);
  }
  return dispose;
}
