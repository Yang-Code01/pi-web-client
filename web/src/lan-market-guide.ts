/**
 * 局域网市场 →「回归用例」的「流程说明」弹窗（D616）。
 *
 * 用户原话：「用例市场里面上传用例包不需要了，因为有 mcp 服务，直接是让 ai 上传。
 * 需要做一个流程和说明，按钮放在现在的上传用例包这个位置」。
 * 上传用例包（D566）已删：用例写进库里只有 MCP 服务 `e2e` 一条路（AI 存进「我的用例库」，
 * 再由人在库里点「发布 / 发布整组」）。这扇窗把这条主线讲清楚，并给一段固定模板的可复制指令。
 *
 * 壳走 `openModalShell()`（Esc / 背景 inert / Tab / 抓手同一份）：长正文能滚动，宽度记在
 * `lan-guide` 这把几何 id 上；`hi` 让它在「插件与 MCP」那扇 sheet 之上（z-index 84）。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { openModalShell } from "./modalshell.ts";

export interface LanGuideOpts {
  /** 底栏「去我的用例库」：关掉这扇窗后切到「我的用例库」子页签。 */
  onGoLibrary: () => void;
}

const PROMPT_KEY =
  "用 e2e MCP 把这批回归用例存进我的用例库（组名：<组名>，分类：<分类>）。自动用例用 bundle 收齐脚本和测试环境。存好后告诉我，我去「插件 → 局域网市场 → 我的用例库」发布到回归用例市场。";

export function openLanGuide(o: LanGuideOpts): void {
  if (document.querySelector(".lan-guide")) return;
  const panel = el("div", "argdialog-panel lan-guide-panel");
  const { head, close } = guideHead();
  const body = el("div", "argdialog-body lan-guide-body");
  body.tabIndex = 0;
  body.setAttribute("role", "region");
  body.setAttribute("aria-label", tr("流程说明正文"));
  body.append(guideLead(), guideFlow(), guideAiSection(), guideMarketSection(), guideRunSection(), guideCards());
  const { foot, goLib, ok } = guideFoot();
  panel.append(head, body, foot);
  const copyBtn = body.querySelector<HTMLButtonElement>(".lan-guide-copy");
  const stops: HTMLElement[] = [body, ...(copyBtn ? [copyBtn] : []), goLib, ok, close];
  const shell = openModalShell({
    className: "hi lan-guide",
    label: tr("回归用例市场怎么用"),
    panel,
    geomId: "lan-guide",
    min: [360, 360],
    stops: (grip) => [...stops, ...(grip ? [grip] : [])],
    initialFocus: () => body,
  });
  close.onclick = () => shell.close();
  ok.onclick = () => shell.close();
  goLib.onclick = () => {
    shell.close();
    o.onGoLibrary();
  };
}

/** 抬头：书本徽章 + 标题 / 流程一句话 + ✕。 */
function guideHead(): { head: HTMLElement; close: HTMLButtonElement } {
  const head = el("div", "argdialog-head");
  const glyph = el("span", "argdialog-glyph");
  glyph.append(icon("book", { size: 15 }));
  const headtext = el("div", "argdialog-headtext");
  headtext.append(
    el("strong", "argdialog-title", tr("回归用例市场怎么用")),
    el("span", "argdialog-sub", tr("AI 写用例 → 发布 → 安装 → 到用例库执行")),
  );
  const close = el("button", "argdialog-btn argdialog-close");
  close.type = "button";
  close.setAttribute("aria-label", tr("关闭"));
  close.append(icon("close", { size: 13 }));
  head.append(glyph, headtext, close);
  return { head, close };
}

function guideHeading(n: string, label: string): HTMLElement {
  const h = el("h3", "lan-guide-h");
  h.append(el("span", "lan-guide-num", n), el("span", "", label));
  return h;
}

function guideLead(): HTMLElement {
  return el(
    "p",
    "lan-guide-lead",
    tr(
      "这一页只负责「看和装」：用例由 AI 经 MCP 服务 e2e 写进「我的用例库」，再由你发布到市场；同事点「安装」后，用例进他自己的「我的用例库」，在那里执行。",
    ),
  );
}

/** 四步流程条。 */
function guideFlow(): HTMLElement {
  const flow = el("div", "lan-guide-flow");
  const steps: [string, string][] = [
    [tr("AI 写用例"), tr("经 MCP 服务 e2e 存进「我的用例库」")],
    [tr("发布到市场"), tr("在「我的用例库」点「发布」或「发布整组」，选分类")],
    [tr("同事安装"), tr("在市场按分类浏览，点「安装」或「安装整组」")],
    [tr("用例库执行"), tr("到「我的用例库」自动执行或交给 agent 做")],
  ];
  steps.forEach(([t, d], i) => {
    const step = el("div", "lan-guide-step");
    step.append(
      el("span", "lan-guide-step-num", String(i + 1)),
      el("div", "lan-guide-step-t", t),
      el("div", "lan-guide-step-d", d),
    );
    flow.append(step);
  });
  return flow;
}

/** 可复制的指令块（固定模板；局域网 http 拿不到剪贴板时退化成选中正文）。 */
function guidePrompt(): HTMLElement {
  const promptText = tr(PROMPT_KEY);
  const promptEl = el("p", "lan-guide-prompt-text", promptText);
  const status = el("span", "lan-guide-status");
  const copyBtn = el("button", "btn primary lan-guide-copy");
  copyBtn.type = "button";
  copyBtn.textContent = tr("复制指令");
  copyBtn.onclick = () => copyPrompt(promptText, promptEl, status);
  const head = el("div", "lan-guide-prompt-head");
  head.append(el("span", "lan-guide-kicker", tr("可复制的指令")), status, copyBtn);
  const box = el("div", "lan-guide-prompt");
  box.append(head, promptEl);
  return box;
}

