# PLAN · Learning（默认隐藏的 AI 讲解台）

> 状态：**设计定稿待批，代码未写**。每一条结论都来自 2026-12-03 与用户逐条拷问的结果（决策树已走完，没有默认假设）。行号基于 `origin/main` 的 `ce335745`，实现时会漂移，以函数名为准。
> 决策记录见 `docs/DECISIONS.md` 的 D526~D528；词条见 `GLOSSARY.md`。
> 追踪：issue #862（行为规格，labelled `ready-for-agent`）/ PR #861（本文件）。

## 0. 一句话

顶栏「内网通」旁边多一颗**默认隐藏**的 **Learning** 按钮（设置 → 外观 → 界面元素里打开），点开是一扇跟内网通同款的居中 dialog，里面 `iframe` 一个 `/learning` 子应用：问一句，AI 边讲边画（自写 SVG、11 种结构化图、一步一页），支持追问链、复述、目录、地图、标记、页颜色。学习记录按工作区落盘。**没打开开关的机器上，不多一个字节、不多一个节点。**

---

## 1. 已定的决策

| # | 决策 | 结论 | 为什么 |
| --- | --- | --- | --- |
| 1 | 形态 | iframe 子应用（`/learning`），不是主 bundle 里的面板 | 见 §3 |
| 2 | 入口可见性 | 进 `chrome` 三态的 `CHROME_IDS` + `DEFAULT_HIDDEN`，存桥端 `ui.json` | 复用已有机制，不发明第二套开关 |
| 3 | 「不影响既存」 | 零痕迹 + 守卫测试：关着时不 import 入口以外代码、不发 `/api/learning` 请求、不多一个 DOM 节点 | 用户明确选了最强档 |
| 4 | 交互范围 | 全套：追问链 + 复述 + 目录 + 地图 + 荧光笔标记 + 页颜色（18 档） | 用户选了「交互全套」 |
| 5 | 图种类 | `draw` + `steps` + 11 种结构化图（tree/web/flow/compare/cause/analogy/layers/instance/timeline/scale/formula） | 用户选了最大档 |
| 6 | AI 运行在哪 | 一条追问链一条**专用 pi 会话**（`--session-dir` 指到扫描不到的目录），闲置释放 | 不串味、复用停止/模型/额度，且不进左栏列表 |
| 7 | 学习记录落盘 | 默认跟工作区（key = 归一化 cwd），设置里可切「全局一份」，切换**不自动迁移** | 用户选的；迁移是这类功能最容易出事的地方 |
| 8 | 模型 | 跟随本项目；Learning 里通过 `postMessage` 叫**主站那扇真的**模型切换窗 | 用户要求「复用本项目的切换 dialog」，只有一份 UI |
| 9 | AI 权限 | 读当前工作区 + 可上网；**只能写 Learning 自己的目录** | 用户选的；比上游更严（上游也写 `files/`，这里落在 Learning 目录） |
| 10 | 开题 | 搬：新建学习台时后台让 AI 起标题、写底稿、列资料路径、想起步问题 | 上游体验的大半 |
| 11 | `answer-spec.md` | 随代码走（`web/src/learning/spec.md`，`?raw` 内联），**用户不可改** | 提示词与渲染管线必须同版本，否则格式一改页面就崩 |
| 12 | 删除 | 软删：挪进 `_deleted/<时间>-<slug>/` | 误删代价极低，且与上游一致 |
| 13 | 交付 | 一个 PR（一个分支），分支内按模块分 commit；验收起隔离实例真跑 | 用户知会体量后仍选一个 PR |

---

## 2. 接入点（要改的现有文件，逐处）

| 文件 | 改什么 | 参照 |
| --- | --- | --- |
| `web/src/chrome.ts` | `CHROME_IDS` 加 `learning`；`DEFAULT_HIDDEN` 加 `learning` | `:12`、`:49`；默认隐藏的先例是 `files` |
| `bridge/src/extmgr.ts` | `ui.json` 的白名单同步加 `learning` | `:494` 附近（**两端不一致时开关会静默失效，这是最容易漏的一处**） |
| `web/src/app.ts` | 顶栏按钮：照 `wideBtn(TOPBAR_ICON.peer, tr("内网通"))` 插在内网通之后；点击只调 `openLearningSheet(host)`，其它留在新模块里 | `:1750-1764`；`paintChrome()` 的 `show()` `:4764-4768` |
| `web/src/learning-sheet.ts` | **新建**：`openModalShell` + `<iframe src="/learning">` + 跨帧协议应答 + 把主站模型窗的结果回传 | 外壳用法抄 `:12582-12601`（参数窗）/ `thinkdialog.ts:232`；iframe 抄 `openPeerSheet()` `:4922` |
| `web/src/dialoggeom-ids.ts` | `WINDOW_IDS` 加 `learning`（否则 `dialog-geom-unit` 会红） | `:17` |
| `web/src/display-sheet.ts` | 「界面元素」开关墙加一行（图标 + 文案 `Learning`） | `:1335-1347`（内网通那行在 `:1338`） |
| `web/vite.config.ts` | `build.rollupOptions.input` 加 `learning: learning.html` | `:34-41`（现有 `main` / `peer`） |
| `web/learning.html` | **新建**：第三张入口页 | 照 `web/peer.html` |
| `bridge/src/index.ts` | ① `serveStatic` 里 `/learning` → `learning.html`（跟 `/peer` 同一处改写，否则会掉进 `index.html` 兜底）；② cookie 闸的 `/api/peer` 前缀扩成 `/api/peer` + `/api/learning`；③ 挂 Learning 路由 | `:439-443`、`:1236-1242`、`:1249-1357` |
| `web/src/i18n/en.ts` / `ja.ts` | Learning 全部文案的译文（`i18n-check` 会拦） | 新增约 150 条 |

---

## 3. 为什么是 iframe，代价是什么

`/peer` 已经是这个形状：`web/` 的第二个 HTML 入口（`web/vite.config.ts` 多入口），桥 `serveStatic` 把 `/peer` 改写到 `peer.html`，页面只跟桥说话（登录 cookie + `/api/peer/*`），不连 7865 的 peer 进程。

抄它的理由：

1. **隔离**。Learning 的页面 JS 崩了只坏 iframe；AI 自写的标记关在自己的文档里，碰不到主应用 DOM。
2. **体积**。Learning 自己的 chunk 与样式不进主包，关着开关的机器一个字节都不下。13 种图 + 三栏布局保守估计 3000+ 行前端代码。
3. **不碰巨石**。`web/src/app.ts` 已 16047 行、在 `size-budget.json` 名单里。这套东西进去必然撞红线。
4. **先例已趟平**。主题同步、字号缩放、cookie 鉴权、探针骨架（`probes/peer-*.mjs` 自带迷你静态服务器 + stub API）都有现成的照抄对象。

