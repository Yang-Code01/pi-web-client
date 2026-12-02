/**
 * D481：执行面板「现在」卡上的「思考中 · 已 N 字」点开的那扇窗。
 *
 * 起因：右栏只给一行字数 + 一句被切到 120 字的摘要（`execNowCard()` 的 `.exec-now-summary`），
 * 整段思考在界面上无处可读。用户要的是「点一下能看到里面到底想了什么」。
 *
 * 几个刻意的选择（见 D481）：
 * - **专用阅读框，不复用「参数」对话框**：思考是要「读」的正文（无衬线 13.3/1.75、段间留白、
 *   行宽 60ch），参数是「扫」的结构（等宽 pre）。壳仍是同一档材质（`.argdialog-*` 那套头/身/按钮），
 *   只换正文排版与底部那一行。
 * - **跟随最新 / 暂停**：流式时默认贴底；用户往上滚就自己停下并冒出「↓ 跳到底部」，回到底部自动恢复。
 *   一刀切的「永远贴底」会抢走用户的位置，一刀切的「不跟」则新内容永远看不见。
 * - **只重画最后一段**：段落切分在 `thinktext.ts`（`splitThinking`），追加时前面的段落一个字节都不动。
 * - 窗看的是**打开那一刻的那一段**思考。这一段结束时冻在原地（`finish()`），不跟着下一段清空 ——
 *   那会把用户正在读的东西从眼皮底下抽走。
 */
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import { openModalShell } from "./modalshell.ts";
import { hasParagraphBreak, splitThinking, visibleTail } from "./thinktext.ts";

export interface ThinkDialogStats {
  /** 这一段思考已经产出的字数（跟卡片上写的是同一个数）。 */
  chars: number;
  /** 从开始思考到现在；不流式时为 null。 */
  elapsedMs: number | null;
}

export interface ThinkDialogFact {
  key: string;
  value: string;
}

export interface ThinkDialogOpts {
  /** 标题：「思考中」/「上一轮思考」/「正在写回复」。 */
  title: string;
  text: string;
  /** 还在流：标题栏带秒数、尾部有光标、默认贴底、多一颗「跟随最新」。 */
  live: boolean;
  stats: ThinkDialogStats;
  /** 底部那一行事实胶囊（模型 / 思考档位）。 */
  facts?: ThinkDialogFact[];
  /** 复制成功 / 失败的反馈（app 的 toast）。 */
  toast: (text: string, bad?: boolean) => void;
  /** 窗关掉了（✕ / Esc）：app 借此把手里的 handle 清掉。 */
  onClose?: () => void;
  /** 关窗后焦点还给谁（入口那一行每秒都会被重画，开窗时记下的那颗早没了）。 */
  restoreFocus?: () => HTMLElement | null;
}

