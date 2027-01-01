# 测试

这份文档是全部用例与跑法的唯一清单 —— 各功能页只写「这块怎么验」，命令都在这里。

**跑一遍全部 E2E**：`npm run test:all`（= `node tools/run-tests.mjs`，D298）。每个测试都自己起一份桥和一个浏览器，彼此独立，所以按 CPU 并发跑：默认 `min(6, CPU-1)` 路。`--jobs 4` 降并发、`--only ask-ui,share-bug` 只跑几个、`--skip peer-ui` 跳过、`--timeout 600` 放宽单测超时、`--list` 先看清单和并发计划。碰真 `~/.pi/agent`、系统服务、内网通节点的七个（`rename-check`、`session-dirs`、`ext-manager`、`sysmanage-ui`、`peer-e2e`、`peer-ui`、`peer-history`）会自动排在并行波之后串行跑，理由写在 `tools/run-tests.mjs` 的 `SERIAL` 表里；连手工起的 7867 实例的那三个（`e2e`、`browser`、`model-check`）默认不跑，要跑就 `--only`。每份桥还会拿到一个自己的内网通端口（`PI_PEER_PORT`），不然并发时都在抢 7865。各测完整输出落 `.scratch/tests/<name>.log`，终端只留一行结果、失败时再打尾巴；拿不准某个失败是不是并行带来的，用 `--jobs 1 --only <name>` 复跑一次。跑之前先 `npm run build`。

下面这些是单独的用例，按需单跑：

- `node --experimental-strip-types web/tests/win-motion-unit.mjs`：弹窗源点缩放的位移 / 缩放比 / 偏差修正纯函数单测。
- `node --experimental-strip-types --test web/tests/running-commands-unit.mjs`：命令进度条（#1183）的行 / 折叠 / 百分比 / 末尾输出判定（已挂在 web typecheck）；`node --experimental-strip-types bridge/tests/tool-output-unit.mjs`：桥转发运行中输出取末尾；`node --experimental-strip-types bridge/tests/tool-clock-unit.mjs`：工具开跑时刻与审批期间撤下；`node --experimental-strip-types bridge/tests/web-terminal-unit.mjs`：`term_run` 的标签被关掉时给模型的说法。
- `node probes/win-zoom-from-source.mjs`（需 Playwright）：Dialog 从触发按钮缩放展开与关闭缩回的探针（esbuild 打真 `modal.ts` + 真 CSS 在真 Chromium 里量第 0 帧中心、退场 to 帧、150% 字号、reduced-motion，不需 build 也不起 bridge）。
- `node probes/dialog-zoom-switch.mjs`（需 Playwright）：弹窗缩放开关状态联动探针（打真 `prefs.ts` / `theme.ts` / `display-layout-pane.ts`，验默认开、老版本隐式 `false` 迁移、点开关回写宿主 prefs 与重开面板状态，不需 build 也不起 bridge）。
- `node bridge/tests/github-native-catalog.mjs`：模拟 GitHub Copilot 目录，验证协议、能力、`policy=enabled` 放宽、并发去重、下架与离线回退，不使用真实账号。

