/**
 * 随手问输入框「提示词模板」的桥侧存取（#1123）。
 *
 * 存桥状态目录 `scratch-prompts.json`：重启 / 热部署不丢、跨浏览器一致。
 * 只接 `scratch.prompts.*` 帧，由 `ScratchShot.handleFrame` 转调（`index.ts` 不增行）。
 * 公网隧道连接（`ctx.publicReq`）：`get` 给列表，增 / 改 / 删 / 恢复一律拒绝且不触发 stepup。
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  MAX_TEMPLATES,
  defaultPromptTemplates,
  parsePromptTemplatesFile,
  validateTemplateInput,
  type PromptTemplate,
} from "./scratch-prompts-protocol.ts";

export interface PromptTemplatesFrameCtx {
  send: (payload: Record<string, unknown>) => void;
  requireStepUp: () => Promise<boolean>;
  publicReq?: boolean;
}

export interface PromptTemplatesHost {
  file: string;
  log: (line: string) => void;
  /** 广播给所有本机页面（非 publicReq）。 */
  broadcastLocal: (payload: Record<string, unknown>) => void;
}

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class ScratchPromptTemplates {
  private items: PromptTemplate[] | null = null;
  private readonly host: PromptTemplatesHost;

  constructor(host: PromptTemplatesHost) {
    this.host = host;
  }

  private load(): PromptTemplate[] {
    if (this.items !== null) return this.items;
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.host.file, "utf8"));
      this.items = parsePromptTemplatesFile(raw) ?? defaultPromptTemplates((i) => `builtin-${i + 1}-${randomUUID()}`);
    } catch {
      this.items = defaultPromptTemplates((i) => `builtin-${i + 1}-${randomUUID()}`);
    }
    return this.items;
  }

  private persist(): void {
    const items = this.load();
    try {
      fs.mkdirSync(path.dirname(this.host.file), { recursive: true });
      fs.writeFileSync(this.host.file, `${JSON.stringify(items, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      this.host.log(`scratch-prompts: 模板写盘失败（${this.host.file}）：${reason(err)}`);
    }
  }

  private snapshot(): Record<string, unknown> {
    return { type: "scratch.prompts", items: this.load().map((t) => ({ ...t })) };
  }

  private reject(ctx: PromptTemplatesFrameCtx, code: string, action: string): void {
    ctx.send({ type: "scratch.prompts.error", code, action });
  }

  private commit(ctx: PromptTemplatesFrameCtx): void {
    this.persist();
    this.host.broadcastLocal(this.snapshot());
    ctx.send(this.snapshot());
  }

  async handleFrame(rawMsg: unknown, ctx: PromptTemplatesFrameCtx): Promise<boolean> {
    const msg = rawMsg && typeof rawMsg === "object" ? (rawMsg as Record<string, unknown>) : {};
    const type = typeof msg.type === "string" ? msg.type : "";
    // 先认白名单帧：未知的 scratch.prompts.* 直接放行给别的模块，不触发多余的 step-up 弹框。
    const isWrite =
      type === "scratch.prompts.add" ||
      type === "scratch.prompts.update" ||
      type === "scratch.prompts.delete" ||
      type === "scratch.prompts.reset";
    if (type !== "scratch.prompts.get" && !isWrite) return false;

    if (type === "scratch.prompts.get") {
      ctx.send(this.snapshot());
      return true;
    }
    if (ctx.publicReq) {
      this.reject(ctx, "public-forbidden", type);
      return true;
    }
    if (!(await ctx.requireStepUp())) return true;

    this.handleWrite(type, msg, ctx);
    return true;
  }

  private handleWrite(type: string, msg: Record<string, unknown>, ctx: PromptTemplatesFrameCtx): void {
    const items = this.load();
    if (type === "scratch.prompts.add") {
      if (items.length >= MAX_TEMPLATES) {
        this.reject(ctx, "too-many", type);
        return;
      }
      const checked = validateTemplateInput(msg.title, msg.text);
      if (!checked.ok) {
        this.reject(ctx, checked.code, type);
        return;
      }
      items.push({ id: randomUUID(), title: checked.title, text: checked.text });
      this.commit(ctx);
      return;
    }
    if (type === "scratch.prompts.update") {
      const id = typeof msg.id === "string" ? msg.id : "";
      const target = items.find((item) => item.id === id);
      // 未知 id 静默 no-op：与 delete 对未知 id 的宽容一致，不新增错误码。
      if (!target) return;
      const checked = validateTemplateInput(msg.title, msg.text);
      if (!checked.ok) {
        this.reject(ctx, checked.code, type);
        return;
      }
      target.title = checked.title;
      target.text = checked.text;
      this.commit(ctx);
      return;
    }
    if (type === "scratch.prompts.delete") {
      const id = typeof msg.id === "string" ? msg.id : "";
      this.items = items.filter((item) => item.id !== id);
      this.commit(ctx);
      return;
    }
    this.items = defaultPromptTemplates((i) => `default-${i + 1}-${randomUUID()}`);
    this.commit(ctx);
  }
}
