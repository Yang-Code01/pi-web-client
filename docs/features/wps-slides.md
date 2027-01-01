# WPS 放映复刻

点 `.pptx` / `.ppt` 直接进**全屏放映**：这是「用 REA 逆向 WPS 演示、1:1 复刻预览功能」的产物（D662 / D663）。逆向证据与差分校准记录在 `.scratch/wps-ppt-preview/`（PLAN.md + evidence/）。

## 放映

- 方向键 / ↓ / ↑ / 空格 / PageUp / PageDown / Backspace / 单击 / 滚轮翻页；`Home` / `End` 首末页；`Esc` 结束。
- `B` / `W` 黑屏 / 白屏幕布；右键菜单 19 项照 WPS 实拍（顺序、加速键、置灰规则一致：末页时「最后一页」置灰）。
- 转场 fade / push 按稿内 `p:transition`；WPS 实测 med 档 <300ms，复刻同量级。

## 演讲者视图

放映时鼠标移到右上角点「演讲者视图」悬浮钮唤出五区浮窗（计时器行 / 当前页 + 下一页 + 备注 / 缩略图条带当前页高亮 / 底部导航）。浏览器里没有 ribbon 可放「使用演讲者视图」勾选，悬浮钮是刻意扩展（D663）。备注第一阶段不解析，照 WPS 实拍显示「无备注」。

## .ppt 栅格化

老 `.ppt` 不在 web 侧解 MS-PPT 二进制（记录头对齐在自家工具里都两说），改走桥端 `/api/slides/raster`：调 WPS 自带的 `kwpsconvert.exe ppt2photo` 逐页栅格（内容保真度即 WPS 本尊），tmpdir 按 abs+mtime 哈希缓存、转换去重、成功写 `done` 标记（半成品不当完整缓存）。`.pptx` 仍走原生解包（`web/src/slides/wps/` 的 zip → OOXML 模型 → Canvas 渲染器）。

## 边界（第一阶段不做）

动画 / 表格 / 图表 / SmartArt / GvmlFile 不画；墨迹画笔 / 演示焦点 / 图片预览 / 放大 / 演讲备注在菜单里置灰；倒计时固定 5:00 无取消入口。完整差异清单见 `.scratch/wps-ppt-preview/PLAN.md`。

## 验证

- `node probes/wps-show.mjs`：harness 逐页截图 / 右键菜单 / 演讲者视图 / Esc，与 WPS 实拍比对（需 vite web dev 在跑）。
- `node bridge/tests/slides-raster-unit.mjs`：本机实测 kwpsconvert 转出 5 页（无 WPS / 无样件时跳过）。