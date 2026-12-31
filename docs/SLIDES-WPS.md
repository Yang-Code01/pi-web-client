# 本机 WPS 演示（WPP）长什么样，我们复刻到哪一步（D658）

这份文档是「用 REA 逆向本机 WPS 演示（pptx / ppt），1:1 复刻到 pi-web-client」这件事的落点：先说明
**参照物与边界**、**怎么逆的**（可复现），再给出逆出来的**页签 / 版式 / 主题 / 快捷键清单**，
最后是一张**逐条对照表**（WPS 有、第一期我们有、只读、不做 + 原因 + 后续建议）。

### 参照物与边界

读的是本机安装的 WPS 的**声明式界面资源、模块导出符号与公开文件格式约定**，为的是三件事：
确认 `.pptx` / `.ppt` 的读写行为该怎么对齐；让功能区的排法与中文叫法跟用户已经在用的 WPS 演示
一致；补齐站内预览的缺口（`D209` 只有 PDF 纸面一条路）。

**取用的只有三类公开事实**：功能清单与命令叫法 / 快捷键（用户每天在用的界面文字）；
OOXML（MS-PPTX / DrawingML / Chart / Theme）与 MS-PPT（OLE2 复合文档 + 二进制记录）语法；
37 种版式名、44 套主题配色与字体的**参数数值**（颜色 hex、字号、占位符坐标，都是文件格式里的数据）。

**没有取用 WPS 的素材**：图标、皮肤、位图、`.qm` 翻译文件、代码都没有进仓库；界面图标全部是仓库
已有的手绘线性 SVG（`web/src/icons.ts`），样式是自己写的 CSS（`web/src/slides/slides.css`），
主题色板是 `D658` 的样张主题。文档里保留 WPS 的资源路径与清单，是为了**可复核**——下次 WPS 升级，
能立刻看出哪里变了。

---

## 1. 怎么逆的

REA（Reverse Engineer Anything）只读打开，**没有启动 WPS、没有改任何系统配置**：

| 证据 | `evidence_id` | 说明 |
| --- | --- | --- |
| 桌面应用概览 | `ev_937b852bfdf996a4f27250a570cf9048844d2ac9c311bcbfd50255b138884c7d` | 父级 `ev_755cff0a…`；本机 WPS **12.1.30324**（CFBundleVersion 30324），arm64，原生 Qt（改名 `kso_qt`）+ C++ Mach-O，**无 Electron / 无 JS bundle** |
| `wppmain` Mach-O | `ev_593739af260bdf4f2790e77e2b096aaccee965ac8d536f10a3f11e4d5242a11f` | SHA256 `a79df1529442…`，导出符号 `_WpInitializeUilControl` / `_WpRegisterSlideCreator` / `_WpCreateCmdDispEx` 等 |
| 导出符号分页 | `ev_1eda3820…` | 用于确认模块分工与命令入口 |

完整 Evidence bundle 曾导出到主检出的 `.scratch/wps-slides/rea-evidence.json`（14.7 MB，5 条记录，
已被 `.gitignore` 忽略，不随仓库提交）；随后按 REA 的使用约定 `reset_investigation` 并 `close_binary`。

### 模块分工（`Contents/Frameworks/office6/`）

| 模块 | 管什么 |
| --- | --- |
| `wppmain` | 窗口、功能区、标尺、右键菜单 |
| `wppcore` | 文档模型（`KWPresentation`、`KWSlideShowTrans`） |
| `pptxrw` | `.pptx` OOXML zip 读写（DrawingML / Theme / 表格样式） |
| `pptreader` + `pptwriter` | 二进制 `.ppt`（OLE2 / CFB）记录读写（`KPPTDocParse`、`k_pres_*`） |
| `wppapi` / `jswppapi` / `wppoutline` | COM / JS API 与大纲 |

### 声明式界面资源（`Contents/Resources/office6/res/`）