```bash
# 起一个隔离的桥（假状态目录，7867），e2e 会真发 prompt、真点审批
PI_WEB_PORT=7867 PI_WEB_STATE="$PWD/.scratch/test-state" npm start &
npm test                                                                # WS 协议 + 审批 + 中断
npm run test:rpc                                                        # 回归：子进程 stdin 关闭后应答 ui_request 不能崩桥
node bridge/tests/browser.mjs                                           # 真 Chromium，手机/桌面截图
node probes/rename-ui.mjs                                              # 改名：Enter/Esc/失焦/刷新后仍在
node bridge/tests/manage-check.mjs                                     # 会话管理：置顶/排序/归档/删除/拒删 live/重启后仍在
node probes/manage-ui.mjs                                              # 会话管理 UI（含台前调度管理入口与缩略卡片归档/删除）：☆/拖拽/多选归档/两步删除/过滤（真 Chromium，7877）
node probes/stage-switch.mjs                                           # 台前调度切会话动效（D593）：卡片不过渡尺寸/阴影，FLIP 只动 translate/scale、不重放入场，4x 降速下动画窗口不逐帧重排（7878；STAGE_SWITCH_BASE=<旧检出> 只量不判做对照）
node probes/stage-lights.mjs                                           # 台前调度三颗窗口灯（#1050 / D595）：平台摆放（mac 左 / 其它右，绿黄红镜像）、红灯归档 / 黄灯调宽（点亮即显拖动条）/ 绿灯提示按 F11、空态（真 Chromium，7879）
node probes/stage-archive-neighbor.mjs                                 # 台前调度归档 / 删除当前会话的落点按缩略条邻居算，不跳到 ★ 行里条子外的会话（假桥 + 真 Chromium，7963）
node probes/stage-thumb-badges.mjs                                     # 台前调度左侧缩略卡：只剩真信息、非当前会话的待回答 / 待确认常显文字徽标、就地重命名（提交 / 取消 / 点击与重排边界）（假桥 + 真界面，7914）
node probes/workspace-color-bar.mjs                                    # 缩略卡与左栏「正在工作」行的工作区色条（#1061 / D601）：同工作区 --ws-color 同色、未分组落黄、4px 满高色条、普通中性底、当前卡 / 行 18% 淡底 + 70% 同色描边、不在 live 的当前会话按真实工作区取色、急迫排序与徽标不变、三套主题（假桥 + 真界面，自动端口）
node probes/stage-right-panel.mjs                                      # 台前调度右栏：执行 / 工作流面板可滚动到底，收起时点聊天计划卡会展开右栏并显示当前计划，历史轮次跳回当前轮（假 pi + 真 Chromium，自动端口）
node probes/stage-banner.mjs                                           # 台前调度顶栏工具横幅（#1110 / D617）：无关顶栏 / ★行变动不重建横幅（节点 / 位置不动）、源按钮真变了只原地更新那一颗镜像、慢点击不被顶栏噪声打断、点镜像能开终端 / 产物 / 内网通、update-bar 出现时横幅挪到它下面（125% / 150% 字号，假桥 + 真 Chromium，自动端口）
npm run test:has-replacement                                          # 替代 CSS `:has()` 的 JS 类同步（`view-shape` 观察器 / `context-dom` / `overlayHost` / `setToggle`）：真 Chromium 验挂上与摘掉
node probes/pin-auto-open.mjs                                          # 打开不置顶（D146）+ 置顶横栏折成「＋N」（桩桥 + 真 Chromium）
node probes/col-grip-zoom.mjs                                         # 左右栏分隔条：100 / 125 / 150% 字号下视觉 1:1 跟手、双击复位、pi.queueW 存满 600 后仍能拖动（D605，假桥 + 真 Chromium，自动端口）
node probes/workspace-migrate.mjs                                      # 迁移预览：首次弹、数字与左栏一致、确认后不再弹（桩桥 + 真 Chromium，7907）
npm run test:mail                                                     # 邮箱：取数口径（按时间挑/未读/翻页）、地址口径、HTML/内嵌图、权限只管 AI、坏配置拒写、确认队列（不碰真邮箱）
npm run test:mail:html                                                # 邮箱 HTML：真 Chromium 跑清理 / cid 映射 / srcset / 远程图片拦截（需 Playwright）
npm run test:sheet                                                    # 表格：数字格式、215 个函数、样式与主题色、跨表引用（不花模型调用）
npm run test:notes                                                    # 笔记：富文本与搜索模型单测 + 编辑器 / 顶栏标签、固定头滚动、窗口最大化、标题组字回车 / 浮动条与斜杠菜单层级·Esc·输入法 / 搜索高亮与逐个跳转浏览器测试（需 Playwright；末尾 notes-sheet-browser.mjs 含 main 存量陈旧断言失败，尚未清理）
node probes/sheet-hit.mjs                                             # 表格命中：125% / 200% 字号下点哪格就是哪格、冻结窗格与合并区（D269）
node probes/sheet-scroll-link.mjs                                      # 表格浮窗：深色主题下滚动条对比度、本机文件超链接交给预览打开（D642）
npm run test:sysmanage                                                # 本机管理：概况 / DNS / 上下班 / 订餐 / RMS 的解析与记录器
npm run test:sysmanage:ui                                             # 本机管理 UI：真 Chromium，六个分区与上下班卡片
node probes/attendance-leave-form.mjs                                  # 考勤请假表单：逐档视口 + 150% 字号下控件不出自己那格、不挤出卡片（D643，假桥 + 真 Chromium，自动端口）
npm run test:ssh                                                      # SSH：存储与凭据 / ssh 参数与 pty / 监视聚合 / HTTP / MCP+审批闸 / 日志易读 / 顶栏元素表
npm run test:ssh:ui                                                   # SSH 对话框：真 Chromium，入口 + 监视 + 仪表盘/输出区 + 自定义命令 + 文件冲突 + 自动探测（需先 build:web）
npm run test:hotdeploy                                                # 热部署：按包构建、文档快路径、进度与耗时、暂存恢复及失败处理
npm run test:deps                                                     # 依赖清单：pi 下限与扩展下限、三份 README 表逐包对齐 deps.ts（D220 / D223 / D568 / D637）
npm run test:deps:ui                                                  # 设置 → 依赖面板：真 Chromium，期望值取自 /api/deps 不写死版本（需先 build）
npm run test:start-check                                              # 启动关卡：齐了放行 / 缺了就拦 / 旧的算缺 / 缓存命中 / 手动安装文案（假 pi list，D224）；子包按各自目录安装、不带 --prefix（D618）
npm run test:context                                                  # 上下文日志与交接：七类拆分、逐请求快照、旧日志不画崩（D271）；D556 的 meta 帧 / 基线 / 增量 / 路由；D661 交接模型继承单测
node bridge/tests/handoff-model-e2e.mjs                               # 自动 / 手动交接继承原会话当前模型与思考档位、保留非模型启动参数、reload 续接不覆写（D661，需先 build:bridge）
npm run test:session-stats                                            # 会话时间统计：过滤 / 排序 / 重复徽标 / 跨度 / 提示词与桥端转录折算（D600）
npm run test:taskbar-badge                                            # 待答数字：全部会话问卷 + 审批合计、当前会话本地队列覆盖、标题 (n) 前缀、App Badge 写入（D604）
npm run test:models                                                   # 模型目录：两段式抓取、`models.json` 监听与 `sync()` 基线同步、按供应商刷新（github-copilot / copilot / 通用重取）、原生目录扩展（D150、D580、D613，不调真实模型）
node probes/context-panel.mjs                                         # 上下文面板：合成三段日志，量进度条、下拉、轮次高亮、组字（D271）
node probes/hydrate-scroll.mjs                                        # 切长会话：不自动补页、首帧贴底、最后一条不抖；点载入更早才插一页（D582）
node probes/rail-ghost-local.mjs                                      # 本机整段会话点刻度带早期 ghost 行：本地同步补块后仍能续页到目标轮次，不误报「没翻到」（D589）
node probes/switch-late-image.mjs                                     # 切会话后缩略图晚到：跟流时最后一条不许上下跳（D567）
node probes/switch-short-tail.mjs                                     # 切到跑着的会话、尾部不满一屏：第一帧就贴底，不整体跳（D569）
npm run test:skill:ui                                                 # 技能面板「使用 / 查看」：看不算用、公网不给绝对路径（D281）
npm run test:e2e-lib                                                 # 回归用例库：存储 / 市场包 / 便携写法 / MCP 自包含包跨目录执行与回写
npm run test:market-git                                               # 局域网市场 git 技能：frontmatter / 账本 / v1-v2 分流 / 安装更新与离线缓存 / 发布与 mirror 同步 / 仓库枚举
node probes/e2e-result-buttons.mjs                                    # 用例库结果按钮：240px 窄栏 + 长备注下仍是横排、6px 方角、点击派回对应那一条（D584）
node probes/e2e-records.mjs                                           # 用例库批量执行记录/组记录与产物弹窗/清理确认：静态页真 Chromium（D585）
node probes/market-busy.mjs                                           # 插件 / MCP / 局域网市场的安装、启停、全部更新：在途禁用 + 进行中文案 + 转圈动画，连点不重复发请求（桩桥 + 真 Chromium）
node probes/git-settings-layout.mjs                                   # 设置 → 插件与 MCP：Git 配置卡片不被挤扁、页签与市场区有高度、保存按钮能滚到可点（假桥 + 真 Chromium）
node --experimental-strip-types bridge/tests/e2e-bundle-unit.mjs --python-smoke  # 可选：uv + Python 3.14 虚拟环境与复用，可能下载
npm run test:ask                                                      # 提问通道：HTTP 三道闸 + 真模型作答/取消（自带隔离桥）
npm run test:ask:ui                                                   # 提问抽屉：真 Chromium，刷新补发/多题/自己写/停止运行
node probes/readme-shots.mjs                                          # 重拍 README 那六张图（临时桥 + fixture 会话，不碰 ~/.pi/agent）
node probes/scroll-race.mjs                                           # 滚动竞争：流式输出时快滑 / 慢滑 / 回到底部（桩桥 + 真触摸）
node probes/reveal-check.mjs                                          # 在文件夹中显示：三平台命令 + 缺文件/目录/隧道 403（REVEAL_OPEN=1 真弹窗）
node probes/terminal-multi.mjs                                        # 终端多开：标签切换 + 两条独立 pty 流不串（真桥 + 真 PowerShell）
node probes/term-clipboard.mjs                                        # 终端剪贴板：Ctrl+V / Ctrl+Shift+V / 选区 Ctrl+C 与头部「正在输出」状态（真桥 + 真 PowerShell）
node probes/term-dialog.mjs                                           # 终端浮窗：拖动 / 缩放 / 最小化 / 刷新后几何仍在（桩桥 + 真 Chromium）
node probes/dir-copy.mjs                                              # ⧉ 复制路径：切目录后剪贴板是当前目录，此电脑上禁用
node bridge/tests/wsl-dirs.mjs                                        # WSL 虚拟路径 / 发行版发现 / 逐层浏览（#1165 / #1166）：PI_WSL_* 测试缝、docker-* 过滤、根与多级目录、分页 / 筛选 / 排序、sub 忽略、$ 不过滤、错误语义（需 build:bridge）
node bridge/tests/wsl-io.mjs                                          # WSL 读写出口（#1168）：预览 / raw（md / html 相对资源 / 图片 / 代码 / xlsx 表格端点）、保存写回 fixture、409 冲突与另存副本、二进制下载、reveal / open 翻译、/api/image、WS mkdir / mkfile（需 build:bridge）
node probes/wps-show.mjs                                               # WPS 放映 harness 探针（需 vite web dev 在跑，默认 5199）：逐页截图 / 右键菜单 / 演讲者视图 / Esc，截图写 .scratch/wps-ppt-preview/evidence/web/（D662）
node bridge/tests/slides-raster-unit.mjs                               # .ppt 栅格路：WPS kwpsconvert 实测转出 5 页 PNG；无 WPS / 无样件时跳过（D663）
node bridge/tests/word-convert-unit.mjs                                # word 老格式 COM→docx：WPS 实测转出非空包、二次命中缓存；无 WPS 时跳过
node bridge/tests/wsl-edge.mjs                                        # WSL 边界收尾（#1169）：符号链接判类走 wsl.exe 兜底（分页 / 老列表 / /api/stat，一次列表一个子进程、无链接不 spawn）、缺 wsl.exe / 无发行版时 200 降级、Everything 索引根不扫 WSL（需 build:bridge）
node probes/wsl-toggle.mjs                                            # WSL 开关与浏览（#1165 / #1166 / #1169）：默认关 → 开 → 分组与进入根、逐层进入 / 上一级 / 面包屑、递归搜索不可用、最近目录跳回、附件弹层复用、新会话入口不显示且拒收手敲 wsl://、关开关回此电脑与最近 / 记忆不再进 WSL（需 build）
node probes/wsl-quote.mjs                                             # WSL 引用 / 复制路径 / 跳转框（#1167）：引用与复制路径为 UNC（含预览头部）、粘 UNC / wsl:// 自动归一进入、关开关提示条 +「打开并进入」、不存在 WSL 路径报与 Windows 一致（需 build）
node probes/wsl-io.mjs                                               # WSL 读写出口（#1168）：WSL 目录里点文件预览（md / html 相对 css / 图片 / 代码 / xlsx）、编辑 Ctrl+S 写回 fixture、冲突另存副本、二进制退路（下载 / 在文件夹中显示 / 用默认程序打开）、＋ 文件夹 / ＋ 文件停在原地高亮（需 build）
node probes/wsl-degrade.mjs                                           # WSL 缺环境降级（#1169）：找不到 wsl.exe / 没有可用发行版时打开开关不出现分组、不报错，根请求 200 且 wslDistros 为空（需 build）
node probes/viewer-split.mjs                                         # 预览面板宽度：拖到最窄关闭/全屏仍在屏内、拖到盖住聊天区自动全屏、退出全屏回默认宽度（D121）
node probes/html-preview-loading.mjs                                 # html 预览加载占位：慢页 200ms 后可见、出画才摘、快页不闪、load 早出画晚不提前摘、≥4MB 靠宽限、iframe 内跳页重新挂（D597，桥的 openPreview/serveRaw + 真 Chromium）
node probes/session-starting.mjs                                     # pi 正在启动：状态行说清楚、输入框禁用、起来后恢复（D122，桩桥 + 真 Chromium）
node bridge/tests/run-lifecycle.mjs                                   # 一轮的边界：重试期间不算空闲、停止清队列、长压缩不超时（假 pi，不花模型调用，需先 build:bridge）
node bridge/tests/session-dirs.mjs                                    # 会话目录解析顺序与列表不截断（D73）
node bridge/tests/session-sync.mjs                                    # 分支只显示当前一支、用户消息多端同步、扩展状态/小部件、/compact 指令（D74，假 pi）
node bridge/tests/composer-actions.mjs                                # 引导/排到之后与队列撤回、!cmd 卡片（D75，假 pi）
node bridge/tests/branch-ops.mjs                                      # 会话树 / 分叉 / 复制 / 导入 / 导出 / @ 文件搜索（D77，真 pi，不调模型）
npm run test:session-share                                            # 会话分享：当前分支快照 / 图片 / forkFrom 新 id、cwd、parentSession / 重复接受 / Copilot item state 洗掉后能继续聊（#994，真 pi，不调模型）
npm run test:provider-share                                           # 模型配置分享：payload 形状 / extras 收发 / 组装与合并规则 / 发好友与群 / 导入 models.json（改名、覆盖、保留 key）/ 内置 provider 写 auth.json
npm run test:scratch-shot                                             # 截屏问（#1111）：热键/配置/协调器纯规则 + 固定 seed property 测试（tools/property.mjs）+ 真桥/桩 pi/替身助手端到端（自带 build:bridge，跨平台可跑，已挂 CI checks）
npm run test:auto-open                                               # 待答自动呼出（#1115）：配置/协调器/置前单测 + 真桥 fake-pi e2e（自带 build:bridge + build:web，测试缝不弹真窗）+ Playwright UI 段（无 Chromium 时自动 SKIP 退出 0）
npm run test:storage                                                  # 存储位置（D658）：增量复制 / 逐目录切换 / 断电续做 / 归类表单测 + 真壳真脑真内网通 + 假 pi 端到端（自带 build:bridge + build:peer，只碰临时目录，已挂 CI checks）
npm run probe:storage                                                 # 存储位置界面从头点到尾：选目录、复制、切换途中的页面、删旧数据，三主题 / 150% / 窄屏 / 三语截图（先 npm run build，真 Chromium）
node --experimental-strip-types probes/scratch-shot-win.mjs           # 截屏问 Windows 真机探针（需先 npm run build:bridge）：真桥 + 真 PowerShell -Rect → 随手问收到 JPEG 并核对长边 ≤2048（需解锁桌面，手动跑）
node --experimental-strip-types probes/scratch-shot-picker.mjs        # 截屏问选词窗 Windows 真机回归：windowsHide 拉起助手 + 真鼠标拖选 → 选词窗可见 → 选词窗 hover 闪动进程内采样 + 回车带所选提示词上传（需解锁桌面，会动鼠标，手动跑）
node bridge/tests/shells.mjs                                          # 终端可选 shell（Windows / macOS / Linux，需先 build:bridge）
node bridge/tests/settings-trust.mjs                                  # 设置读写 / 项目信任 / 启动参数 / 运行时设置 / 重新加载（D78，假 pi + 真 pi 模块）
node bridge/tests/gate-modes.mjs                                      # 权限模式：只读白名单、逐个确认覆盖 MCP / 扩展工具（D78）
node --experimental-transform-types bridge/tests/settings-defaults.mjs  # 设置面板的默认值来自 pi 包的 schema（D160）
node --experimental-transform-types bridge/tests/whatsnew-unit.mjs  # 「本项目更新日志」读检出根 `CHANGELOG.md`，按字节截断、缺文件不抛（D195）
node bridge/tests/default-permission.mjs  # 默认权限：项目→全局→ask，会话首次被看见时钉住（D161）
node bridge/tests/login-flow.mjs                                      # /login /logout：API key、取消、OAuth 授权链接转达、登出（D79，不联网）
node --experimental-strip-types bridge/tests/custom-providers-unit.mjs # 本地/自定义 provider：脱敏、冲突校验、无损合并（含 origId 与显式 reasoning:false）、/models 拉取、step-up 与 llama.cpp 开关
node bridge/tests/session-lock.mjs                                    # 终端会话锁扩展 + bridge 拒绝接管 + 安装 / 移除（D79）
node bridge/tests/session-lifecycle.mjs                               # 会话生命周期：完成 + 空闲阈值到点就休眠，消息还在、下一条消息唤醒，在跑的一轮不动（D120，假 pi，tick 与阈值都注入成秒级，约 15 秒）
node bridge/tests/create-fast.mjs                                    # 新建会话不等 pi 启动：桩 pi「启动」4 秒，create 应答仍要 1.5 秒内到、starting 之后翻回 false（D122）
node bridge/tests/approval-expiry.mjs                                 # 审批 / 问卷过期：没有任何页面 present 满阈值就丢弃 + 休眠 + notice，有一个 present 就永不过期（#82，假 pi，约 15 秒）
node bridge/tests/runtime-panel.mjs                                   # 运行时面板：tasklist / ps 解析、runtime.stats 的总额与排序、采样坏掉时「不可用」且不影响空闲回收（D120，假 pi + 桩进程表，约 20 秒）
node bridge/tests/memory-cap.mjs                                      # 内存水位兜底：超 5 GB 按空闲降序收、在跑 / 保护期内 / 最后一个都不收、读不到数就一个都不收（D120 / D372，假 pi + 桩进程表，约 45 秒）
node bridge/tests/pi-cli.mjs                                          # pi install / list / remove 与 pi mcp add / list / remove（D79，真 pi CLI，fixture 目录）
node bridge/tests/share-bug.mjs                                       # /share（假 gh）与 /bug（zip / 离线拒绝上传）（D80，不联网）
node bridge/tests/ext-manager.mjs                                     # 扩展管理：清单与版本、启停、MCP 改版本、商店→pi mcp add、按钮开关、公网只读（D81）
node bridge/tests/skill-store.mjs                                     # 技能商店：地址解析、仓库树→目录、说明、安装/重装/防覆盖、已安装清单、卸载与链接（D126，不联网）
node bridge/tests/skill-store-ws.mjs                                  # 技能商店的 WS 层：真 bridge，清单/按地址/公网只读/装与卸真动磁盘（D126）
node probes/skill-store.mjs                                           # 技能商店 UI：面板入口、两段式搜索、装/卸、按地址安装（D126，桩桥 + 真 Chromium）
node probes/bug-notes.mjs                                             # 记录：桥端整条链路（隔离桥 7899、真 WS、落盘断言，不花模型调用）（D108）
node probes/bug-notes-ui.mjs                                          # 记录 UI：真 Chromium，归档/垃圾箱/贴图/复制 Markdown/交给 agent（D108）
node probes/notes-handoff.mjs                                         # 「交给 agent」到底填进哪个会话：预填/新开会话/取消后不串会话（D127）
node probes/peer-review-new-session.mjs                             # 内网通 PR 卡无同仓库会话 → 弹新会话层并预填 /skill:code-review（只填不发，D614）
node probes/peer-scroll-pin.mjs                                      # 内网通翻历史：懒加载图片回来不把人拽回底部（假 API + 真 Chromium）
node bridge/tests/i18n-ui.mjs                                         # 三语：en-US 语境自动英文 → 切日文 → 切回中文 → 刷新后仍在（D110）
node bridge/tests/peer-e2e.mjs                                        # 内网通：两实例互见、组播不可达时手动地址、消息/回执/补投、好友、文件哈希、agent 工具（D96–D107，先 build:peer）
node --experimental-strip-types --test peer/test/billiards-*.test.ts    # 中八 3D：规则 / 物理 / AI / 服务（#1035）
node probes/billiards3d.mjs                                              # 中八 3D 端到端：先起两份测试环境 pool3d / pool3d-b（#1035）
node probes/iron-dusk.mjs --name fps1                                    # 铁幕黄昏端到端：先起命名 fps1 的测试环境（一局制结算 / 暂停 / 切页签 / 窄屏，D599）
node --experimental-strip-types --test peer/test/tk27.test.ts              # MiniCod（原 TK27 联机）：WS 帧、index 改写、hello/lane、移动对账与击杀重生（D638）
node --experimental-strip-types --test peer/test/minicod-bot.test.ts       # MiniCod 品牌改写与「人机模式」服务端 AI 行为
node probes/tk27.mjs --name tk27                                         # TK27 联机端到端：先起 `env.mjs start --name tk27 --peers 1`（跨 peer 房间聚合 / 远端加入 / 互见与实弹结算 / 切页签保持，D638）
node probes/peer-multicast.mjs                                        # 组播快检：这台机器的网络栈放不放行 239.255.42.99（通过 ≠ 穿过交换机也通）
node probes/peer-call-frame.mjs                                       # 通话面板保活：iframe 不重载、轮询暂停、150% 字号与三主题（#971）
node probes/peer-call-1to1.mjs                                        # 1:1 语音：接听/拒接/忙线/勿扰/离线、浮条、刷新、多标签、共享（#972–#980）
node probes/peer-call-group.mjs                                       # 群语音：50 人上限、响铃、卡片、主持人离开/重进、共享画质（#975–#982）
node probes/peer-call-group3.mjs                                      # 三人群：全员静音、主持人离开后成员继续（#975/#977）
node probes/peer-call-relay.mjs                                       # 1:1 直连失败切发起者中转（#978）
node --experimental-transform-types probes/peer-call-audio-50.mjs     # 50 人纯音频转发（本机 werift，手动跑，不进 CI；#976）
node probes/peer-call-reconnect.mjs                                   # 通话中刷新后 30 秒内自动重连（#974）
node probes/peer-call-mic.mjs                                         # 1:1 真实音频闭环：双向远端 RMS、中转后不静音、音浪电平、共享全屏（D578）
node probes/peer-call-multitab.mjs                                    # 第二个标签不能抢答（#974）
node probes/peer-readers-modal.mjs                                    # 群里「N 人已读」名单弹层：四边在视口里、标题栏与底栏点得到、正文自己滚（D579，fixture 桥 + 真 Chromium）
node probes/runtime-panel.mjs                                         # 运行时面板 UI：一行摘要 + 每个运行中的 pi 一行、桥广播就跟着变、「不可用」不留空、三语不缺键（#77，桩桥 + 真 Chromium）
node probes/runtime-row-actions.mjs                                   # 运行时每行的「终止 / 归档」：空闲不确认、在跑一轮行内两步（4 秒自退、重画不丢）、随手问不给按钮、三语不缺键（D573，桩桥 + 真 Chromium）
node bridge/tests/preview-tool.mjs                                    # open_preview 的回环路由：只投给正在看这个会话的页面，没有页面就明确失败（#224，假 pi）
node --experimental-transform-types bridge/tests/open-preview-unit.mjs  # open_preview 扩展这一层：解释取自桥的 text、英文码不外泄、桥 5 秒不答算通道故障（#224 复审，http stub）
node --experimental-transform-types peer/test/group-reconcile.test.ts  # 群通话启动对账：文件在/SFU 不在、SFU 在/文件缺失两种不一致（#977）
node --experimental-transform-types peer/test/call-state.test.ts      # 通话卡按 callId 折叠、旧条目保留（#973）
node bridge/tests/hint-spawn.mjs                                      # 网页会话的系统提示词：默认教训 + 交付 + 计划三段都在、顺序对，PI_WEB_HINT / PI_WEB_LESSONS / PI_WEB_PLAN_HINT 各只关自己那段（#226 #339，假 pi）
node probes/preview-open.mjs                                          # open_preview 到 viewer：真 Chromium 里预览面板弹出、标题就是文件名（#224，桩桥 + 真 Chromium）
```

