# 台前调度

左侧「开新会话」下方的「台前调度」按钮把界面切成一块聚焦视图：只留下正在工作的会话，像 macOS 台前调度一样把当前对话浮成一张独立的窗，减少周围信息的干扰。

## 界面

- 打开后 `html[data-stage="on"]`：
  - 顶栏、工作区标签行、置顶会话行、底部标签栏、右栏与队列全部收起；
  - 左侧只保留「开新会话」「台前调度」按钮，以及「正在工作」的会话缩略卡片（正在运行、等待审批 / 回答，外加当前打开的会话）；
  - 右侧当前会话是一张浮在背景上的圆角对话窗，带三颗 macOS 风格的红黄绿灯与标题栏；
  - 点击缩略卡片直接切到对应会话。
- 再点一次「台前调度」退出，恢复原来的三栏 / 顶栏布局。
- 手机窄栏（`html[data-compact="true"]`）不启用这套换壳，按钮收起。

## 实现

- `web/src/stage-view.ts` 负责按钮、缩略条与对话窗标题栏；`web/src/stage.css` 负责换壳样式（全部限定在 `html[data-stage="on"]:not([data-compact="true"])` 下）。
- 缩略列表复用左栏的 `buildTree().live`（与「正在工作」同一套判定），`web/src/session-badge.ts` 的 `liveBadge()` 提供档位与文案。
- 台前调度期间 `hostAskDock()` 返回假，待回答 / 审批面板留在对话输入框上方，不会因为右栏收起而消失。
- 状态只存在页面里（不持久化），刷新回到普通布局。

## 怎么验

```bash
npm --prefix web run typecheck
node --experimental-strip-types web/tests/session-badge-unit.mjs
```

改样式后在浏览器点一下「台前调度」：
- `html[data-stage="on"]`、左栏只剩缩略条，顶栏与标签行不可见；
- 点别的缩略卡能切会话并更新窗口标题；
- 再点一次恢复原布局。