| 路径 | 内容 |
| --- | --- |
| `commands/wpp/ongmani/CT_*.kuip` 与 `wppongmani.kui` | 各页签的 ribbon 布局：`<KRbTabWidgetCommand>` 声明 **35 项、去重 33 个页签**；每个页签在 `<subcommand id="CT_…">` 下按组排 `KListCommand` / 组节点 |
| `wppentries.kuip` | **2813 条** `<entry idPath=… name=…>` 上下文 / 右键映射 |
| Floatbar | **11 种**浮动迷你工具栏（`Font Floatbar`、`TextEdit Floatbar`、`Table Floatbar` …） |
| `wppcommon.kuip` | **234 条** `<shortcut>`（**67 个**独立命令） |
| `mui/zh_CN/templates/Wpp Default Object/Slide Layout/*.xml` | **37 种**版式（中文名「标题幻灯片」「标题和内容」「两栏内容」「比较」…、占位符类型与 EMU 坐标） |
| `document theme/*.thmx` 的 `theme/theme1.xml` | **44 套**主题配色与字体（不在 `ppt/theme/` 下） |
| `theme colors/*.xml` | **45 组**色板 |
| SmartArt 数据模板 | **134 份** |
| `res/themes/ongmaniwpp.kuip` | 本机 WPS 演示主题色：强调色 `#e86e25`，hover `#ffe4d6` |

### 本机 WPS 演示的 33 个页签

- **常驻主页签 8 个**：`开始 CT_Home(H)`、`插入 CT_Insert(N)`、`设计 CT_Design(G)`、
  `切换 CT_SlideTranstion(T)`、`动画 CT_Animation(A)`、`幻灯片放映 CT_SlideShow(S)`、
  `审阅 CT_Review(R)`、`视图 CT_View(W)`；
- 另有工具 `CT_Tools(L)`、特色功能 `CT_WorkSpace(K)`；
- **上下文页签**：幻灯片母版 `CT_SlideMaster(M)`、表格工具 `CT_TableTool(JL)` + 表格样式
  `CT_DesignTable(JT)`、绘图 `CT_DrawingTool(JD)`、文本 `CT_TextTool(JE)`、图片
  `CT_PictureTool(JP)`、图表 `CT_ChartTools(JC)`、公式 `CT_EquationTools(JX)`、SmartArt
  设计 `JS` / 格式 `JM`、墨迹 `CT_InkDraw(V)` 等；
- 实时 AX 只读抓到的中文菜单栏（文件 / 编辑 / 视图 / 插入 / 格式 / 工具 / 幻灯片放映 / 工作区 /
  窗口 / 帮助，317 项）用于核对中文叫法。

### `.qm` 翻译文件（仅用于核对中文原文，不进仓库）

`.qm` 头部 16 字节 magic `3cb86418…` 后是分节 `(u8 tag, u32BE len, payload)`：`0x69` 是 Messages
（`0x03` + 长度 + UTF-16BE 译文，`0x08` + 长度 + UTF-8 文本 id，`0x01` 结束）；`0x42` 是
`(u32 a, u32 offsetInMessages)` 对；`0x2f` 是 Contexts。按 sourceText 配对 en_US / zh_CN 得到
4459 条英中映射，仅用于翻译校对，**翻译文件本身没有拷进仓库**。

### 产物落盘（主检出 `.scratch/wps-slides/`，gitignore，不提交）

`ribbon-clean.json`（33 页签分组与命令树）、`layouts.json`（37 版式中文名与占位符坐标）、
`theme-colors.json`、`thmx-themes.json`（44 套主题配色与字体）、`shortcuts.json`（67 个命令快捷键）、
`live-menubar.json`（中文菜单栏与快捷键）、`wpp-en2zh.json` / `wpp-id2zh.json`。

---

## 2. 交付范围（用户确认的第一期）

- **前端自绘 OOXML + 保留 PDF 纸面对照**（不用 WPS `wpscli`：官方帮助写明 `ppt2pdf` / `ppt2photo`
  需登录且 VIP，退出码 100/101）；
- **`.pptx` 家族页级全读写**（新建 / 复制 / 删除 / 移动 / 隐藏 / 备注 / 节增删改排 / 跨文件重用）；
- **老格式 `.ppt`（OLE2 二进制）自写 CFB + MS-PPT 解析器尽力只读**（页序、文本 run、形状、图片、
  母版背景、备注、切换）；`.dps / .dpt` 按 zip / OLE 魔数嗅探；加密 OOXML 报 `slides_encrypted`；
- **不做元素级字体 / 形状编辑**：这类按钮按仓库铁律 `disabled` 并在 `title` 写明原因，不摆假按钮；
- 最终交付一份可打开的中文 `.pptx` 样张（[docs/examples/wps-slides-showcase.pptx](examples/wps-slides-showcase.pptx)，
  由 `tools/make-sample-slides.mjs` 生成）。

