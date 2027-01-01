# UI 风格规范（macOS）

**这份文档是界面视觉的唯一真源。** 改任何样式、加任何面板、写任何 `border-radius` / 颜色 / 阴影之前，先读完它。

它回答的只有一件事：**这个界面长什么样才算对。** 不回答「为什么是这样」（那是 `DECISIONS.md` 里 D342 / D350 / D353 / D394 / D417 / D453 / D455 / D456 的事），也不回答功能怎么工作。

> 本文不是建议。机器守卫 `web/tests/ui-style-unit.mjs` 会检查下面标 🔒 的条目，违规时 `npm --prefix web run typecheck` 直接失败。
> 为什么这道门要有：2026-11 一次盘点发现仓库里有 **995 处随手写的圆角、181 处自拼阴影、471 处脱离 token 的硬编码色值**——它们不是谁有意做错，是每次开发时「没有标准答案，那就随手写一个」。这份文档补的就是标准答案，守卫让它不再被下一次「就写个 7px 吧」冲掉。

---

## 0. 一句话原则

**这是 macOS 应用，不是彩色 SaaS 后台。**

判据（拿不准时挨个问自己）：

1. 这块东西**浮在内容上面**吗（菜单、弹层、工具栏、HUD）？→ 玻璃。否则 → 实心。
2. 这个颜色**表达状态**吗（成功 / 警告 / 危险 / 进行中）？→ 信号色。否则 → 灰阶。
3. 这个动效**在解释空间关系**吗（从哪来、到哪去）？→ 用 `--mac-ease` 播。否则 → 不要动效。
4. 这个元素**在模仿哪个系统控件**？→ 找到它，照抄那套尺寸与材质。找不到 → 先别做，去 §8 申请新配方。

---

## 1. 🔒 色值只能写在两个文件里

| 文件 | 管什么 | 允许写色值 |
| --- | --- | --- |
| `web/src/theme-tokens.css` | 底 / 线 / 字 / 信号色，三套主题各一块 | ✅ 唯一允许 |
| `web/src/mac-base.css` | 玻璃材质 / 阴影 / 壁纸 / 焦点环，`--mac-*` | ✅ 唯一允许 |
| 其它 23 个 css | 只许 `var(--…)` 与 `color-mix(in srgb, var(--…) …)`；**自定义属性定义除外**（把颜色提成局部 token，见 §11） | ❌ |

**`#fff`、`#000`、`rgba(0,0,0,.2)`、`hsl(...)` 在别的文件里出现即违规**——包括 `mask-image` 里的 `#000`（写 `var(--mask-ink)`）、`text-shadow`、`linear-gradient` 的色标、SVG 的 `fill=`。

为什么这么严：换主题靠的是变量重指。写死一个 `#fff`，深色主题那一块就是白的，而且**没人会去翻第 3 个文件里第 800 行找它**。

**内容色例外（已登记，不再扩大）：** 表格浮窗（`web/src/sheet/sheet.css`）**整份文件豁免**：它是被展示的 Excel 表格（单元格底色、网格线、字体），是「数据长什么样」而不是界面材质，明确不跟主题走。表格以外的面板里，一律照本文规则。改它需谨慎：那份文件同时被主界面与内网通页面打开。

---

## 2. Token 地图（选哪个）

### 2.1 表面与线

| 变量 | 用在哪 | 别用在哪 |
| --- | --- | --- |
| `--bg` | 窗口最底的底 | 卡片（太接近底，看不出层次） |
| `--sunken` | 凹陷区：输入槽、代码块、列表底 | 浮层 |
| `--panel` | 卡片、对话框、菜单的实心底 | 贴在 `--bg` 上的大面积容器 |
| `--panel-2` / `--panel-3` | 面板内的分层块（表头、页脚、条纹行） | 页面底 |
| `--line` | 常规分隔线、卡片描边 | 焦点态 |
| `--line-soft` / `--line-strong` / `--line-lit` | 更淡的分隔 / 更强的边界 / 高对比边缘 | 随便挑一个「看着顺眼」 |

### 2.2 文字（三档，不许自造第四档）

| 变量 | 语义 | 典型 |
| --- | --- | --- |
| `--text` | 主文字 | 标题、正文、按钮字 |
| `--dim` | 次要文字 | 时间戳、说明、副标题 |
| `--faint` | 最弱 | 占位符、禁用、单位后缀 |
| `--dot-idle` | 空闲状态点 | 「未启用 / 无信号」的圆点；不用 `--faint`（深色里它亮到接近正文） |