代价（照实说）：

- 主题 / 字号 / 界面语言**要自己再接一遍**：主站的 `data-theme`、`--ui-scale`、`locale` 得经 `postMessage` 送进 iframe，Learning 内部要自己认这三样。这是本方案最大的一笔重复劳动，也是它唯一比「主 bundle 面板」贵的地方。
- 跨帧调试比同文档难：探针里要 `page.frameLocator()`。
- 两套样式表：`web/src/learning/*.css` 走同一套 token（`var(--…)`），但**裸色值只许作为自定义属性定义**出现在 Learning 自己的 token 文件里（守卫 `web/tests/ui-style-unit.mjs` 会扫 `web/src` 全树）。

---

## 4. 跨帧协议（主站 ↔ `/learning`）

同一 origin（`/` 与 `/learning` 同源），所以只认 `event.origin === location.origin` **且** `event.source === iframe.contentWindow`，`type` 走白名单，`reqId` 一次性用完即弃。协议类型定义集中在 `web/src/learning/frame.ts`，主站与子应用共用。

| 方向 | `type` | 载荷 | 说明 |
| --- | --- | --- | --- |
| 主站 → iframe | `learning:init` | `{ theme, locale, uiScale, workspace: { id, name, path }, model, models }` | iframe `load` 后必发一次，子应用等它到了才渲染 |
| 主站 → iframe | `learning:theme` / `learning:scale` / `learning:locale` | `{ theme }` / `{ uiScale }` / `{ locale }` | 主站改动时推送，不重载 iframe |
| 主站 → iframe | `learning:model` | `{ model }` | 模型窗选完回传后的确认 |
| 主站 → iframe | `learning:closing` | `{}` | 关窗前通知，子应用取消在途请求、冻结流 |
| iframe → 主站 | `learning:open-model-sheet` | `{ reqId, model }` | 主站开**真的**模型切换窗；打开前记住当前聚焦元素，关窗后把焦点交回 iframe |
| 主站 → iframe | `learning:model-picked` | `{ reqId, model }` | 选中 |
| 主站 → iframe | `learning:model-cancelled` | `{ reqId }` | 取消（子应用保持原值） |

**为什么不是「主站把模型列表送进去、自己画一个下拉」**：那样会有两份 UI 慢慢漂移（主站改样式、改分组、加思考档位，Learning 不知道）。代价是这套协议要维护——写进 `frame.ts` 的注释里。

---

## 5. 桥端 API（`/api/learning/*`）

全部平铺在 `bridge/src/index.ts` 的路由链里（跟 `/api/peer/*` 同一处），实现在新文件 `bridge/src/learning/http.ts`。
**每个 handler 都包 try/catch，抛错只回 500 不动进程**——这是「三层降级」的第二层。

| 方法 | 路径 | 干什么 |
| --- | --- | --- |
| GET | `/api/learning/topics?ws=<id>` | 当前存储位置下、这个工作区的学习台列表（标题 / 最后问题 / 问答数 / 时间 / `preparing`） |
| POST | `/api/learning/topics` | 新建学习台：立刻建目录，同步回 id，后台异步跑「开题」 |
| GET | `/api/learning/topics/<slug>` | 全量：`topic.json` + 全部 `qa/*.json`（问答数上百时分页，见下） |
| POST | `/api/learning/topics/<slug>/ask` | **NDJSON 流**：`{delta}` / `{status, reset:true}` / `{done, text, model}` / `{error, code, message, partial}` |
| POST | `/api/learning/topics/<slug>/qa/<id>` | 改写单条问答的「看法」字段：`color` / `marks` / `qmarks` / `kept` |
| POST | `/api/learning/topics/<slug>/delete` | 软删：`_deleted/<时间>-<slug>/`；删单条追问链另有 `.../qa/<id>/delete` |
| GET | `/api/learning/files?slug=&path=files/…` | 读 AI 存下的资料（只认 `files/` 下的相对路径） |
| GET/POST | `/api/learning/settings` | `{ location: "workspace" \| "global", model? }` |

流式回传用 **NDJSON**（`application/x-ndjson` + chunked），跟上游一致：iframe 里的页面本来就走 `fetch`，不需要另开 WebSocket；`res.on("close")` 时 kill 会话（用户点停止或关窗）。

---

## 6. 专用 pi 会话（一条追问链一个）

**不进左栏列表**不是靠过滤，而是靠事实：会话列表是**磁盘扫描**出来的（`bridge/src/sessions.ts:3962` 的 `metas()` → `listSessionFiles(sessionsRoot())`），所以把会话文件写到扫描不到的目录就不存在。`scratch`（随手问）就是这么干的（`sessions.ts:1750`）：

```ts
if (this.state.scratch) args.push("--session-dir", scratchSessionsDir());
```

Learning 照抄，但每链一个目录：

```
<state>/learning/sessions/<wsKey>/<topicSlug>/<threadId>/
```

- **粒度**：一条追问链一支会话。上下文天然干净（A 链的内容不会串到 B 链），停止 / 模型切换 / 额度统计全部复用现有机制。
- **闲置释放**：默认 10 分钟没有新提问就 kill（可配）。文件留着，下次进来重新拉起。
- **冷启**：首字延迟比复用会话高 1~3 秒（pi 起来要读扩展）。这是选这个粒度的已知代价，写在 §12 的验收项里量一次。
- **模型**：来自 Learning 的设置（经主站模型窗选），拼进 `launchArgs()`（`bridge/src/launch.ts:89-106`，`--model` / `--thinking`）。未选时用全局默认。
- **权限**：`--tools` 白名单（读 / 搜 / 上网 / 只能写 Learning 目录）。**pi 侧的对应开关未核实**（见 §14），这是开工前唯一必须先确认的技术点。
- **停止**：kill 进程，把已收到的内容存成 `interrupted: true`（上游的做法，保证中断后不是白丢）。

---

## 7. 数据与落盘

状态目录用桥的 `statePath()`（`bridge/src/paths.ts:127`），不用 peer 的 `~/.pi-peer`（那是另一个进程的状态）。

```
<state>/learning/
  settings.json                      { location, model? }
  ws/<wsKey>/topics/<slug>/          location = "workspace" 时的根
  all/topics/<slug>/                 location = "global" 时的根
    topic.json
    qa/<id>.json                     一次问答一个文件（用户选的）
    files/                           AI 能写的唯一地方
  _deleted/<时间>-<slug>/            软删
  sessions/<wsKey>/<topicSlug>/<threadId>/
```

