# 演示文稿（.pptx / .ppt）工作台（D658）

在站内打开 `.pptx` / `.ppt` 不再只能看 PDF 纸面：默认进**自绘画布工作台**，左边缩略图与大纲，中间舞台，
上面功能区（开始 / 插入 / 设计 / 切换 / 动画 / 幻灯片放映 / 审阅 / 视图），下面状态栏，
可以**全屏放映**、做**页与节管理并写回文件**，也可以随时切到「纸面对照」看原稿排版。

![演示文稿工作台打开样张](../shots/slides-wpp.png)

做了什么、怎么逆的、逐条对照表在 [docs/SLIDES-WPS.md](../SLIDES-WPS.md)；
样张在 [docs/examples/wps-slides-showcase.pptx](../examples/wps-slides-showcase.pptx)
（`node --experimental-strip-types tools/make-sample-slides.mjs` 可重新生成）。

## 怎么用

- **打开**：消息里的路径、文件管理器、预览面板打开 `.pptx` 家族或 `.ppt`，复用 `.sd` 浮窗外壳（拖拽 / 几何记忆 / 层带与表格浮窗一致）。
- **自绘 / 纸面对照**：标题栏左侧切换。纸面对照仍走 `/api/slides/pdf`（PowerPoint COM 优先，LibreOffice 兜底）；两者都没有时明确说明并保留「用本机程序打开」，自绘页照常可用。
- **页管理**：左栏缩略图点击 / `Ctrl` / `Shift` 多选，拖动排序，右键菜单（新建 / 复制 / 删除 / 隐藏 / 节 / 重用）；节标题可折叠并显示张数。
- **节管理**：新增 / 重命名 / 删除 / 上移 / 下移，开始页签的「节 ▾」或左栏右键。
- **撤销 / 重做**：所有页管理、节、备注改动先留在本地队列（`Ctrl/Cmd+Z`、`Ctrl/Cmd+Shift+Z` / `Ctrl+Y`），不立即写盘。
- **保存**：标题栏「保存」或 `Ctrl/Cmd+S` 一次性提交；首次保存留 `<文件>.bak` 原稿，写入用 `.pi-slides-tmp` 原子重命名，mtime 与凭据不符时拒绝（`slides_stale`）。
- **备注**：普通视图底部备注栏点击编辑，或视图 → 备注页；保存时写回 `ppt/notesSlides/`（首次自动建母版）。
- **重用幻灯片**：开始 / 插入 → 重用幻灯片或左栏右键，输入本机另一份 `.pptx` 绝对路径，勾选要插入的页；可保留源格式（会注册新母版）。
- **查找**：开始 → 查找（`Ctrl/Cmd+F`），在整个演示文稿的标题 / 正文 / 备注里搜索并跳页。
- **放映**：`F5` 从头开始、`Shift+F5` 从当前开始；`← → / Space / PageUp / PageDown` 翻页、数字 + 回车跳页、`Home / End` 首末页；`B` 黑屏、`W` 白屏、`L` 激光笔、`M` 画笔、`H` 荧光笔、`T` 计时、`A` 演讲者备注；右键菜单与 WPS `Slide Show Popup Menu` 一致。
- **视图**：普通 / 幻灯片浏览 / 备注页 / 阅读视图；网格线 / 参考线 / 标尺 / 备注栏；缩放放大 / 缩小 / 适应窗口 / 100%。
- **老格式 `.ppt`**：OLE2 二进制只读浏览（页序、文本、形状、图片、母版背景、切换），不能写回；界面标明只读原因。
- **只读 / 加密**：老 `.ppt`、加密 OOXML（`slides_encrypted`）或不可写格式所有编辑按钮禁用并写明原因，不摆假按钮。

## 边界

- **元素级字体 / 形状编辑、动画与切换参数写回、批注写回、母版编辑不在第一期**：这些按钮按仓库规范 `disabled` + `title` 写明原因，不做假按钮；第二期建议见 [SLIDES-WPS.md](../SLIDES-WPS.md) 第 5 节。
- 动画只做入场动画近似（淡入 / 飞入 / 缩放 / 擦除，按 `p:timing` 点击步推进）；路径动画、触发器、声音不解析。
- 图表解析 `bar / line / pie / area` 的分类与数值缓存，直接画矢量摘要；SmartArt / OLE 用近似卡片或回退图。
- **公网隧道不给演示文稿内容**：`/api/slides/*` 在公网请求上一律 403 `slides_public`，回本机操作。
- 首页提示的 `.ppsx / .pps` 放映格式在站内仍是翻页看；「用本机程序打开」才会直接全屏放映。

## 用例

```bash
npm run test:slides                    # D209 设施 30 项 + D658 桥端单测 59 项（CFB/.ppt、.pptx 解析、写回、重用、路由守卫）
node --experimental-strip-types probes/slides-wpp.mjs
                                       # 假桥 + 真 Chromium：32 项工作台端到端（自绘、页签、复制/新建/拖拽/撤销/保存、纸面对照、批注/查找/放映、150% 字号）
npm run probe:pptx-chip                # 路径 chip → 浮窗 → 纸面对照 iframe（有 PowerPoint 时先验真转换）
node --experimental-strip-types tools/make-sample-slides.mjs
                                       # 重新生成 docs/examples/wps-slides-showcase.pptx 样张
```
