/**
 * 设置 →「登录」分页（#27）：pi 认得的提供方与各自的登录方式、过滤框，以及正在进行的那次登录
 * （打开网址 / 设备码 / 要你填的提示），`auth.*` 帧也在这里认领。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `LoginHost` 里。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { stCards, stSection } from "./st-kit.ts";
import { type SheetKind } from "./sheet-host.ts";
import { type ServerFrameType } from "./frames.ts";
import { type SettingsTab } from "./settings-view.ts";
import { LocalModelSheet } from "./local-model-sheet.ts";
import { ProviderShareSheet } from "./provider-share-sheet.ts";
import { CopilotAccountsDialog } from "./copilot-accounts-dialog.ts";

interface AuthProvider {
  id: string;
  name: string;
  methods: { type: "api_key" | "oauth"; label: string }[];
  configured: boolean;
  source: string | null;
  label: string | null;
  stored: "api_key" | "oauth" | null;
  customDefined?: boolean;
  modelCount?: number;
  baseUrl?: string | null;
  isDefault?: boolean;
  extraKeys?: string[];
  isLlama?: boolean;
  shareKey?: { mode: "none" | "env" | "command" | "literal"; ref?: string; source: "models" | "auth" };
}

type AuthEventView =
  | { type: "info"; message: string; links?: { url: string; label?: string }[] }
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string; expiresInSeconds?: number }
  | { type: "progress"; message: string };

interface AuthPromptView {
  type: "text" | "secret" | "select" | "manual_code";
  message: string;
  placeholder: string | null;
  options: { id: string; label: string; description: string | null }[] | null;
}

export interface LoginHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  paintSettings: () => void;
  readonly settingsTab: SettingsTab;
  flashSettings: (text: string, bad?: boolean) => void;
  readonly sheetKind: SheetKind | null;
}

export class LoginPage {
  private readonly host: LoginHost;
  private readonly localSheet: LocalModelSheet;
  private readonly shareSheet: ProviderShareSheet;
  readonly copilotAccounts: CopilotAccountsDialog;
  private lastConsole: HTMLElement | null = null;

  constructor(host: LoginHost) {
    this.host = host;
    this.localSheet = new LocalModelSheet({
      send: (msg) => this.host.send(msg),
      act: (run) => this.host.act(run),
      flashSettings: (text, bad) => this.host.flashSettings(text, bad),
      startLlamaLogin: () =>
        this.host.act(() => this.host.send({ type: "auth.login", provider: "llama.cpp", method: "api_key" })),
      mountTarget: () => this.lastConsole,
    });
    this.shareSheet = new ProviderShareSheet({ mountTarget: () => this.lastConsole });
    this.copilotAccounts = new CopilotAccountsDialog({
      send: (msg) => this.host.send(msg),
      act: (run) => this.host.act(run),
      flash: (text, bad) => this.host.flashSettings(text, bad),
      currentProvider: () => this.sessionProvider,
      currentSessionId: () => this.sessionId,
    });
  }

  /** #27 the 登录 tab: providers as pi sees them, a filter, and the login running right now. */
  authProviders: AuthProvider[] | null = null;

  authFilter = "";

  /** 当前订阅会话的 provider（顺路从 session 帧观察，不改 App 的一行代码）。 */
  private sessionProvider: string | null = null;
  private sessionId: string | null = null;

  private login: {
    loginId: string | null;
    provider: string;
    method: string;
    events: AuthEventView[];
    prompt: { promptId: string; prompt: AuthPromptView } | null;
    result: string | null;
    ok: boolean;
  } | null = null;

  private paintIfOpen(): void {
    if (this.host.sheetKind === "settings" && this.host.settingsTab === "login") this.host.paintSettings();
  }

  /** #27: pi's providers with their login methods, and the login in progress (prompts / URLs / codes). */
  paint(body: HTMLElement): void {
    this.lastConsole = body.closest<HTMLElement>(".st-console") ?? body;
    if (!this.authProviders) {
      body.append(el("div", "empty", tr("读取中…")));
      this.host.send({ type: "auth.list" });
      return;
    }
    const run = this.login;
    if (run) {
      const box = el("div", "login-run");
      box.append(
        el(
          "div",
          "login-title",
          tr("登录 {p1}（{p2}）", { p1: run.provider, p2: run.method === "oauth" ? "OAuth" : "API key" }),
        ),
      );
      for (const ev of run.events) {
        const line = el("div", "login-event");
        if (ev.type === "auth_url") {
          const a = el("a", "", ev.url);
          a.href = ev.url;
          a.target = "_blank";
          a.rel = "noopener";
          line.append(el("span", "", tr("在浏览器里打开：")), a);
          if (ev.instructions) line.append(el("div", "settings-hint", ev.instructions));
        } else if (ev.type === "device_code") {
          const a = el("a", "", ev.verificationUri);
          a.href = ev.verificationUri;
          a.target = "_blank";
          a.rel = "noopener";
          line.append(
            el("span", "", tr("打开 ")),
            a,
            el("span", "", tr(" 输入：")),
            el("code", "login-code", ev.userCode),
          );
        } else {
          line.append(el("span", ev.type === "progress" ? "settings-hint" : "", ev.message));
          for (const l of ev.type === "info" ? (ev.links ?? []) : []) {
            const a = el("a", "", l.label ?? l.url);
            a.href = l.url;
            a.target = "_blank";
            a.rel = "noopener";
            line.append(el("span", "", " "), a);
          }
        }
        box.append(line);
      }
      const p = run.prompt;
      if (p) {
        const form = el("div", "login-prompt");
        form.append(el("div", "", p.prompt.message));
        if (p.prompt.type === "select") {
          const opts = el("div", "settings-trust-opts");
          for (const o of p.prompt.options ?? []) {
            const b = el("button", "btn", o.label);
            if (o.description) b.title = o.description;
            b.onclick = () => this.answer(o.id);
            opts.append(b);
          }
          form.append(opts);
        } else {
          const input = el("input", "ns-input mono");
          input.type = p.prompt.type === "secret" ? "password" : "text";
          input.autocomplete = "off";
          input.placeholder =
            p.prompt.placeholder ??
            (p.prompt.type === "manual_code" ? tr("把浏览器最后跳转到的网址（或授权码）粘贴到这里") : "");
          const go = el("button", "btn primary", tr("提交"));
          const submit = () => {
            if (!input.value.trim()) return;
            this.answer(input.value.trim());
          };
          go.onclick = submit;
          input.onkeydown = (ev) => {
            if (ev.key === "Enter" && !ev.isComposing) submit();
          };
          const row = el("div", "info-compact");
          row.append(input, go);
          form.append(row);
          queueMicrotask(() => input.focus());
        }
        box.append(form);
      }
      if (run.result) box.append(el("div", `login-result${run.ok ? "" : " bad"}`, run.result));
      const foot = el("div", "settings-foot");
      if (!run.result) {
        const cancel = el("button", "btn ghost", tr("取消登录"));
        cancel.onclick = () => {
          if (run.loginId) this.host.send({ type: "auth.cancel", loginId: run.loginId });
        };
        foot.append(cancel);
      } else {
        const back = el("button", "btn ghost", tr("返回列表"));
        back.onclick = () => {
          this.login = null;
          this.host.paintSettings();
        };
        foot.append(back);
      }
      box.append(foot);
      body.append(box);
      if (!run.result) return;
    }
    const provs = this.authProviders ?? [];
    const configured = provs.filter((p) => p.configured).length;
    body.append(
      stCards([
        { label: tr("Provider"), value: String(provs.length), sub: tr("pi 认得的") },
        { label: tr("已配置"), value: String(configured), sub: tr("登录或环境变量") },
        {
          label: tr("auth.json 里"),
          value: String(provs.filter((p) => p.stored).length),
          sub: tr("网页 / 终端登录的"),
        },
      ]),
    );
    body.append(
      el(
        "div",
        "st-note",
        tr(
          "和终端的 /login 一样，凭据由 pi 写进 ~/.pi/agent/auth.json，网页只转达提示、不保存也不回显密钥。OAuth 的回调落在运行 bridge 的这台电脑上；在别的设备上登录时，按提示把浏览器最后跳转到的网址粘贴回来。",
        ),
      ),
    );
    const filter = el("input", "ns-input");
    filter.placeholder = tr("按名字筛选 provider…");
    filter.value = this.authFilter;
    const addLocal = el("button", "btn primary", tr("添加本地模型"));
    addLocal.type = "button";
    addLocal.onclick = () => this.localSheet.openCreate("ollama");
    const tools = el("div", "lm-login-tools");
    const copilotBtn = el("button", "btn", "GitHub Copilot");
    copilotBtn.type = "button";
    copilotBtn.dataset.testid = "open-copilot-accounts";
    copilotBtn.title = tr("管理多个 GitHub Copilot 账号并查看额度");
    copilotBtn.onclick = () => this.copilotAccounts.open();
    tools.append(filter, addLocal, copilotBtn);
    const list = el("div", "login-list");
    const paintList = () => {
      list.replaceChildren();
      const q = filter.value.trim().toLowerCase();
      for (const p of this.authProviders ?? []) {
        if (q && !p.id.toLowerCase().includes(q) && !p.name.toLowerCase().includes(q)) continue;
        const row = el("div", `login-row${p.configured ? " on" : ""}`);
        const name = el("div", "login-name");
        name.append(el("span", "", p.name), el("span", "settings-hint", ` ${p.id}`));
        if (p.customDefined) {
          name.append(el("span", "lm-pill info", tr("models.json · {p1} 模型", { p1: p.modelCount ?? 0 })));
        }
        if (p.isLlama) name.append(el("span", "lm-pill info", "builtin:llama.cpp"));
        if (p.isDefault) name.append(el("span", "lm-pill ok", tr("默认")));
        const where = p.stored
          ? tr("已登录（auth.json · {p1}）", { p1: p.stored === "oauth" ? "OAuth" : "API key" })
          : p.configured
            ? tr("已配置（{p1}）", { p1: p.label ?? p.source ?? tr("环境") })
            : tr("未配置");
        row.append(name, el("span", `login-status${p.configured ? " ok" : ""}`, where));
        const acts = el("div", "login-acts");
        if (p.customDefined || p.stored === "api_key") {
          const shareBtn = el("button", "btn", tr("分享"));
          shareBtn.type = "button";
          shareBtn.onclick = () => this.shareSheet.openFor(p);
          acts.append(shareBtn);
        }
        for (const m of p.methods) {
          const b = el("button", "btn", m.type === "oauth" ? tr("OAuth 登录") : tr("填 API key"));
          b.title = m.label;
          b.disabled = Boolean(this.login && !this.login.result);
          b.onclick = () => this.host.act(() => this.host.send({ type: "auth.login", provider: p.id, method: m.type }));
          acts.append(b);
        }
        if (p.customDefined) {
          const editBtn = el("button", "btn", tr("编辑"));
          editBtn.type = "button";
          editBtn.onclick = () => this.localSheet.openEdit(p.id);
          const delBtn = el("button", "btn lm-danger-btn", tr("删除"));
          delBtn.type = "button";
          delBtn.onclick = () =>
            this.localSheet.requestDelete({
              id: p.id,
              isDefault: p.isDefault,
              hasAuth: Boolean(p.stored),
              isCopilotProxy: p.id === "copilot",
            });
          acts.append(editBtn, delBtn);
        }
        if (!p.methods.length && !p.customDefined)
          acts.append(el("span", "settings-hint", tr("只能用环境变量等方式配置")));
        if (p.stored) {
          const out = el("button", "btn ghost", tr("登出"));
          out.title = tr("从 auth.json 删掉这个 provider 的凭据（不会撤销 provider 那边的授权，也不动环境变量）");
          out.onclick = () => this.host.act(() => this.host.send({ type: "auth.logout", provider: p.id }));
          acts.append(out);
        }
        if (p.baseUrl) acts.append(el("span", "settings-hint mono lm-row-url", p.baseUrl));
        row.append(acts);
        list.append(row);
      }
      if (!list.childElementCount) list.append(el("div", "empty", tr("没有匹配的 provider")));
    };
    filter.oninput = () => {
      this.authFilter = filter.value;
      paintList();
    };
    paintList();
    body.append(stSection(tr("Provider"), tr("{p1} / {p2} 已配置", { p1: configured, p2: provs.length })), tools, list);
    this.localSheet.render();
    this.shareSheet.render();
  }

  private noteSessionFrame(msg: Record<string, unknown>): void {
    const st = (msg.state ?? msg.session) as { id?: unknown; provider?: unknown } | undefined;
    const id = typeof st?.id === "string" ? st.id : typeof msg.sessionId === "string" ? msg.sessionId : null;
    if (msg.type === "session") {
      this.sessionId = id;
      this.sessionProvider = typeof st?.provider === "string" ? st.provider : null;
    } else if (id && (this.sessionId === id || this.sessionId === null) && typeof st?.provider === "string") {
      this.sessionId = id;
      this.sessionProvider = st.provider;
    }
  }

  private answer(value: string): void {
    const run = this.login;
    const p = run?.prompt;
    if (!run?.loginId || !p) return;
    run.prompt = null;
    this.host.act(() => this.host.send({ type: "auth.answer", loginId: run.loginId, promptId: p.promptId, value }));
    this.paintIfOpen();
  }

  /** `auth.*` / `customProvider.*` 帧：提供方清单、登录流程与本地模型管理。 */
  handleMsg(raw: unknown): boolean {
    if (!raw || typeof raw !== "object") return false;
    const msg = raw as Record<string, unknown>;
    if (this.copilotAccounts.handleMsg(msg)) return true;
    if (msg.type === "session" || msg.type === "session.state") {
      this.noteSessionFrame(msg);
      return false;
    }
    if (this.localSheet.handleMsg(msg)) return true;
    switch (msg.type as ServerFrameType) {
      case "auth.providers":
        this.authProviders = Array.isArray(msg.providers) ? (msg.providers as AuthProvider[]) : [];
        if (this.host.sheetKind === "settings" && this.host.settingsTab === "login") this.host.paintSettings();
        break;
      case "auth.started":
        this.login = {
          loginId: typeof msg.loginId === "string" ? msg.loginId : "",
          provider: typeof msg.provider === "string" ? msg.provider : "",
          method: typeof msg.method === "string" ? msg.method : "",
          events: [],
          prompt: null,
          result: null,
          ok: false,
        };
        this.paintIfOpen();
        break;
      case "auth.event":
        if (this.login && this.login.loginId === msg.loginId && msg.event)
          this.login.events.push(msg.event as AuthEventView);
        this.paintIfOpen();
        break;
      case "auth.prompt":
        if (this.login && this.login.loginId === msg.loginId)
          this.login.prompt = { promptId: String(msg.promptId), prompt: msg.prompt as AuthPromptView };
        this.paintIfOpen();
        break;
      case "auth.prompt.cancel":
        if (this.login && this.login.prompt?.promptId === msg.promptId) this.login.prompt = null;
        this.paintIfOpen();
        break;
      case "auth.done":
        if (this.login && (this.login.loginId === msg.loginId || msg.loginId === null)) {
          this.login.prompt = null;
          this.login.ok = Boolean(msg.ok);
          this.login.result = msg.ok
            ? tr("已登录 {p1}，凭据由 pi 存进 auth.json。正在运行的会话「重新加载」后用上新凭据。", {
                p1: typeof msg.provider === "string" ? msg.provider : "",
              })
            : tr("没有登录成功：{p1}", { p1: typeof msg.error === "string" ? msg.error : "未知原因" });
        } else if (!msg.ok && msg.error)
          this.host.flashSettings(typeof msg.error === "string" ? msg.error : "操作失败", true);
        this.paintIfOpen();
        break;
      default:
        return false;
    }
    return true;
  }
}