- `wsKey` = 归一化后的 cwd（前端算好，经 `postMessage` 的 `workspace.id` 传进来，与主站 `wsOf()` 同一口径，`web/src/nowchip.ts:70`）。`topic.json` 里另存 `path` 原文，用于显示与「接上」。
- `topic.json` 字段照上游 `schema.md`：`schema / slug / title / scope / learner / sources[] / brief / starters[] / createdAt / preparing`。**`learner` 与 `brief` 是每次提问都要带上的上下文**，别省。
- `qa/<id>.json`：`id / at / q / thread / anchor{qa,start,end,text} / retell{qa} / color / blocks[] / interrupted / marks[] / qmarks[]`。
- **存储位置切换不迁移**：切到「全局」后，原来 `ws/<wsKey>/` 下的数据原地保留；列表页顶部提示「另有一份在 <位置>，只读可见」，点一下可以打开（只读）。迁移做成显式按钮之前不自动做。
- 删除一律挪目录：学习台整目录 → `_deleted/`；单条追问链 → `_deleted/<slug>-chain/<id>.json`。UI 上要点两下才删（跟主站删会话同一个手感）。

---

## 8. 回答格式与渲染

### 8.1 块协议（`web/src/learning/spec.md`，4~6KB）

沿用上游：模型只输出**一行一个 JSON 对象**，不要代码块、不要别的字。

```json
{"t":"text","md":"一两句话直接回答"}
{"t":"view","kind":"draw","title":"这张图在看什么","alt":"一句话：画了什么、用的什么比喻","svg":"<svg viewBox=\"0 0 720 300\">…</svg>"}
{"t":"view","kind":"steps","title":"…","alt":"…","steps":[{"say":"第 1 页图里那句话"}],"svg":"<svg …>"}
{"t":"view","kind":"compare","items":[{"name":"内存"}],"rows":[{"aspect":"断电以后","values":["没了"]}],"bottom":"一句话结论"}
{"t":"saved","path":"files/速查表.md","note":"存了什么"}
```

硬约束（写进 spec，也写进 `check` 式的自检探针）：

- `svg` 必须完整 `<svg>`、写 `viewBox`、**不写** `width`/`height`；正文 `viewBox` 宽 720；`draw` ≤12KB；`steps` 也 ≤12KB。
- 颜色**只许** `var(--…)`（`--ink` / `--ink-2` / `--rule` / `--sheet` / `--paper` / `--accent` / `--accent-soft` / `--marker` / `--ok` / `--r-causes` / `--r-contrast`，由 Learning 自己的 `tokens.css` 提供，值来自主站 `theme-tokens.css`）。
- 禁用 `<script> <style> <image> <foreignObject> <a>`、外链、事件属性。
- 图上的字要**脱离正文可读**：完整句子、真术语 + 一句大白话，关系用真箭头画、不写 `→` / `=` 当暗号。
- 文字不超过四句；同一件事不讲两遍（文字说了答案，图里只讲图上那样东西）。

### 8.2 13 种图

`draw` / `steps` 之外 11 种是**结构化数据**（由我们自己画，排版稳、可测）：

| kind | 数据形状（校验规则） |
| --- | --- |
| `tree` | `root{name,note,children[]}`，深度 ≤5、每层 ≤10 |
| `web` | `center{name}` + `links[{name,note,rel}]`，`rel` 走 11 项白名单，≤10 条 |
| `flow` | `actors[{id,name}]`（≤5） + `steps[{from,to,at,title,body}]`（≤10），引用必须在 actors 里 |
| `compare` | `items[]`（2~4） + `rows[{aspect,values[]}]`（values 长度必须等于 items） + `bottom` |
| `cause` | `chain[]`（≥2 环） |
| `analogy` | `pairs[]` + `breaks`（**必须写「哪里不像」**） |
| `layers` | `layers[]`（≥2 层） |
| `instance` | `code` + `lang` + `marks[{line,note}]`，或 `rows[{label,value}]` |
| `timeline` | `events[]` |
| `scale` | `items[{value,…}]`，`value` 必须是数字 |
| `formula` | `tex` + `parts[{sym,means}]` + `read` |

- 每种一个文件：`web/src/learning/views/<kind>.ts`，统一签名 `render(v: View): HTMLElement`，注册表 `views/index.ts`。**不许拼 HTML 字符串再 `innerHTML`**（主站 `md.ts` 的规矩），要用节点构造器。
- `formula` 需要新依赖 **`katex`**（约 300KB）。照 `mermaid-view.ts` 的做法 `import()` 懒加载、只对 `formula` 生效；这是整个功能**唯一新增的依赖**。若不愿加，第一版把 `formula` 降级为等宽文本显示（可改）。
- 结构化图的校验规则照上游 `render.mjs` 的 `checkBlock()` 移植，做成 `web/src/learning/validate.ts`：**只警告不拦**（页面尽量照样显示，坏的那一张降级成「这张图没画出来」+ 一行原因）。

### 8.3 自写 SVG 的安全线（按序执行）

模型写的 SVG 是不可信内容。进 DOM 前四步，一步都不能省（`web/src/learning/agent-svg.ts`）：

1. `DOMParser.parseFromString(svg, "image/svg+xml")` 解析，**不走 `innerHTML`**；解析失败 → 降级成源码文本块。
2. 白名单清洗：删 `<script> <style> <image> <foreignObject> <a>` 与全部 `on*` 属性、`href`/`xlink:href` 指向外部、`<use>` 指向外链；`style` 属性只保留 `fill/stroke/stroke-width/opacity`（与 `mermaid-view.ts` 的 `DP_CONFIG` 同一套理由：DOMPurify 放行的 `<img src>` 会在**量尺寸时**就发请求）。
3. **id 命名空间化**：每张图的所有 `id` 加 `d<n>-` 前缀，并重写所有 `url(#id)` 与裸 `#id` 引用（`<marker>` 的箭头最典型的雷）。缺这一步，两张图都叫 `arrow` 就会串。
4. 排版修补：`style.maxWidth = viewBox 宽 + "px"`，删掉 `width`/`height` 属性；`dataset.fixed` 打标保证重画幂等。

尺寸上限：单张 SVG 文本 > 12KB 不画，显示「这张图太大了」+ 源码折叠。

### 8.4 流式（边收边画）

照上游两段纯函数：

- `scan(text)`：手写括号 + 字符串状态机，挑出**已经完整**的 JSON 对象。
- `repair(text)`：给还没写完的那个对象补引号 / 括号；补不上就回退到上一个逗号或闭合括号再补。于是模型写第二张图的时候，第一张已经在屏幕上。
- 未写完的图渲染失败时**静默**（`live` 标志），不要弹「这张图没画出来」。
- 模型去查资料时，桥发 `{status, reset:true}`：**之前说的话作废**，页面清空重画（上游同款，避免"我查一下"这类话混进答案）。

### 8.5 标记（荧光笔）的锚定

存「在回答纯文本里的字符偏移 + 原文片段」（`marks[{start,end,text}]`），渲染时按 `textContent` 偏移加 `<mark>`；**偏移对不上时按原文搜索一次**（上游 `locate()` 的做法）。字号 80~200%、三套主题、区域倍率都会让几何变，但字符坐标不变——所以锚的是字符不是像素。

