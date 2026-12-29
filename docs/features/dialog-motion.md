# 弹窗缩放动效（从触发按钮长出 / 缩回按钮）

**默认开启。** 开关在 **设置 → 外观 → 工作区 →「弹窗从触发按钮弹出」**（存在 `pi.prefs.dialogZoom`，布尔值，默认 `true`；老版本默认关时隐式落盘的 `false` 没有 `dialogZoomSet` 标记，升级后仍按默认开，用户拨过关才认存下来的值；子页顶部卡片显示「弹窗缩放动效：开 / 关」）。关闭时弹窗保持原版「从上方落下」动效、JS 不做任何变量写入；开启后：

打开 Dialog（设置、确认框、仓库/分支/笔记面板、系统管理、邮件弹层、内网通 p.modalp 等）时，弹窗从**你刚点击的那颗按钮**的位置缩放展开；关闭时再对称地缩回那颗按钮。解释「从哪来、到哪去」的空间关系（对应 pdocs/UI STYLE.mdp §3.7）。

## 效果与参数

  **关键帧**：pweb/src/mac base.cssp 的 pmac window inp / pmac window outp 只动合成属性 popacityp / ptranslatep / pscalep，不自写 pcubic bezierp。
    入场：p320ms var(  mac ease)p，pfromp 为 popacity:0; translate: var(  win tx) var(  win ty); scale: var(  win s)p。
    退场：p.mac leavingp 上的 pmac window out 200ms var(  mac ease)p，ptop 读同一组变量，pstartLeavingp 在 pLEAVE_MSp（210ms）后真正移除节点。
  **源点计算**（pweb/src/win motion.tsp）：
    全局捕获阶段记住最近一次点击 / 键盘激活的按钮（模块加载即装好监听，第一次开弹窗也认得）。
    起始缩放比 = p源按钮宽度 ÷ 面板宽度p，夹在 p[0.22, 0.85]p 之间（小按钮对大弹窗也不会缩成黑点，且只做等比缩放、不压扁文字）。
    面板若自带 ptransform: translate( 50%, 50%)p 居中，单靠公式会差一个偏移量：模块在 p.win flip prepp（panimation: nonep）态给面板临时设内联 ptranslatep + pscalep 实测一次屏幕中心偏差，按祖先 pzoomp 折算回局部 px 修正变量，然后撤掉内联值。同步完成、不跨帧，外观字号 100%–150% 下中心误差 < 1px。

## 覆盖范围与豁免

  **自动覆盖**所有 pmarkSurface(…, "window")p / pdata mac surface="window"p 浮层（含 pdata mac enter="alert"p 的小确认框）——pmodal.tsp 的 MutationObserver 在**首次 paint 之前的 microtask** 里写好变量，绕过 pmountOverlayp 直接 pappendp 的弹窗也照样接管。
  **内网通 p.modalp**：ppeer/dialog shell.tsp 挂载时调 pprepareInlineModalZoom(modal)p，变量直接写在 p.modalp 自己身上；内网通关层是整层 preplaceChildren()p（经常关完立刻开新层），**关闭保持原有即时行为、不插延迟退场**。
  **保留专属方向性动画、不走源点**：底部抽屉 pdata mac enter="drawer"p、右侧抽屉 psidep（随手问）、显式 pnonep、暗场图片灯箱 pdata mac dim="dark"p、拖过位置的窗与 p.mac instantp 防重画。
  **降级与无障碍**：
    找不到触发按钮（快捷键打开、推送自动弹出）或源按钮已滚出视口 → 退化为**原地 pscale(0.92)p 轻微缩放淡入**（不带位移），不再从上方下落；源按钮在关闭前被删掉/移出屏幕 → 退场就地缩小（ptx=ty=0p）。
    pprefers reduced motion: reducep：不播缩放位移，pstartLeavingp 直接返回 false（立即移除节点），CSS 动画时长压到 1ms。

## 原型与决策

五个候选方案的交互对比原型留档在分支 pprototype/dialog motionp（pweb/prototypes/dialog motion.htmlp），最终选定 D 方案（Zoom from source），决策记录见 pdocs/DECISIONS.mdp D632。

## 怎么验

命令清单与说明见 pdocs/TESTING.mdp：

pppbash
node   experimental strip types web/tests/win motion unit.mjs   # 纯函数：位移/缩放比/偏差修正
PW_PATH=<playwright 路径> node probes/win zoom from source.mjs  # 真 Chromium 几何与退场探针（不需 build、不起 bridge）
ppp

## 源点识别与壳层细节（D636）

- **触发源**：`pointerdown` 的目标可以是按钮里的子元素（如 `<svg>/<path>` 图标），用 `closest(TRIGGER_SELECTOR)` 向上找按钮；正在退场（`.mac-leaving`）的旧面板里的按钮仍算有效的触发源，连点两个面板时新面板从刚点的那颗展开。
- **开关只认 `data-win-zoom`**：入场与退场源点动画的 CSS 条件都只看 `[data-win-zoom]`（`win-motion` 首帧前写），不看 `html[data-dialog-zoom="1"]`；中途拨开关不会把已经打开的窗的 `animation-name` 换掉重播一遍，开着的源点窗关掉开关后关闭仍缩回按钮。
- **拖过位置的窗**：`prepareWindowZoom` 发现面板带 `.win-moved` 就不写 `data-win-zoom`，保留 `.win-moved.win-enter` 的原地淡入（规则在 `mac.css`，不再用 `:has()`）。
- **快捷键面板**：`openKeysSheet` 的面板同样 `markSurface(back, "window")`，接入源点缩放与观察器。
- **挂 body 的设置控制台**：`.st-back > .st-console`（`--st-zoom` 可能 1.5）也走源点缩放；`prepareWindowZoom` 在量 `rect0` 前先加 `win-flip-prep` 摘掉原版入场动画（`mac-window-in` 带 `scale(.94)` + `transform-origin: 50% 0` 会把量到的盒子和中心算歪）。
- **贴边 dock**：`data-mac-surface="dock"`（终端 dock 等）也接源点缩放，根节点自身播 `mac-window-src-in`；终端 dock 首次从隐藏显示时由 `showTermDock()` 调 `prepareWindowZoom(dock)`，隐藏/零尺寸时不接，之后 raise 不重播。
- **同帧换面板**：`retireSheetNode` 只在**同一种面板**同帧换新（重画）时给新面板挂 `mac-instant` 跳过入场；换到别的面板（设置 → 展示等）旧面板自己演完退场、新面板正常演入场。