### 架构一览

- **桥端** `bridge/src/slides/`：
  - `cfb.ts`（FAT/DIFAT/MiniFAT/MiniStream）、`ppt-records.ts` / `ppt-text-style.ts` /
    `ppt-escher.ts` / `ppt-store.ts` / `ppt-render.ts`（老 `.ppt` 只读解析）；
  - `pptx.ts`、`pptx-masters.ts`、`pptx-slide-read.ts`、`pptx-shapes.ts`、`pptx-graphic.ts`、
    `chart-parse.ts`、`pptx-parts.ts`、`ooxml-common.ts`（`.pptx` 解析与占位符 / 主题继承）；
  - `pptx-write.ts`、`part-copy.ts`、`sections-xml.ts`（页级写回、交叉引用同步、跨文件拷贝）；
  - `service.ts`（mtime 乐观锁 / `.bak` / 原子重命名）、`http.ts`（`/api/slides/{meta,page,media,write,reuse,reuse-list,pdf}`，
    由 `bridge/src/index.ts` 一行转调，公网一律 403 `slides_public`）、`libreoffice.ts`（PDF 引擎第二级兜底）。
- **前端** `web/src/slides/`：
  - 画布：`stage.ts`（`StageSurface`）、`stage-style.ts`、`stage-svg.ts`、`stage-text.ts`、
    `stage-shape.ts`、`stage-chart.ts`、`geom.ts`；
  - 工作台：`dialog.ts`、`store.ts`（本地未保存队列 / 撤销重做 / diff 成 ops）、`ribbon.ts` +
    `ribbon-more.ts` + `ribbon-types.ts`、`left-panel.ts`、`views.ts`、`pdf-pane.ts`、`reuse-dialog.ts`、
    `find-bar.ts`、`slides.css`；
  - 放映：`show.ts`（`SlidesShow`）、`show-menu.ts`（`ShowContextMenu`，对齐 WPP `Slide Show Popup Menu`）。

### 写回安全策略

- **只认 token 对应的文件**（`fileGrant`），页面不能递任意路径；公网隧道一律 403；
- **mtime 乐观锁**：磁盘 mtime 与凭据不符时拒绝并回 `slides_stale`（HTTP 409），绝不覆盖别人刚存的版本；
- **首份 `.bak`**：第一次写入前把原稿复制成 `<文件>.bak`，已存在则**不覆盖**；
- **`.pi-slides-tmp` + 原子 rename**：写临时文件再改名，写完用新字节回读 meta 刷新 token 的 mtime；
- **跨文件重用保留源格式**：复制页时沿内部 rel 复制母版 / 版式 / 主题（`part-copy.ts` 的 memo 去重），
  新母版登记进目标 `p:sldMasterIdLst` 与 `presentation.xml.rels`；
- **节同步**：`p14:sectionLst` 的 `sldId` 是数字 slide id；写回后由 `sections-xml.ts` 保证节顺序、
  每节 `sldIdLst` 顺序与 `p:sldIdLst` 顺序三者一致；
- **旧页面 / 临时引用**：`SlidesPageWriteOp` 的 `newSlide` / `dupSlide` 支持 `refId`，同批次后续操作可用
  `@refId` 指到还没落盘的新页；`setSections` 一次性重写节归属（本地未保存队列保存时 diff 出来的 ops）。

---

## 3. 逆出来的 WPS 演示能力 → 我们的对照表

图例：✅ 第一期已做；🔶 部分 / 近似；❌ 第一期不做（写明原因与后续分期建议）。

### 开始

| WPS 能力 | 状态 | 说明 |
| --- | --- | --- |
| 粘贴 / 剪切 / 复制 / 格式刷（元素级） | ❌ | 浏览器剪贴板不提供演示文稿对象；第一期只做页管理。元素粘贴建议第二期 |
| 新建幻灯片（按版式） | ✅ | 开始 / 插入 → 新建幻灯片▾ 列出文件真实版式，写入后重读 meta |
| 复制幻灯片（Ctrl+D） | ✅ | 页级复制，含图片与独立备注；节归属继承前页（D658 修订） |
| 删除 / 隐藏幻灯片 | ✅ | 保留至少一张；删除最后一页由桥改为清空内容并写 warning |
| 节管理（新增 / 重命名 / 删除 / 上移 / 下移） | ✅ | 预览面板与左栏右键都能做，保存时用 `setSections` 同步 |
| 重置幻灯片 / 版式应用 | ❌ | 重置占位符与元素格式不在第一期 |
| 重用幻灯片 | ✅ | 跨文件选页插入，保留源格式时注册母版；`.bak` 留原稿 |
| 字体 / 段落 / 绘图命令（加粗、对齐、形状…） | ❌ | 元素格式编辑不在第一期，按钮 disabled + 原因，界面不摆假按钮 |
| 查找 | ✅ | 全演示文稿标题 / 正文 / 备注搜索，结果点击跳页；替换 ❌ 不在第一期 |
| 从头开始 / 从当前页放映 | ✅ | F5 / Shift+F5，全屏放映层 |