---

## 9. 界面

**两级**（跟主站「列表 → 详情」一致）：

1. **列表页**：顶部一个大输入框「想学什么？」+ 当前工作区已有的学习台（标题 / 最后问的问题 / 几个问答 / 多久以前），最近用的在前。没有学习台时输入框下面放 3 个能点的问题（它们是内容，不是操作说明）。
2. **学习页**：左目录（一页一行，追问链挂在出自的那一页下、缩进一格）｜ 中问答（回答 + 图）｜ 右追问链卡片（对齐它引用的那段，点开可以接着问，单击展开成整页）。顶栏：小房子回列表 / 返回 / 学习台名 / 地图 / 复述合集。

- 「页面上不放操作说明」（上游 `docs/design.md` 的原则）：只留状态（连接中 / 正在回答 / 中断了）。
- 复述：回答右上角一个图标（悬停才现），点开进入单独一页（**看不到原回答**），用自己话讲一遍 → AI 画「你讲的模型」（错的标红、漏的画虚线空框）+「改过来的模型」（改动处用黄圈点出）；每张图右上角书签图标可收进列表页的「思维模型」。
- 页颜色：18 档淡色，**只作自定义属性定义**写在 Learning 自己的 `tokens.css`（守卫允许自定义属性定义，不许裸色值写进规则体）。
- 尺寸：dialog 跟内网通同款（居中 + 可最大化 + `dialoggeom` 记忆）；Learning 内部一律 `calc(var(--vh1) * N)`，**不写裸 `vh`/`vw`**（`#app` 有 zoom，iframe 内独立文档不吃它，但为一致性照抄规矩）。

---

## 10. 零痕迹与守卫

**关着开关时必须成立的三条**（`probes/learning-zero-trace.mjs` 断言）：

1. `document.querySelector('[data-act="learning"]')` 为 `null`，且顶栏按钮行的几何与基线逐像素一致（关着时不多一个节点）；
2. `performance.getEntriesByType("resource")` 里没有 Learning 的 chunk、没有 `/api/learning/*` 请求；
3. 打开开关 → 按钮出现在内网通**之后**；点开 → dialog 起来、iframe 加载、`Esc` 能关；关掉 dialog → 无残留节点与定时器。

要跟着改的既有守卫：

| 守卫 | 改什么 |
| --- | --- |
| `web/tests/dialog-geom-unit.mjs` | `WINDOW_IDS` 加 `learning`（它在跟源码 `attachWindowGeom` 调用点对账） |
| `probes/esc-dialogs.mjs` / `probes/mac-dialogs.mjs` | 名单补这扇窗（照 peer 那扇的三件套：遮罩玻璃 / 面板圆角 / 退场） |
| `web/tests/ui-style-unit.mjs` | 不改代码；新 CSS 必须落在八档圆角 / 七档字号 / 五档阴影上 |
| `web/i18n-check.mjs` | 不改代码；`web/src/learning/**` 里的中文必须都有 en/ja |
| `size-budget.json` | 不改代码；新文件不超 800 行、函数不超 80 行，就不需要登记 |

新增探针（骨架抄 `probes/peer-bubble-ux.mjs`：自带迷你静态服务器 + stub `/api/learning/*` + 真 Chromium）：

- `probes/learning-zero-trace.mjs` —— 上面三条。
- `probes/learning-blocks.mjs` —— stub 一段 NDJSON：`text` / `draw` / `steps` / 11 种结构化图 / `saved` 各渲染一次；`data-step` 翻页只切显隐；两张图都叫 `arrow` 时箭头不串；塞一段带 `<script>` 与外链 `<image>` 的 SVG，必须被清干净。
- `probes/learning-marks.mjs` —— 标记在字号 100% / 150% 下都落在同样的字上；偏移故意写错时按原文回退。

---

## 11. 文件清单

**前端（新）**

```
web/learning.html
web/src/learning/main.ts          启动 + postMessage 握手
web/src/learning/frame.ts         跨帧协议类型（主站侧共用）
web/src/learning/api.ts           /api/learning/* 的 fetch 封装
web/src/learning/stream.ts        NDJSON 解析（scan / repair）+ 增量块
web/src/learning/store.ts         页面状态（学习台 / 页 / 追问链 / 草稿）
web/src/learning/blocks.ts        块渲染 + 一轮的重画
web/src/learning/validate.ts      11 种结构化图的校验（只警告）
web/src/learning/agent-svg.ts     自写 SVG 的四步安全线
web/src/learning/steps.ts         data-step / data-say 翻页
web/src/learning/views/*.ts       13 种图（一文件一种）
web/src/learning/toc.ts           左目录
web/src/learning/map.ts           顶地图
web/src/learning/marks.ts         荧光笔
web/src/learning/tones.ts         页颜色 18 档
web/src/learning/retell.ts        复述
web/src/learning/spec.md          answer-spec（?raw 内联）
web/src/learning/tokens.css       颜色 / 字号 / 材质（自定义属性定义）
web/src/learning/learning.css     布局与组件样式（可再拆 2~3 份）
```

**前端（改）**：§2 那 10 处。

**桥端（新）**

```
bridge/src/learning/store.ts      数据层（主题 / 问答 / files / _deleted / 存储位置）
bridge/src/learning/agent.ts      专用会话池（--session-dir、闲置释放、kill、模型）
bridge/src/learning/http.ts       /api/learning/* 路由
```

> `answer-spec` **只放在前端**（`web/src/learning/spec.md`，`?raw` 内联），拼成 prompt 的那一段由前端放进请求体传给桥，桥不读这份文件。这样改提示词只有一个地方。

---

## 12. 交付与验收

一个 PR，分支 `feat/learning`，从 `origin/main` 起。分支内按模块分 commit（顺序即实现顺序）：

1. `feat(web): Learning 入口——chrome 三态 + 顶栏按钮 + dialog 空壳`（含零痕迹探针）
2. `feat(bridge): /learning 路由 + /api/learning 骨架 + 数据层`
3. `feat(learning): 子应用骨架 + 块渲染 + agent-svg 安全线`
4. `feat(learning): 13 种图`
5. `feat(learning): 专用 pi 会话 + 流式 + 停止/中断`
6. `feat(learning): 追问链 + 目录 + 标记 + 页颜色`
7. `feat(learning): 地图 + 复述 + 开题`
8. `test(learning): 三条探针 + 守卫名单`

**合之前必须做到**：

- `npm run lint` / `npm run typecheck`（含 `ui-style-unit`、`i18n-check`、`size-budget`、`test:viewport`）全绿；
- 既有探针全绿，**外加**「开关关着时跑一遍，与改动前零差异」；
- 用 `pi-web-client-test-dev` 起隔离实例（不碰 7864 上的正式桥），真跑一遍：开题 → 问一句 → 看图 → 翻一页 → 选中一段追问 → 复述一次 → 删掉一条再恢复；录屏或截图附在 PR 上；
- 量一次冷启首字延迟并写进 PR（选「一链一会话」的已知代价）。