### 2.3 信号色（四档一套，成套用）

`--ok` / `--warn` / `--danger` / `--review` 各带 `-bg`（淡底）、`-dim`（淡边）、`-ink`（实底上的字）。**用就成套用**：淡底徽标 = `background: var(--ok-bg); color: var(--ok); border: 0.5px solid var(--ok-dim)`。不许只挑一个 `--ok` 去当底色。

### 2.4 材质（`mac-base.css`，只有三档）

| 变量 | 用在哪 |
| --- | --- |
| `--mac-glass` | 大面积浮层，底下要透出内容（侧栏、HUD） |
| `--mac-glass-strong` | 需要读清楚的浮层（菜单、胶囊工具栏、气泡） |
| `--mac-glass-solid` | 几乎不透明，但还在内容之上（贴在文字旁的 chip） |
| `--mac-glass-line` | 玻璃件的 `0.5px` 描边（不是 1px） |
| `--mac-fill` / `--mac-fill-2` | 玻璃件上的悬停底色（淡 / 重） |
| `--mac-blur` / `--mac-blur-strong` | 配 `backdrop-filter`，**永远跟玻璃底色一起出现** |

配套铁律：

- 要 `backdrop-filter` 就必须有半透明底；有半透明底就必须有 `backdrop-filter`。单独一个都叫「半透明灰块」，不是玻璃。
- `--mac-glass-solid` 是例外：92% 不透明，不需要模糊。
- 玻璃件的描边一律 `0.5px solid var(--mac-glass-line)`，不是 1px。

### 2.5 特殊底与墨色（都不跟主题走）

| 变量 | 用在哪 |
| --- | --- |
| `--mac-scrim` | 轻遮罩（图片后面的灰纱） |
| `--mac-scrim-strong` | 重遮罩：模态、全屏浮层压住整页 |
| `--mask-ink` | `mask-image` 里的遮罩墨色（只认 alpha） |
| `--media-back` | 媒体查看器的纯黑衬底 |
| `--media-paper` / `--media-ink` | 预览文档的白纸 / 深底上的白字 |
| `--media-surface` | 媒体查看器的深灰面板与按钮 |
| `--tooltip-back` | 深色提示气泡的底 |
| `--ink-on-color` | **任意彩色实底上的白字**（产物类型徽标、按类上色的标签）。不用 `--accent-ink` —— 那个跟着强调色跳 |
| `--mac-traffic-close` / `-min` / `-max` | 窗口左上角那三颗（macOS 交通灯原色） |
| `--mix-white` / `--mix-black` | `color-mix(… var(--accent) 88%, var(--mix-white))` 里的「往白 / 往黑」。它们不是颜色，是调亮 / 压暗的两个端点 |

---

## 3. 刻度（只许用档位上的值）—— 🔒 守卫会查，👁 靠 review

### 3.1 圆角：八档

| 值 | 用途 | 例子 |
| --- | --- | --- |
| `0` | 贴边的直角 | 顶栏、列表行、tab 底 |
| `4px` | 极小件 | 行内色点方框、翻页箭头 |
| `6px` | 小控件 | 徽标、小 chip、小工具栏按钮 |
| `8px` | **标准控件** | 按钮、输入框、下拉、icon-btn |
| `10px`（`var(--r)`） | 卡片 | 会话卡、设置区块 |
| `12px` | 面板 / 对话框 | 弹层外壳、抽屉 |
| `18px` | 胶囊大件 | 输入胶囊、托盘 |
| `999px` / `50%` | 真圆 | 药丸按钮、头像、开关轨道、圆点 |

**禁止**：`5px` `7px` `9px` `11px` `13px` `14px` `15px` `16px` `20px` 这类「相差 1px 的第六档」。你想要的观感，上面八档里一定有一档能给。

多角写法（`4px 12px 12px 12px`）允许，但每个角的值都必须在档位上。

### 3.2 字号：七档

| 值 | 用途 |
| --- | --- |
| `10px` | 角标计数（唯一允许 < 11 的地方） |
| `11px` | 辅助文字：时间戳、单位、次要说明 |
| `12px` | 列表行、次要正文 |
| `13px` | 控件字（按钮、标签、菜单项） |
| `14px` | **正文基准**（`body` 的字号） |
| `15px` | 区块标题 |
| `17px` | 页面标题、大数字 |

