# PLAN · 拆分 `web/src/app.ts`

> 状态：草案，等确认后按阶段开 PR。行号基于 `e685d713`（2026-12-01 的 `origin/main`），拆的过程中会漂移，以函数名为准。

## 1. 现状

`web/src/app.ts` 共 **27,692 行**，是仓库第二大文件（`styles.css`）的 3.6 倍。

| 区段 | 行 | 内容 |
|---|---|---|
| 1–421 | ~420 | 106 条 import、模块级常量与小函数（`wfNodeState`、`bgChipState`…） |
| 422–26168 | **~25,750** | `export class App`：约 270 个字段、744 个方法、`this.` 出现 5,767 次 |
| 26169–27692 | ~1,520 | 模块级类型、常量与工具函数（`Prefs`、`readPrefs`、`settingFields`、`SHORTCUTS`、`mergeInventory`、路径工具…） |

难维护的原因不是「行数多」，而是**整个应用都挤在一个类里**：

- **`onMessage` 有 1,572 行**（2383–3955），用一个 switch 处理 145 种 WS 消息，每个功能都要改这里。
- **其他特别长的方法**：`openWorkflowGraphSheet` 613 行、`openModelSheet` 496 行、`openDisplaySheet` 410 行、`build` 376 行、`openManager` 373 行、`openNewSessionSheet` 347 行、`paintViewer` 311 行。
- **字段全都是共享的**：任何方法都能读写任何状态，看不出某个功能到底依赖哪些东西。

仓库里已经有现成的拆法：`notesheet.ts` 导出 `NotesSheet` 类和 `NotesHost` 接口，`App` 只负责 `new NotesSheet(host)` 和挂载。`review-sheet.ts`、`workflow-graph.ts`、`hotdeploy.ts`、`sysmanage.ts` 等也是这样拆出去的。本计划就是**把这个模式推广到 `App` 剩下的部分**。

## 2. 目标与不做的事

**目标**

- `app.ts` 最后只保留壳：构造、`build` / `wire`、路由、会话切换、渲染调度和消息转发。目标 **≤ 4,000 行**。
- 每个功能模块对 `App` 的依赖都写成显式的 `XxxHost` 接口，看接口就知道它要用什么。
- 加防回涨守卫，拆完不会再长回去。

**不做**

- 不换框架，不引入状态库，不改 UI 和行为。每个 PR 都只**搬代码**，不顺手改逻辑；发现 bug 另开 issue。
- 不动 `styles.css`、`peer/main.ts`、`bridge/src/index.ts`、`bridge/src/sessions.ts`，等这份计划跑顺了再说。

## 3. 拆分模式（每个模块都照这个做）

```ts
// web/src/model-sheet.ts
export interface ModelSheetHost {
  send(msg: unknown): void;            // 代替 this.socket.send
  session(): SessionView | null;       // 只读：用 getter，不交出字段
  setSheet(kind: string, el: HTMLElement): void;
  closeSheet(): void;
  // ……只列这个模块真正用到的
}

export class ModelSheet {
  constructor(private host: ModelSheetHost) {}
  open(...): void { /* 原 openModelSheet 的方法体 */ }
  onMessage(msg: ServerMsg): boolean { /* 处理自己的消息，返回是否已处理 */ }
}
```

规则：

1. **Host 接口用方法，不用字段。**读写都包一层（`session()`、`setFoo(v)`），以后 `App` 改内部实现，模块不受影响。
2. **状态跟着模块走。**只有这个模块读写的字段（例如 `workflowDraft`、`workflowStore`）一起搬进模块类；`App` 也要用的留在 `App`，通过 Host 暴露。
3. **模块级 helper 跟着搬。**文件尾部的类型和函数（例如 `settingFields`、`SHORTCUTS`、`mergeInventory`、`readBrowserCfg`）属于哪个模块就搬到哪个模块。
4. **`App` 里只留一行转调**：`private modelSheet = new ModelSheet(this.modelHost())`，原调用点改成 `this.modelSheet.open(...)`。
5. **i18n 不受影响**：`tr("中文")` 照常用；`i18n-check.mjs` 扫的是源码字面量，搬文件不会少键（每个 PR 都由 typecheck 兜底）。

## 4. 基础设施（第 0 阶段，先做）

