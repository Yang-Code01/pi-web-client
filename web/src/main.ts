import "./styles.css";
import "./sheet/sheet.css";
import { api } from "./api.ts";
import { App } from "./app.ts";
import { bootScale } from "./prefs.ts";
import "./mac.css";
import "./stage.css";
import "./slides/slides.css";
import type { Me } from "./types.ts";
import { bootTheme } from "./theme.ts";
import { applyLang, bootLang, errText, tr } from "./i18n/index.ts";
import { migrateOldGeom } from "./dialoggeom.ts";
import { initAutoOpen } from "./auto-open.ts";
import { registerAutoOpenSettingsRenderer } from "./auto-open-settings.ts";
import { renderAutoOpenSettingsPanel } from "./auto-open-settings-view.ts";

// 登录页在 App 之前就画出来了，所以语言得在这时先定下来（D110）：`pi.prefs.lang`
// 优先，没存过/非法就问浏览器。这份 `bootLang()` 与「内网通」（peer.html）共用。
applyLang(bootLang());
// 登录页先于 App 画出：字号也先按已存/默认偏好挂上，别让第一眼停在 100%。
document.documentElement.style.setProperty("--ui-scale", String(bootScale()));
// 主题同理：浅色用户的登录页不该先闪一下黑底。
bootTheme();
// #755：终端 / 预览 / 表格 / 幻灯片那四个旧几何键搬进 `pi.dialogGeom`。在这里跑一次就够 ——
// 窗口在 attach 时也会跑，但那几扇 dock 不一定过得去；旧键一律保留（回滚到旧构建还认得）。
migrateOldGeom();

function loginScreen(onSuccess: (me: Me) => void): void {
  const app = document.getElementById("app")!;
  app.replaceChildren();
  const wrap = document.createElement("div");
  wrap.className = "login";
  const form = document.createElement("form");
  const h1 = document.createElement("h1");
  h1.textContent = "pi";
  const p = document.createElement("p");
  p.textContent = tr("输入口令。第一次启动时，bridge 会在终端里打印一个。");
  const input = document.createElement("input");
  input.type = "password";
  input.autocomplete = "current-password";
  input.placeholder = tr("口令");
  const err = document.createElement("div");
  err.className = "err";
  const btn = document.createElement("button");
  btn.className = "btn primary";
  btn.type = "submit";
  btn.textContent = tr("进入");
  form.append(h1, p, input, err, btn);
  wrap.append(form);
  app.append(wrap);
  input.focus();

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    err.textContent = "";
    btn.disabled = true;
    try {
      await api.login(input.value.trim());
      onSuccess(await api.me());
    } catch (e: any) {
      err.textContent = errText(e);
    } finally {
      btn.disabled = false;
    }
  };
}

async function boot(): Promise<void> {
  let me: Me | null = null;
  try {
    me = await api.me();
  } catch {
    me = null;
  }
  if (!me) {
    loginScreen((fresh) => {
      void start(fresh);
    });
    return;
  }
  await start(me);
}

async function start(me: Me): Promise<void> {
  const app = new App(me);
  const autoOpen = initAutoOpen(app.autoOpenHost);
  registerAutoOpenSettingsRenderer(renderAutoOpenSettingsPanel, autoOpen.settingsContext());
  // D451：`/?settings=tools` 这类深链等首屏 hello 回来再开（openSettingsFromUrl 内部等，评审 #25）。
  // 不吞 rejection：深链失败只影响这一跳，但要能在控制台看到原因（评审 #25）。
  void app.openSettingsFromUrl().catch((err) => console.warn("深链打开设置失败", err));
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* push is optional */
    });
  }
}

void boot();