/** ① 让 AI 写用例，再发到市场。 */
function guideAiSection(): HTMLElement {
  const sec = el("div", "lan-guide-sec");
  sec.append(
    guideHeading("1", tr("让 AI 写用例，再发到市场")),
    el(
      "p",
      "",
      tr(
        "在对话里对 AI 说一句话，它就会用 MCP 服务 e2e 把用例写进「我的用例库」。存好后回到「我的用例库」，点右栏的「发布」或中栏底部「发布整组」，选分类（默认 jira，可新建）。可以直接复制下面这段，把 <组名>、<分类> 换成你的：",
      ),
    ),
    guidePrompt(),
    el(
      "p",
      "lan-guide-tech",
      tr(
        '技术细节：AI 先调 mcp({ server: "e2e" }) 发现工具，再用 e2e_save_case 保存；自动用例用 bundle 随包收齐脚本、框架、锁定依赖和 bundle.environment 测试环境；回包的 portable.ok 为 false 时按 hint 改完再存。',
      ),
    ),
  );
  return sec;
}

/** ② 同事在市场里浏览、安装。 */
function guideMarketSection(): HTMLElement {
  const sec = el("div", "lan-guide-sec");
  sec.append(
    guideHeading("2", tr("同事在市场里浏览、安装")),
    el(
      "p",
      "",
      tr(
        "市场按顶部分类胶囊（全部 / jira / 其他组 / 自建分类）、关键字和排序筛选。左栏按发布者 + 组名聚合，中栏按前置依赖排好顺序，右栏看期望、命令与发布者。点右栏「安装」或中栏底部「安装整组（N 条）」，用例就进他的「我的用例库」，页面会提示一键跳过去执行。",
      ),
    ),
  );
  return sec;
}

/** ③ 在「我的用例库」执行。 */
function guideRunSection(): HTMLElement {
  const sec = el("div", "lan-guide-sec");
  sec.append(
    guideHeading("3", tr("在「我的用例库」执行")),
    el(
      "p",
      "",
      tr(
        "市场不提供直接执行入口。到「我的用例库」点「自动执行」或「交给 agent 做」，跑完自动记一笔结果（pass / fail / blocked）；执行记录、产物与批量记录都在库页对应弹窗里看。",
      ),
    ),
    el(
      "p",
      "lan-guide-tech",
      tr(
        "安装来的用例如果 cwd 在你机器上不存在（那是发布者的路径），右栏会标「这台机器上没有」，执行时会落到当前会话目录。",
      ),
    ),
  );
  return sec;
}

/** 两张卡：组 / 子组 / 依赖；为什么会被拒发。 */
function guideCards(): HTMLElement {
  const cards = el("div", "lan-guide-cards");
  cards.append(
    guideCard(tr("组、子组与前置依赖"), [
      tr("组 = 发布者 + 组名：同名组从不同人发来是两组，互不覆盖。"),
      tr("子组：同一组里按 suite 字段再分子组。"),
      tr("前置依赖：中栏按 dependsOn 排顺序，行上标「前置 · N 条依赖」「依赖 #K」。"),
      tr("「安装整组（N 条）」一次装齐全组；只有自己发布的组才有「删除整组」。"),
      tr("右栏单条动作：安装 / 更新 / 卸载 / 删除。"),
    ]),
    guideCard(tr("为什么会被拒发"), [
      tr("命令或脚本里写了本机绝对路径（如 C:/…、/c/…）：发布前会换成 <cwd> / <case>，换不掉就拒发。"),
      tr("旧包还带着 profile：不再支持，把账号、密码、数据库配置并进 bundle.environment 后再存。"),
      tr("e2e_save_case 回包 portable.ok=false：保存时就按 hint 改好，别等发布才被拒。"),
      tr("市场装来的包不是沙箱，脚本以当前用户权限运行；只安装信任的来源。"),
    ]),
  );
  return cards;
}

function guideCard(title: string, lines: string[]): HTMLElement {
  const card = el("div", "lan-guide-card");
  card.append(el("h4", "", title));
  const list = el("ul");
  for (const line of lines) list.append(el("li", "", line));
  card.append(list);
  return card;
}

/** 底栏：提醒 + 去我的用例库 + 知道了。 */
function guideFoot(): { foot: HTMLElement; goLib: HTMLButtonElement; ok: HTMLButtonElement } {
  const foot = el("div", "lan-guide-foot");
  const hint = el("span", "lan-guide-foot-hint", tr("只安装信任的来源：独立目录不是沙箱，脚本以当前用户权限运行。"));
  const goLib = el("button", "btn", tr("去我的用例库"));
  goLib.type = "button";
  const ok = el("button", "btn primary", tr("知道了"));
  ok.type = "button";
  foot.append(hint, goLib, ok);
  return { foot, goLib, ok };
}

/** 复制指令：局域网 http 下 `navigator.clipboard` 可能不存在，退化成「选中正文按 Ctrl+C」。 */
function copyPrompt(text: string, promptEl: HTMLElement, status: HTMLElement): void {
  const clip = navigator.clipboard;
  if (typeof clip?.writeText !== "function") {
    const range = document.createRange();
    range.selectNodeContents(promptEl);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    status.textContent = tr("浏览器不给复制：已选中，按 Ctrl+C 拿走");
    return;
  }
  void clip.writeText(text).then(
    () => {
      status.textContent = tr("已复制");
      window.setTimeout(() => {
        if (status.textContent === tr("已复制")) status.textContent = "";
      }, 1600);
    },
    () => {
      status.textContent = tr("复制失败");
    },
  );
}