### 插入

| WPS 能力 | 状态 | 说明 |
| --- | --- | --- |
| 新建幻灯片 / 版式 / 重用 | ✅ | 同开始页签 |
| 表格 / 图片 / 形状 / 图标 / 3D 模型 / 图表 / SmartArt / 录制 / 音视频 / 公式 / 符号 | ❌ | 插入元素不在第一期 |
| 超链接 / 动作 | ❌ | 超链接编辑不在第一期；画布上已有链接可点 |
| 批注 | 🔶 | 只读展示已有批注；新建 / 删除写回不在第一期 |
| 页眉页脚 / 日期 / 页码 | ❌ | 写回不在第一期；解析阶段已知页脚 / 页码会叠加显示 |

### 设计 / 切换 / 动画

| WPS 能力 | 状态 | 说明 |
| --- | --- | --- |
| 主题色板与主题名 | 🔶 | 只读展示当前主题与 12 槽主题色（设计页签） |
| 主题 / 变体 / 页面尺寸写回 | ❌ | 不在第一期；页面宽高 × cm 只读展示 |
| 版式列表 | 🔶 | 只读展示真实版式（新建时可选版式）；更换现有页版式 ❌ |
| 切换效果 / 持续时间 / 换片方式 | 🔶 | 当前页参数只读展示 + 「预览切换」真生效；修改写回 ❌（第二期可加 `setTransition`） |
| 动画序列 | 🔶 | 解析 `p:timing` 按点击步展示 + 「播放动画预览」真生效；添加 / 删除动画 ❌ |
| 动画 / 切换的完整参数 | ❌ | 仅做入场动画近似（淡入 / 飞入 / 缩放 / 擦除），不做路径动画 / 触发器 / 声音 |

### 幻灯片放映

| WPS 能力 | 状态 | 说明 |
| --- | --- | --- |
| 从头 / 从当前页 / 排练计时 | ✅ | 排练计时进场即开计时器 HUD |
| 循环放映 | 🔶 | 仅本次预览放映生效（不写回文件）；范围 / 自定义放映 ❌ |
| 隐藏 / 取消隐藏 | ✅ | 写回 `p:sld@show="0"` |
| 翻页（点击 / 键盘 / 数字跳页 / Home-End） | ✅ | 隐藏页自动跳过，`advClick` 遵循文件设置 |
| 切换动画 + 自动换片 `advTm` | ✅ | 播放 `p:transition`，`advTm` 触发自动换片 |
| 激光笔 / 圆珠笔 / 水彩笔 / 荧光笔 / 橡皮擦 / 墨迹擦除 | ✅ | 每页独立墨迹、6 色色板、指针光标 |
| 黑屏 B / 白屏 W / 计时 T / 备注 A | ✅ | 对齐 `Slide Show Popup Menu` |
| 右键菜单（下一张 / 上一张 / 首末张 / 定位至幻灯片 / 指针选项 / 结束放映） | ✅ | `ShowContextMenu` |

### 审阅 / 视图

| WPS 能力 | 状态 | 说明 |
| --- | --- | --- |
| 批注窗格（只读） | ✅ | 右侧栏列出当前页已有批注（作者 / 时间 / 正文） |
| 新建 / 删除批注 / 简繁转换 / 拼写检查 / 比较 | ❌ | 不在第一期 |
| 普通 / 幻灯片浏览 / 备注页 / 阅读视图 | ✅ | 浏览支持多选；备注页可编辑备注（保存时写回） |
| 母版视图 | ❌ | 只读预览母版装饰；母版与版式编辑不在第一期 |
| 大纲（左侧页签） | 🔶 | 只读列出标题 / 正文层级，点击跳页；大纲文字编辑 ❌ |
| 网格线 / 参考线 / 标尺 / 备注栏 | ✅ | 画布覆盖层与备注栏开关 |
| 缩放（放大 / 缩小 / 适应窗口 / 100%） | ✅ | 状态栏与视图页签都有 |
| 演讲者视图 | ❌ | 需要双屏，不在第一期（单屏用全屏放映的备注 HUD） |

