# SSH 对话框

设置 → 外观 → 界面元素 里点亮「SSH」后，顶栏出现一颗 `SSH` 按钮（**默认不显示**）；点开是一扇专用的 **SSH 对话框**（不是终端视图），照常走 macOS 玻璃风格。

## 服务器与凭据

- 写死三台 AI 推理服务器：`172.28.1.33`（root，ninfer）、`172.28.1.73`（ubuntu，ninfer）、`10.6.2.192`（ubuntu，strata）。只有它们有「监视」子页，不能改也不能删。
- 自己加的服务器存 `<state>/ssh/servers.json`：显示名、地址、端口、用户名、系统类型、认证方式（密码 / 私钥文件，两者可并存）、私钥路径、sudo 密码（留空复用登录密码）。
- 密码与 sudo 密码走 `bridge/src/dpapi.ts` 的 secret 文件（Windows DPAPI；其余平台 0600 明文），页面上只看到 `hasPassword` / `hasSudoPassword`，回包不含明文。
- 端口、用户名、密码、私钥、系统类型都能改：抬头上的铅笔按钮打开「编辑服务器」表单；表单里也能删掉这台（写死的三台没有这颗按钮）。
- 系统类型选「自动探测」时，首次打开这台服务器会先连上去跑 `uname -s` 判断 Linux / Windows 并落库（`POST /api/ssh/detect`），探测完成前不会先按 Linux 拉仪表盘或文件；判定不依赖本地化报错文案（OpenSSH 自身失败统一退出 255，其余非 0 视为远端 shell 不认 `uname`、即 Windows，报错被代码页转成乱码也能认）。之后可以手动改。
- **不校验主机密钥**（`StrictHostKeyChecking=no`、`UserKnownHostsFile=NUL`/`/dev/null`），也**不改 `~/.ssh/config`**。代价：不防中间人攻击，只适合可信局域网。

## 对话框

左栏搜索 + 服务器清单（「AI 服务器 / 其他服务器」两组）+「添加服务器」；右侧是打开服务器的**多标签**（重复打开同一台只激活已有标签；关标签就结束这台），抬头显示名称 / `user@host:port` 与 OS / 认证 / 监视状态 pill，下面是子页分段（**常用动作 / 文件 / 监视**，非 AI 服务器没有「监视」）。

### 常用动作 = 主机仪表盘

整页是可视化卡片：系统概况、磁盘空间、内存、进程 TOP、服务状态、端口监听、最近日志、自定义命令，以及有 AI 操作时的「AI 操作记录」。每张卡右上角有「重新取数」与「看命令」。

- **下方命令行输出区默认不出现**（DOM 不渲染）：点「看命令」或执行自定义命令后才从底部滑出，头部是 `标签 $ 命令` + 原始输出，可复制、可关闭。
- 内置动作全部只读，Linux 与 Windows 各一套命令（Windows 走 `powershell -NoProfile -EncodedCommand`）。
- **自定义命令**：每台服务器（含写死的 AI 服务器）都能加「名称 + 命令 + 执行前确认」（确认默认勾上）。点 tile 执行；勾了确认的先弹确认卡。
- 底层用 `node-pty` 跑系统自带的 `ssh` / `scp`，读到密码 / sudo 提示自动喂入保存的凭据；不引 Node SSH 库、不依赖 sshpass。每条操作按需跑一条 ssh，没有持久 shell。

### 文件

照 chat 框的「文件」弹层重做：面包屑 + 「此电脑」盘符 / 根目录列表（Windows 切 C:/D: 等盘，Linux 列 `/` 与 `~`）+ 路径输入框回车跳转 + 当前目录筛选框。

- **勾选引用**：每行（文件与文件夹）都有勾选框，表头全选当前目录；底部确认条可一次「引用 N 项」把 `user@host:绝对路径` 插进当前会话输入框（多个用空格隔开）。行内也有单条「引用」。
- **预览**：点文件名或「预览」会先把远程文件下载到桥端缓存目录（`<state>/ssh/preview/<id>/<文件名>`），再调本项目自带的预览面板压在 SSH 上方（`.viewer.hi`）；点预览的关闭 / ← / Esc 直接回到原 SSH 文件页和原目录；预览只适合单文件，远程页面的相对资源不在缓存里。
- **记忆**：每台服务器的文件区上次目录（`localStorage` 的 `pi.sshFilePaths`）以及对话框上次所在的服务器/子页（`pi.sshLastView`）都会记住；关闭 SSH 再打开或刷新页面后回到原处，目录不存在时正常报加载错误、可用面包屑退回。
- 上传、下载、新建文件夹、重命名、删除（确认）、改权限（Linux `chmod`；Windows 隐藏该按钮）、编辑保存都保留。
- 远程编辑：读回文本（上限 2 MB；二进制文件与超大文件只能下载，不在网页编辑）→ 网页编辑器改 → 保存传回；保存带上传时的 `mtime` 作基准，服务器上的文件变了返回 409 `conflict`，页面出冲突条给「载入服务器版本 / 强制覆盖」两条路。
- 上传同名文件先弹确认覆盖；上传中 / 成功 / 失败都有提示。

