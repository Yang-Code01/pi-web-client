# 弹窗缩放动效（从触发按钮长出 / 缩回按钮）

**默认关闭。** 开关在 **设置 → 外观 → 工作区 →「弹窗从触发按钮弹出」**（存在 `pi.prefs.dialogZoom`，布尔值，默认 `false`；子页顶部卡片显示「弹窗缩放动效：开 / 关」）。关闭时弹窗保持原版「从上方落下」动效、JS 不做任何变量写入；开启后：

打开 Dialog（设置、确认框、仓库/分支/笔记面板、系统管理、邮件弹层、内网通 `.modal` 等）时，弹窗从**你刚点击的那颗按钮**的位置缩放展开；关闭时再对称地缩回那颗按钮。解释「从哪来、到哪去」的空间关系（对应 `docs/UI-STYLE.md` §3.7）。

## 效果与参数

- **关键帧**：`web/src/mac-base.css` 的 `mac-window-in` / `mac-window-out` 只动合成属性 `opacity` / `translate` / `scale`，不自写 `cubic-bezier`。
  - 入场：`320ms var(--mac-ease)`，`from` 为 `opacity:0; translate: var(--win-tx) var(--win-ty); scale: var(--win-s)`。
  - 退场：`.mac-leaving` 上的 `mac-window-out 200ms var(--mac-ease)`，`to` 读同一组变量，`startLeaving` 在 `LEAVE_MS`（210ms）后真正移除节点。
- **源点计算**（`web/src/win-motion.ts`）：
  - 全局捕获阶段记住最近一次点击 / 键盘激活的按钮（模块加载即装好监听，第一次开弹窗也认得）。
  - 起始缩放比 = `源按钮宽度 ÷ 面板宽度`，夹在 `[0.22, 0.85]` 之间（小按钮对大弹窗也不会缩成黑点，且只做等比缩放、不压扁文字）。
  - 面板若自带 `transform: translate(-50%,-50%)` 居中，单靠公式会差一个偏移量：模块在 `.win-flip-prep`（`animation: none`）态给面板临时设内联 `translate` + `scale` 实测一次屏幕中心偏差，按祖先 `zoom` 折算回局部 px 修正变量，然后撤掉内联值。同步完成、不跨帧，外观字号 100%–150% 下中心误差 < 1px。

## 覆盖范围与豁免

- **自动覆盖**所有 `markSurface(…, "window")` / `data-mac-surface="window"` 浮层（含 `data-mac-enter="alert"` 的小确认框）——`modal.ts` 的 MutationObserver 在**首次 paint 之前的 microtask** 里写好变量，绕过 `mountOverlay` 直接 `append` 的弹窗也照样接管。
- **内网通 `.modal`**：`peer/dialog-shell.ts` 挂载时调 `prepareInlineModalZoom(modal)`，变量直接写在 `.modal` 自己身上；内网通关层是整层 `replaceChildren()`（经常关完立刻开新层），**关闭保持原有即时行为、不插延迟退场**。
- **保留专属方向性动画、不走源点**：底部抽屉 `data-mac-enter="drawer"`、右侧抽屉 `side`（随手问）、显式 `none`、暗场图片灯箱 `data-mac-dim="dark"`、拖过位置的窗与 `.mac-instant` 防重画。
- **降级与无障碍**：
  - 找不到触发按钮（快捷键打开、推送自动弹出）或源按钮已滚出视口 → 退化为**原地 `scale(0.92)` 轻微缩放淡入**（不带位移），不再从上方下落；源按钮在关闭前被删掉/移出屏幕 → 退场就地缩小（`tx=ty=0`）。
  - `prefers-reduced-motion: reduce`：不播缩放位移，`startLeaving` 直接返回 false（立即移除节点），CSS 动画时长压到 1ms。

## 原型与决策

五个候选方案的交互对比原型留档在分支 `prototype/dialog-motion`（`web/prototypes/dialog-motion.html`），最终选定 D 方案（Zoom from source），决策记录见 `docs/DECISIONS.md` D630。

## 怎么验

命令清单与说明见 `docs/TESTING.md`：

```bash
node --experimental-strip-types web/tests/win-motion-unit.mjs   # 纯函数：位移/缩放比/偏差修正
PW_PATH=<playwright 路径> node probes/win-zoom-from-source.mjs  # 真 Chromium 几何与退场探针（不需 build、不起 bridge）
```
