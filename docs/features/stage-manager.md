# 台前调度

左侧「开新会话」下方的「台前调度」按钮把界面切成一块聚焦视图：只留下正在工作的会话，像 macOS 台前调度一样把当前对话浮成一张独立的窗，减少周围信息的干扰。

## 界面

- 打开后 `html[data-stage="on"]`：
  - 顶栏、工作区标签行、置顶会话行、底部标签栏全部收起；
  - 左侧只保留「开新会话」「台前调度」按钮，以及「正在工作」的会话缩略卡片（正在运行、等待审批 / 回答，外加当前打开的会话）；
  - 右侧当前会话是一张浮在背景上的圆角对话窗，带三颗 macOS 风格的红黄绿灯与标题栏；输入框贴在同张窗的底边（一条发丝分隔线），不再另套一层卡片；
  - 右侧边缘常驻一条竖排页签条（需要你 / 执行 / 代码评审 / 工作流，默认折叠，`html[data-stage-right="off"]`）；点一颗展开该页的右侧栏（`data-stage-right="open"`），再点当前页签收起；
  - 窗口右上角贴边有一颗「⋯」按钮（`.stage-edge-btn`），点开后从右侧贴边处向左滑出一条浮在页面上的横向工具横条（`.stage-banner`，不在对话窗里），里面镜像主页面顶栏右侧的全部功能按钮（会话分享 / 产物 / 终端 / 记录 / 内网通 / 随手问 / Jira / 邮箱 / Everything / 设置 / 右侧面板开关等，按当前可见状态同步）；点镜像按钮等同于点顶栏上的原按钮，顶栏状态变化时横条自动刷新；再次点击贴边按钮横条滑回右侧收起；
  - 点击缩略卡片直接切到对应会话，缩略卡片按 id 复用 DOM，切换时尺寸 / 旋转 / 投影走 CSS 过渡，不重放入场动画。
- 再点一次「台前调度」退出，恢复原来的三栏 / 顶栏布局。
- 手机窄栏（`html[data-compact="true"]`）不启用这套换壳，按钮收起。

## 实现

- `web/src/stage-view.ts` 负责按钮、缩略条与对话窗标题栏；`web/src/stage.css` 负责换壳样式（全部限定在 `html[data-stage="on"]:not([data-compact="true"])` 下）。
- 缩略列表复用左栏的 `buildTree().live`（与「正在工作」同一套判定），`web/src/session-badge.ts` 的 `liveBadge()` 提供档位与文案。
- 右侧页签条由 `stage-view.ts` 挂在 `.main` 第 4 列，页签数据实时跟随右栏里的 `.exec-tabs button[data-exec-tab]`（MutationObserver 同步），点页签会代为切到对应 app 页签。
- 顶栏工具横幅由 `stage-view.ts` 从 `.topbar` 直接可见的 `.icon-btn.wide` / `.set-btn` / `.branch-chip` 克隆成镜像按钮，点击时转发给原按钮；MutationObserver 监听顶栏的隐藏、禁用、标题与标签变化并重建镜像。
- 右栏折叠（默认）时 `hostAskDock()` 返回假，待回答 / 审批面板留在对话输入框上方，不会因为右栏收起而消失。
- 开关状态存 `localStorage` 的 `pi.stage`（`1` / `0`），刷新后保持台前调度模式；右栏展开状态不持久化，刷新回到折叠。

## 怎么验

```bash
npm --prefix web run typecheck
node --experimental-strip-types web/tests/session-badge-unit.mjs
```

改样式后在浏览器点一下「台前调度」：
- `html[data-stage="on"]`、左栏只剩缩略条，顶栏与标签行不可见；
- 点别的缩略卡能切会话并更新窗口标题；
- 再点一次恢复原布局。