**回滚**：Learning 全部是新增文件 + §2 那 10 处小改动；`git revert` 整个 PR 即恢复原状。关掉开关（`ui.json` 里 `learning:false`）是一键的软回滚。

---

## 13. 非目标（明确不做）

- **不做课程笔记**：上游的 `lesson` / `fold` / `img` / 视频时间链（那是作者私有工具，`schema.md` 里也标了「公开版不带这个工具」）。
- **不迁移**历史学习记录（换存储位置不搬数据；要做也得是显式按钮 + 预览）。
- **不让 AI 写工作区里的文件**（只写 Learning 目录）。
- **不把 Learning 的问答混进主站会话历史**（专用会话文件在扫描不到的目录里）。
- **不做手机版适配**（跟着主站窄版走即可，不单独设计）。

---

## 14. 未核实 / 开工前必须先确认

1. **pi 侧的权限白名单**：上游用 Claude 的 `--allowedTools` + `--permission-mode dontAsk`。pi 的对应开关（工具白名单 / 只读目录 / 允许写的目录）**没有核实过**，这是唯一会阻塞开工的技术点。
   → **2026-12-05 已核实（#893，结论见 §24）**：`--tools` 有、`--mode rpc` 下也生效；但 pi
   **没有**「只读目录 / 允许写某个目录」的参数，也没有内置沙箱，所以写入范围只能自己用扩展在
   `tool_call` 上拦（`bridge/ext/learning-guard.ts`）。
2. **专用会话的「续接」**：闲置释放后重新拉起，是 `--session <id>` 还是从 `--session-dir` 里挑最新一份？要看 `RpcChild` / `pi` 的 rpc 参数（`bridge/src/rpc.ts:46`、`bridge/src/sessions.ts:1704`）。若不能续，退化为「释放前把本链的全部问答拼进下一轮 prompt」。
3. **`/learning` 与 `/peer` 的路径改写**必须在同一处 `serveStatic`（`bridge/src/index.ts:439`），漏了会掉进 `index.html` 兜底、打开成聊天界面。
4. **`bridge/src/extmgr.ts` 的白名单常量名**没逐行核对（scout 只给了位置）；两端不一致时开关会静默失效。
5. **`katex` 依赖**：只服务 `formula`，新增约 300KB（懒加载）。若不接受，`formula` 降级为等宽文本。
6. **两份 `AGENTS.md` 的 worktree 路径不一致**：仓库写 `F:/pi-web-client-wt/`，全局写 `E:/yqm/pi-web-client-wt/`，本机没有 `F:` 盘（实测），本次沿用 `E:/yqm/pi-web-client-wt/`。文档里那一行是否要改，另开一个改动确认，不夹在这个 PR 里。

---

## 15. 实现期偏差（#866 落地后回写，2026-12-04）

落地时发现下面这些与 §4 / §8.3 写的不一样。都是**先有证据再改的**，写回这里是为了让后来的人不必再走一遍：

1. **学习台窗挂的是浮层，不是面板**（`web/src/learning-sheet.ts` 用 `host.overlay`，不走 `begin/mount`）。
   §4 假设 iframe 在模型窗打开后还活着，而模型窗走面板槽（`ModelSheet.open()` 里 `begin("model")`）——
   面板一拆，iframe 连同正在流式画的回答一起没了，`learning:model-picked` 也没处可回。浮层不进那个单槽。
   代价：它不再是「当前面板」，别的面板打开时会在它上面叠着，而不是替换它。
2. **停止走明路**：新增 `POST /api/learning/topics/<slug>/stop`。实测**浏览器 `abort()` 不等于服务器看到
   `close`** —— 只掐本地流的话模型会跑完、按「没中断」落盘，同一条链随后再问被 409 拒。
   §5 那句「`res.on("close")` 时 kill 会话」只作关窗 / 网断的兜底。
3. **`/ask` 的 `ws` 在请求体里**（列表 / 读一份才在 query 里）。按 §5 的表写页面时容易只放 query，
   收到的是「没有工作区」。
4. **`learning:closing` 是必须的**（§4 有这一条，落地时差点漏）：窗一关 iframe 就没了，
   只靠连接断开通知桥不可靠。现在是关窗前先发它，子应用 abort + 打 `/stop`。
5. **`init` 只送 `{ lang, ws }`**：主题与字号倍率走同源 `localStorage` 与父窗口的 `zoom`，
   多送一份就是第二个真相。§4 表里那些字段是设计初稿，实际不需要。
6. **`<a>` 是拆标签留文字（`UNWRAP`），不是整段删掉**：§8.3 写的是「删 `<a>`」，但图上被链接包着的字
   是图的一部分，删了就缺一块。安全线靠「删掉 `href` / `xlink:href` 外部引用」达成，效果一样且不丢内容。
7. **`steps` 的图有两种写法**：每页自己的 `steps[i].svg`，或者都指向顶层那个 `svg`。翻页只切 `hidden`，
   图在翻之前就都挂好了。
8. **仍未做（归后续票）**：§14.2 的「专用会话续接」还没落实 —— 每次 `open()` 都是全新 `--mode rpc
   --session-dir`，闲置释放 / 停止之后再问，上下文**不延续**。要么 `--session <id>` 续接，要么
   释放前把本链问答拼进下一轮 prompt（§14.2 给的退化路径）。这条进 #867 之前必须先定。

## 16. 实现期偏差（#868 落地后回写，2026-12-04）

追问链落地时发现下面这些与 §7 / §9 写的不一样：

1. **卡片插在文档流里，不在右栏**。§9 写的是「右栏追问链卡片（对齐它引用的那段）」，但三栏是 #869 的事；
   现在卡片是**回答里的一个子元素**，插在锚点所在的那一块后面（`thread.ts` 的 `paintAnchors`）。
   代价：卡片在回答中间，读长回答时会打断一点行文；好处是「对齐那一段」不用自己算、
   字号 200% 与滚动都不会飘 —— 主站那种浮层要一路重算位置（`selask.ts` 为此要除 zoom）。
   卡片与点划线都带 `data-nosel`：锚点偏移只数回答自己的字，插卡片不改偏移。
   到 #869 做三栏时，这里的 DOM 位置不用动，改 CSS 就能挪到右栏。
2. **一条链的 `anchor` 存在它的第一轮问答上，父链不另存**。§7 把 `anchor{qa,start,end,text}` 列在
   `qa/<id>.json` 里；实际就存在链的第一轮那条上。**上一层是哪条链**由「锚点落在哪条问答上、
   那条问答属于哪条线程」推出来（`store.ts` 的 `parentOf`）—— 于是没有第二份层级真相，
   级联删也从同一份事实算（`cascadeOf`）。代价：删掉父链的最后一轮问答会让子链「无处可挂」
   （页面上它仍然显示，只是没有点划线）；目前没有「删单轮问答」这个操作，所以还碰不到。