`npm run typecheck` 走 `tools/typecheck.mjs`，并行跑七项只读检查：notices、spawn-hidden、bridge / peer / web 的 `tsc --noEmit`、size-budget、docs-check（全部跑完再汇总，失败项输出附在末尾）。迭代期只改了几个文件时可以只对改动包跑 `npm --prefix <pkg> run typecheck` 或定向 `npx tsc` / `eslint`。

**测试不写死端口**（D296）：`bridge/tests` 与 `web/tests` 统一用 `tools/free-port.mjs` 的 `freePort()` 让系统挑端口（要钉死就用各自的 `<X>_PORT` 环境变量），所以日志里每次的端口都不同、两份也能并行跑。为什不容许写死：Windows 的保留段会让 `listen` 报 **EACCES**（不是 EADDRINUSE），测试会先空转二十秒等 healthz 再抛一句 `fetch failed`，看起来像「慢」其实是永远过不了。守卫是 `npm run test:ports`。`probes/` 那批手工脚本还没改，仍用写死的默认端口（可用 `PI_WEB_PORT=` 覆盖）。

测试与探针不再写死盘符或用户目录（D114）：仓库根从脚本自己的 `import.meta.url` 反推（`tools/paths.mjs`），playwright 自己找（`PW_PATH` → 仓库 `node_modules` → npx 缓存，且必须真启动一次才算找到），pi CLI 复用桥的 `resolvePi()`。每个探针的端口都能用 `PI_WEB_PORT=` 覆盖（默认值就是上面写的那些），所以两份可以并行跑。

