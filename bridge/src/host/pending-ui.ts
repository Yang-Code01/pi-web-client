/**
 * 壳里等回答的 extension_ui_request（问卷 / 审批）：换脑后由新脑重放，页面上的表单不能凭空消失（D407）。
 * 从 `host.ts` 拆出来（#1068）—— 那份文件有行数棘轮，顺手把这块内聚逻辑收成一类。
 */
const AWAITED_UI_METHODS = new Set(["select", "confirm", "input", "editor"]);

/** 解析一行 JSON 对象；不是对象 / 不是 JSON → null。字段一律逐层判型，不拿 unknown 直接当 any 用。 */
function parseObject(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 从已解析的一帧里取 id：不是字符串 → 空串。 */
function idOf(msg: Record<string, unknown> | null): string {
  return typeof msg?.id === "string" ? msg.id : "";
}

/** 从一帧 extension_ui_request 里取 id：同一张表单可能同时躺在未确认窗口和 pendingUi 里。 */
function uiIdOf(line: string): string {
  if (!line.includes('"extension_ui_request"')) return "";
  return idOf(parseObject(line));
}

export class PendingUi {
  private readonly boxes = new Map<string, Map<string, string>>();

  /**
   * 记下一条还没答的 extension_ui_request（按 id 去重；同一条被重放多少次都只有一份）。
   * 只记等回答的对话类（select / confirm / input / editor）：notify / setStatus / setWidget /
   * setTitle / set_editor_text 永远不会有 extension_ui_response 来消掉它，记下来只会越攒越多：
   * 长会话里上万条播报帧把 attach 的回帧撑到控制通道吞不下，接管一律「壳 attached 超时」。
   */
  remember(sessionId: string, line: string): void {
    const msg = parseObject(line);
    const id = idOf(msg);
    if (!id) return;
    const method = typeof msg?.method === "string" ? msg.method : "";
    if (!AWAITED_UI_METHODS.has(method)) return;
    let box = this.boxes.get(sessionId);
    if (!box) {
      box = new Map();
      this.boxes.set(sessionId, box);
    }
    box.set(id, line);
  }

  /** 脑把回答写回 stdin 了：这条不用再重放。 */
  forget(sessionId: string, data: string): void {
    const box = this.boxes.get(sessionId);
    if (!box?.size || !data.includes('"extension_ui_response"')) return;
    for (const raw of data.split("\n")) {
      if (!raw.includes('"extension_ui_response"')) continue;
      const msg = parseObject(raw);
      const id = idOf(msg);
      if (id) box.delete(id);
    }
  }

  /** 换脑交接：老脑死前没 ack 的问卷里，还没在未确认窗口里的那几条。 */
  carried(sessionId: string, replayedLines: string[]): string[] {
    const replayed = new Set(replayedLines.map(uiIdOf).filter(Boolean));
    return [...(this.boxes.get(sessionId)?.values() ?? [])].filter((line) => {
      const id = uiIdOf(line);
      return !id || !replayed.has(id);
    });
  }

  delete(sessionId: string): void {
    this.boxes.delete(sessionId);
  }
}