3. **回收处按学习台分开放**。§7 写的是 `_deleted/<slug>-chain/<id>.json`；实际是
   `<学习台>/_deleted/<时间>-<链 id>.json`。理由：学习台被软删时链的备份跟着走，恢复学习台时一起回来；
   放在根上会让 `_deleted/` 里同时躺着「目录（学习台）」与「文件（链）」，恢复时得靠扩展名分辨。
   级联删掉的那几条链合成**一个**文件，恢复时一起回来（回收处也就一条记录，不是四五条）。
4. **`/ask` 多收一个 `anchor`**（§5 的表里没有）：`{qa,start,end,text}`。写坏了**只丢锚点**、
   不拒绝这一句 —— 锚点只是「从哪儿长出来」，丢了就少一根下划线，问题照样答。唯一会拒的是
   `anchor.qa` 指向这份学习台里不存在的问答（那会做出一个指向虚无的父链）。
   选文上限 2000 字，超了截断、区间跟着夹回来。
5. **结构化图仍未做**（§8.2 的 11 种），归 #874–#876。卡片里的回答靠提示词保持短（`prompt.ts` 的
   `chainPrompt`：最多两句、不要 `steps`、图 ≤6KB），不靠 CSS 夹高度 —— 夹出来的「短」是把字切掉。
6. **链页与学习页共用 `ThreadBody`**：两页的差别只有「哪条线程」与头上那行。这一层是必须的
   —— 否则「卡片里能选中、整页里选不中」这类两页漂移迟早出现（#868 的验收要求整页里还能再问）。

## 17. #869 落地时定的三件事（2026-12-04）

§9 只写了「左目录 / 地图 / 右追问链卡片」三栏与「一页一块、从左往右长」，下面三条是动手前跟用户确认过的：

1. **地图一块 = 一条线**（底稿一块、主干一块、每条链一块），块内按先后一行一个问题；不是「一次问答一块」。
   理由：主干二十句、每句挂三条链时后者会横着拉出一百多块，整块板谁也没法看；按线分块之后
   一个屏能看到「底稿 / 主干 / 三条链」的全貌，块内仍然一行一个问题、点一行还是跳到那一行。
   块与块从左往右，层级用「往下错开一点」表示（不做斜线连线）。
2. **左目录是常驻左栏，窄弹窗收成顶上按钮 + 浮层**：判据是这一栏自己的宽度（`@container`，容器是
   `.learning-root`），<640px 时目录默认收起，点按钮放出来，在浮层里点一行就跳走并收起。
3. **追问卡片仍在回答里**（§16.1 的偏差保持不变）：这一票只把左栏立起来，中间与右栏不动；
   卡片要挪到右栏时改 CSS 即可，DOM 位置不用动。

另外两条口径：
- **「页」= 主干的一次问答**（再加开题那一页）；链里的问答算链自己的行，进地图的链块与目录的缩进行，
  不冒充主干页。
- **目录与地图共用一份层级**（`web/src/learning/pages.ts`）。两处各推一遍，迟早出现
  「目录里挂在 A 页下的链，地图上跑到 B 块里」——这份模型是两处唯一的口径，也是单测钉住的那一层。

## 18. #870 落地时定的几件事（2026-12-04）

§8.5 / §9 写了「荧光笔锚在字符区间」「18 档淡色只作自定义属性定义」，具体玩法这一票定下来：

1. **18 档用 `color-mix(… var(--panel))` 混出来**（`web/src/learning/tokens.css`）：同一支笔在三套主题下
   是「那种纸上的那种淡色」，而不是把浅主题的淡色硬铺到深主题上（那样会发灰、还压不住字）。
   色相从 8° 起、跳过 40~60° 那一带 —— **黄只留给荧光笔**，页颜色里没有「跟荧光笔一样黄」的档。
2. **颜色挂在问答上**（`qa/<id>.json` 的 `color`），目录那一行行末一颗小色点、那一页自己铺同一档淡色；
   底稿那一页没有色点（它不是一次问答，颜色没处存）。链页里的问答也能标黄，但链页没有色板入口。
3. **问题里也能标黄**：问题那一段挂了 `data-q`，与回答的 `data-qa` 同一套口径；选区落在问题里时
   胶囊只给「标黄」——「追问一段问题」没有意义。两类标记分开存（`marks` / `qmarks`）。
4. **点一处标记**弹两颗按钮：取消它、或者拿它开一条追问链（后者等于选中这段再追问，卡片引的就是它）。
5. **画不出来就不画，数据留着**：偏移与原文都对不上时（那一页被手改过 / 渲染改过）跳过它，
   不写回磁盘 —— 用户标过的记号不该因为一次重排被静默抹掉。

## 19. #871 落地时定的几件事（2026-12-04）

§7 把「复述指向」列成问答的一个字段（`retell{qa}`）。落地时选了另一条更省事、也更耐用的做法：

1. **复述那一轮本身存成一条问答**（`qa/<id>.json`），`thread` 是 `retell-<被复述的问答 id>`。
   于是验收里那条「复述页和普通页一样能继续追问、能标记、能标颜色」**不需要另写一套** ——
   标黄、页颜色、追问卡片、点划线全部复用学习页那条管线。代价是桥端要多认一件事：
   `listChains` 不把 `retell-` 线程当追问链，`listTopics` 的问答数与「最后问的那句」也不数它
   （否则列表页会显示「3 个问答」而其中一条是用户自己的复述稿）。
2. **收藏的是块序号，不是图的副本**（`qa/<id>.json` 的 `kept`，§5 早就列了这个字段）。
   列表页的「思维模型」拿原文重扫一遍块、按序号取那几张重画 —— 存第二份图像等于让
   「模型写的原文」和「被收藏的副本」慢慢漂开。跨学习台由 `GET /api/learning/thoughts` 一次给。
3. **两张图的标记约定写进提示词**（`spec.md` 第六节）：讲错 `--bad` 标红 + 一句对的、漏的画
   `stroke-dasharray="6 6"` 的空框、改动处 `--marker` 描圈；全对只画一张并说明讲到了哪几点。
   页面只管画，判断由模型做（它才看得见原文）。
4. **顺手补了三个一直没定义的 token**：`spec.md` 从 #866 起就让模型用 `--accent-soft` /
   `--r-causes` / `--r-contrast`，而 `tokens.css` 里从来没有它们 —— 模型写 `var(--…)` 找不到变量
   就是黑色，等于白写。这次连同复述要用的 `--bad` 一起定义在 `tokens.css`。