### 老格式与边界

| 格式 | 状态 | 说明 |
| --- | --- | --- |
| `.pptx` 家族（含 `.pptm .ppsx .potx .potm .ppsm`） | ✅ 解析 + 页级写回 | 备注 / 图片 / 表格 / 图表 / 版式继承 / 节 |
| `.ppt`（`.pps .pot .dps .dpt` OLE2） | 🔶 只读 | 自写 CFB + MS-PPT：页序、文本 run、形状、图片、母版背景、CurUser 链与顺序写入容错；写回 ❌（提示另存 `.pptx`） |
| 加密 OOXML（CFB 含 `EncryptedPackage`） | ❌ 明确报错 | 错误码 `slides_encrypted` |
| PDF 纸面对照 | ✅ 两级引擎 | Windows PowerPoint COM 优先 → LibreOffice（`PI_SOFFICE` / 安装路径 / `PATH`）兜底；都不可用时自绘页照常可用 |
| SmartArt / 图表 / OLE | 🔶 | 原生图表（柱 / 折线 / 饼 / 面积）画矢量摘要；SmartArt / OLE 近似卡片或回退图 |
| 元素级文字 / 形状格式编辑 | ❌ | 第一期不做，按钮 disabled + 说明 |

---

## 4. 验证

- **单测**（`npm run test:slides`）：
  - `bridge/tests/slides-unit.mjs`：PDF 设施排队 / 缓存 / 粗筛等 30 项（D209 既有）；
  - `bridge/tests/slides-wpp-unit.mjs`（59 项）：CFB / 三份真实 `.ppt` 样本（`slides.ppt` / `plain.ppt` /
    `shapes.ppt`）、`.pptx` 乱序 `sldIdLst` 页序、主题色、占位符 / 空占位、富文本 run、图片 / 表格 /
    切换 / 动画、写回 round-trip（复制含图片页 + 独立备注、临时引用 `@refId`、`setSections`、删除最后一页
    保护、节操作、mtime 乐观锁）、重用幻灯片保留源格式（母版数增加 + `.bak`）、HTTP 路由守卫（公网 403、
    无效 token 403）。
- **浏览器探针**：
  - `node probes/slides-wpp.mjs`（32 项）：假桥 + 真 Chromium，验证自绘工作台打开、8 页签、缩略图切页、
    浏览视图、复制 / 新建 / 拖拽 / `Ctrl+Z` / `Ctrl+Shift+Z` / 保存落盘、纸面对照 `iframe.sld-frame`、
    批注窗格、查找跳页、F5 放映 Esc 退出、150% 字号底栏贴底；
  - `node probes/pptx-path-chip.mjs`：路径 chip → `.sld` 浮窗 → 切「纸面对照」后 `iframe.sld-frame`
    指向 `/api/slides/pdf`（有 PowerPoint 时另验真转换）。
- **样张**：`docs/examples/wps-slides-showcase.pptx`（10 页中文 16:9：封面 / 目录 / 三栏卡片（入场动画）/
  富文本与自动编号 / 表格 / 原生柱状图 / 原生饼图 / 自选图形流程 / 落地清单 / 结尾；3 个节、3 种切换、
  6 页备注）。生成命令：
  `node --experimental-strip-types tools/make-sample-slides.mjs`。
- **截图**：`docs/shots/slides-wpp.png`（工作台打开样张的自绘画布）。

---

## 5. 后续分期建议

1. **元素级文字与形状编辑写回**（文本框富文本、几何 / 填充 / 边框、双击编辑占位符）；
2. **切换与动画参数写回**（`setTransition` / `setTiming` ops，加在 `SlidesPageWriteOp` 上即可复用本地队列）；
3. **批注写回**（`ppt/comments/commentN.xml` + 作者表，解析侧已就绪）；
4. **母版 / 版式编辑与 SmartArt 完整布局解析**；
5. **`.ppt` 写回**（先支持「另存为 .pptx」再考虑原生二进制写回）；
6. 演讲者视图（双屏）与放映计时报表。
