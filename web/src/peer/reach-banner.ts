/**
 * 「别人连不进这台电脑」提示条（D646）。自己挂自己（`peer.html` 里单独一条 script），
 * 不往 `main.ts` 里接线。查不到 / 一切正常时什么都不画。
 */
import { tr } from "../i18n/index.ts";

interface Reach {
  state: "ok" | "blocked" | "unknown";
  fixable: boolean;
  reason?: "allowed" | "policy" | "public" | "unsupported";
}

const POLL_MS = 10 * 60_000;
let box: HTMLElement | null = null;
let dismissed = false;

async function call(url: string, method = "GET"): Promise<Reach> {
  const res = await fetch(url, { method, headers: { accept: "application/json" } });
  const body = (await res.json()) as Reach & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

function reasonText(reach: Reach): string {
  if (reach.fixable) return tr("多半是本机防火墙没放行。点「一键开启」后，请在运行内网通的电脑上确认系统弹窗。");
  if (reach.reason === "allowed") return tr("防火墙规则是放行的，可能是安全软件或网络隔离拦住了。");
  if (reach.reason === "policy") return tr("防火墙由公司组策略管理，请联系网管放行。");
  if (reach.reason === "public") return tr("当前是「公用」网络，请改成「专用」后再检测。");
  return tr("请检查这台电脑的防火墙设置。");
}

function button(label: string, onClick: (self: HTMLButtonElement) => void, primary = false): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = primary ? "btn pri" : "btn";
  el.textContent = label;
  el.addEventListener("click", () => onClick(el));
  return el;
}

function close(): void {
  box?.remove();
  box = null;
}

async function run(self: HTMLButtonElement, busy: string, task: () => Promise<Reach>): Promise<void> {
  self.disabled = true;
  self.textContent = busy;
  try {
    render(await task());
  } catch (err) {
    render({ state: "blocked", fixable: true }, (err as Error).message);
  }
}

function render(reach: Reach, error = ""): void {
  close();
  if (reach.state !== "blocked" || dismissed) return;
  box = document.createElement("div");
  box.className = "reach";
  box.setAttribute("role", "alert");
  const text = document.createElement("div");
  text.className = "reach-text";
  const title = document.createElement("strong");
  title.textContent = tr("别人可能给你发不了消息");
  const why = document.createElement("span");
  why.textContent = error || reasonText(reach);
  text.append(title, why);
  box.append(text);
  if (reach.fixable)
    box.append(
      button(tr("一键开启"), (el) => void run(el, tr("等待确认…"), () => call("/api/peer/reach/fix", "POST")), true),
    );
  box.append(
    button(tr("重新检测"), (el) => void run(el, tr("检测中…"), () => call("/api/peer/reach?force=1"))),
    button(tr("忽略"), () => {
      dismissed = true;
      close();
    }),
  );
  (document.getElementById("app") ?? document.body).append(box);
}

function poll(): void {
  // 旧版本的内网通没有这个接口、或它没起来：安静地什么都不提示。
  call("/api/peer/reach").then(
    (reach) => render(reach),
    (err: unknown) => console.debug("[reach]", err),
  );
}

// 刚启动时在线名单还是空的，等几轮广播再问同事回连。
setTimeout(poll, 15_000);
setInterval(poll, POLL_MS);
