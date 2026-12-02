/**
 * 设置 →「子代理」分页（#212 / #215）：盘里扫到的子代理、按全局 / 项目两份设置画开关，
 * 以及 billion-context 的 acp_delegate 配置（读失败整片给重试，保存失败保住表单）。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `SubagentsHost` 里；
 * `subagentsScan` 设置页导航的计数也读，所以留在 App；`subagents.*` 回包由 `handleMsg` 认领。
 */
import { type SettingsView } from "./settings-view.ts";
import { type SheetKind } from "./sheet-host.ts";
import { tr } from "./i18n/index.ts";
import { type AcpDelegatePatch, type AcpDelegateView } from "./subagents-acp.ts";
import { paintSubagentsPage, type SubagentScan } from "./subagents.ts";
import { type DepsReport } from "./api.ts";
import { type ModelInfo, type SessionState } from "./types.ts";
import { type ServerFrameType } from "./frames.ts";

export interface SubagentsHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  readonly deps: DepsReport | null;
  readonly depsAt: number;
  readonly depsLoading: boolean;
  loadDeps: (force: boolean) => void;
  readonly models: ModelInfo[];
  paintSettings: () => void;
  paintSettingsJson: (body: HTMLElement, view: SettingsView) => void;
  readonly session: SessionState | null;
  readonly settingsView: { global?: SettingsView; project?: SettingsView };
  subagentsScan: SubagentScan | null;
  flashSettings: (text: string, bad?: boolean) => void;
  /** 当前开着的面板种类（只在设置页开着时才重画）。 */
  sheetKind(): SheetKind | null;
  /** 设置页当前分页。 */
  settingsTab(): string;
}

export class SubagentsPage {
  private readonly host: SubagentsHost;

  constructor(host: SubagentsHost) {
    this.host = host;
  }

  private subagentsScanFor = "";

  private subagentsScope: "global" | "project" = "global";

  /**
   * #215 acp_delegate 那一半：写的是 billion-context 的配置文件，与上面 settingsView 无关。
   * `subagentsAcpLoadError` 是「连文件都没读到」（RPC 自己失败），与回包里的 `view.error`
   * （文件读不懂）分开存，前者时整片只剩错误 + 重试。
   */
  private subagentsAcp: AcpDelegateView | null = null;

  private subagentsAcpLoadError: { path: string; message: string } | null = null;

  private subagentsAcpSaveError: string | null = null;

  private subagentsAcpSaving = false;

  /**
   * `#212`：这一页只问一次盘 —— 进 tab 问，换出去再回来重问（文件可能刚在编辑器里改过）。
   * 扫盘是机器级的，和页内 global / project 开关无关，所以只在进 tab 时发。
   */
  requestSubagentsAgents(): void {
    const cwd = this.host.session?.cwd ?? "";
    this.subagentsScanFor = cwd;
    this.host.subagentsScan = null;
    this.host.send({ type: "subagents.agents", cwd: cwd || null });
  }

  /**
   * `#215`：acp_delegate 那一半写的是 billion-context 的配置文件，和 settings.json 不同一份，
   * 所以进 tab 时单独问一次；页内的 global / project 开关对它不生效。
   */
  requestSubagentsAcp(): void {
    this.subagentsAcpLoadError = null;
    this.host.send({ type: "subagents.acp.get" });
  }