export interface ThinkDialogHandle {
  /** 流里新到的一段正文。 */
  append(text: string): void;
  /** 整段换掉：缓冲裁过头部之后重画一次。 */
  setText(text: string): void;
  /** 刷新字数与秒数（app 的秒表调它）。 */
  setStats(stats: ThinkDialogStats): void;
  /** 这一段流完了：光标与「跟随最新」退场，窗留在原地给用户读。 */
  finish(): void;
  close(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function openThinkDialog(opts: ThinkDialogOpts): ThinkDialogHandle {
  // 只复用 `.argdialog-*` 那套内部件（抬头 / 徽章 / 按钮 / 胶囊）的样式类，不借用 `.argdialog` 这个
  // 遮罩类名：那是「参数」窗的标记，探针要按它数参数窗开没开。壳（遮罩 / inert / Esc / Tab / 抓手）
  // 与 `.argdialog` 共用 `modalshell.ts` 那一份。
  const panel = el("div", "argdialog-panel thinkdialog-panel");

  // ── 抬头：徽章 + 标题 / 字数 · 秒数 + 复制 · 跟随 · 关 ─────────────────
  const head = el("div", "argdialog-head");
  const glyph = el("span", "argdialog-glyph");
  glyph.append(icon("sparkle", { size: 15 }));
  const headtext = el("div", "argdialog-headtext");
  const titleEl = el("strong", "argdialog-title", opts.title);
  const subEl = el("span", "argdialog-sub");
  headtext.append(titleEl, subEl);
  const actions = el("div", "argdialog-actions");

  let text = opts.text;
  const copy = el("button", "argdialog-btn argdialog-copy", tr("复制")) as HTMLButtonElement;
  copy.type = "button";
  copy.onclick = () => {
    // 「看到什么拷什么」：拷的是正文，不含标题、字数与胶囊。
    // `navigator.clipboard` 在局域网 http 地址下**不存在**：可选链必须包住调用本身，
    // 写成 `navigator.clipboard?.writeText(text).then(...)` 会连 `.then` 一起短路 ——
    // 按下去既没有成功也没有失败，看着像按钮坏了。拿不到就退化成「选中，自己按 Ctrl+C」。
    const done = navigator.clipboard?.writeText(text);
    if (!done) {
      const range = document.createRange();
      range.selectNodeContents(reader);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      opts.toast(tr("这台机器是 http 打开的，浏览器不给复制：已选中，按 Ctrl+C 拿走"), true);
      return;
    }
    void done.then(
      () => opts.toast(tr("已复制到剪贴板")),
      () => opts.toast(tr("复制失败"), true),
    );
  };

  let live = opts.live;
  let stats = opts.stats;
  /** 跟着长：默认跟，用户往上滚就停（`setFollow(false)`）。 */
  let follow = live;

  const followBtn = el("button", "thinkdialog-follow") as HTMLButtonElement;
  followBtn.type = "button";
  const followDot = el("span", "thinkdialog-dot");
  followBtn.append(followDot, el("span", "", tr("跟随最新")));
  const paintFollow = () => {
    followBtn.setAttribute("aria-pressed", String(follow));
    followDot.classList.toggle("on", follow);
    followBtn.title = follow ? tr("正在跟随最新内容，往上滚就暂停") : tr("已暂停，点一下跟着最新内容走");
  };

  const close = el("button", "argdialog-btn argdialog-close") as HTMLButtonElement;
  close.append(icon("close", { size: 13 }));
  close.type = "button";
  close.setAttribute("aria-label", tr("关闭"));

  actions.append(copy);
  if (live) actions.append(followBtn);
  actions.append(close);
  head.append(glyph, headtext, actions);

  // ── 正文 ────────────────────────────────────────────────────────────
  // 正文本身要能拿焦点：不然键盘用户（不靠鼠标/触控板）只能在前排按钮间打转，
  // PageDown / 方向键滚不到正文，长思考最多读到首屏（复审第 7 条）。
  const body = el("div", "argdialog-body thinkdialog-body");
  body.tabIndex = 0;
  body.setAttribute("role", "region");
  body.setAttribute("aria-label", tr("思考正文"));
  const reader = el("div", "think-text");
  body.append(reader);
  /** 尾部那根光标：跟着最后一段走。 */
  const caret = el("span", "think-caret");
  /** 还在长的那一段（它的内容由 `pending` 决定，每次整体重写）。 */
  let tailEl: HTMLElement | null = null;
  /** 还没遇到空行的那一截正文（原样，可能带首尾换行）。 */
  let pending = "";
  /** 尾段**当前画出来的样子**：等于 `visibleTail(pending)`，用来判断还能不能直接往后接。 */
  let pendingShown = "";

  const parkCaret = () => {
    if (live && tailEl) tailEl.append(caret);
  };
  const paintTail = () => {
    if (!tailEl) return;
    // `pending` 原样保存（含首尾换行，下一次追加还要靠它凑空行），画出来时才去掉首尾那点换行。
    pendingShown = visibleTail(pending);
    tailEl.textContent = pendingShown;
    parkCaret();
  };
  const paint = (next: string) => {
    reader.replaceChildren();
    tailEl = null;
    const split = splitThinking(next);
    for (const part of split.done) {
      const p = el("p", "think-p", part);
      reader.append(p);
    }
    tailEl = el("p", "think-p");
    reader.append(tailEl);
    pending = split.tail;
    paintTail();
  };

  // ── 底部一行：事实胶囊 + 「跳到底部」 ────────────────────────────────
  const foot = el("div", "thinkdialog-foot");
  const facts = el("div", "thinkdialog-facts");
  const jump = el("button", "thinkdialog-jump") as HTMLButtonElement;
  jump.type = "button";
  jump.hidden = true;
  jump.append(el("span", "", "↓"), el("span", "", tr("跳到底部")));
  for (const fact of opts.facts ?? []) {
    const chip = el("span", "argdialog-fact");
    chip.append(el("b", "", fact.key), el("span", "", fact.value));
    chip.title = `${fact.key} ${fact.value}`;
    facts.append(chip);
  }
  // 没内容就不装这一条：`.thinkdialog-foot` 自己带 7px 内边距与一条上边框，空着挂在底下就是一条灰条。
  if (facts.childElementCount) foot.append(facts);
  if (live) foot.append(jump);
  const hasFoot = foot.childElementCount > 0;

  const paintSub = () => {
    const chars = Number(stats.chars ?? 0);
    subEl.textContent =
      live && stats.elapsedMs !== null
        ? tr("{p1} 字 · {p2} 秒", { p1: chars, p2: (stats.elapsedMs / 1000).toFixed(1) })
        : tr("{p1} 字|思考阅读框", { p1: chars });
  };

  const atEnd = () => body.scrollHeight - body.scrollTop - body.clientHeight < 12;
  const syncJump = () => {
    jump.hidden = follow || atEnd();
  };
  const setFollow = (on: boolean) => {
    follow = on;
    paintFollow();
    if (on) body.scrollTop = body.scrollHeight;
    syncJump();
  };

  panel.append(head, body, ...(hasFoot ? [foot] : []));
  paint(text);
  paintSub();
  paintFollow();

  // 区分「自己贴底带出来的滚动」与「用户往上滚了」：贴底之后滚动位置就在底部，`atEnd()` 成立。
  // 往上滚 → 暂停跟随；滚回底部 → 自己恢复。
  body.addEventListener("scroll", () => {
    if (!live) return;
    const end = atEnd();
    // 位置变了才动「跟随」；位置没变也要刷一次「跳到底部」的显隐（暂停时用户自己上下滚）。
    if (follow !== end) setFollow(end);
    else syncJump();
  });
  followBtn.onclick = () => setFollow(!follow);
  jump.onclick = () => setFollow(true);

  // ── 壳：Esc / ✕ / 背景 inert / Tab 都在 `modalshell.ts`（与「参数」对话框同一份，D232） ───
  const shell = openModalShell({
    className: "thinkdialog",
    label: opts.title,
    panel,
    geomId: "thinking",
    min: [420, 320],
    // Tab 循环里是**当下真能按的东西**：流式时多一颗「跟随最新」，暂停时长出「跳到底部」
    //（不然键盘用户停在那儿就回不去了），右下角那只抓手也得够得着。
    stops: (grip) => [
      copy,
      ...[followBtn].filter((node) => node.isConnected),
      ...[jump].filter((node) => node.isConnected && !node.hidden),
      body,
      close,
      ...(grip ? [grip] : []),
    ],
    initialFocus: () => close,
    onClose: () => opts.onClose?.(),
    restoreFocus: () => opts.restoreFocus?.() ?? null,
  });

  const handle: ThinkDialogHandle = {
    append(chunk) {
      if (!chunk || shell.closed || !tailEl) return;
      text += chunk;
      // 尾段里不可能已经藏着分界（切完就把分界吃掉了），所以新的空行只可能由「尾段末尾那一串空白 +
      // 新到的这一块」拼出来 —— 只拿那一小截去试，别每个 delta 都把整段（上限 256 KB）重切一遍、
      // 再把尾段整体重写一遍（那是 O(n²)，还会把正在增长那一段的选区抹掉）。
      const boundary = /[ \t\n]*$/.exec(pending)?.[0] ?? "";
      if (hasParagraphBreak(boundary + chunk)) {
        const split = splitThinking(pending + chunk);
        for (const part of split.done) reader.insertBefore(el("p", "think-p", part), tailEl);
        pending = split.tail;
        paintTail();
      } else if (pendingShown !== pending) {
        // 上一次画的时候尾部被裁过（结尾停在换行 / 只有空白的半行）：老实重画一次，
        // 因为「直接往后接」会漏掉被裁掉的那个换行。
        pending += chunk;
        paintTail();
      } else {
        // 快路径：画出来的就是 pending 本身，直接往尾段末尾接一个文本节点。
        pending += chunk;
        pendingShown = pending;
        tailEl.append(document.createTextNode(chunk));
        parkCaret();
      }
      if (follow) body.scrollTop = body.scrollHeight;
      syncJump();
    },
    setText(next) {
      if (shell.closed) return;
      text = next;
      paint(text);
      if (follow) body.scrollTop = body.scrollHeight;
      syncJump();
    },
    setStats(next) {
      if (shell.closed) return;
      stats = next;
      paintSub();
    },
    finish() {
      if (shell.closed || !live) return;
      live = false;
      caret.remove();
      // 收尾要摘掉「跟随最新」、藏掉「跳到底部」：焦点要是正停在这两颗上（键盘用户刚 Tab 过去），
      // 先交给 ✕ —— 不然焦点掉回 body（遮罩外全是 inert），当场失去落点与读屏提示。
      const hadFocus = document.activeElement === followBtn || document.activeElement === jump;
      followBtn.remove();
      jump.hidden = true;
      if (hadFocus) close.focus();
      // 最后一段本来就没内容（刚好停在空行 / 只有空白上）：别留一个空段落撑着高度。
      // 还有内容就重画一次 —— 收尾后那点「空格先到、换行没到」的半行由 `visibleTail()` 去掉。
      if (tailEl) {
        if (visibleTail(pending) === "") tailEl.remove();
        else paintTail();
      }
      tailEl = null;
      paintSub();
    },
    close() {
      shell.close();
    },
  };

  close.onclick = () => shell.close();

  // 壳挂上去之后才知道视口与兄弟节点，所以「贴底 / 同步跳到底部」放在壳的构造函数之后。
  if (follow) body.scrollTop = body.scrollHeight;
  syncJump();
  return handle;
}
