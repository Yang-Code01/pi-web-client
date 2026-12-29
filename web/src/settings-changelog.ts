/**
 * 设置 →「更新日志」/「新功能」分页（D195）：pi 的更新日志与本客户端自己的提交日志、
 * 「有新功能时提醒我」开关，以及日志里相对仓库根的链接怎么解析成可点开的路径。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `ChangelogHost` 里。
 */
import { type SettingsTab } from "./settings-view.ts";
import { renderLogHead, renderLogPage, type SelfLog } from "./changelog.ts";
import { ChatView, createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { renderMarkdown } from "./md.ts";
import { stRow, stSection, stSwitch } from "./st-kit.ts";

/// `/api/changelog?scope=self` 的回包：`log` / `repo` 是 D195 后来由桥端结构化解析出来的，
/// 旧桥只给 `text`（markdown），没有前两项就退回 markdown 画法。
export interface selfChangelogOut {
  version?: string;
  branch?: string;
  commit?: string;
  root?: string;
  text?: string;
  log?: SelfLog;
  repo?: { owner: string; name: string } | null;
  whatsnewSeen?: string;
  whatsnewEnabled?: boolean;
}

/** 日志正文里的链接是相对仓库根写的：会话 cwd 不在那个仓库里也得点得开（D195）。 */
export function resolveFromRoot(root: string, p: string): string {
  let target = p;
  try {
    target = decodeURIComponent(p);
  } catch {
    /* keep */
  }
  if (/^[A-Za-z]:[\\/]/.test(target) || target.startsWith("/") || target.startsWith("\\")) return target;
  if (!root) return target;
  const sep = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${sep}${target.replace(/[/\\]+/g, sep)}`;
}

export interface ChangelogHost {
  readonly chat: ChatView;
  closeSheet: () => void;
  paintSettings: () => void;
  selectSettingsTab: (tab: SettingsTab) => void;
  readonly settingsReturnTab: SettingsTab;
  settingsSegButton: (name: "scope" | "tab", id: string, label: string, on: boolean) => HTMLButtonElement;
  settingsTab: SettingsTab;
}

export class ChangelogPage {
  private readonly host: ChangelogHost;

  constructor(host: ChangelogHost) {
    this.host = host;
  }

  /**
   * #283：两个更新日志合成一页，pi 那份与本项目那份用页内分段切，深链仍按 tab id 落到对应段。
   *
   * 现在是「阅读态」：页头自己画（‹ 设置 / 分段 / 标题 / 一行说明 + 右侧筛选），设置页的左栏、
   * 控制台头部与底栏都由 `changelog.css` 收起 —— 版面照 vibe-hub 那一页，正文得拿满宽度。
   */
  paintSettingsChangelog(pane: HTMLElement): void {
    const current: "changelog" | "whatsnew" = this.host.settingsTab === "whatsnew" ? "whatsnew" : "changelog";

    const back = el("button", "cl-back") as HTMLButtonElement;
    back.type = "button";
    back.title = tr("回到设置");
    back.append(icon("chevron", { size: 11 }), el("span", undefined, tr("设置")));
    back.onclick = () => {
      const to = this.host.settingsReturnTab;
      this.host.selectSettingsTab(to === "changelog" || to === "whatsnew" ? "global" : to);
    };

    const seg = el("div", "st-seg");
    seg.setAttribute("role", "group");
    const make = (id: "changelog" | "whatsnew", label: string): HTMLButtonElement => {
      const b = this.host.settingsSegButton("tab", id, label, current === id);
      b.onclick = () => {
        if (this.host.settingsTab === id) return;
        this.host.settingsTab = id;
        this.host.paintSettings();
      };
      return b;
    };
    seg.append(make("changelog", "pi"), make("whatsnew", tr("本项目")));

    // 阅读态没有头部那颗「关闭」，✕ 跟着页头右上角走（版面上就在筛选右边）。
    const close = el("button", "cl-close") as HTMLButtonElement;
    close.type = "button";
    close.title = tr("关闭设置");
    close.setAttribute("aria-label", tr("关闭设置"));
    close.append(icon("close", { size: 13 }));
    close.onclick = () => this.host.closeSheet();

    const prefix: Node[] = [back, seg, close];
    if (current === "changelog") {
      const page = el("div", "cl-page has-markdown");
      const body = el("div", "cl-markdown");
      body.append(el("div", "empty", tr("读取中…")));
      page.append(
        renderLogHead({
          prefix,
          title: tr("更新日志"),
          subtitle: tr("这个 pi 包里带的改动记录，跟着发版走。"),
        }),
        body,
      );
      pane.append(page);
      fetch("/api/changelog", { credentials: "same-origin" })
        .then((r) => r.json())
        .then((out: { version?: string; text?: string }) => {
          if (this.host.settingsTab !== "changelog") return;
          body.replaceChildren();
          body.append(el("div", "settings-path", tr("当前 pi {p1}", { p1: out.version ?? "" })));
          body.append(renderMarkdown(out.text || tr("（这个 pi 包里没有 CHANGELOG.md）")));
        })
        .catch((err: Error) => {
          if (this.host.settingsTab !== "changelog") return;
          body.replaceChildren(el("div", "empty", tr("读不到更新日志：{p1}", { p1: err.message })));
        });
      return;
    }
    // 本项目那一侧要等一次 HTTP（月份、统计都在解析结果里），所以正文由它自己画。
    this.paintSelfChangelog(pane, prefix);
  }

  /**
   * D195：本项目的 `CHANGELOG.md`，桥端已解析成 `log`（批次 / 组 / 引用）。
   *
   * #588：这个提示的开关与「上次看到」还在这页，但按用户要求放到**页面最下方** —— 页头让给
   * 标题与筛选，设置项不抢眼。
   */
  private paintSelfChangelog(pane: HTMLElement, prefix: Node[]): void {
    pane.append(el("div", "empty", tr("读取中…")));
    fetch("/api/changelog?scope=self", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((out: selfChangelogOut) => {
        if (this.host.settingsTab !== "whatsnew") return;
        pane.replaceChildren();
        const root = out.root ?? "";
        const log: SelfLog | undefined = out.log;
        if (!log || !log.batches.length) {
          // 桥不认（旧版）或检出里没有 CHANGELOG.md：退回 markdown，这一页不能空着。
          const page = el("div", "cl-page has-markdown");
          const body = el("div", "cl-markdown");
          body.append(
            renderMarkdown(out.text || tr("（这个检出里还没有 CHANGELOG.md）"), {
              // D308：正文里的 `docs/DECISIONS.md` 是可点的文件链接；链路相对**仓库根**写，
              // 会话 cwd 可能不在这个仓库里（旧桥没有结构化日志时只剩这条路可走）。
              openPath: (file) => {
                window.dispatchEvent(new CustomEvent("pi-preview", { detail: { path: resolveFromRoot(root, file) } }));
              },
            }),
          );
          page.append(
            renderLogHead({
              prefix,
              title: tr("更新日志"),
              subtitle: tr("本项目的每一批改动：新增了什么、修掉了什么、改过哪些设计决定。"),
            }),
            body,
          );
          pane.append(page, this.whatsnewPrefs(out));
          return;
        }
        const page = renderLogPage(log, {
          repo: out.repo ?? null,
          seenTitle: out.whatsnewSeen || undefined,
          scrollRoot: pane,
          headPrefix: prefix,
          title: tr("更新日志"),
          subtitle: tr("本项目的每一批改动：新增了什么、修掉了什么、改过哪些设计决定。"),
          footNote: tr("更早的记录与每条的出处都在 CHANGELOG.md · 共 {p1} 批", { p1: String(log.stats.batches) }),
          // `D365` 只开文件：预览没有行锚点，跳不到那一行，标题里说清楚落在哪一份。
          onOpenDecision: (n) => {
            this.host.chat.add({
              id: `n:${Date.now()}`,
              kind: "notice",
              text: tr("打开 docs/DECISIONS.md，搜 D{p1} 看这条决定的全文。", { p1: String(n) }),
              level: "info",
            });
            window.dispatchEvent(
              new CustomEvent("pi-preview", { detail: { path: resolveFromRoot(root, "docs/DECISIONS.md") } }),
            );
          },
        });
        page.append(this.whatsnewPrefs(out));
        pane.append(page);
      })
      .catch((err: Error) => {
        if (this.host.settingsTab !== "whatsnew") return;
        pane.replaceChildren(el("div", "empty", tr("读不到本项目的更新日志：{p1}", { p1: err.message })));
      });
  }

  /**
   * 页底那一块：「启动时的提示」开关 + 「上次看到」。D367 的小节头 + `.settings-panel` 的写法照旧，
   * 只是从页首挪到了时间线下面，外框换成 `.cl-settings`（跟着页面的左右内边距走）。
   */
  private whatsnewPrefs(out: selfChangelogOut): HTMLElement {
    const wrap = el("div", "cl-settings");
    wrap.append(stSection(tr("启动时的提示"), tr("桥启动后第一次有人连上时才判一次；两次弹出之间至少隔一天")));
    const panel = el("div", "settings-panel");
    const toggle = el("input", "") as HTMLInputElement;
    toggle.type = "checkbox";
    toggle.checked = out.whatsnewEnabled !== false;
    toggle.onchange = () => {
      void fetch("/api/changelog/popup", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: toggle.checked }),
      }).catch(() => {
        /* 桥不在就当没点过：下次打开这一页会照盘上的真值重画 */
      });
    };
    panel.append(
      stRow(
        tr("启动时自动打开更新日志"),
        tr("关掉之后不再自动弹；这一页照样能看，关着期间攒下的批次等你重新打开还会出现"),
        stSwitch(toggle),
      ),
    );
    // 「上次看到」是只读的值，不是可点的路径：长了就省略，全文进 title。
    const seen = el("span", "settings-value", out.whatsnewSeen || tr("还没看过任何一批"));
    if (out.whatsnewSeen) seen.title = out.whatsnewSeen;
    panel.append(stRow(tr("上次看到"), tr("弹窗打开的那一刻就记下；自己在这一页翻完不算"), seen));
    wrap.append(panel);
    // 版本号原来在页首「当前版本 …」那一行，这里补一行，别把「现在跑的是哪一版」丢了。
    const where = [out.version, [out.branch, out.commit].filter(Boolean).join("@")].filter(Boolean).join(" · ");
    if (where) wrap.append(el("div", "cl-settings__meta", tr("当前版本 {p1}", { p1: where })));
    return wrap;
  }
}
