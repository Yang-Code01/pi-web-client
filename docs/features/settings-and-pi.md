# 设置与 pi

这扇窗自己怎么长、以及它跟 pi 本体之间那些只能从网页做的事：登录、装扩展、升级 pi、改设置、信任项目。

## 设置面板

- 改全局 / 项目 `settings.json` —— 常用项是表单，其余「编辑 JSON」。写入走 pi 自己的文件锁、只动改过的字段。
- **项目信任**（`/trust`）决定是否加载项目的 `.pi` 配置，写 `trust.json`，和终端同一份。网页里 pi 不能弹信任提示，所以没决定过的项目会在输入框上方提示你。
- `/reload` 重启这个会话的 pi 去读最新设置。
- 新建会话的「高级」里可以给这个会话定 `--model` `--thinking` `--tools` `-e` `--skill` `--append-system-prompt` `-ne` `-nc` `--no-mcp` `--offline`，之后再接管也沿用。

## 外观与语言

设置 →「外观」，是一整套自管的控制台（D457）：

- **字号**：默认 125%，「恢复默认」回到这个值。
- **区域倍率**（D441）：顶栏、会话列表、对话正文、输入框、右栏各自可以再放大 —— 内容变大、换行变早，栏宽不变。
- **主题**：三套（D353）。
- **三语界面**（D110）：简体中文 / English / 日本語。首次打开跟浏览器语言；切换即时重渲染、不刷页面（刷了会断 WS、丢滚动位置），时间与数字走 `Intl`，日文有自己的字体栈。给模型看的工具说明与决策日志保持中文 —— 读它们的是模型和维护者。
- **界面元素**：右栏那几个页签（浏览器 / 代码评审 / 工作流）与顶栏的 Learning 按钮在这里开关。
- **快捷键**：12 个动作都可以自己绑；出厂只带一个 `Ctrl+Shift+B`（记录）。浏览器自己占用的组合（`Ctrl+W`、`Ctrl+R`、`F5`…）不给绑。

## 登录、扩展、升级 pi

- **登录 / 凭据**：就是 `/login` `/logout` —— pi 自己跑登录流程（API key 或 OAuth），网页只转达它的提问、授权链接和设备码，凭据由 pi 写进 `auth.json`。
- **插件与 MCP**：跑 pi 的 `install / remove / update` 和 `mcp add / list / remove / login / logout`。
- **升级 pi 本体**（D112）：「插件与 MCP」页顶部一行「pi 本体」：当前版本、最新版本（带来源）、重新检查、更新 pi。检查是懒的、按来源缓存；装完桥自己重读磁盘上的版本并广播，页面上的版本号立刻变、不用重启桥 —— 但**已开着的会话仍是旧代码**，那里会给一颗「重启当前会话」。
- **会话锁**：「全局」页底部可以把会话锁扩展装进 pi 的全局扩展，之后终端里的 pi 会登记自己开着的会话，网页不会去接管它（显示「终端占用」），终端打开网页正在写的会话前也会先提醒。
- **本项目需要**：设置 → 扩展顶部照 `scripts/bootstrap.mjs` 的结果说话（`pi` 本体与那四个扩展装没装、够不够版本），缺东西时给一条可复制的命令。

## 只读的那些页

- **上下文洞察**（D278）：跨会话的一面 —— KPI、近 7 天用量、8 周活跃度、技能 / 工具 / 命令账本、分项目统计与会话卡片，点卡片直接切过去。它只读桥端聚合的数字，不把逐请求正文搬到设置页。
- **记录**、**本机管理**、**热部署**在设置 → 工具里各有一扇（各自一页）。

## 与 pi 的其它来往

- `/changelog` 看 pi 的更新日志；`/whatsnew` 看本项目的 `CHANGELOG.md`；`/whatsnew-write` 让 agent 补一批新的。
- `/share` 照 pi 的顺序上传会话（登录了 Radius 传 Radius，否则用 GitHub CLI 建私有 gist），回一个 pi 的查看链接。
- `/bug` 用 pi 自己的报告格式（设置去敏、不含 API key，可选附上会话记录）上传给 pi 开发者，或导出 zip 下载。两者发出前都先说明会带走什么。

## 用例

```bash
node bridge/tests/settings-trust.mjs        # 设置读写 / 项目信任 / 启动参数 / 运行时设置 / 重新加载
node --experimental-transform-types bridge/tests/settings-defaults.mjs  # 设置面板的默认值来自 pi 包的 schema
node bridge/tests/login-flow.mjs            # /login /logout：API key、取消、OAuth 授权链接转达、登出
node bridge/tests/session-lock.mjs          # 终端会话锁扩展 + bridge 拒绝接管 + 安装 / 移除
node bridge/tests/pi-cli.mjs                # pi install / list / remove 与 pi mcp add / list / remove
node bridge/tests/share-bug.mjs             # /share（假 gh）与 /bug（zip / 离线拒绝上传）
node bridge/tests/i18n-ui.mjs               # 三语：按浏览器语言起、切日文、切回中文、刷新后仍在
```
