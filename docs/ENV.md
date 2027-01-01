# 环境变量

这张表是 `bridge/src`、`peer/src`、`scripts/` 里**真正被读到**的 `PI_*` 变量。README 里只列最常用的七个，其余在这里。

标「内部」的那些是壳与脑之间、或者测试替换用的入口 —— **别在正常使用里设**；「内部缝」一节列了名字。

## 壳（进程托管）

浏览器那一侧现在有「壳 / 脑」两层：壳持有端口与会话管道，脑（`bridge/dist/index.js`）只跟壳说话。

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_HOST_DISABLE` | `1` = 不开壳，按老样子自己听公网口（排错逃生口） | 关 |
| `PI_HOST_LINK` | 壳交给脑的控制管道路径（内部） | 壳设 |
| `PI_HOST_PID` | 壳的 pid（内部） | 壳设 |
| `PI_HOST_BRAIN` | 壳启动脑时用的入口 | `bridge/dist/index.js` |
| `PI_HOST_OBSERVE_MS` | 壳观察脑的节拍 | 5000 |
| `PI_BUILD_ID` | 构建号：壳与脑靠它对齐，热部署等它变成新的 | 构建时盖 |

## 运行与访问

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_WEB_PORT` | 监听端口 | `7864` |
| `PI_WEB_HOST` | 监听地址；局域网要连就 `0.0.0.0` | `127.0.0.1` |
| `PI_WEB_STATE` | 状态目录：口令、锁、记录、评审历史、学习台、`bootstrap.json`。只想把大块数据放到别的盘，不用改它，在「设置 → 存储位置」里搬（见 `docs/features/storage-location.md`） | `%LOCALAPPDATA%\pi-web-client` |
| `PI_WEB_ROOT` | 前端静态目录 | `web/dist` |
| `PI_WEB_OPEN` | 启动后用系统默认浏览器打开页面；`1` / `0` 强制开或关，不写则只在终端里手动启动时开 | 自动 |
| `PI_WEB_TUNNEL` | 启动时自动开 trycloudflare 隧道 | 关 |
| `PI_WEB_TUNNEL_PROTOCOL` | 隧道协议：`auto` / `quic` / `http2` | `http2` |
| `PI_WEB_WINDOW_TITLE` | 启动时把浏览器窗口标题设成这个名字（测试实例用它标「测试 t1」） | 自动 |
| `PI_START_FORCE` | `npm start` 时发现端口被本项目的桥占着，非交互场景下明确授权换掉它 | 关 |
| `PI_WEB_NO_AUTOINSTALL` | `npm install` 时只装子包依赖，不碰全局的 pi 与扩展（CI 默认这个） | 关 |

## pi 本体与扩展

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_BIN` | 指定 pi 的 `cli.js` 路径 | 按顺序自动找 |
| `PI_CODING_AGENT_DIR` | 与 pi 同名同义：pi 的 agent 目录 | `~/.pi/agent` |
| `PI_COPILOT_GITHUB_API_BASE` | 重定向 Copilot 多账号池与扩展 `github-native-catalog-core.mjs` 的 GitHub API / 换 token 基地址及直连端点白名单（仅测试桩用） | `https://api.github.com`（企业版为 `https://api.<domain>`） |
| `PI_CODING_AGENT_SESSION_DIR` | 与 pi 同名同义：会话目录；优先级在全局 `settings.json` 的 `sessionDir` 之上 | 跟随 pi |
| `PI_WEB_NO_EXT` | `1` = 不加载审批门禁扩展（`-ne`） | 关 |
| `PI_WEB_PI_PKG` | 覆盖「pi 本体是哪个 npm 包」 | 正式包名 |