| # | 内容 | 为什么先做 |
|---|---|---|
| 0a | **行数守卫** `web/tools/size-budget.mjs`：读一份预算表（`app.ts: 27692`），文件超过预算就失败，挂进 `typecheck`。每个拆分 PR 顺手把预算改成新的行数。 | 只许变小，拆完不会回涨 |
| 0b | **弹层生命周期接口** `SheetHost`：把 `setSheet` / `closeSheet` / `overlay` / `retireSheet` / `pushEscLayer` 收成一个共用接口 | 第 1 阶段每个弹层都要用，先定好不用每次重写 |
| 0c | **消息分发骨架**：`App.onMessage` 前面加一个 `handlers: Array<(msg) => boolean>`，按顺序问已注册的模块，没人认领再走原来的 switch | 模块搬走时可以连同自己的 `case` 一起搬走，不用一次性重写 1,572 行 |

## 5. 分阶段清单

「耦合」= 这段代码引用的不同 `this.*` 成员个数，越小越好拆。

### 第 1 阶段：低耦合的独立弹层（约 -4,000 行）

| PR | 搬到 | 来源（方法） | 约行数 | 耦合 |
|---|---|---|---|---|
| 1 | `workflow-graph-sheet.ts` | `openWorkflowGraphSheet`、`openWorkflowStepSheet`、`renderWorkflowPanel` 及 `workflow*` / `wf*` 工具方法 | 1,050 | 22 |
| 2 | `model-sheet.ts` | `openModelSheet`、`fillModelChip`、`requestModels`，以及模块尾的 `shortModelName` / `sameModel` / `modelMultiplier` | 600 | 23 |
| 3 | `new-session-sheet.ts` | `openNewSessionSheet`、`launchOptionsBox`、`recentCwds`、`defaultCwd`、`createSession` | 430 | 24 |
| 4 | `session-manager.ts` | `openManager`、`mgrRow`、`mgr*`、`archiveIds` / `deleteOne` / `revive*`、`MgrView` 等 | 780 | 34 |
| 5 | `display-sheet.ts` | `openDisplaySheet`、`fontSliderRow`、`paintLookCards`、`setDisplayTab`、`paintConnPage`、`paintChromePane`、`paintWsTabsPane`，以及 `Prefs` / `readPrefs` / `SIZE_*` / `layoutDemo` | 1,500 | 31 |
| 6 | `term-dock.ts` | `openTerminal` … `disposeTermDock`、`*TermGeom`、`wireTerm*`、`TermTab` / `TermAi` | 550 | 37 |
| 7 | `shortcuts.ts` | `installShortcuts`、`runAction`、`openKeysSheet`、`startCapture`，以及 `SHORTCUTS` / `MAC_KEYS` / `loadKeys` 等 | 330 | — |

建议从 **PR 1（工作流图）** 开始：方法最长，`this.*` 依赖却最少，几乎都是 `workflow*` 自己的状态，最适合把模式跑通。

### 第 2 阶段：`onMessage` 拆完（约 -1,500 行）

第 1 阶段每搬一个模块，就把对应的 `case` 一起带走。这一阶段把剩下的按消息前缀（`review.*` 10 种、`ext.*` / `term.*` 各 7 种、`skill.*` 6 种、`auth.*` 6 种…）先在 `app.ts` 里改成 `handleReviewMsg(msg)` 这样的私有方法，`switch` 只剩分派；之后随第 3 阶段把这些方法搬走。

**调整（第 2 阶段第一个 PR 起）**：先在 `app.ts` 里改成私有方法会让 `app.ts` 净增（每组多出方法头、内层 `switch`、分派标签），与 `size-budget`「只许变小」冲突，所以不走这一步。改成：帧归哪个模块，就由那个模块的 `handleMsg(msg): boolean` 认领（`msgRouter.add`），`case` 原样搬过去；状态还在 `App` 里的前缀组，等第 3 阶段建模块时连同 `case` 一起搬。第一批：`term.*` → `TermDock`，`delete.result` / `restore.result` / `purge.result` → `SessionManager`。

### 第 3 阶段：有共享状态的领域控制器（约 -16,000 行）

这些块依赖多，要先把用到的状态整理成 Host 方法。**每块可能需要 2–3 个 PR。**

