# 台前调度

左侧「开新会话」下方的「台前调度」按钮把界面切成一块聚焦视图：只留下正在工作的会话，像 macOS 台前调度一样把当前对话浮成一张独立的窗，减少周围信息的干扰。

## 界面

- 打开后 `html[data-stage="on"]`：
  - 顶栏、工作区标签行、置顶会话行、底部标签栏全部收起；
  - 左侧只保留「开新会话」「台前调度」按钮、 「正在工作」标题行（右侧带「垃圾箱」「管理」入口，打开主页面同一扇会话管理面板的垃圾箱 / 管理列表，关闭后仍停在台前调度），以及「正在工作」的会话缩略卡片（正在运行、等待审批 / 回答，外加当前打开的会话）；
  - 右侧当前会话是一张浮在背景上的圆角对话窗，带三颗真按钮的窗口灯与标题栏（macOS 摆左上角红黄绿；Windows / Linux / 平板等其它系统按浏览器平台摆右上角、镜像成绿黄红且红贴最右）：红灯归档当前会话（沿用现有归档落点，留在台前调度，空态禁用），黄灯开关对话窗右缘的调宽拖柄（点亮即显示：强调色竖线 + 中部 3×44px 把手，左右拖改宽、窗保持居中，520px ~ 所在列宽、默认 940px，宽度记在 `localStorage` 的 `pi.stageChatW`，拖柄显隐不记忆，空态可用），绿灯给「浏览器不允许网页触发全屏，请按 F11」轻提示（网页不能触发浏览器级 F11 全屏，不调 Fullscreen API，空态可用）；悬停或聚焦只提亮并显示功能提示；输入框贴在同张窗的底边（一条发丝分隔线），不再另套一层卡片；
  - 右侧边缘常驻一条竖排页签条（需要你 / 执行 / 代码评审 / 工作流，默认折叠，`html[data-stage-right="off"]`）；点一颗展开该页的右侧栏（`data-stage-right="open"`），再点当前页签收起；
  - 窗口右上角贴边有一颗「⋯」按钮（`.stage-edge-btn`），点开后从右侧贴边处向左滑出一条浮在页面上的横向工具横条（`.stage-banner`，不在对话窗里），里面镜像主页面顶栏里的全部可见功能按钮（会话分享 / 产物 / 终端 / 记录 / 内网通 / 随手问 / Jira / 邮箱 / Everything / 设置 / 提醒铃 / 右侧面板开关等，只排除左栏折叠按钮，按当前可见与禁用状态同步）；点镜像按钮等同于点顶栏上的原按钮，顶栏状态变化时横条自动刷新；再次点击贴边按钮横条滑回右侧收起；顶部出现「服务已更新，刷新后生效」（`.update-bar`，`z-index: 80`）时横幅自动挪到它下面（`body.has-update-bar .stage-banner`，由 `web/src/view-shape.ts` 的观察器维护类名，按 `--ui-scale` 折回布局 px），不会被它压住 产物 / 终端 / 内网通 这几颗；
  - 点击缩略卡片主体直接切到对应会话，缩略卡片只在真实信息上做两行：第一行是会话名（过长省略），第二行左边是工作区名小字、右边是状态——「待回答 / 待确认」不论是不是当前卡都用文字徽标（「待回答 N」带份数）常显，其余状态是不带字的圆点（当前卡才补文字）；迷你窗格与骨架装饰已去掉；每张卡左缘有一条 4px 满高的工作区色条（颜色取该会话所属工作区的哈希色，同一工作区同色、不同工作区异色；「未分组」按同一规则取色），普通卡面保持中性面板底与中性描边；当前（选中）卡在原有放大尺寸、深投影与右移 4px 之上叠 18% 工作区色淡底 + 70% 同色描边，色条不变；色条是纯装饰（不占焦点、不改读屏文案）；卡片保留轻微倾角与当前卡略大的尺寸（168×86 / 当前 200×108）；缩略卡片按 id 复用 DOM，切换时尺寸与位置走 FLIP 补间（只动 `translate` / `scale`，在合成线程上跑），倾角与当前卡的深投影只淡入淡出，不重放入场动画；
  - 每张缩略卡片带「重命名」「归档 / 取消归档」与「删除」三颗动作按钮，只在悬停、键盘聚焦或当前卡片上显示（平时不见、不占位、不改变卡片尺寸）；点动作不切换当前会话；点「重命名」后第一行会话名变成输入框（Enter / 失焦提交，Esc 取消，空白或未变不发 rename），编辑中点输入框或卡片其他位置不切会话；归档是开关，已归档的当前卡片显示取消归档；删除沿用主页面两步确认（4 秒内第二下才移入垃圾箱），被终端占用的会话删除按钮禁用并显示同样提示；归档 / 删除当前会话后的落点按台前调度缩略条上看到的顺序算（右邻 → 左邻 → 空态），不拿主页面的 ★ 行（那里可能有条子上根本没有的会话，比如终端占用 / 非接管）；交接过的会话被归档时仍按 #484 先落到它的接棒者（`handoffTo` 优先于邻居），不受这条影响。