**禁止半像素字号**：`10.5px` `11.5px` `12.5px` `9.5px` 一律不允许 —— 字号用整数档，视觉重量的差异靠 `font-weight` 和颜色调，不靠 0.5px。

`em` / `rem` 不在此列：它们是相对单位，本来就跟着基准走。

**两类合法例外**，必须在行尾写标记，守卫才放过：

- `font-size: 26px; /* 图标字号 */` —— 拿字符当图形（头像首字母、‹ › 箭头），字号就是图形尺寸；
- `font-size: 40px; /* 展示型大字号 */` —— 大数字 / 插画里的字号，不是正文文字。

别拿这两个标记当逃避刻度的口子：它们只对「不是文字」的元素成立。

### 3.3 字重：三档

`400`（正文）、`500`（控件）、`600`（小标题）、`650`（强调标题）。**不许 700 / 800**，也不许 `550` / `620` 这种「看着像 600」的中间值，
更不许 `bold` / `bolder` 关键字——macOS 界面不用这么重，重了就像网页。
（守卫会查 `font-weight` 与 `font:` 简写里的字重。`650` 是既有写法里最常用的强调档，收编成第四档而不是逼着改 31 处。）

### 3.4 间距：4 的倍数（👁 靠 review，守卫不查）

`2 4 6 8 10 12 16 20 24 32 40`。奇数间距（`3px` `5px` `7px` `9px` `11px`）只允许出现在「为了对齐 0.5px 发丝线」的微调里，别的地方不要。

### 3.5 描边：只有两种宽度

- `0.5px`：玻璃件、发丝分隔（现代 macOS 的样子）
- `1px`：实心控件的边框
- **容器边框禁止 2px 及以上**。需要更重就用阴影或底色区分。

守卫只查**四边**（`border` / `border-width`）：单边的 `border-left: 2px` 是引用条 / 缩进线，macOS 里本来就有；
`transparent` / `currentColor` 是用边框画形状（叉号、占位），滚动条的内缩和 spinner 的线宽也都不算。
状态点那种「挖一个洞」的效果用 `box-shadow: 0 0 0 2px …` 画，不用 border。

### 3.6 阴影：五档 + 两类结构

| 变量 | 语义 |
| --- | --- |
| `--mac-shadow-control` | 控件微阴影：按钮、chip、小件的「贴上去」 |
| `--mac-shadow-glow` | **强调色光晕**：主按钮 / 选中 chip 抬起时那一点彩色光（不是灰阴影，别用 `color-mix(var(--accent) …)` 自己拼） |
| `--mac-shadow-panel` | 贴在内容上的面板、气泡、卡片抬起 |
| `--mac-shadow-menu` | 菜单、下拉、浮出层 |
| `--mac-shadow-window` | 真窗口（对话框、独立浮窗、查看器） |

**禁止自拼 `0 8px 24px rgba(0,0,0,.4)`**。要更重的阴影，说明这东西该用 `--mac-shadow-window`；要更轻的，说明它根本不该有阴影（改用 `--line` 描边）。

`inset` 高光（`inset 0 0.5px 0 var(--mac-glass-hi)`）与环（`0 0 0 3px color-mix(in srgb, var(--accent) 26%, transparent)`）是两类**结构阴影** —— 它们描边而非抬起，不占档位。

守卫按**逗号分段**判：每一段要么是整段一个 `var(--mac-shadow-*)`、要么是环（`0 0 0 Npx …`）、要么是 `inset …`。
其余一律算自拼 —— 包括 `0 2px 8px color-mix(in srgb, var(--accent) 40%, transparent)`：混一个 token 进去不等于用了 token。

### 3.7 动效：两条曲线、三档时长

| 变量 | 语义 |
| --- | --- |
| `--mac-ease` | 位移、展开、淡入（Apple 的「快出慢收」） |
| `--mac-spring` | 按下回弹、弹簧感（`scale` 专用） |
| `--dur-1`（160ms） | 颜色 / 底色 / 描边变化 |
| `--dur-spring`（250ms） | 弹簧：`scale` / `transform` 的回弹 |
| `--dur-2`（300ms） | 位置 / 尺寸 / 透明度变化 |

**禁止自写 `cubic-bezier(...)`，也禁止裸缓动关键字**（`ease` / `linear` / `ease-in-out` / `step-start`…）。
两者都是「自己挑了一条曲线」，只是关键字更容易混进来。已有配方里那些 `scale var(--dur-spring) var(--mac-spring)` / `opacity var(--dur-1) var(--ease)` 是标准写法，照抄。