### 监视（仅三台 AI 服务器）

- 采集在**桥端**（`bridge/src/ssh-monitor.ts` + 内嵌 `agent.py` 原文）：每台一条持久 ssh，经 stdin 注入远端 `python3`，每 5 秒收 NDJSON；桥聚合后经 WS 帧 `ssh.monitor` 推给页面，保留 15 分钟历史与 1500 行日志；断线按 `retryMs` 自动重连。不依赖 `ai-study` 里 8710 的 Python 进程。
- AI 模型卡：模型 / 引擎 / 投机 / 上下文 + 8 个 KPI（生成速度、预填充速度、并发、排队、首字延迟、平均耗时、解码接受率、前缀缓存复用）、KV 池进度条、生成与预填充小曲线。
- 主机卡：9 项规格、CPU / 内存 / 每个 GPU 负载 / 显存环形仪表（<70 绿、<90 橙、≥90 红）、GPU 功耗 / 风扇 / 频率 / 温度、负荷 / Swap / 网络、15 分钟历史曲线。
- 最近请求表 + 日志面板：日志照 `ai-study` 的 `humanize()` / `pushLog()` 写法译成中文易读说明并上色，连续同类进度行原地合并；控件是「看原文 / 看易读」「暂停 / 继续」「折叠 / 展开」「自动滚动」（暂停时冻结当前日志不再跟新快照，自动滚动关掉后重绘保持原来的滚动位置），没有正则过滤输入框。

## AI 工具（MCP）

- 桥内回环 HTTP MCP 端点 `/mcp/ssh`（D562 的做法），登记进 pi 全局 `mcp.json`：服务名 `ssh`、工具 `mcp__ssh__*`、`exposure: "deferred"`。
- **首次登记 `enabled: false`**，之后重启桥不覆盖用户的选择；在 设置 → 插件与 MCP → 已装 MCP 的现成开关里打开（已开的会话要重载才认）。
- 工具覆盖对话框的桥端能力（页面上的勾选引用 / 预览 / 编辑器界面本身不暴露给 AI）：
  - 清单与配置：`ssh_servers`（含自定义命令列表，不含密码）、`ssh_save_server` / `ssh_delete_server`（写死的三台 AI 服务器改不了）、`ssh_detect_os`、`ssh_save_command` / `ssh_delete_command`。
  - 执行与看数据：`ssh_action`（内置 7 个只读动作 / `commandId`）、`ssh_exec`（任意命令）、`ssh_dashboard`（解析后的主机仪表盘）、`ssh_monitor`（三台 AI 服务器的监视快照：模型 KPI / 主机与 GPU / 日志；原本没在跑时临时启动、取到第一轮就停）、`ssh_activity`（AI 操作记录）。
  - 文件：`ssh_list_files`、`ssh_list_drives`、`ssh_read_file`、`ssh_write_file`（`baseMtime` 冲突时回 `isError` + `code: "conflict"`，不覆盖）、`ssh_upload`（单文件上限 64MB，请求体上限 96MB）、`ssh_download`、`ssh_mkdir`、`ssh_rename`、`ssh_delete_file`、`ssh_chmod`。
- 危险命令走 `bridge/ext/approval-gate.ts`：只读模式拦、strict 全拦、危险命令走审批卡；新增的配置 / 文件变更工具也在 `ask` 模式下弹审批卡（只带 id / 路径摘要，绝不带密码）。`ssh_action` 带 `commandId` 时审批闸会从 `PI_WEB_ALLOW_FILE` 反推的 `<state>/ssh/commands.json` 里把那一条解开（额外的 `command` 字段不短路它）：勾了「执行前确认」的一律要审批，解不开也按有风险（fail-closed）。建目录 / 重命名 / 删除 / 改权限在远端非零退出码时报错（不再假报 ok）；上传的 64MB 上限在 `sshUploadFile` 内部也拦。调用写进 `ssh/activity` 并出现在对应服务器的「AI 操作记录」卡里（冲突的写文件记 `ok:false`）。

## 边界

- **只有本机与局域网可用**：公网隧道进来的请求 `/api/ssh*` 与 `/mcp/ssh` 一律 403 / 不可达。
- 密码只落本机；主机密钥不校验（见上）；不做 `~/.ssh/config` 导入、持久交互 shell、端口转发、X11、实时同步、Windows ACL 权限修改、自定义命令批量 / 定时执行。
- 不迁移也不下线 `ai-study` 里 8710 的原工具。

## 用例

```bash
npm run test:ssh      # 单测：存储与凭据 / ssh 参数与 pty / 监视聚合 / HTTP / MCP+审批闸 / 日志易读翻译 / 顶栏元素表
npm run test:ssh:ui   # 真 Chromium：入口、监视页、仪表盘与输出区、自定义命令、文件冲突、自动探测（需先 build:web）
```

相关背景见 [DECISIONS.md](../DECISIONS.md) 的 D598 与 [GLOSSARY.md](../../GLOSSARY.md) 的 **SSH 对话框** / **主机仪表盘** / **AI 监视**。
