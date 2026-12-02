/**
 * 终端在壳里（#813 A）：脑这一侧的 Terminals 只是个遥控器。
 *
 * 方法名和 terminal.ts 的 Terminals 一一对应，读操作（open / history / list）走 ask 等壳的
 * 应答，写操作（input / resize / close）单向发出去。data / exit 是壳主动推来的推送，
 * 由 index.ts 接线（RemoteTerminals.reattach）转成页面的 broadcast。
 *
 * RemoteTerminals 惰性取 brainLink()：它比连接本身先创建（module 顶层），连上之前
 * 所有调用都会失败，这是预期的 —— 有壳模式下页面本来也要等壳就绪才连得进来。
 */
import type { OpenedTerm, ShellChoice, TermHooks, TermMeta, TermOpenSpec } from "./terminal.ts";
import { brainLink } from "./brainlink.ts";

/** 脑侧的终端接口：本机实现（Terminals）与遥控器（RemoteTerminals）都满足它。
 * 读操作的结果可能是裸值也可能是 Promise（有壳时答案在壳那边）；调用方一律 await。 */
type OpenResult = OpenedTerm | { error: string; errCode?: string; errParams?: Record<string, unknown> };

export interface TerminalsLike {
  open(opts?: TermOpenSpec): OpenResult | Promise<OpenResult>;
  openAdmin(opts?: TermOpenSpec): OpenResult | Promise<OpenResult>;
  history(id: string): string | null | Promise<string | null>;
  describe(id: string): TermMeta | null | Promise<TermMeta | null>;
  list(): OpenedTerm[] | Promise<OpenedTerm[]>;
  shells(): Pick<ShellChoice, "id" | "label">[] | Promise<Pick<ShellChoice, "id" | "label">[]>;
  write(id: string, data: string): boolean;
  resize(id: string, cols: number, rows: number): void;
  close(id: string): boolean;
  /** 停掉 AI 标签的命令、保留标签（#815）。 */
  kill(id: string): boolean;
  /** 作废某个会话的管理员授权（#816）。 */
  dropAdmin(owner: string): void;
  closeAll(): void;
}

/** 壳回的 term-open-failed 带 errCode（brainlink 挂在 Error 上）：还原成和本机一样的失败值。 */
function openFailure(err: unknown): OpenResult {
  const e = err as Error & { errCode?: unknown; errParams?: unknown };
  if (typeof e?.errCode !== "string") throw err;
  return {
    error: e.message,
    errCode: e.errCode,
    ...(e.errParams && typeof e.errParams === "object" ? { errParams: e.errParams as Record<string, unknown> } : {}),
  };
}

export class RemoteTerminals {
  private readonly hooks: TermHooks;
  /** 稳定的订阅者：换脑（新的 BrainLink）之后由 reattach 挂到新 link 上。 */
  private readonly watcher = {
    onData: (id: string, data: string) => this.hooks.onData(id, data),
    onExit: (id: string, code: number) => this.hooks.onExit(id, code),
    onGone: (id: string) => this.hooks.onGone?.(id),
  };

  constructor(hooks: TermHooks) {
    this.hooks = hooks;
  }

  /** 页面重连 / 换脑后重新接推送：把订阅挂到当前那条 link 上。 */
  reattach(): void {
    brainLink()?.watchTerm(this.watcher);
  }

  async open(
    opts: TermOpenSpec = {},
  ): Promise<OpenedTerm | { error: string; errCode?: string; errParams?: Record<string, unknown> }> {
    try {
      return (await this.mustLink().termOpen({ ...(opts as Record<string, unknown>) }, false)).opened;
    } catch (err) {
      return openFailure(err);
    }
  }

  async openAdmin(
    opts: TermOpenSpec = {},
  ): Promise<OpenedTerm | { error: string; errCode?: string; errParams?: Record<string, unknown> }> {
    try {
      return (await this.mustLink().termOpen({ ...(opts as Record<string, unknown>) }, true)).opened;
    } catch (err) {
      return openFailure(err);
    }
  }

  async history(id: string): Promise<string | null> {
    return (await this.mustLink().termHistory(id)).data;
  }

  async describe(id: string): Promise<TermMeta | null> {
    return (await this.mustLink().termHistory(id)).meta;
  }

  async list(): Promise<OpenedTerm[]> {
    return (await this.mustLink().termList()).items;
  }

  async shells(): Promise<Pick<ShellChoice, "id" | "label">[]> {
    return (await this.mustLink().termList()).shells;
  }

  write(id: string, data: string): boolean {
    return brainLink()?.termInput(id, data) ?? false;
  }

  resize(id: string, cols: number, rows: number): void {
    brainLink()?.termResize(id, cols, rows);
  }

  close(id: string): boolean {
    return brainLink()?.termClose(id) ?? false;
  }

  kill(id: string): boolean {
    return brainLink()?.termKill(id) ?? false;
  }

  dropAdmin(owner: string): void {
    brainLink()?.termAdminDrop(owner);
  }

  closeAll(): void {
    // 换脑（retire）不该关终端：终端活在壳里，新脑接手接着用。只有单进程模式（没有壳）
    // 才由 index.ts 的 shutdown 自己关；这里永远什么都不做。
  }

  private mustLink(): NonNullable<ReturnType<typeof brainLink>> {
    const link = brainLink();
    if (!link) throw new Error("没有壳连接：终端归壳持有（#813 A）");
    return link;
  }
}