- 再点一次「台前调度」退出，恢复原来的三栏 / 顶栏布局。
- 窗口窄过 900px（`html[data-compact="true"]`）时不启用台前调度：按钮收起，界面退回普通布局（左栏照常显示工作区与会话树）；重新拉宽后若 `pi.stage` 仍为 `1` 会自动回到台前调度。

## 实现

- `web/src/stage-view.ts` 负责按钮、缩略条与对话窗标题栏；`web/src/stage.css` 负责换壳样式（规则限定在 `html[data-stage="on"]:not([data-compact="true"])` 下；组件根节点在普通模式默认隐藏）。`StageView.active` 要求 `data-stage="on"` 且不在窄栏；窗口跨过窄栏断点时 `syncCompact()` 调用 `stage.syncActive()` 切换普通界面并触发重画。
- 三颗窗口灯（`.stage-lights`）是真 `<button>`（`.stage-light.red` / `.yellow` / `.green`），`title` / `aria-label` 走 `tr()` 并补齐 en / ja。平台判定 `stageLightsSide()` 看浏览器所在系统（`navigator.userAgentData.platform` → `navigator.platform` → `navigator.userAgent`）：仅 macOS 桌面算左侧，Windows / Linux / iPad / Android / 未知归右侧；iPadOS 桌面 UA（`MacIntel` + 触摸点）不能误算成 macOS。结果落 `html[data-stage-lights="left|right"]` 供 CSS 摆放；右侧时 DOM 顺序与视觉顺序一起镜像成绿、黄、红。标题栏 `grid-template-columns: 52px minmax(0, 1fr) 52px` 两侧对称，灯在哪边标题都居中。
- 红灯归档复用 `StageActions.archiveIds([currentId], true)`，落点交给现有 `switchAfterArchive`（右邻 → 左邻 → 空态），`StageView` 只保存当前会话 id 并在 `render()` 里同步 `setCurrent()`；空态禁用并显示「没有可归档的会话」。台前调度下 `switchAfterArchive` 与 `session.gone` 的落点序列取 `StageView.visibleIds()`（最近一次铺出来的缩略条顺序，含合成当前行），普通布局仍用 ★ 行 `rowIds`；序列里没有当前会话时由 `landingRow()` 把它补在第 1 格（#188 口径）。
- 黄灯拖柄 `setGrip()` 挂在 `.chat-pane` 右缘（`.stage-chat-grip`，9px 命中区），显隐只存在视图内存（`html[data-stage-grip]`），切会话 / 退出台前调度 / 刷新默认收起；点亮即显形（D595）：`::after` 1px 竖线默认用 `--accent` 45% 混合，`::before` 是中部 3×44px 强调色把手（圆角 999px、静态不位移，hover / 拖动只提亮），不再等 hover 才现形。`startDrag()` 计算宽度（向右拖变宽、向左变窄，折回布局 px），写 `html` 的 `--stage-chat-w`（台前调度作用域下 `.chat-pane` 的 `width: min(100%, var(--stage-chat-w, 940px))`），clamp 520px ~ `maxChatW()`（`.main` 网格第 2 轨），并持久化到 `localStorage` 的 `pi.stageChatW`；右栏展开时只视觉 clamp 不写记忆值，收起右栏 / teardown 时 `restoreChatW()` 恢复记住的宽度。
- 绿灯不调用 Fullscreen API（网页脚本无权触发浏览器级 F11 全屏；`requestFullscreen` 进的是「标签页全屏」，鼠标到顶部会出浏览器自己的 X 退出按钮而不是标签栏，D595）：按钮 `title` / `aria-label` 为「全屏（按 F11）」，点击经 `StageHost.toast`（App 传入的 `flashToast` 出口）提示「浏览器不允许网页触发全屏，请按 F11」，不改变 `fullscreenElement`、不改布局；空态同样可用。
- 缩略列表复用左栏的 `buildTree().live`（与「正在工作」同一套判定），`web/src/session-badge.ts` 的 `liveBadge()` 提供档位与文案。身份不全的接管会话标着 `hidden`（D606，#1068）—— 不进「正在工作」也不进列表，不会长出一张叫「新会话」的幽灵卡。卡片内容只有真信息（`.stage-thumb-name` / `.stage-thumb-ws` / `.stage-thumb-state` 与右侧徽标 / 圆点）：第二行的右侧元素由 `sessionBadge()` 判定——`pending`（待回答 / 待确认）时换成 `.stage-thumb-badge`（warn 色胶囊，文案「待回答」「待回答 N」「待确认」），不管是不是当前卡都常显；其余状态保持小圆点（`.stage-thumb-dot` + `liveBadge` 的 `cls`），只有当前卡在圆点旁补状态文字。
- 工作区色条（#1061，D601）：`updateThumb()` 把 `row.color`（`buildTree` 预算好的 `wsColor(groupId)`）写进卡片根节点的 `--ws-color`；台前调度里不在 `tree.live` 的当前会话合成行由 `render(tree, current, currentGroupId)` 收下 `app.ts` 传的 `wsIdOf(session, workspaces)`（与 `buildTree` 归组共用同一条规则），色条仍按真实工作区取色、第二行仍写真实工作区名。`stage.css` 的 `.stage-thumb::before` 画左缘色条（`width: var(--ws-bar-w)`、`background: var(--ws-color)`、圆角贴卡片 12px、`pointer-events: none`；`::after` 已被当前卡的窗口投影占用），普通卡面保持 `--panel` / `--line-soft`。`.stage-thumb.active` 的底色 / 描边改成 `color-mix(in srgb, var(--ws-color) var(--ws-bar-tint), var(--panel))` 与 `color-mix(in srgb, var(--ws-color) var(--ws-bar-line), var(--line))`，色条不变；`--ws-bar-w` / `--ws-bar-tint` / `--ws-bar-line` 在 `theme-tokens.css` 的 `:root` 定义，左栏「正在工作」行共用同一份。色值不写进 CSS，也不给 background / border 加过渡（仍守 D593）；排序保持急迫优先，状态圆点、徽标与动作按钮不变。
- 「垃圾箱」「管理」两颗入口挂在 `.stage-head` 右侧的 `.stage-head-acts` 里，通过 `StageActions.manager.open("trash" | "list")` 打开同一扇 `SessionManager` 面板的对应视图；面板关闭后仍在台前调度。
- 缩略卡片根节点是 `.stage-thumb`（`div`），主体是 `.stage-thumb-main`（是 `div[role="button"][tabindex="0"]`，不是 `<button>`：重命名时名字行里要装一个 `<input>`；`aria-current` 挂在它上面，Enter / Space 等同点击），动作按钮是叠在右上角的 `.stage-thumb-acts`（绝对定位，拆在主体外面，避免按钮嵌套）。动作按钮显隐走 CSS 的 `:hover` / `:focus-within` / `.active`；隐藏时仍保留在 Tab 序里，键盘聚焦到它会触发 `:focus-within` 显现。
- 缩略卡的重命名走与主界面同一个协议：`StageActions` 暴露 `applyRename(id, raw)`（它内部的 `applyRename` 会乐观改本地名字并发 `rename` 消息）与 `renderSessions`；台前调度自己的输入态（`renameId` / `renameDraft` / `renameFocus`）住在 `StageView` 里，不与主界面左栏那一份串位。铅笔按钮只调 `startRename(id)`，名字行里的 `.rename-input.stage-thumb-rename` 输入框直接沿用主界面左栏改名输入框的样式配方，重画期间原地复用（不重建、不丢焦点与光标）；重排时正在输入的卡不挪 DOM 节点（移动含焦点输入框的节点会触发 blur 提前提交）；提交走 `commitRename()` → `actions.applyRename()`；编辑中点击卡片空白处（`mousedown` 记下当时是否在编辑，`click` 据此收手）只失焦提交、不切会话；退出台前调度、被编辑的卡从缩略条消失时把输入态清掉。
- 卡片动作经由 `StageHost.actions`（App 实现的 `StageActions` 接口）复用已有流程：`archiveIds([id], on)`；删除走同一个 `deleteOne(id)` 与共享的 `cardDelArm` 4 秒待确认状态；已归档状态读 `manage.archived`，待确认状态读 `cardDelArm`；`SessionManager.deleteBlocked()` / `deleteWhy()` 提供终端占用禁用与提示。台前调度侧不另写落点、计时器或删除判定；切换会话调 `openFromList()`，重画调 `renderAll()`。
- 右侧页签条由 `stage-view.ts` 挂在 `.main` 第 4 列，页签数据实时跟随右栏里的 `.exec-tabs button[data-exec-tab]`（MutationObserver 同步），点页签会代为切到对应 app 页签。展开后的右栏面板（`.pane[data-region="queue"]`）自己是滚动容器（`overflow-y: auto`）：执行、工作流等页在台前调度下照样能用滚轮滚到底，页签条仍贴顶。
- 聊天里的计划折叠卡（`openExecPlanFromChat`）跳到执行面板时：先把回看的轮次拨回当前轮，台前调度下经 `stage.openRightTab("exec")` 展开右栏并切到执行页（普通布局下若右栏收起也会展开），再滚动并闪一下计划区。
- 顶栏工具横幅在 `web/src/stage-banner.ts`（`StageBanner`，`stage-view.ts` 只挂载并转调）：从 `.topbar` 直接子级的可见按钮（排除 `.side-toggle[data-side="left"]`）加 `.ws-session-row .remind-bell`（默认壳里提醒铃挂在 ★ 行右端）克隆成镜像按钮，点击时转发给原按钮；镜像按源按钮缓存、**原地更新**（#1110 / D617）：横幅打开时挂 MutationObserver 监听顶栏与 ★ 行的隐藏、禁用、标题与标签变化，但只有源按钮的签名（禁用 / 标题 / aria-label / aria-pressed / class / 子节点）真变了才刷新那一颗镜像，没变就不碰 DOM，顺序 / 成员变了才 `insertBefore` 对齐 —— 不再每次顶栏变动都 `banner.replaceChildren()` 全量重建（以前 `renderTop()` 每轮重写 title / sub 文本都会触发重建，按钮节点被换掉、右对齐的横幅宽度一变左边几颗就平移）；关闭或退出时断开观察器。
- 台前调度下右栏折叠（默认）时 `hostAskDock()` 返回假，待回答 / 审批面板留在对话输入框上方；通过右侧页签条展开右栏后 `AskDock.askDock()` 把 `data-stage-right="open"` 视同右栏展开（即使 `app.collapsed.queue` 仍为真），提问面板移到右栏，输入框上方只留占位文案（同一份问题不会画两套），`syncAskDock()` 也不会为这道题去改正常右栏的折叠状态。展开 / 收起右栏时通过 `onToggle` 通知 App 重画（含 ask dock）。
- 开关状态存 `localStorage` 的 `pi.stage`（`1` / `0`），刷新后保持台前调度模式；右栏展开状态不持久化，刷新回到折叠。
- 退出台前调度或进入窄栏时 `stage-view.ts` 会拆掉右侧页签条、断开它的 MutationObserver，普通模式不残留隐藏 DOM 与观察器。
- 切换动效（D593）：`stage.css` 的 `.stage-thumb` 只过渡 `opacity` 与 `rotate`（倾角放在独立的 `rotate` 属性上）；当前卡更深的窗口投影画在 `::after` 上、只过渡 `opacity`；入场淡入只挂在新建卡片的 `.enter` 类上，放完就摘（换顺序时 `insertBefore` 不会重放）。尺寸 / 位置变化由 `web/src/stage-flip.ts` 做 FLIP：`render()` 只在「当前会话 + 卡片顺序」变了时先量旧外框、改完 DOM 再量新外框，用 WAAPI 从旧外框补间 `translate` / `scale` 回原位，时长与曲线读 `--dur-spring` / `--mac-ease`，`prefers-reduced-motion` 下不做。**不要再给卡片过渡 width / height / padding / box-shadow / transform / 背景色 / 边框色**：这些每帧都要在主线程重排、重绘或重算样式，切会话时主线程正忙着画对话窗，动效就会卡。卡片动作条用实底不用玻璃（卡片本身不透，铺 `backdrop-filter` 只会让补间的每帧重算模糊）。动作按钮的图标只在归档 / 待确认 / 锁定状态变化时重建。
- 会话显示名统一走 `web/src/session-badge.ts` 的 `sessionName()`，工作区显示名走 `web/src/tree.ts` 的 `groupNameOf()`。