**`animation` 的时长不受三档约束**：循环动画有它自己的节奏（加载指示器 1.2s、呼吸 1.6s、进度条 0.8s），硬套 300ms 会让它看起来像卡住。`transition` 必须走三档。

### 3.7b 被两个文档各自加载的表：token 必须带兜底，兜底写在局部 token 里

`sheet/sheet.css`、`wingrip.css`、`md-copy.css` 这类表会被主界面与内网通页面**各自独立 import**，两边的 token 来源
不完全一样（peer 页面首帧还没挂 `data-theme`，`--mac-*` 那一套暂时不存在）。这类表里用
`var(--mac-shadow-window)`、`var(--accent)` 时一律给兜底值，**但兜底色只许写在表头 `:root` 的局部 token 里**，
正文只用别名 —— 守卫会查普通声明里 `var(--x, …)` 的兜底值（变量缺失时浏览器用的就是它）：

```css
:root {
  --win-grip-on: var(--accent, #007aff);
  --md-copy-shadow: var(--mac-shadow-menu, 0 2px 8px rgb(0 0 0 / 18%));
}
.win-grip-x:hover { background: var(--win-grip-on); }
```

否则导入链少一个 token，整个阴影 / 抓手会**静默消失**，而不是退化成默认样式。
只在主界面加载的表不用兜底：`main.ts` 首行 `bootTheme()` 恒挂三套主题之一，`--mac-*` 始终有定义。

### 3.8 交互手感（这条最容易被忘）

- **按钮 / 列表行 / 卡片 / 节点：hover 只改颜色、描边或阴影，不位移、不放大。** macOS 的按钮不弹起来。
  例外是**色块与箭头指示器**（`swatch` / `chip` / `chev` / `dot`）：它们靠放大或滑动告诉人「这里能点」，
  跟「按钮浮起来」不是一回事。守卫按选择器放行这几类。
- **`:active` 用 `scale: 0.96`**（icon-btn 用 `0.92`），配 `var(--mac-spring)`。这是整套界面唯一的「形体变化」。
- **拖窗口的顶栏不出「手」**（D506 / D544）：悬停与拖动全程都是普通箭头，也不换 `move`、不加
  hover 变色来暗示能拖（和终端一样，靠手势本身发现）。`grab` / `grabbing` 只留给「拖内容」的手势
  （会话 / 页签 / 胶囊排序、看图平移）。清单只写一遍：`web/tests/ui-style-unit.mjs` 的顶层常量
  `DRAG_HEAD_SELECTORS`（`.win-head-drag` / `.sd-head` / `.modal-drag` / `.term-head`）+ `body.win-dragging`，
  对应的守卫规则叫 `drag-hand`。加一扇新的可拖窗时，把这个类名也加进那个常量。
- **`prefers-reduced-motion` 下把所有 `scale` 与位移归零**，只留颜色。
- 焦点环已由 `mac-base.css` 统一给（3px 强调色光晕），**不要给元素单独写 `outline`**。

---

## 4. 材质决策树

```
这个东西是什么？
├─ 窗口本身（对话框、独立浮窗）      → --panel 实心 + --mac-shadow-window + 12px 圆角
├─ 浮在内容上的层
│   ├─ 菜单 / 下拉                  → --mac-glass-strong + --mac-blur + --mac-shadow-menu
│   ├─ 工具栏 / HUD / 侧栏          → --mac-glass + --mac-blur + 0.5px --mac-glass-line
│   └─ 贴在文字旁的小件（chip）      → --mac-glass-solid + --mac-shadow-panel
├─ 内容容器
│   ├─ 卡片                         → --panel + 0.5px --line + 10px + 无阴影
│   ├─ 卡片里的一块                 → --panel-2 / --panel-3，无描边，6px
│   └─ 凹陷输入区                   → --sunken + inset 1px --line
└─ 分隔线                          → 1px --line-soft（横向）/ 0.5px --line（纵向）
```

**一条不许破的**：同一块地方不许画两套底色/描边。历史坑 D350 / #317：`textarea` 和它的 wrapper 各画了一个框，用户看到「边框边缘有三层」。

---

## 5. 强调色：只有三处实底

强调色**实底 + 反相字**（`background: var(--accent); color: var(--accent-ink)`）只允许出现在：

