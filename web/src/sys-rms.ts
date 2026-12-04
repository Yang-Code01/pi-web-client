/**
 * 本机管理 · RMS 分区。
 *
 * 一键启动公司 PMS 里的桌面程序（ResourceManagerSystem / Resource Manager Explorer）。
 * 真正的活在桥那边（`bridge/src/rms.ts`）：用存着的账号登录 PMS 拿 token，再把
 * `RMS://Bearer <token>/` 交给 exe；已经在跑就只把窗口切到前台（它是单实例）。
 *
 * 这里只管三件事：把状态画出来、发指令、把地址/账号/密码/程序路径存下来。
 * 写接口与「本机管理」其它写接口同一条边界（公网 403），密码存桥的 DPAPI 凭据文件。
 */
import { req } from "./api.ts";
import { createEl as el } from "./chat.ts";
import { errText, fmtTime, tr } from "./i18n/index.ts";
import type { SysRmsClose, SysRmsConfig, SysRmsLaunch, SysRmsStatus } from "./sysmanage-types.ts";

/** 面板开着的时候多久回来看一眼进程还在不在。只改状态那几行，不动输入框。 */
const POLL_MS = 10_000;

type Tone = "" | "ok" | "bad";
type Action = "launch" | "close" | "save";

/**
 * 走 `req` 而不是往 `api` 里加新方法：`web/src/api.ts` 已经在体积棘轮的上限（D498），
 * 新增端点得放进新模块。`req` 就是 api 内部那一个（cookie、错误码、会话失效都在里面）。
 */