## 怎么验

```bash
npm --prefix web run typecheck
node --experimental-strip-types --test web/tests/session-badge-unit.mjs
node --experimental-transform-types --test web/tests/tree-unit.mjs
node probes/manage-ui.mjs
node probes/stage-switch.mjs   # 切换动效：只动合成属性、不重放入场、不逐帧重排
node probes/stage-lights.mjs   # 三颗窗口灯：平台摆放 + 归档 / 调宽（点亮即显拖动条）/ 绿灯提示按 F11 + 空态
node probes/stage-archive-neighbor.mjs   # 归档 / 删除当前会话的落点按缩略条邻居算，不跳到 ★ 行里条子外的会话（假桥 + 真 Chromium）
node probes/stage-thumb-badges.mjs   # 缩略卡内容、待回答 / 待确认常显徽标与就地重命名
node probes/stage-right-panel.mjs    # 台前调度右栏：执行 / 工作流可滚到底；收起时点聊天计划卡会展开右栏并显示当前计划；历史轮次跳回当前轮
node probes/stage-banner.mjs         # 台前调度顶栏工具横幅（#1110 / D617）：无关顶栏变动不重建横幅、源按钮变了只原地更新那一颗、慢点击不被顶栏噪声打断、点镜像能开终端 / 产物 / 内网通、update-bar 出现时横幅挪到它下面（125% / 150% 字号）
node probes/workspace-color-bar.mjs  # 缩略卡与左栏「正在工作」行的工作区色条：4px 满高条、普通中性底、当前卡 18% 淡底 + 70% 同色描边、三套主题（#1061）
```