5. **「看原回答」是一闪**：跳回学习页时把要闪的那条 id 带过去，学习页 `paint` 消费一次就清掉 ——
   地址里不带它，刷新不会又闪一遍。

## 20. #873 落地时定的（2026-12-04）

§5 的表里有 `GET /api/learning/files`，落地时把它做成**只读的一侧**：

1. **只认 `files/` 前缀的相对路径**（`store.readFile`）：带 `..`、绝对路径、指向 `qa/` 或 `topic.json` 的一律
   400；解析之后再核一次「落在 `<学习台>/files/` 里面」（防编码绕路）；不存在 404、超过 512KB 400。
2. **「写那一侧」不在这个票里**：模型能往哪儿写，取决于 pi 子进程的工具面（`PLAN` §14.1 的老未核实项），
   已经单开 #893。这一票只保证「页面能读到的范围」与「读到的都只来自学习台自己的目录」。
3. **资料只当纯文本渲染**（`<pre>`）：内容是模型写的（不可信），不走 markdown 渲染器，也不解释 HTML。
   面板的 Esc 先收面板 —— 别一按就把整扇 Learning 关掉（与地图、目录同一个口径）。

## 21. #874 落地时定的（2026-12-05，结构化图的第一批）

§8.2 只给了「一个 kind 一个文件 + 注册表」。三种关系图落地时定下这几条，后 8 种（#875 / #876）照这套写：

1. **结构化图用语义结构（`ul` / `ol` + CSS 缩进脊线），不用 SVG 画布。** §8.2 只说「由我们自己画」，没规定
   画在什么上。选 DOM 是因为它把三件最难的事交给了排版引擎：字号 200% 不会让两个名字叠在一起、
   窄弹窗只是换行、读屏拿到的是「列表里有几项」而不是一团 `<path>`。代价是画不出斜线连接（层级用
   缩进表示），换来的是「永远不会有一个坐标算错」。
2. **上限与降级口径只在 `validate.ts` 一处。** 每个 kind 一个读者（`readTree` / `readWeb` / `readFlow`），
   返回 `{ok,value,warns}` 或 `{ok:false,problem}`；`problem` 是**码 + 数**（`too-deep` / `max: 5`），
   那句人话在 `views/shared.ts` 的 `reasonOf` 里翻（三语）。于是「哪张图降级、为什么」不可能是十一种说法；
   提示词 `spec.md` 里写的是同一套数，`web/tests/learning-views-unit.mjs` 钉住。
3. **越界只降级那一张，别的块照画**：`drawFigure` 是唯一入口，坏掉就返回一行「这张图没画出来：原因」，
   并且在回答流里连「这一块还没写完」（`live`）时**静默**等它写完 —— 与自写图的 `draw` 同一个口径。
4. **关联图的关系词用 11 个 id，不存译文**：`part-of` / `has` / `uses` / `depends-on` / `causes` /
   `prevents` / `similar-to` / `contrast` / `before` / `instance-of` / `replaces`。id 稳定、能进三语词典，
   模型写了个不在表里的词**照原样显示**（它写的字比「未知关系」有用），只在 `warns` 里记一笔。
   `spec.md` 里把每个 id 的中文意思写在括号里，不让它自己翻译。
5. **时序图不画泳道**：五个角色在 720px 里每人 140px，名字一长就压住。改成「角色先认一遍 + 一步一行
   `甲 → 乙`」，顺序由上下表示，箭头是手画的 SVG（`arrowSvg`，`currentColor` + 1.5 stroke），
   不是 `→` 这个字符（不同字体下它会掉成横排标点）。
6. **真跑（2026-12-05，`cn:deepseek-v4.1-flash`，隔离实例）**：一句「用层级树 + 时序讲清」在 21.0 s
   （首字 16.0 s）内给了两张图，**没有写 SVG、没有绕去 `bash`**（#893 那次是「用一个比喻讲」这种
   它会想画图的问法）。它写下的 flow 那行**JSON 尾巴多了一个 `}`**，`scanStream` 照样收下前半段 ——
   这正是不用 `JSON.parse(整行)` 的理由。

## 22. #875 落地时定的（2026-12-05，列表类五张）

§8.2 给了这五种的数据形状。落地时定下这几条，剩下的 `cause` / `analogy` / `formula`（#876）照这套写：

1. **对比用真 `<table>` + `table-layout: fixed`**：语义（哪个方面对哪样东西）是这一种图唯一的价值，
   画成并排卡片就丢了；`fixed` 让单元格换行而不是把表撑宽，于是窄窗里不用横滚。
   **行与列对不齐直接降级**并点名是哪一行 —— 错位的那张表读起来每一格都是错的，比没有图更坏。
2. **一层套一层用真的嵌套盒子**（外层的框包着内层），最里面那层给一块底色。同心圆在窄窗里会变成
   一摞椭圆，盒子只是变窄。
3. **实物片段：代码只铺前 24 行，批注不跟代码一起横滚。** 长行在代码那一格里横向滚（代码自动换行
   会把缩进弄乱），批注写在代码下面、按行号点名（「第 3 行：…」）—— 挂行尾的话，一行长代码就能把
   「为什么」推出屏幕。被截掉那几行的批注照抄出来，代码不铺了话不能丢。行号指着不存在的行只警告、跳过。
4. **时间线是竖的**：横排在窄窗里必然要横滚，而「谁先谁后」恰恰是它唯一的语义。点用 `--dim` 的
   小圆环，不用强调色（强调色实底只许出现在那三处）。
5. **按比例就是线性的**（`value / max`），条宽不做对数、不做最小宽度兜底：改了刻度就是骗人。
   数值读不出来 / 负数 / 全是 0 → 降级并点名是哪一项（一排空条等于什么都没说）。
   数值照原样写在右边，单位由模型写进 `name`，页面不替它换算。

## 23. #876 落地时定的（2026-12-05，因果 / 比喻 / 公式）

1. **`katex` 是这一支唯一的真依赖**（`web/package.json`），版本取 **`^0.16.47`** —— 不是最新的
   0.19：`mermaid` 已经带进来一份 0.16.47（`web/package-lock.json` 里本来就有 `node_modules/katex`），
   复用同一份安装，依赖树不多长一棵、升级也只需跟着 mermaid 走。
2. **公式的排版只有公式用**：`formula.ts` 里 `import("katex")` + `import("katex/dist/katex.min.css")`，
   Vite 拆成 `katex-*.js` / `katex-*.css` 两个独立 chunk（字体也一起）。探针量过：**没有公式的学习台
   一个 katex 请求都不发**；有公式的那一页才去要它。
3. **加载失败 / 排不出来都退回纯文本**：`<pre>` 原样给 TeX 原文 + 一行「排版没加载出来，先按原文给你看」；
   `throwOnError: true` + `trust: false`（关掉 `\href` 这类外链命令），出错走同一条兜底。