> 注意限定词是「实底 **+ 反相字**」：拿强调色当底色画小点、进度条、色条是正常的（到处都有）；
> 被限制的是「一整块实底上压着需要读出内容的文字」这一种用法。

1. 主按钮（`.btn.primary`，带渐变）
2. 选中态：分段控件滑块、页签、`.chip.on`
3. 菜单的选中项（macOS 原生行为）

其余所有地方：`--accent` 只用于**文字 / 图标 / 1px 描边 / 淡底 `--accent-bg`**。不许拿强调色当大面积背景、不许当边框 2px 以上、不许当阴影主色（淡光晕除外）。

**自定义彩底（`--c` 这种）必须自带字色。** 别指望一个 `--ink-on-color` 打天下——底色的明暗千差万别，
白字压在 `#ff9f0a`（橙）上只有 2.1:1。做法：给每个色配一个 `ink`（`#ffffff` 或 `#10141a`），按
`compareContrast` 的算法挑更亮/更暗的那个，渲染时写成 `--c-ink`，CSS 用 `color: var(--c-ink)`。
当前「产物类型徽标」的七类都 ≥4.5:1（页面 8.98 / 数据 8.32 / 文档 5.66 / 其他 5.99 / 样式 5.16 / 图片 5.11 / 脚本 4.53）。

**强调色实底的区域必须处理选区反相**（D417）：那块地方选中文字要变成「反相实块」，否则选中区与底色 1:1 完全看不出来。主界面写在 `mac-base.css`，内网通页面写在 `peer/peer.css`——新加这类区域时，看那个页面加载哪份表，把选择器加进对应名单。

---

## 6. 图标

- **手绘线性 SVG**（D394）：24×24 网格、`stroke-width: 1.5`、`stroke: currentColor`、`fill: none`。
- **禁止 emoji 当图标**（🔥 ✅ ⚙️ ★ 一律不行）。禁止彩色实心图标、禁止外部图标库。
  CSS 的 `content:` 里出现 emoji 会被守卫直接拦（那是「拿字符当图标」最常见的落点）；TS 里的图标 import 靠 review。
- 图标跟着字色走（`currentColor`），不许写死颜色；需要「信号」时用信号色变量类。
- 尺寸只用 `14 / 16 / 20`。`12px` 以下线条会糊。

---

## 7. 存量与守卫怎么协作

守卫**不是**「一上来全绿」的游戏。规则分两类：

| 类型 | 行为 |
| --- | --- |
| **结构规则**（色值只能在两个 token 文件、玻璃必须配 blur、不许自写 cubic-bezier、挪窗顶栏不许有手形 / `move` 光标或 hover 提示、选择器不许用 `:has()`） | **零容忍**，没有基线 |
| **刻度规则**（圆角 / 字号 / 阴影 / 时长必须在档上） | 登记在 `web/ui-style-budget.json`，**只许变少** |

2026-11 这一轮把**两类都清到了 0**（260 处圆角、84 处阴影、271 处裸色、495 处字号、71 处裸时长、
4 处超粗容器边框、10 处 700 字重、3 处 hover 位移/放大）。所以现在基线全是 0：新增一处就红。

**不许用 `:has()`**：浏览器为了判断「谁包含匹配的子元素」，DOM 每动一下就要把带 `:has` 的祖先整棵子树
重新算样式；流式输出 / 终端回放这种高频 DOM 更新下会把主线程吃满，整页「此页面没有响应」。
需要按结构选中的（空态、横幅、底部条、空行…）一律在 JS 里按状态挂 `has-…` / `is-…` 类，选择器只认类。

改完样式后：

```bash
npm --prefix web run typecheck            # 含守卫
node web/tests/ui-style-unit.mjs --list   # 逐条看违规（行号 + 原文）
node web/tests/ui-style-unit.mjs --tighten  # 清理之后收紧基线
```

`--tighten` **只能收紧**：任何一项比基线高（或基线里缺这一项却有存量）都会失败；
确有理由要放宽时显式加 `--force`，并在 PR 里写清为什么。

---

## 8. 控件配方（照抄，不要重写）

下面每一段都是从现有代码里抽出来的**标准答案**。要做同样的东西，抄它，别自己调数值。

配方里的颜色和阴影也全部是 token —— 照抄不会触发守卫（`npm --prefix web run typecheck` 里那个）。

