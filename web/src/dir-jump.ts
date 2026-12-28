/**
 * 目录选择器的「输入路径就跳」：输入框 + 错误行 + WSL 提示条（#1167）。
 *
 * `dirpicker` 只留「回车 → locate」与 /api/stat 之后的导航；这里管输入框那一层：
 * - 输入 / 粘贴 `\\wsl.localhost\<发行版>\…` 或旧的 `\\wsl$\…` 时归一并写回 `wsl://…`；
 * - 非 WSL 入口（`opts.wsl === false`）不归一也不开提示条：把 WSL 输入报给调用方，由 dirpicker 拒收；
 * - WSL 开关关着时不交给 stat，而是在框下亮起「WSL 功能未开启」+「打开并进入」提示条，
 *   点一下打开开关并重试同一条路径；
 * - 输错时的红字、输入即清、Esc 有字先清这一格（空着再让面板自己收）。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { cleanPath, isWslInput, normalizeWslInput } from "./paths.ts";
import { isWslOn, setWslOn } from "./wsl-state.ts";

export interface DirJumpOpts {
  /** 只有文件弹层 / 文件管理器打开 WSL 归一路与关开关提示条；其它目录入口拒收 WSL 输入。 */
  wsl: boolean;
  /** 回车，或点提示条里的「打开并进入」之后，重新走一遍定位。 */
  onLocate: () => void;
  /** 提示条里打开开关后通知外壳同步拨杆外观（文件管理器的 WSL 开关）。 */
  onWslEnabled?: () => void;
}

export interface DirJump {
  root: HTMLDivElement;
  input: HTMLInputElement;
  /** 设或清跳转错误（红字）；清空时也收起 WSL 提示条。 */
  showErr(text: string): void;
  /** 读输入框：去首尾空白与引号，顺手清掉旧错误；WSL 输入归一后写回 `wsl://…`。非 WSL 入口收到 WSL 输入时直接亮错并返回空串。 */
  read(): { typed: string; wsl: boolean };
  /** WSL 开关关着时亮起提示条并记下目标；返回 true 表示调用方先别去 stat。 */
  promptOff(target: string): boolean;
}

/**
 * 读跳转框输入：去首尾空白与引号，顺手清掉旧错误；WSL 入口归一后写回 `wsl://…`；
 * 非 WSL 入口（新会话 / 新建工作区 / jira 选根等）收到 WSL 输入直接亮错并返回空串（#1170）。
 */
function readJumpInput(
  rawInput: string,
  opts: DirJumpOpts,
  input: HTMLInputElement,
  showErr: (text: string) => void,
): { typed: string; wsl: boolean } {
  const raw = cleanPath(rawInput);
  if (!raw) {
    showErr("");
    return { typed: "", wsl: false };
  }
  if (!opts.wsl) {
    if (isWslInput(raw)) {
      showErr(tr("这里不能选 WSL 目录，请在文件管理器里打开 WSL 开关后进入"));
      return { typed: "", wsl: false };
    }
    showErr("");
    return { typed: raw, wsl: false };
  }
  showErr("");
  const normalized = normalizeWslInput(raw);
  if (!normalized) return { typed: raw, wsl: false };
  if (input.value !== normalized) input.value = normalized;
  return { typed: normalized, wsl: true };
}

export function mountDirJump(opts: DirJumpOpts): DirJump {
  const root = el("div", "dir-jump");
  const input = el("input", "dir-jump-input");
  input.type = "text";
  input.spellcheck = false;
  input.placeholder = tr("输入路径，回车定位到文件夹或文件");
  input.title = tr("粘贴绝对路径跳过去（相对路径按当前目录算）：文件夹直接进入，文件跳到它所在的文件夹并标出那一行");
  input.setAttribute("aria-label", tr("跳到路径"));
  const err = el("div", "dir-jump-err");
  err.setAttribute("role", "status");
  const hint = el("div", "dir-jump-wsl");
  hint.hidden = true;
  hint.setAttribute("role", "alert");
  const hintText = el("span", "dir-jump-wsl__text", tr("WSL 功能未开启"));
  const hintGo = el("button", "btn primary dir-jump-wsl__go", tr("打开并进入"));
  hintGo.type = "button";
  hint.append(hintText, hintGo);
  root.append(input, err);
  if (opts.wsl) root.append(hint);

  let pending = "";
  const clearPrompt = (): void => {
    pending = "";
    hint.hidden = true;
  };
  const showErr = (text: string): void => {
    if (!text) clearPrompt();
    err.textContent = text;
    input.classList.toggle("bad", text !== "");
    if (text) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  };
  const read = (): { typed: string; wsl: boolean } => readJumpInput(input.value, opts, input, showErr);
  const promptOff = (target: string): boolean => {
    if (!opts.wsl || isWslOn()) return false;
    pending = target;
    hint.hidden = false;
    return true;
  };

  hintGo.onclick = () => {
    if (!pending) return;
    const target = pending;
    setWslOn(true);
    opts.onWslEnabled?.();
    clearPrompt();
    input.value = target;
    opts.onLocate();
  };
  input.oninput = () => showErr("");
  input.onkeydown = (ev) => {
    if (ev.key === "Enter") {
      if (ev.isComposing) return;
      ev.preventDefault();
      opts.onLocate();
    } else if (ev.key === "Escape") {
      // 输入法里的 Esc 只取消组合，不该连带关掉整个浏览面板。
      if (ev.isComposing) {
        ev.stopPropagation();
        return;
      }
      // 有字就只清这一格，别让 Esc 关掉面板；空着再按一次就把 Esc 交给面板。
      if (input.value) {
        ev.preventDefault();
        ev.stopPropagation();
        input.value = "";
        showErr("");
      }
    }
  };

  return { root, input, showErr, read, promptOff };
}