改样式后在浏览器点一下「台前调度」：
- `html[data-stage="on"]`、左栏只剩缩略条，顶栏与标签行不可见；
- 点别的缩略卡能切会话并更新窗口标题；
- 「正在工作」标题行的「管理」「垃圾箱」分别打开管理列表 / 垃圾箱，关闭后仍在台前调度；
- 缩略卡片平时不露动作按钮，悬停 / 键盘聚焦 / 当前卡片才显示重命名、归档与删除；点动作不切走当前会话；点重命名后名字行变成输入框且自动全选，Enter / 失焦保存（卡片与对话窗标题跟着改名，同一套 `rename` 协议），Esc 取消回原名；编辑中点卡片空白处只失焦提交、不切会话；归档非当前卡片后它从缩略条消失，归档当前卡片后落到邻居或空态；删除第一下只进入待确认（4 秒后复位）、第二下才进垃圾箱，锁定会话的删除禁用；
- 有会话挂着「待回答」或「待确认」时，它的缩略卡在非当前状态下也显示对应的文字徽标（多份时带数字），不只是颜色圆点；卡片上只有会话名、工作区名与状态，没有假窗格与骨架条；
- 三颗窗口灯：macOS 在左（红黄绿）；模拟 Windows 平台在右（绿黄红，红贴最右）；红灯归档当前会话并落到邻居 / 空态，空态红灯禁用；黄灯点亮立即出现可见右缘拖柄（强调色竖线 + 中部把手），左右拖动改宽且窗保持居中，宽度刷新 / 切会话保留、拖柄默认收起，右栏展开按剩余列宽 clamp、收起恢复；绿灯只给「请按 F11」轻提示，不进入浏览器全屏、不弹 X 退出按钮；
- 再点一次恢复原布局。

窄栏与右栏回归：
- 存着 `pi.stage=1` 时把窗口缩到 900px 以下：按钮收起、左栏显示普通工作区树，拉宽后自动回到台前调度；
- 展开右栏的「需要你」页签后，提问面板只在右栏里出现一份，输入框上方不再重复画题目卡。