function post<T>(path: string, body: unknown = {}): Promise<T> {
  return req<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const rms = {
  status: () => req<SysRmsStatus>("/api/sys/rms"),
  password: () => req<{ password: string }>("/api/sys/rms/password"),
  launch: () => post<SysRmsLaunch>("/api/sys/rms/launch"),
  close: () => post<SysRmsClose>("/api/sys/rms/close"),
  save: (body: Record<string, string>) =>
    post<{ config: SysRmsConfig; hasPassword: boolean }>("/api/sys/rms/config", body),
};

export interface RmsPage {
  dispose: () => void;
  refresh: () => void;
}

interface RmsView {
  dot: HTMLElement;
  stateText: HTMLElement;
  meta: HTMLElement;
  launch: HTMLButtonElement;
  close: HTMLButtonElement;
  openPms: HTMLAnchorElement;
  notice: HTMLElement;
  baseUrl: HTMLInputElement;
  account: HTMLInputElement;
  password: HTMLInputElement;
  exePath: HTMLInputElement;
  save: HTMLButtonElement;
  exeHint: HTMLElement;
  passwordHint: HTMLElement;
}

interface PanelState {
  status: SysRmsStatus | null;
  busy: "" | Action;
  notice: { tone: Tone; text: string };
  /** 输入框已经按服务端配置填过一次：之后的轮询不再覆盖它。 */
  loaded: boolean;
  disposed: boolean;
}

interface RmsInputs {
  baseUrl: string;
  account: string;
  password: string;
  exePath: string;
}

export function paintRms(pane: HTMLElement): RmsPage {
  const state: PanelState = { status: null, busy: "", notice: { tone: "", text: "" }, loaded: false, disposed: false };
  const view = build(pane);
  const setNotice = (tone: Tone, text: string): void => {
    state.notice = { tone, text };
    paintNotice(view, state.notice);
  };
  const apply = (): void => {
    if (state.disposed) return;
    paintStatus(view, state.status);
    paintButtons(view, state.status, state.busy);
    if (state.loaded || !state.status) return;
    state.loaded = true;
    fillDrafts(view, state.status);
    void loadPassword(view, setNotice);
  };
  const load = async (silent: boolean): Promise<void> => {
    try {
      state.status = await rms.status();
      if (!silent) setNotice("", "");
    } catch (err) {
      setNotice("bad", errText(err));
    }
    apply();
  };
  const run = (action: Action): void => void doAction(action, state, view, setNotice, load);

  view.launch.onclick = () => run("launch");
  view.close.onclick = () => {
    if (window.confirm(tr("确定关掉 RMS？里面正在做的 SVN 操作会中断。"))) run("close");
  };
  view.save.onclick = () => run("save");
  for (const input of [view.baseUrl, view.account, view.password, view.exePath]) {
    input.oninput = () => paintHints(view, state.status);
  }

  void load(false);
  const timer = window.setInterval(() => {
    if (!state.busy && !state.disposed) void load(true);
  }, POLL_MS);

  return {
    dispose: () => {
      state.disposed = true;
      window.clearInterval(timer);
    },
    refresh: () => void load(false),
  };
}

// ---------------------------------------------------------------- 动作

/**
 * 三个动作的公共壳：置忙 → 发请求 → 把回执写成一句人话 → 回头重新读一次状态。
 * 单独一个函数是为了让 `paintRms` 只讲「怎么画、怎么接线」。
 */
async function doAction(
  action: Action,
  state: PanelState,
  view: RmsView,
  setNotice: (tone: Tone, text: string) => void,
  load: (silent: boolean) => Promise<void>,
): Promise<void> {
  if (state.busy) return;
  state.busy = action;
  paintButtons(view, state.status, state.busy);
  try {
    if (action === "save") {
      // 密码框留空 = 不改；已存的那份不会被空串覆盖。
      await rms.save({ ...readInputs(view) });
      setNotice("ok", tr("已保存"));
    } else if (action === "launch") {
      setNotice("ok", describeLaunch(await rms.launch()));
    } else {
      const closed = (await rms.close()).closed ?? [];
      setNotice("ok", closed.length ? tr("已关掉 RMS") : tr("RMS 本来就没在跑"));
    }
  } catch (err) {
    setNotice("bad", errText(err));
  } finally {
    state.busy = "";
    await load(true);
  }
}

function describeLaunch(reply: SysRmsLaunch): string {
  const pids = (reply.pids ?? []).join(", ");
  if (reply.already) return tr("RMS 本来就在跑，已经把它切到前台。");
  return tr("已启动 RMS（PID {p1}）", { p1: pids });
}

// ---------------------------------------------------------------- 画

function build(pane: HTMLElement): RmsView {
  const head = el("div", "sys-toolbar");
  const dot = el("span", "sys-dot sys-dot--dim");
  const stateText = el("span", "sys-rms-state", tr("读取中…"));
  const meta = el("span", "sys-toolbar__meta", "");
  head.append(dot, stateText, meta);

  const actions = el("div", "sys-toolbar");
  const launch = el("button", "btn primary", tr("启动 RMS"));
  launch.type = "button";
  const close = el("button", "btn ghost", tr("关闭 RMS"));
  close.type = "button";
  const openPms = el("a", "btn ghost", tr("打开 PMS 网页"));
  openPms.target = "_blank";
  openPms.rel = "noreferrer";
  openPms.href = "https://10.6.3.2/";
  actions.append(launch, close, openPms);

  const notice = el("div", "sys-hint sys-rms-notice", "");
  notice.hidden = true;
  pane.append(head, actions, notice);

  const section = el("div", "sys-section");
  section.append(el("span", "sys-section__label", tr("服务器与账号")));
  pane.append(section);

  const baseUrl = inputOf("text", "https://10.6.3.2");
  const account = inputOf("text", "");
  const password = inputOf("password", "");
  // 与 D267 同口径：本站存过网页密码的浏览器会往 password 框里自动填 / 弹保存提示，new-password 能堵掉。
  password.autocomplete = "new-password";
  const exePath = inputOf("text", "");
  const form = el("div", "sys-rms-form");
  form.append(
    field(tr("PMS 地址"), baseUrl),
    field(tr("账号"), account),
    field(tr("密码"), password),
    field(tr("程序路径"), exePath),
  );
  pane.append(form);

  const foot = el("div", "sys-toolbar");
  const save = el("button", "btn", tr("保存"));
  save.type = "button";
  const passwordHint = el("span", "sys-hint", "");
  const exeHint = el("span", "sys-hint", "");
  foot.append(save, passwordHint);
  pane.append(foot, exeHint);

  const note = el("div", "sys-note");
  note.append(
    document.createTextNode(
      tr(
        "「启动 RMS」= 用这里的账号登录 PMS 拿 token，再把 RMS://Bearer <token>/ 交给 ResourceManagerSystem.exe；它已经在跑的时候只会把窗口切到前台，不会重开。",
      ),
    ),
  );
  pane.append(note);

  return {
    dot,
    stateText,
    meta,
    launch,
    close,
    openPms,
    notice,
    baseUrl,
    account,
    password,
    exePath,
    save,
    exeHint,
    passwordHint,
  };
}

function inputOf(type: "text" | "password", placeholder: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = type;
  input.className = "sys-input";
  input.placeholder = placeholder;
  input.spellcheck = false;
  return input;
}

function field(label: string, input: HTMLInputElement): HTMLElement {
  const wrap = el("label", "sys-rms-field");
  wrap.append(el("span", "sys-rms-field__label", label), input);
  return wrap;
}

function paintStatus(view: RmsView, status: SysRmsStatus | null): void {
  view.dot.className = `sys-dot ${status?.running ? "sys-dot--ok" : "sys-dot--dim"}`;
  if (!status) {
    view.stateText.textContent = tr("读取中…");
    view.meta.textContent = "";
    return;
  }
  if (!status.supported) view.stateText.textContent = tr("这个系统不支持启动 RMS");
  else if (status.running) view.stateText.textContent = tr("运行中 · PID {p1}", { p1: status.pids.join(", ") });
  else view.stateText.textContent = tr("未运行");
  view.meta.textContent = tr("{p1} 检查", { p1: fmtTime(status.updatedAt) });
}

function paintButtons(view: RmsView, status: SysRmsStatus | null, busy: string): void {
  const supported = status?.supported ?? false;
  const running = status?.running ?? false;
  // 程序找不到就不让点（点了也是 400）；已经在跑**照样可点** —— 那一下的动作是「把窗口切到前台」。
  const ready = supported && (status?.exeFound ?? false);
  view.launch.disabled = Boolean(busy) || !ready;
  view.close.disabled = Boolean(busy) || !running;
  view.save.disabled = Boolean(busy);
  view.launch.textContent = busy === "launch" ? tr("启动中…") : tr("启动 RMS");
  view.close.textContent = busy === "close" ? tr("关闭中…") : tr("关闭 RMS");
}

function paintNotice(view: RmsView, notice: { tone: Tone; text: string }): void {
  view.notice.textContent = notice.text;
  view.notice.dataset.tone = notice.tone;
  view.notice.hidden = !notice.text;
}

function paintHints(view: RmsView, status: SysRmsStatus | null): void {
  const has = status?.config.hasPassword ?? false;
  view.passwordHint.textContent = has ? tr("密码已存；留空表示不改") : tr("还没存密码，填一次再保存");
  view.exeHint.textContent = exeHintText(status);
  if (status) view.exePath.placeholder = status.exePath;
}

/** 程序路径那一行的说明：找不到 / 走自动 / 已经钉死，三种话不一样。 */
function exeHintText(status: SysRmsStatus | null): string {
  if (!status) return "";
  if (!status.exeFound) return tr("这台机器上找不到这个程序：{p1}", { p1: status.exePath });
  if (!status.config.exePath) return tr("留空 = 用注册表里 RMS 协议登记的那条：{p1}", { p1: status.exePath });
  return "";
}

/** 第一次拿到状态时按服务端配置填一遍输入框；之后轮询只改状态那几行。 */
function fillDrafts(view: RmsView, status: SysRmsStatus): void {
  const cfg = status.config;
  view.baseUrl.value = cfg.baseUrl;
  view.account.value = cfg.account;
  // 填的是「钉死」的那条；空串表示自动，此时占位符里显示注册表读出来的实际路径。
  view.exePath.value = cfg.exePath;
  view.openPms.href = cfg.baseUrl;
  paintHints(view, status);
}

function readInputs(view: RmsView): RmsInputs {
  return {
    baseUrl: view.baseUrl.value.trim(),
    account: view.account.value.trim(),
    password: view.password.value,
    exePath: view.exePath.value.trim(),
  };
}

/** 已存的密码回填进密码框（input 仍是 type=password，屏幕上还是点）。取不到就当没存。 */
async function loadPassword(view: RmsView, setNotice: (tone: Tone, text: string) => void): Promise<void> {
  try {
    const { password } = await rms.password();
    if (password && !view.password.value) view.password.value = password;
  } catch (err) {
    setNotice("bad", errText(err));
  }
}