## 会话的生命周期

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_WEB_IDLE_MS` | 一轮完成后再空闲多久把 pi 子进程休眠 | 120 分钟 |
| `PI_WEB_ARCHIVE_IDLE_MS` | 归档多久后「归档释放」（进程停、桥里的对象丢，文件与消息照旧）；`0` = 不释放 | 5 分钟 |
| `PI_WEB_SCRATCH_IDLE_MS` | 随手问（临时会话）多久后清理；`0` = 不清理 | `0` |
| `PI_WEB_GC_IDLE_MS` | 桥里空闲的会话对象多久后回收 | 10 分钟 |
| `PI_WEB_GC_TICK_MS` | 上面这些回收检查的节拍 | 60 秒 |
| `PI_WEB_WATERMARK_BYTES` | 内存水位：超过就按空闲顺序收会话，在跑与保护期内的不动 | 5 GB |
| `PI_WEB_CAP_PROTECT_MS` | 刚起或者刚有人说话的会话，在这段时间里不参与水位回收 | 60 秒 |
| `PI_WEB_ABORT_GRACE_MS` | 中断时等子进程自己收尾的时间，过了才硬来 | 60 秒 |
| `PI_WEB_BOOT_STATE_MS` | 启动后等 pi 交第一份 `get_state` 的上限 | 30 秒 |
| `PI_WEB_PROMPT_ACK_MS` | 发出 prompt 后等 pi 回第一个事件的窗口 | 60 秒 |
| `PI_WEB_ADOPT_RETRY_MS` | 换脑接管时 `attach` 两次尝试之间等多久（内部：测试把它压到 0，别真等） | 2 秒 / 5 秒 |
| `PI_WEB_LINK_LIVE_MAX_BYTES` | 认领落地前最多攒多少实时行；超了就丢新行、不 ack（内部：测试把它压小） | 8 MB |

## 提示词与交付

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_WEB_LESSONS` | `0` = 不把工作区的老毛病（AI 出错记录里反复出现的类）挂进新会话的系统提示词 | 开 |
| `PI_WEB_HINT` | `0` = 关掉交付提示词（「先问要不要在预览里打开」那一段） | 开 |
| `PI_WEB_PLAN_HINT` | `0` = 关掉「计划维护」提示词；几段各自独立 | 开 |
| `PI_WEB_E2E_HINT` | `0` = 关掉「我的用例库 = MCP 服务 e2e」那段提示词（只在 `e2e` 登记进 `mcp.json` 时才挂，D577） | 开 |
| `PI_WEB_PEER_HINT` | `0` = 关掉「内网通 = MCP 服务 peer」那段提示词（只在 `peer` 登记进 `mcp.json` 时才挂；`peer` 是 deferred，补的是叫法，D641） | 开 |
| `PI_WEB_PREVIEW_ACK_MS` | `open_preview` 等页面回执的窗口，超时就回 `no-ack` | 15 秒 |
| `PI_WEB_CONTEXT_MAX_BYTES` | 发给模型前的会话消息体字节预算（`bridge/ext/context-image-budget.ts`）：含图片且超预算时从最旧图片块起替换为占位，避免上游 5 MiB 请求体 413 触发无效压缩死循环；`0` = 关闭守卫 | `4194304`（4 MiB） |
| `PI_WEB_MAIL_CONFIRM_MS` | AI 发信确认框等多久算「不发」 | 300 秒 |
| `PI_WEB_WHATS_NEW` | `0` = 不读 `CHANGELOG.md`（测试临时目录用） | 开 |

## 评审

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_WEB_REVIEW_SILENCE_MS` | 评审子进程多久没有输出算「沉默」，安静多久才判卡住（有工具在跑时窗口更宽） | 90 秒 |
| `PI_WEB_AUTO_REVIEW_EXEMPT` | 自动评审在跑的那个会话，发消息时是否要求接管确认 | 开 |

## 内网通

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_PEER` | `0` = 不启动 peer 子进程 | 开 |
| `PI_PEER_PORT` | peer 的 HTTP 端口 | `7865` |
| `PI_BRIDGE_PORT` | peer 回调 bridge 的端口（通话事件、通话记录写入用） | `7864` |
| `PI_PEER_MEDIA_PORT_MIN` | WebRTC 媒体 UDP 端口下限；与 `MAX` 任一显式设置时启用固定区间 | `40000` |
| `PI_PEER_MEDIA_PORT_MAX` | WebRTC 媒体 UDP 端口上限；与 `MIN` 任一显式设置时启用固定区间 | `40100` |
| `PI_PEER_STATE` | peer 的状态目录（`nodeId`、通讯录、历史、outbox） | `~/.pi-peer` |
| `PI_PEER_INBOX` | 收件箱目录 | `~/.pi-peer/inbox` |
| `PI_PEER_NICKNAME` | 覆盖这台机器广播出去的昵称 | 主机名推导 |
| `PI_PEER_BIND` | peer 绑定地址 | `0.0.0.0` |
| `PI_PEER_GROUP` | 组播组地址 | 内置组播地址 |
| `PI_PEER_ANNOUNCE_PORT` | 组播端口 | 跟组地址一起定 |
| `PI_PEER_PORT_PROBE_MS` | 端口被别的 peer 占着时，多久探一次「它走了没有」 | 30 秒 |