  paintSubagents(body: HTMLElement): void {
    // 这一页要用「有没有装 billion-context」决定灰不灰；先进这里的人也得把答案拿到。
    if (!this.host.deps && !this.host.depsLoading && Date.now() - this.host.depsAt > 30_000) this.host.loadDeps(false);
    const cwd = this.host.session?.cwd ?? "";
    const scope = this.subagentsScope === "project" && cwd ? "project" : "global";
    const view = this.host.settingsView[scope];
    // 项目视图可能还是上一个会话的（view.cwd 不匹配），拿来当当前路径行就是抹谎。
    const ready = view && (scope === "global" || view.cwd === cwd) ? view : null;
    paintSubagentsPage(body, {
      scope,
      cwd,
      view: ready,
      scan: this.subagentsScanFor === cwd ? this.host.subagentsScan : null,
      models: this.host.models.map((model) => ({ provider: model.provider, id: model.id })),
      projectEnabled: Boolean(cwd),
      onScope: (next) => {
        this.subagentsScope = next;
        this.host.paintSettings();
      },
      onEditJson: () => {
        if (ready) this.host.paintSettingsJson(body, ready);
      },
      onSave: (patch) => {
        if (!ready) return;
        this.host.act(() =>
          this.host.send({ type: "settings.set", scope, ...(scope === "project" ? { cwd: ready.cwd } : {}), patch }),
        );
      },
      acp: {
        view: this.subagentsAcp,
        loadError: this.subagentsAcpLoadError,
        // 没装 billion-context 时这一区灰掉：开关存得下，但子代理不会注册 acp_delegate。
        providerInstalled: this.host.deps?.optional.find((o) => o.id === "acp")?.installed,
        providerSource: this.host.deps?.optional.find((o) => o.id === "acp")?.name
          ? `npm:${this.host.deps.optional.find((o) => o.id === "acp")!.name}`
          : undefined,
        saving: this.subagentsAcpSaving,
        saveError: this.subagentsAcpSaveError,
        // 对外到公网时写文件要过 step-up；本机 / 局域网 act() 直接跑。
        onSave: (patch: AcpDelegatePatch) => {
          this.subagentsAcpSaving = true;
          this.subagentsAcpSaveError = null;
          this.host.act(() => this.host.send({ type: "subagents.acp.set", patch }));
          this.host.paintSettings();
        },
        onThinkingFix: (apply: boolean) => {
          this.subagentsAcpSaving = true;
          this.subagentsAcpSaveError = null;
          this.host.act(() => this.host.send({ type: "subagents.acp.thinkingFix", apply }));
          this.host.paintSettings();
        },
        onReload: () => this.requestSubagentsAcp(),
      },
    });
  }

  /** 子代理页（#212）：盘里扫到的 agents、acp_delegate 配置与读写失败。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      // ------------------------------------------------------- 子代理扫盘（#212）
      case "subagents.agents": {
        // 只接当前会话 cwd 的那份：慢回答不能把这一页换成别的项目的扫描结果。
        const scan = msg as SubagentScan;
        if ((scan.cwd ?? "") !== (this.host.session?.cwd ?? "")) break;
        this.host.subagentsScan = scan;
        if (this.host.sheetKind() === "settings" && this.host.settingsTab() === "subagents") this.host.paintSettings();
        break;
      }
      case "subagents.acp": {
        this.subagentsAcp = {
          path: String(msg.path ?? ""),
          exists: Boolean(msg.exists),
          error: msg.error == null ? null : String(msg.error),
          config: (msg.config ?? {
            enabled: null,
            maxDepth: null,
            maxConcurrent: null,
            thinkingLevel: null,
          }) as AcpDelegateView["config"],
          neverPreserveRecentTools: Array.isArray(msg.neverPreserveRecentTools)
            ? msg.neverPreserveRecentTools.map(String)
            : null,
        };
        this.subagentsAcpLoadError = null;
        this.subagentsAcpSaving = false;
        this.subagentsAcpSaveError = null;
        if (msg.saved === "thinkingFix") {
          this.host.flashSettings(
            this.subagentsAcp.neverPreserveRecentTools?.length === 0
              ? tr("绕法已应用：下一次压缩起生效，不用重启")
              : tr("绕法已撤销，回到 billion-context 的默认"),
          );
        } else if (msg.saved)
          this.host.flashSettings(tr("acp_delegate 已保存（写的是 billion-context 的配置文件，对新会话生效）"));
        if (this.host.sheetKind() === "settings" && this.host.settingsTab() === "subagents") this.host.paintSettings();
        break;
      }
      case "subagents.acp.error": {
        const path = String(msg.path ?? "");
        const message = String(msg.message ?? tr("读不了这个文件"));
        // 还没拿到任何视图 = 读就失败了，整片给错误 + 重试；已经有视图 = 刚保存失败，保住表单内容。
        if (!this.subagentsAcp) this.subagentsAcpLoadError = { path, message };
        else this.subagentsAcpSaveError = message;
        this.subagentsAcpSaving = false;
        if (this.host.sheetKind() === "settings" && this.host.settingsTab() === "subagents") this.host.paintSettings();
        break;
      }
      default:
        return false;
    }
    return true;
  }
}