| 领域 | 搬到 | 来源区段（约） | 约行数 | 耦合 |
|---|---|---|---|---|
| 设置 | `settings-sheet.ts` | `openSettingsSheet` … `paintTrust`（14650–16512）+ `settingFields` / `SettingsView` | 2,000 | 高 |
| 扩展 / MCP / 市场 / 登录 | `ext-manager.ts`、`market-panel.ts` | `paintExtIfOpen` … `answerLogin`（16593–18268）+ `Ext*` / `LanMarket*` 类型 | 1,750 | 112 |
| 评审与自动评审 | `review-panel.ts` | `reviewDir` … `openReviewFinding`（20323–21530）+ 字段区里 `reviewModel` 那一段 | 1,250 | 125 |
| 执行面板 / 浏览器卡 / 队列 | `exec-panel.ts`、`browser-panel.ts`、`queue-panel.ts` | 21531–24201（不含已在第 1 阶段搬走的工作流） | 2,000 | 高 |
| 问一下（ask dock） | `ask-dock.ts` | `askDock` … `answerAsk`（19840–20306） | 470 | 54 |
| 输入框 / 附件 / 补全 / 后台任务 | `composer.ts`、`bg-runs.ts` | `updateComplete` … `renderApprovals`（18360–19839） | 1,500 | 高 |
| 查看器 / 预览 / 翻译 / 编辑器 | `viewer.ts`、`translate-pane.ts`、`file-editor.ts` | `answerPreviewOpen` … `choose`（10686–13512），`paintViewer` 在其中 | 2,800 | 高 |
| 产物与 diff | `artifacts-sheet.ts` | `openArtifactsSheet` … `sideBySide`（10132–10685） | 550 | 中 |
| 工作区树 / 标签 / 置顶 | `ws-tree.ts`、`ws-tabbar.ts`、`pin-strip.ts` | 8689–10131、24965–26159 | 2,700 | 高 |
| 失败台账 | `fail-ledger-ui.ts` | `recordFail` … `failSaved`（12008–12377） | 370 | 中 |
| 技能 / 上下文 / 策略 / 交接 | `skill-panel.ts`、`context-sheets.ts` | 7034–8067 | 1,030 | 中 |

顺序：先做**边界清楚的**（失败台账、产物、问一下、技能），再做**状态纠缠的**（工作区树、查看器、执行面板、设置）。后面这几块开工前，先单独开一个 issue 画出它们的状态依赖图。

### 第 4 阶段：收尾

- `App` 只剩壳：`constructor`、`build`、`wire`、`routeFromHash` / `go`、`openSession` / `redraw` / `renderAll`、消息分发，以及各模块 Host 的组装。
- 字段区（当前 685–1243）应缩到 100 行以内。
- `size-budget` 把 `app.ts` 预算定到 4,000，并给新拆出来的模块统一设上限（例如 1,500），防止出现新的「小 `app.ts`」。

## 6. 每个 PR 的验收清单

一个 PR 只搬一个模块。照规矩开一个 worktree，标题写 `refactor(web): 拆出 <模块>`。

- [ ] `npm --prefix web run typecheck` 通过（i18n、viewport、各 unit 测试都在里面）
- [ ] `npm --prefix web run build` 通过
- [ ] 跑与该模块相关的 probe（例如模型弹层跑 `probes/` 里对应的那几个；不确定时用 `rg -l <方法名或类名> probes` 找）
- [ ] 用 `pi-web-client-test-dev` 起测试环境，手动点一遍该功能的主路径，字号 100% / 150% 各看一眼
- [ ] diff 里除了搬移、`this.x` → `this.host.x()` 和 import 之外**没有逻辑改动**（审查时用 `git diff --color-moved` 确认）
- [ ] `size-budget` 里的 `app.ts` 预算更新成新的行数

## 7. 风险与对策

| 风险 | 对策 |
|---|---|
| 搬的时候漏了 `this` 绑定（回调里的 `this` 指向变了） | 统一用箭头函数或在构造里绑定；TS 的 `noImplicitThis` 会报出大部分问题 |
| 两个模块循环依赖 | 模块之间不互相 import，只通过 `App` 的 Host 互相调用 |
| 和并行开发的 PR 冲突（`app.ts` 是改动热点，已有 742 次提交） | 一次只搬一块、尽快合并；开工前先在 issue 里认领区段，避免两人同时动 |
| 行为悄悄变了 | 只搬不改；`--color-moved` 审查；probe 和手测双保险 |
| Host 接口越写越大 | 超过约 15 个方法就说明边界划错了，先停下来重新切分 |

## 8. 粗略节奏

| 阶段 | PR 数 | `app.ts` 预计剩余 |
|---|---|---|
| 0 基础设施 | 1–2 | 27,700 |
| 1 独立弹层 | 7 | ~23,500 |
| 2 `onMessage` | 1–2 | ~22,000 |
| 3 领域控制器 | 15–20 | ~5,000 |
| 4 收尾 | 1–2 | ≤ 4,000 |