## 调试与排障

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_WEB_PAGE_ALL` | `1` = 本机连接也按隧道那样分页（复现隧道行为、跑分页用例时用） | 关 |
| `PI_WEB_LOG_MAX_BYTES` | 日志文件轮转阈值；`0` = 不轮转 | 见 `logfile.ts` |
| `PI_WEB_LOG_MAX_LINES_PER_S` | 日志风暴罩子：每秒最多写多少行；`0` 关掉 | 见 `logfile.ts` |
| `PI_WEB_FILEINDEX` | `1` / `0` = 开机是否扫全盘建文件索引；不设就看状态目录是不是默认那个 | 自动 |
| `PI_WEB_FILEINDEX_ROOTS` | 顶掉「可扫的根」（测试用） | 全部可读盘 |
| `PI_WEB_FILEINDEX_VERBOSE` | `1` = 索引过程打日志 | 关 |
| `PI_WEB_BROWSER_WATCH` | `0` = 不盯着浏览器类调用做「疑似卡住」的软判定 | 开 |
| `PI_WEB_REVIEW_SILENCE_MS` | 见上（评审那一节） | 90 秒 |
| `PI_WEB_SCRATCH_SHOT_OPEN` | `0` = 截屏问在没有页面连着时不自动打开系统默认浏览器（测试 / 探针用） | 开 |
| `PI_WEB_AUTO_OPEN` | `0` = 本次桥进程强制禁用「待答自动呼出浏览器」（功能开关本身默认关闭，开启后生效） | 不强制禁用 |
| `PI_WEB_AUTO_OPEN_TEST_LOG` | 测试缝：非空时自动呼出的 `openPage` / `focusWindow` 不弹真窗口，只往该 JSONL 文件写记录（端到端测试用） | 空 |
| `PI_WEB_AUTO_OPEN_TEST_CONTROL` | 测试缝：指向一个 JSON 控制文件（`{ focusResult?, focusDelayMs? }`），配合 `PI_WEB_AUTO_OPEN_TEST_LOG` 控制替身置前结果与延迟 | 空 |
| `PI_WEB_PROCESS_TABLE_BIN` | 用一支 node 脚本顶掉进程表命令（测试用） | 平台命令 |
| `PI_WEB_PWSH` | 调 PowerShell 时用哪个可执行文件 | `pwsh` |
| `PI_WEB_TERM_LOG_DIR` | 终端输出落盘目录 | 系统临时目录下的 `pi-web-term/` |
| `PI_WEB_GH_JS` | 用现成的 gh 脚本顶掉真 `gh`（测试用） | 真 `gh` |
| `PI_WEB_GITHUB_API` | GitHub API 基地址（GitHub Enterprise / 测试桩） | `api.github.com` |
| `PI_WEB_GIT_CRED_ALIGN` | `0` = 关闭 pi 子进程的 HTTPS `git` 凭证自动对齐（只管 `gh` 壳与评审） | 开 |
| `PI_WEB_SCRATCH_SHOT_HELPER` | 用替身脚本顶掉截屏助手（测试用，走同一条助手协议；非空时用 `node <脚本>` 拉起，Linux / macOS 也能跑） | 空（真 PowerShell 助手） |
| `PI_WEB_SCRATCH_SHOT_PLATFORM` | 覆盖截屏问判定的平台（测试用，如 `win32` 让替身助手在非 Windows 平台也能开） | 空（按 `process.platform`） |
| `PI_WEB_SCRATCH_SHOT_TOKEN` | 指定截屏问回环上传 token（探针直连接口用；不设则每次桥运行随机生成 32 位十六进制） | 随机生成 |

## 测试与替换（别在生产里设）

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_AGENT_DIR` | 桥的 agent 目录（只给测试 / 探针指 fixture 树） | 跟随 pi |
| `PI_HOTDEPLOY_ALLOW_WORKTREE` | `1` = 允许从 worktree 里热部署（正常只认主检出） | 关 |
| `PI_LEARNING_GUARD` | 覆盖学习台的写入守卫扩展路径 | `bridge/ext/learning-guard.ts` |
| `PI_LEARNING_FILES` | 学习台子进程唯一可写的目录（内部） | 学习台目录 |
| `PI_OFFLINE` | 与 pi 同名：离线时 `/share` 不允许上传 | 关 |
| `PI_SOFFICE` | 指定 LibreOffice 的 `soffice`（表格 → PDF 用） | 自动找 |
| `PI_POWERPOINT` | 指定 PowerPoint 的 exe（站内翻页用） | 自动找 |
| `PI_WSL_DISTROS` | 覆盖 WSL 发行版列表（逗号分隔；跳过 `wsl.exe -l`，仍过滤 `docker-*`；测试 / 探针用） | 空 |
| `PI_WSL_HOST_ROOT` | 把 WSL 宿主根 `\\wsl.localhost` 换成 fixture 目录（测试 / 探针用） | `\\wsl.localhost` |
| `PI_WSL_EXEC_HELPER` | 用一支 node 脚本顶掉 `wsl.exe`（测试 / 探针用；同一条 argv 协议：`-l -q` 与 `-d <发行版> -- sh -c …`，非空时跨平台都走替身；软链接判类与缺环境降级回归必需的第三个测试缝） | 空 |
| `PI_WSL_FAKE_DISTROS` | `PI_WSL_EXEC_HELPER` 指向 `bridge/tests/fixtures/fake-wsl.mjs` 时，`-l -q` 输出的发行版列表（逗号 / 换行分隔；不设则回退 `PI_WSL_DISTROS`） | 空 |
| `PI_WSL_FAKE_MAP` | 假 `wsl.exe` 的 `-d … sh -c …` 判定表（JSON：`{ "<发行版>": { "/links/bin": "d" } }`；`d` 目录 / `e` 其他存在 / `-` 不存在，未写的回 `e`） | `{}` |
| `PI_WSL_FAKE_FAIL` | `1` = 假 `wsl.exe` 直接以 1 退出（模拟本机 `wsl.exe` 起不来 / 没有可用发行版） | 关 |
| `PI_WSL_FAKE_LOG` | 非空时假 `wsl.exe` 每次调用追加一行 argv JSON（测试用它数起了几次子进程） | 空 |

## 内部缝：桥分派给子进程用

这些由桥在 spawn 时自己设，用户设了通常只会帮倒忙：

`PI_WEB_SETTINGS_FILE`、`PI_WEB_ALLOW_FILE`、`PI_WEB_SESSION_ID`、`PI_WEB_GATE_STATE_DIR`、`PI_WEB_WORKFLOW_FILE`、`PI_WEB_CONTEXT_LOG_EXT`、`PI_WEB_GATE`、`PI_WEB_PREVIEW_TOOL`、`PI_WEB_MAIL_TOOL`、`PI_WEB_TERMINAL_TOOL`、`PI_WEB_ARTIFACT_TOOL`、`PI_WEB_ASK_NUDGE_EXT`、`PI_WEB_PLAN_NUDGE_EXT`、`PI_WEB_WORKFLOW_GUARD`、`PI_WEB_LOOPBACK`、`PI_WEB_LOOPBACK_TOKEN`、`PI_WEB_DEFER_PROMOTE`。

## 这份表怎么保持正确

`npm run docs:check`（挂在根 `typecheck` 里）会扫一遍代码里读到的 `PI_*` 变量，和这份表、README 里出现过的变量名对账：代码里有、表里没有会报，表里有、代码里不再读也会报。