### 8.1 主按钮 / 次按钮 / 幽灵 / 危险

```css
/* 次按钮：实心控件底 + 0.5px 线 + 极轻内高光 */
.btn {
  border-radius: 8px;
  padding: 6px 14px;
  border: 0.5px solid var(--mac-control-line);
  background: var(--mac-control);
  box-shadow: var(--mac-shadow-control);
  font-family: var(--sans);
  font-weight: 500;
  transition:
    filter var(--dur-1) var(--mac-ease),
    scale var(--dur-spring) var(--mac-spring);
}
.btn:hover { filter: brightness(1.04); }
.btn:active { scale: 0.96; filter: brightness(0.94); }

/* 主按钮：强调色渐变 + 反相字（§5 第 1 处） */
.btn.primary {
  background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 88%, var(--mix-white)), var(--accent));
  color: var(--accent-ink);
  border-color: color-mix(in srgb, var(--accent) 70%, var(--mix-black));
}

.btn.ghost { background: transparent; border-color: transparent; box-shadow: none; }
.btn.ghost:hover { background: var(--mac-fill-2); }
.btn.danger { color: var(--danger); }
```

### 8.2 玻璃浮层（菜单 / 下拉 / HUD）

```css
.pop {
  background: var(--mac-glass-strong);
  backdrop-filter: var(--mac-blur);   /* 必须跟玻璃底色成对 */
  border: 0.5px solid var(--mac-glass-line);
  border-radius: 12px;
  box-shadow: var(--mac-shadow-menu);
  padding: 6px;
}
```

### 8.2b 遮罩（模态 / 全屏浮层）

```css
.backdrop { background: var(--mac-scrim-strong); backdrop-filter: blur(3px); }
```

### 8.3 卡片

```css
.card {
  background: var(--panel);
  border: 0.5px solid var(--line);
  border-radius: 10px;      /* = var(--r) */
  /* 没有 box-shadow：贴着内容的卡片不浮起来 */
}
.card:hover { border-color: var(--line-strong); }
```

### 8.4 分段控件

```css
.seg { background: var(--mac-fill-2); border-radius: 10px; padding: 2px; }
.seg__btn { border-radius: 8px; font-weight: 500; color: var(--text); }
.seg__btn[aria-selected="true"] {
  background: var(--accent);        /* §5 第 2 处 */
  color: var(--accent-ink);
  box-shadow: var(--mac-shadow-glow);
}
```

### 8.5 开关

```css
.sw { border-radius: 999px; background: var(--mac-track); width: 38px; height: 22px; }
.sw::after {
  border-radius: 50%;
  background: var(--mac-knob);       /* 只有这里能用 --mac-knob：开关的圆点 */
  box-shadow: var(--mac-shadow-control);
  transition: transform var(--dur-2) var(--mac-ease);
}
.sw[aria-checked="true"] { background: var(--ok); }
```

> `--mac-knob` **只属于开关圆点**。别拿它当选中态底色（D455：深色下白底白字，整颗页签看不见）。

### 8.6 状态徽标

```css
.badge {
  border-radius: 6px;
  padding: 1px 6px;
  font-size: 11px;
  background: var(--ok-bg);
  color: var(--ok);
  border: 0.5px solid var(--ok-dim);
}
```

### 8.7 输入框

```css
.input {
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--sunken);
  font-size: 13px;
  padding: 6px 10px;
}
.input:focus-within {
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
}
```

### 8.8 调宽拖柄（台前调度对话窗右缘，D595）

```css
.handle {
  width: 9px;                          /* 命中区，贴窗内右缘绝对定位 */
  cursor: col-resize;
  touch-action: none;
}
.handle::after {                       /* 1px 竖线：点亮即显形，常显半透明，hover / 拖动才实心 */
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 4px;
  width: 1px;
  background: color-mix(in srgb, var(--accent) 45%, transparent);
  transition: background var(--dur-1) var(--mac-ease);
}
.handle::before {                      /* 中部把手：静态不位移，hover / 拖动只提亮 */
  content: "";
  position: absolute;
  top: calc(50% - 22px);
  right: 1px;
  width: 3px;
  height: 44px;
  border-radius: 999px;
  background: var(--accent);
  opacity: 0.7;
  transition: opacity var(--dur-1) var(--mac-ease);
}
.handle:hover::after,
.handle.dragging::after {
  background: var(--accent);
}
.handle:hover::before,
.handle.dragging::before {
  opacity: 1;
}
```