## 隔离测试实例

`/skill:pi-web-client-test-dev` 一条命令起一份能和正式实例并存的 web：口令恒为 `test`，端口从 17864 自动探测，支持多开、可指定 worktree 或分支，不碰正式跑在 7864 上的那份。技能随仓库分发，就在 `.pi/skills/pi-web-client-test-dev/`（`bin/env.mjs` 就是那个脚本），pi 在**本仓库或其子目录**里跑时自动发现，不需要单独安装（D109）：

```bash
node .pi/skills/pi-web-client-test-dev/bin/env.mjs start --dir <仓库或 worktree 绝对路径> [--name t1] [--peers 1] [--build]
node .pi/skills/pi-web-client-test-dev/bin/env.mjs list          # 在跑哪些
node .pi/skills/pi-web-client-test-dev/bin/env.mjs stop --id t1 # 或 --all
```

端口、pid 与实例 state 目录登记在 `~/.pi/agent/state/pi-web-test-dev/instances.json`；7864 / 7865 / 7866 硬保留给正式实例，不会被分配。`--peers 1` 会额外起一份隔离的 peer，用来本机演「两台机器」的内网通。

## 录一段 e2e 视频

把一次端到端操作录成带红框、字幕和中文旁白的视频，再包成一份能直接打开的 HTML。两种用法：

