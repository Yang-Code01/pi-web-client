/** 设置 → 外观 → 对话 里的开关行：命令进度条（D653），以及 GitHub 通道的两个开关（#661）。 */
import { githubFeature } from "./github-settings.ts";
import { tr } from "./i18n/index.ts";
import { savePrefs, type Prefs } from "./prefs.ts";
import { stRow, stSwitch } from "./st-kit.ts";

/** 开关变了，命令进度条要马上重画。 */
export const CMD_PROGRESS_EVENT = "pi-cmdbar-setting";

export interface ChatSettingsHost {
  prefs: Prefs;
  syncGithubCards(): void;
  renderChat(): void;
}

function checkbox(checked: boolean, onChange: (on: boolean) => void): HTMLInputElement {
  const box = document.createElement("input");
  box.checked = checked;
  box.onchange = () => onChange(box.checked);
  return box;
}

export function mountChatSettingsRows(panel: HTMLElement, host: ChatSettingsHost): void {
  const save = (patch: Partial<Prefs>): void => {
    host.prefs = { ...host.prefs, ...patch };
    savePrefs(host.prefs);
  };

  const progressBox = checkbox(host.prefs.cmdProgress, (cmdProgress) => {
    save({ cmdProgress });
    window.dispatchEvent(new Event(CMD_PROGRESS_EVENT));
  });

  // 主开关关掉时第二条跟着灰掉 —— 自动弹面板建立在「有卡」之上，
  // 允许「弹了面板但聊天里一张卡都没有」只会让人以为坏了。
  const autoBox = checkbox(host.prefs.githubAutoPanel, (githubAutoPanel) => save({ githubAutoPanel }));
  autoBox.disabled = !githubFeature(host.prefs).cards;
  const cardsBox = checkbox(host.prefs.githubCards, (githubCards) => {
    save({ githubCards });
    // 灰不灰只看**主开关**：用 autoPanel 判会把「自动打开」自己关掉的人永久锁在关。
    autoBox.disabled = !githubFeature(host.prefs).cards;
    host.syncGithubCards();
    host.renderChat();
  });

  panel.append(
    stRow(
      tr("命令进度条"),
      tr("默认开。输入框上方显示下载、安装进度，和放到后台仍在跑的命令；其他命令不显示"),
      stSwitch(progressBox),
    ),
    stRow(
      tr("GitHub 链接变卡片"),
      tr("默认开。关掉后聊天里的 PR / issue / commit 链接退回普通链接：不认、不挂卡、右栏也不会被推开"),
      stSwitch(cardsBox),
    ),
    stRow(
      tr("建完 PR 自动打开面板"),
      tr("默认关。打开后建完 PR 右栏自己推开面板；关着就只挂一张卡，等你点它 —— 不抢栏位"),
      stSwitch(autoBox),
    ),
  );
}