### 8.9 搜索结果命中步进器（笔记顶栏搜索框右侧，#1161）

与 `.nc-search-nav` / `.nc-search-step` / `.nc-search-count` 配套，显示 `n/m` 计数与上一处 / 下一处小图标按钮（图标尺寸只用 14px）：

- 外框：`border-radius: 6px`、`border: 0.5px solid var(--line)`、`background: var(--sunken)`、`padding: 2px`、内部 `gap: 2px`。
- 计数文字：`font-size: 11px`、`color: var(--faint)`、`font-variant-numeric: tabular-nums`。
- 步进按钮：22×22 方形点击区、`border-radius: 4px`、透明底、`color: var(--text)`，hover 只改 `background: var(--mac-fill)`（不位移不放大），禁用态 `opacity: 0.35`。
- 当前正文命中用 CSS Custom Highlight API 的 `::highlight(note-search-current)` 实底 `--accent` + `--accent-ink` 字（选区同类小面积高亮例外，与 `::selection` 同款），其余命中 `::highlight(note-search)` 用 `--warn-bg` / `--warn`；配套提示条 `.nc-search-hint` 用 `font-size: 12px` + `var(--warn)`。

---

## 9. 反例对照

| ❌ 这样写 | ✅ 这样写 | 为什么 |
| --- | --- | --- |
| `border-radius: 7px` | `border-radius: 8px` | 7 不在刻度上，同一界面出现 6/7/8/9 就散了 |
| `box-shadow: 0 8px 24px rgba(0,0,0,.4)` | `box-shadow: var(--mac-shadow-menu)` | 自拼的阴影在三套主题里长得一样，等于没跟主题 |
| `background: #ffffff` | `background: var(--panel)` | 深色主题下这块会是白的 |
| `font-size: 12.5px` | `font-size: 13px` + `font-weight: 500` | 半像素字号是「调不准」的痕迹，重量差要靠字重表达 |
| `transition: all .2s ease-in-out` | `transition: background var(--dur-1) var(--mac-ease)` | `all` 会把布局属性也带上，卡顿来源 |
| `border: 2px solid var(--accent)` | `border: 1px solid …` + `box-shadow` 光晕 | macOS 没有 2px 边框 |
| `.icon { content: "⚙️" }` | 线性 SVG | emoji 在不同系统上长得完全不同 |
| `outline: 1px solid …` | 别写，让 `mac-base.css` 的焦点环生效 | 自己写的 outline 与系统焦点环打架 |
| hover 时 `transform: translateY(-1px)` | hover 只改底色 | 网页的「浮起来」不是 macOS |
| `background: #fff` | `background: var(--media-paper)` 或 `var(--panel)` | 深色主题下这块会是白的 |
| `box-shadow: 0 24px 80px rgba(0,0,0,.5)` | `box-shadow: var(--mac-shadow-window)` | 自拼阴影在三套主题里长得一样 |
| `rgba(124,196,255,.2)` | `color-mix(in srgb, var(--accent) 20%, transparent)` | 高亮要跟强调色走，否则用户换强调色它还是一片蓝 |
| 底是 `var(--warn)`、字又写 `color-mix(… var(--warn) …)` | 徽标用 `var(--warn-bg)` 淡底 + `var(--warn)` 字 | 同一个信号色当底又当字，深色主题下是 #fbdf10 on #ffd60a（1.1:1），数字看不见 |
| 红底 / 彩底上写 `color: var(--accent-ink)` | 红底用 `var(--danger-ink)`，任意彩底用 `var(--ink-on-color)` | `--accent-ink` 会随用户选的强调色在 #fff / #1d1d1f 之间跳，对比度就交给一个无关设置 |
| `inset 0 0 0 1px …` / `inset 0 -2px 0 …` 换成 `var(--mac-shadow-*)` | **保持 inset** | inset 是结构（描边、凹槽、选中下划线），换成外投影后环没了、凹槽变凸起、页签看不出选中 |

---

## 10. 改 UI 的固定流程

1. **搜**：`grep -r "class=\"…\"" web/src` 找有没有现成配方（§8）。有 → 抄，不许改数值。
2. **没有** → 在 §8 里新增一节配方，**先改文档，再写代码**。
3. 写新样式时：色值只能出现在两个 token 文件；圆角/字号/阴影/时长只用刻度上的值。
4. 跑 `npm --prefix web run typecheck`（含守卫 `ui-style-unit`）。
5. 三套主题各看一眼：`mac-light` / `mac-dark` / `mac-midnight`。**任何一处「深色下字看不见」都是必现 bug**。
6. 字号 150% 下看一眼底栏还在不在（`probes/` 里有现成的，见 AGENTS.md 的尺寸小节）。

