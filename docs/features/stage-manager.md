# 台前调度

左侧「开新会话」下方的「台前调度」按钮把界面切成一块聚焦视图：只留下正在工作的会话，像 macOS 台前调度一样把当前对话浮成一张独立的窗，减少周围信息的干扰。

## 界面

- 打开后 `html[data-stage="on"]`：
  - 顶栏、工作区标签行、置顶会话行、底部标签栏全部收起；
  - 左侧只保留「开新会话」「台前调度」按钮，以及「正在工作」的会话缩略卡片（正在运行、等待审批 / 回答，外加当前打开的会话）；
  - 右侧当前会话是一张浮在背景上的圆角对话窗，带三颗 macOS 风格的红黄绿灯与标题栏；输入框贴在同张窗的底边（一条发丝分隔线），不再另套一层卡片；
  - 右侧边缘常驻一条竖排页签条（需要你 / 执行 / 代码评审 / 工作流，默认折叠，`html[data-stage-right="off"]`）；点一颗展开该页的右侧栏（`data-stage-right="open"`），再点当前页签收起；
  - 窗口右上角贴边有一颗「⋯」按钮（`.stage-edge-btn`），点开后从右侧贴边处向左滑出一条浮在页面上的横向工具横条（`.stage-banner`，不在对话窗里），里面镜像主页面顶栏里的全部可见功能按钮（会话分享 / 产物 / 终端 / 记录 / 内网通 / 随手问 / Jira / 邮箱 / Everything / 设置 / 提醒铃 / 右侧面板开关等，只排除左栏折叠按钮，按当前可见与禁用状态同步）；点镜像按钮等同于点顶栏上的原按钮，顶栏状态变化时横条自动刷新；再次点击贴边按钮横条滑回右侧收起；
  - 点击缩略卡片直接切到对应会话，缩略卡片按 id 复用 DOM，切换时尺寸 / 旋转 / 投影走 CSS 过渡，不重放入场动画。
- 再点一次「台前调度」退出，恢复原来的三栏 / 顶栏布局。
- 窗口窄过 900px（`html[data-compact="true"]`）时不启用台前调度：按钮收起，界面退回普通布局（左栏照常显示工作区与会话树）；重新拉宽后若 `pi.stage` 仍为 `1` 会自动回到台前调度。

## 实现

- `web/src/stage-view.ts` 负责按钮、缩略条与对话窗标题栏；`web/src/stage.css` 负责换壳样式（规则限定在 `html[data-stage="on"]:not([data-compact="true"])` 下；组件根节点在普通模式默认隐藏）。`StageView.active` 要求 `data-stage="on"` 且不在窄栏；窗口跨过窄栏断点时 `syncCompact()` 调用 `stage.syncActive()` 切换普通界面并触发重画。
- 缩略列表复用左栏的 `buildTree().live`（与「正在工作」同一套判定），`web/src/session-badge.ts` 的 `liveBadge()` 提供档位与文案。
- 右侧页签条由 `stage-view.ts` 挂在 `.main` 第 4 列，页签数据实时跟随右栏里的 `.exec-tabs button[data-exec-tab]`（MutationObserver 同步），点页签会代为切到对应 app 页签。
- 顶栏工具横幅由 `stage-view.ts` 从 `.topbar` 直接子级的可见按钮（排除 `.side-toggle[data-side="left"]`）加 `.ws-session-row .remind-bell`（默认壳里提醒铃挂在 ★ 行右端）克隆成镜像按钮，点击时转发给原按钮；横幅打开时才挂 MutationObserver 同时监听顶栏与 ★ 行的隐藏、禁用、标题与标签变化并重建镜像，关闭或退出时断开。
- 台前调度下右栏折叠（默认）时 `hostAskDock()` 返回假，待回答 / 审批面板留在对话输入框上方；通过右侧页签条展开右栏后 `AskDock.askDock()` 把 `data-stage-right="open"` 视同右栏展开（即使 `app.collapsed.queue` 仍为真），提问面板移到右栏，输入框上方只留占位文案（同一份问题不会画两套），`syncAskDock()` 也不会为这道题去改正常右栏的折叠状态。展开 / 收起右栏时通过 `onToggle` 通知 App 重画（含 ask dock）。
- 开关状态存 `localStorage` 的 `pi.stage`（`1` / `0`），刷新后保持台前调度模式；右栏展开状态不持久化，刷新回到折叠。
- 退出台前调度或进入窄栏时 `stage-view.ts` 会拆掉右侧页签条、断开它的 MutationObserver，普通模式不残留隐藏 DOM 与观察器。
- 会话显示名统一走 `web/src/session-badge.ts` 的 `sessionName()`，工作区显示名走 `web/src/tree.ts` 的 `groupNameOf()`。

## 怎么验

```bash
npm --prefix web run typecheck
node --experimental-strip-types --test web/tests/session-badge-unit.mjs
node --experimental-transform-types --test web/tests/tree-unit.mjs
```

改样式后在浏览器点一下「台前调度」：
- `html[data-stage="on"]`、左栏只剩缩略条，顶栏与标签行不可见；
- 点别的缩略卡能切会话并更新窗口标题；
- 再点一次恢复原布局。

窄栏与右栏回归：
- 存着 `pi.stage=1` 时把窗口缩到 900px 以下：按钮收起、左栏显示普通工作区树，拉宽后自动回到台前调度；
- 展开右栏的「需要你」页签后，提问面板只在右栏里出现一份，输入框上方不再重复画题目卡。