```text
/skill:pi-web-e2e-test 复现：点发送后草稿没清空       # bug 模式：先诊断根因，只写方案不改代码
/skill:pi-web-e2e-test 验收：会话列表按更新时间排序   # change 模式：改前/改后各录一遍并排对照
```

技能在 `.pi/skills/pi-web-e2e-test/`，带 `disable-model-invocation: true`，只有这一个入口（不再配同名 `/` 命令，D383），手动敲 `/skill:pi-web-e2e-test` 后面跟 bug 描述或变更说明，可附额外要求。bug 产物是 `<描述>bug.html`（现象 / 原因 / 复现手顺 / 修改方案），change 产物是 `<描述>变更.html`（结论表 + 每条用例的改前/改后双视频 + 同步播放）。视频 H.264 + AAC，点击有红框、按键有键帽、瞬时 bug 自动慢放；产物默认写主检出的 `.scratch/e2e/`，跑完自动停隔离环境、删 before worktree。用法与用例 API 见该目录的 `SKILL.md`，写法见 `references/writing-cases.md`。

## 内网通 MCP（D640）

- `node --experimental-strip-types --test peer/test/search.test.ts`：跨对话搜索纯函数（编辑覆盖、撤回排除、多词 AND、过滤与分页、文件在盘/缺失标记）。
- `npm run build:peer && node --experimental-strip-types --test bridge/tests/peer-mcp-unit.mjs`：`/mcp/peer` 自动登记（默认开启、撞名不覆盖）、23 颗工具清单、双 peer 端到端（精确 ID 护栏、凭据硬拒发、`via: "pi"` 透传、只读更新组拒写、跨对话搜索）。
- `node --experimental-strip-types bridge/tests/gate-modes.mjs`：四模式 × 三档风险 + 凭据硬拒发（含 `auto` 也拦截）+ 旧常驻 3 工具已移除。

## Copilot 多账号

- `npm run test:copilot-accounts`：跑 `bridge/tests/copilot-accounts-unit.mjs`。
- 端到端：`npm run build:bridge && npm run build:web && node probes/copilot-accounts.mjs`（隔离 bridge + 本地 mock GitHub API）。