---

## 11. 豁免登记

改这里必须有 issue 或决策记录支撑，不许自己加。

| 位置 | 豁免什么 | 理由 |
| --- | --- | --- |
| `web/src/sheet/sheet.css` | 只豁免**内容尺度**：色值 / 阴影 / 字号 / 圆角。结构规则（emoji、自写缓动、玻璃缺 blur）照查 | 它是被展示的 Excel 表格（单元格底色、网格线、单元格字号），是「数据长什么样」而不是界面材质；明确不跟主题走。表格以外的面板里，一律照本文规则。 |
| `web/src/peer/game.css`（D517） | **整份豁免**：色值 / 阴影 / 字号 / 圆角 / 字重 / 字号档 / 边框宽度 / 缓动与时长 / hover 形体，一条都不查 | 它是内网通里那张斗地主牌桌的皮肤：蓝灰绒布、厚木边、金匾、扑克花色，全部照真实欢乐斗地主复刻（D513 明确说它不跟主题走）。这是「游戏画面」不是界面材质 —— 想让桌布跟 mac 主题变绿是反的。牌桌以外的页面照旧，一律照本文规则。 |
| `web/src/weather/{skin,cards,popover}.css`（D542） | **整份豁免**：色值 / 阴影 / 字号 / 圆角 / 字重 / 边框宽度 / 缓动与时长 / hover 形体，一条都不查 | 它是「需要你」栏那颗天气按钮打开的 macOS 天气面板：彩色天气符号、按天气与昼夜变的天空、玻璃卡片上的自拼投影，全部是「这张画长什么样」而不是界面材质（想让它跟主题换成浅色线性图标，等于把 macOS 天气换成别的 app）。色值全部收在 `skin.css` 的 `--wx-*` 里，`icons.ts` / `charts.ts` 只写 `var(--wx-*)`；其余界面一条规则都不沾。**唯一例外是「需要你」栏底部那颗天气按钮**（`.wx-dock-btn`，同一个 `skin.css` 里）：它画在右栏、属于应用界面，材质走 `--mac-glass` / `--mac-shadow-control` / `--ink` 那套 token；只有里面那枚彩色天气符号和它脚下两档蓝（`--wx-badge-a/b`，像 macOS 侧栏的 app 图标）留在豁免里。先例：D517 的牌桌皮肤。 |
| `web/src/slides/wps/wps.css`（WPS 放映复刻，2026-12 立项） | **整份豁免**：色值 / 阴影 / 字号 / 圆角 / 字重 / 边框宽度 / 缓动与时长 / hover 形体，一条都不查 | 它是照 WPS Office 演示放映实拍复刻的一张「放映画面」：黑底画布、黑/白幕布、右键菜单的浅灰底与红叉「结束放映」都来自被复刻的程序本身，不是本项目界面材质；让它跟 mac 主题走等于让放映幕布跟着主题变绿。放映以外的界面照旧，一律照本文规则。先例：D517 的牌桌、D542 的天气。 |
| `web/src/theme-tokens.css` | 全部色值 | 它就是唯一真源 |
| `web/src/mac-base.css` | 全部色值与阴影 | 它就是唯一真源 |
| `SHADOW_EXEMPT`（守卫里） | 主题预览那三颗交通灯用 `box-shadow` 画三个圆点（`.theme-demo.mac .td-lights`） | 它不是抬起、不是描边、不是环，三类都不沾 |
| `mask-image` 的遮罩色 | 用 `var(--mask-ink)`，不算色值 | 遮罩不是可见颜色。**`--mask-ink` 只给 mask 用** —— 可见的阴影 / 描边 / 底色要墨色一律 `--mix-black`，两者职责分开了才不会「给它加主题覆盖、遮罩没变而阴影变色」 |
| 自定义属性（`--xxx: #hex`） | 允许写色值 | 那是把颜色提升成局部 token（如 `--ci-sys` 的图表配色），定义一次、正文只 `var()` —— 正是本文鼓励的做法 |

新增豁免要同时改三处：本文这张表、守卫的白名单、`DECISIONS.md` 里一条 D 编号。