4. **比喻缺「哪里不像」= 拒绝渲染**（不是只警告）：`no-breaks` 是降级原因，页面写清缺了哪一半。
   「像的地方」接受 `{left,right}` / `{a,b}` / `["左","右"]` 三种写法；对与对之间画箭头，不写 `～`。
5. **因果链只画「因此」**：环与环之间是向下的箭头（最后一环后面没有），讲先后请用 `timeline` / `steps`。
   `chain` 里一环可以只写字符串（只有名字、没有大白话），这时只记一条 `no-note` 警告。
6. **`*.css` 的类型声明补在 `web/src/raw.d.ts`**：katex 的样式是动态 import 的，TS 需要一条
   `declare module "*.css"` 才认得（入口里那些静态样式本来就该有，只是一直没写）。
7. **本机的安装坑（下次照做）**：worktree 的 `web/node_modules` 是指回主检出的 junction，
   `npm install --prefix web` 会**把 junction 拆掉、在 worktree 里重装一份**。这次的做法是：把
   `katex@0.16.47`（连同它内部的 `commander@8.3.0`）放进主检出的 `web/node_modules`，再把 junction 建回去
   —— 主检出的 `package.json` / lock 一个字节都没动。

## 24. #893 落地时定的（2026-12-05，工具面收紧）

§14.1 从开工起挂着「pi 侧的工具白名单 / 只读目录未核实」。这一票核实完了，结论如下：

1. **`--tools` 是有的、`--mode rpc` 下也生效**（`pi` 的 `docs/cli.md` Tools 一节）：普通名字替换整个
   选择，`+x` / `-x` 只做增删，两者不能混用。学习台用 **`read,grep,find,ls,write`**：读、搜、找、列，
   加一个写（「存资料」要靠它）。
2. **pi 没有「只读目录 / 允许写某个目录」的参数，也没有内置沙箱**（`docs/security.md` 明说
   「Pi can read, change, and execute files with the permissions of the account that started it」）。
   所以「写只写学习台目录」**不能靠参数**，只能靠扩展在 `tool_call` 上拦 —— 这是这一票的主要工作量。
3. **新增 `bridge/ext/learning-guard.ts`**：`tool_call` 上做两件事 —— 命令行类工具（`bash` / `powershell` /
   `term_run` / `codemode`…）一律拦；写盘类工具（`write` / `edit` / …）的目标路径解析成绝对路径后必须
   落在 `PI_LEARNING_FILES`（= `<学习台>/files`）里面。没配这个变量时**任何写入都拒**（fail-closed）。
   判定是纯函数 `verdictOf`，`bridge/tests/learning-guard-unit.mjs` 8 条钉住。
4. **子进程的 cwd 换成这个学习台自己的目录**（原来是工作区）：相对路径 `files/x.md` 就落在里面，
   工作区一个字节都不会被它改（#862 第 33 条）。老用法（没人告诉池子 `files/` 在哪）保持原样。
5. **`--no-extensions` 只带写入线这一个扩展**：仓库里那些给网页会话用的（审批卡、终端、内网通、交接）
   一件都不进学习台 —— 它们各自会开自己的口子（例如终端扩展能跑命令）。
6. 「模型绕去 `bash` 写文件、240 秒不产出文本」（#868 / #871 真跑撞到的那次）现在从两头堵住：
   工具面里没有它，扩展里也拦它。`spec.md` 里同时明说「你没有命令行」。

## 25. #877 收尾验证撞出来的一个真 bug（2026-12-05，已修）

真跑全流程时，**主干第一问的回答是一整页 markdown**（`## 一句话`、表格、`\(…\)` 数学），页面一个字都画不出来 ——
原因是提示词分层漏了一块：

1. `openingPrompt` 带整份 `spec.md`，而 `main` / 追问链 / 复述**各是一条独立会话**（一条链一个
   `--session-id` / 一个进程）。开题那一轮见过的 spec，主干那一轮根本看不到。
2. 于是主干第一问只有「底稿 + 问题」，模型当然按普通聊天习惯用 markdown 写。之前的真跑之所以没露馅，
   是因为那几次验的是 #874/#875/#876 的图，脚本自己把 spec 拼在了 prompt 前面（不是产品路径）。
3. 修法：`prompt.ts` 新增 `FORMAT_BRIEF`（约 2KB：一行一个 JSON 对象 + 十一种图的数据形状 + 「写完就停」），
   `askPrompt` / `chainPrompt` / `retellPrompt` **每轮都带**它；开题仍然带整份 `spec.md`。
   为什么不每轮都发整份 spec：它已经涨到 10.7KB，每问一次多三五千字 token。
4. 验收：`probes/learning-ask.mjs` 加两条断言（主干那一问的 prompt 里有「只输出 JSON」这句与 `tree` /
   `formula` 的形状）；真跑从**产品路径**（页面自己拼 prompt）问一句，落盘原文第一行就是 `{"t":…`，
   页面上画出了 `tree`。

顺带确认的两件事（同一个实例上手工跑）：

- **追问链的删与恢复**：`POST /chains/<id>/delete` → `GET /chains/deleted` 里能看到那条（name 带时间戳）→
  `POST /chains/restore` 之后链回到主干、问答一条不少。（第一次脚本里我把**问答 id** 当成了链 id，所以
  看到「回收处 0 条」—— 是脚本的错，不是接口的。）
- **开题 → 主干 → 追问 → 复述**四段真跑都拿到了回答（16.8 s / 22.6 s / 15.7 s / 181.5 s）；复述那一段
  **181.5 秒、6839 字**，明显比前几段长得多，但它按格式给了 JSONL（这一条留给下一轮看看是不是该收一下篇幅）。

### 25.1 界面全流程真跑又撞出的两件事（同日）

1. **`text` 块的 `md` 是纯文本，模型却写 markdown**：底稿里出现 `**另建了一份排好序的目录**`、`## 一句话`、
   `\(…\)` —— 页面按 `textContent` 渲染（不走 markdown，那条是给**可信**内容用的，模型写的是不可信内容），
   于是这些记号原样显示成一堆符号。修法：`spec.md` 第一节与 `FORMAT_BRIEF` 都明说「纯文本，不写加粗星号 /
   井号标题 / 列表 / 表格 / 公式记号」。修完真跑，底稿与正文都干净了。
2. **复述这一段很慢**：第一轮 181.5 s / 6839 字，界面全流程那次 **>240 s** 才画出来（两张 `draw` 图）。
   已经到了「用户会以为卡住」的量级；下一轮考虑在 `retellPrompt` 里写死「最多两张图、总字数 1500 以内」。
   顺带确认：复述页 `#/t/<slug>/r/<qaId>`（`main.ts` 的 `RETELL_PREFIX`）能重新打开已落盘的复述，
   两张图都画得出来（`.lp-fig` ×2，各含一个 `<svg>`）。
