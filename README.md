# pi-web-client

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**简体中文** · [English](README.en.md) · [日本語](README.ja.md)

> 一扇窗，就是你跟 agent 之间的全部工作面。

同一个 pi 会话：坐在桌前用终端，离开桌子用浏览器。围着这件事转的其余动作——批准一条 `git push`、开一个真终端、看一眼产物、改一行配置、装一个扩展、登录、把 pi 自己升级、给局域网里的同事发张截图、把突然想到的 bug 记下来、评审一个 PR——也都在这扇窗里。

这不是把十个功能塞进同一个页面，而是把「你正在做的那件事」周围的每一块工作面收拢到一处。窗口少一个，搬来搬去的状态就少一份；上下文不再靠人脑在应用之间搬运，它始终落在原处。

## 为什么是一扇窗

- **会话是主语。** 左栏是磁盘上**所有** pi 会话，中间是流式对话，右栏是「需要你的事」。你换的不是窗口，是主语；换的时候，别的东西都还在原位。
- **凡是终端里能做的，窗里都有入口。** 审批、真终端、文件浏览与就地编辑、插件与 MCP 的启停、pi 登录、pi 本体升级、读更新日志——每一件都有自己的位置，但不是各自的程序。
- **换设备、换人、换场景，还是同一扇窗。** 手机上是同一套组件；局域网里同事的窗口能直接接进来；界面有中文、English、日本語三种，切换是即时的。
- **一扇窗不等于一个沙盒。** 写者独占、公网只读、危险命令逐条拦下——省下来的窗口，不是靠把代价藏起来换的（见[边界](#边界与安全)）。

## 长什么样

| | |
| --- | --- |
| ![桌面](docs/shots/desktop.png) | ![终端](docs/shots/terminal.png) |
| **桌面**：左栏是工作区与会话，中间是流式对话（右缘一轮一根刻度），右栏是「需要你的事」 | **终端**：桥里挂着真的 PowerShell / Git Bash / `$SHELL`，浮窗可多开、可拖走、可缩放 |
| ![代码评审](docs/shots/review.png) | ![Learning](docs/shots/learning.png) |
| **代码评审**：右栏评一个 PR，意见逐条处理，或者交给 agent 一路改到两家模型都签收 | **Learning**：问一句开一个学习台，一条追问链一条专用会话，回头还能铺成一张地图 |
| ![内网通](docs/shots/peer.png) | ![天气](docs/shots/weather.png) |
| **内网通**：同网段的同事在这扇窗里，群、@、文件、表情与 `🤖 agent 代发` 都在 | **天气**：右栏底那颗带温度的按钮，点开是照 macOS 天气复刻的一张画 |

手机上同一套组件，底部三个标签（会话 / 对话 / 需要你），危险命令与模型提问都摊在输入框上方——见[对话与审批](docs/features/chat-and-approval.md)。

图不是手工截的：`node probes/readme-shots.mjs` 在 `.scratch/` 里起临时桥与 fixture 会话重拍桌面 / 文件 / 终端 / 内网通 / Learning / 手机那几张，
会话、内网通与学习台都是写进隔离状态的假数据（不碰 `~/.pi/agent`，也不碰 `~/.pi-peer`）；代码评审那张来自 `node probes/review-cards.mjs`，天气来自 `node probes/weather.mjs`。

## 跑起来

```bash
npm install   # postinstall 跑 scripts/bootstrap.mjs：补齐 pi、扩展、三个子包的依赖
npm start     # tsc 编译 bridge + 打包 peer 与 web/dist，再起桥（约 2 秒）
```

- **Node ≥ 22.19**（本机 v24，`.nvmrc` 指 24）；**pi ≥ 1.11.0** 不是本项目的 npm 依赖，`npm install` 会顺手装，已经装着的 ≥1.11.0 一动不动。
- **部署时 `bridge/ext/` 要跟着走**：审批门禁在 `approval-gate.ts` 里（内网通的三个 agent 工具也注册在那儿），只拷 `dist/` 会静默失去全部审批拦截。
- 首次启动打印一次口令（也落在状态目录的 `passphrase.txt`）。手机连同一个 WiFi，打开 `http://<本机 IP>:7864`，输口令进门；局域网要听 `0.0.0.0` 就 `PI_WEB_HOST=0.0.0.0 npm start`。
- 端口上已经有一份桥时，`npm start` 会先认出占用者：是本项目的桥就问一句要不要换，是别人的程序只把 pid 印出来、绝不动手。

`npm run test:all`、`npm run typecheck`、`npm run lint` 与每个用例的跑法见 [docs/TESTING.md](docs/TESTING.md)。

### 这个项目需要什么

网页有好几块功能不在这个仓库里，而是 pi 的扩展（`pi install` 装进 `~/.pi/agent`，克隆代码拿不到）。缺了它们的症状往往只是**静默少一个工具**，所以 `npm install` 会顺手补齐：

| 包 | 版本下限 | 缺了会怎样 |
| --- | --- | --- |
| `pi-subagents` | 0.90.0 | 设置 → 子代理、后台卡、子代理工具都没有 |
| `@juicesharp/rpiv-ask-user-question` | 2.16.0 | 网页上的问卷点不了 |
| `@juicesharp/rpiv-todo` | 2.16.0 | 执行面板没有 AI 计划 |
| `pi-web-access` | latest | `web_search` / `fetch_content` / `source_check` 没有 |

**只升不降**：低于下限的升上去，已经更高的不动。`scripts/bootstrap.mjs` 做三件事（找 pi → 按 `pi list` 补扩展 → 装三个子包的依赖），结果写进状态目录的 `bootstrap.json`，设置 → 扩展顶部的「本项目需要」照它说话。不碰全局目录用 `PI_WEB_NO_AUTOINSTALL=1 npm install`；只检查不装用 `node scripts/bootstrap.mjs --check`。

## 功能地图

每块能力一页：入口在哪、怎么用、边界与代价。README 只留这一段。

### 工作面

- **[会话与工作区](docs/features/sessions-and-workspaces.md)** —— 磁盘上所有 pi 会话按工作区成树，拖拽排序、★、归档、改名、过滤；开一个会话就是「接管」它，**写者永远是独占的**。
- **[台前调度](docs/features/stage-manager.md)** —— 左栏「开新会话」下的台前调度按钮：只留下正在工作的会话缩略条（可就地归档 / 删除，标题行直达管理与垃圾箱），顶栏与右栏让位，当前对话浮成一张聚焦的窗。
- **[对话与审批](docs/features/chat-and-approval.md)** —— 流式文本、可折叠的思考、工具卡、`!命令`、排队与引导；长命令在输入框上方有进度条（可停止、可展开输出）；危险命令摊成抽屉，四档权限按会话切；右栏的「需要你 / 执行」也在这一页。
- **[截屏问（随手问）](docs/features/scratch-shot.md)** —— 随手问里的截图链路：全局热键框选屏幕，截图自动带默认提示词发进随手问；设置小浮层管开关 / 热键录制 / 默认提示词 / 试一下。Windows 首版，无 Electron。
- **[待答自动呼出浏览器](docs/features/auto-open-browser.md)** —— 问卷 / 审批出现时本机没人在看屏幕就自动置前浏览器或打开深链直达待答卡，弹解释框说明原因；两层独立开关在「设置 → 外观 → 对话」。

- **[截屏问（随手问）](docs/features/scratch-shot.md)** —— 随手问与截图提问：全局热键框选屏幕带提示词发进随手问（可开启截图后弹窗选提示词），输入框旁带提示词模板命令面板；设置小浮层管开关 / 热键录制 / 提示词 / 试一下。Windows 首版，无 Electron。
- **[双击启动与托盘](docs/features/launcher.md)** —— Windows 上的 `pi-web-client.exe`：后台拉起服务、独立窗口，关闭可缩进右下角，图标随状态变化、有事弹提醒；服务仍是本机 Node。
- **[终端](docs/features/terminal.md)** —— 桥里的真 shell，浮窗可多开、可拖动缩放，最小化不停进程；人 / AI 两段主控。**走公网隧道时禁用**。
- **[文件与预览](docs/features/files-and-preview.md)** —— 从盘符开始浏览、就地改文本；md / html / 图片 / 代码带高亮；`.xlsx` 点开就是一张能编辑的表格；顶栏放大镜的 Everything 按名字找全盘文件（索引建在本机，检索中有自己的提示）。**这台机器上能读写的很多，口令别给不信任的人**。
- **[WPS 放映复刻](docs/features/wps-slides.md)** —— 点 pptx / ppt 直接进全屏放映：翻页 / 转场 / 19 项右键菜单 / 黑白幕；演讲者视图五区浮窗；老 .ppt 由 WPS 自己的 kwpsconvert 逐页栅格（D661 / D662）。
- **[产物](docs/features/artifacts.md)** —— 本会话写 / 改过的文件清单，按工具调用推出来，点一下直接看。
- **[代码评审](docs/features/code-review.md)** —— 右栏评一个 PR / 分支 / 提交 / 工作区改动；两家模型同评同一份 diff，改到都签收为止。**没有闸**：拿到隧道 URL 的人也能发起评审、读本机代码、花你的额度。
- **[工作流](docs/features/workflow.md)** —— 右栏第五颗页签，只回答「现在在哪一步、下一步做什么」，四套内置流程带分叉。进度只活在浏览器里。
- **[技能与插件](docs/features/skills-and-plugins.md)** —— 技能商店、插件市场、MCP 市场、局域网市场（含回归用例 / 我的用例库）与你已经装的东西；装 / 停 / 卸都在一处。公网隧道下只读。
- **[弹窗缩放动效](docs/features/dialog-motion.md)** —— 开关在「设置 → 外观 → 工作区」（**默认开**）：窗口、确认框与内网通弹窗从触发按钮缩放展开、关闭缩回原按钮；抽屉与灯箱保留专属动画，支持减少动态效果。
- **[设置与 pi](docs/features/settings-and-pi.md)** —— 设置、项目信任、登录、扩展、更新 pi、外观与三语界面。
- **[本机管理](docs/features/sysmanage.md)** —— 概况、网络与 DNS、上下班、考勤、订餐，以及拉起 RMS。只有本机与局域网能用。
- **[存储位置](docs/features/storage-location.md)** —— 数据默认在 C 盘；在设置里看占用、整批搬到别的盘或搬回来。复制时照常用，切换停十几秒，旧数据由你点删除。
- **[SSH](docs/features/ssh.md)** —— 顶栏可点亮的 SSH 对话框：服务器清单、主机仪表盘与原始命令输出区、远程文件与在线编辑、三台 AI 服务器的实时监视。**主机密钥不校验**，只有本机与局域网能用；AI 工具默认关闭。
- **[热部署](docs/features/hotdeploy.md)** —— 把这条桥换成某条分支上的构建，进度与失败原因都在面板上。按下去就写明会切断几个正在跑的会话。
- **[邮箱](docs/features/mail.md)** —— 多账号收发、按邮件时间翻页。AI 的 `mail_*` 工具默认不挂，提到邮件才挂上。
- **[记录](docs/features/notes.md)** —— 顶栏那颗瓢虫：bug / 变更 / 想法 / 杂事，归档与垃圾箱是两条独立轴，出口是 Markdown 或交给 agent。

### 生活面

- **[学习](docs/features/learning.md)** —— 一扇可开关的子应用：一条追问链一条专用 pi 会话，链能铺成地图。读写只对本机回环开放。
- **[天气](docs/features/weather.md)** —— 右栏空着时栏底那颗带温度的按钮；浏览器定位拿不到时按出口 IP 粗定到城市。

### 内网通

- **[内网通](docs/features/peer.md)** —— 局域网里的人也在同一扇窗里：发现、通讯录、1:1 与群、传文件、@ 人与表情、给自己发东西、语音通话与共享屏幕，以及一张能坐下的牌桌。**明文 HTTP、没有签名**，是熟人之间的通道。
- **[中八 3D](docs/features/billiards.md)** —— 内网通游戏页里与斗地主并列的 Three.js 中式八球：单机三档 AI / 自由练习台，也能在聊天里邀请好友联机；自研 3D 台球物理、完整中八规则、离线 CC0 贴图与音效。
- **[铁幕黄昏](docs/features/iron-dusk.md)** —— 游戏页第三个页签：Three.js 第一人称射击，废弃工业小镇、四把枪械与手雷、波次敌人和连杀奖励；一局制，阵亡结算并记本地最佳，离线单文件页装在同源 iframe 里。
- **[MiniCod](docs/features/tk27.md)**（原 TK27 联机）—— 游戏页第四个页签：接进内网通的第一人称射击游戏，支持局域网开房联机与独立「人机模式」入口（服务端权威 AI 人机对战）。
- **[会话分享](docs/features/session-share.md)** —— `/sent-chat-to-someone` 把当前分支打包成会话护照，发给内网通好友；对方可只读预览，再选自己的目录 fork 出一条带完整上下文的新会话。
- **[GitHub Copilot 多账号](docs/features/copilot-accounts.md)** —— 设置 → 登录旁「GitHub Copilot」弹窗管理多个官方 `github-copilot` OAuth 凭据（OAuth 设备码 / 粘贴 token / 导入当前），一键切号下一轮请求即生效，查看各号 AI 积分额度。
- **[模型配置分享](docs/features/provider-share.md)** —— 设置 → 登录·凭据里把某个 provider 模型配置（可选附带明文 API key）发给内网通好友或群；对方看摘要卡与明文预览，再一键导入自己的 `models.json` / `auth.json`（同名可改名或覆盖，不带 key 时保留本机原 key）。

## 边界与安全

- **写者是独占的，一个会话同一时间只能一边写。** pi 自己不做会话文件锁，双进程写同一份 `.jsonl` 会分裂成两条互不可见的兄弟分支；桥只拒绝，不替你覆盖。
- **公网（隧道）进来的连接默认只读**：发消息、审批要再输一次口令（step-up）。默认只监听 `127.0.0.1`，登录靠首次生成的随机口令（scrypt 哈希 + HMAC cookie + 每 IP 限流）。
- **内网通是明文 HTTP**：同一网段抓到包的人能看到昵称、文字与文件内容；身份是一台机器的 `nodeId`，没有签名。它是「同网段熟人之间的通道」，不是保密通道。
- **这台机器上除了二进制和超大文件，基本都能读写**，所以口令别给不信任的人；这不是一个能丢到公网多租户跑的东西。

## 还没做的 / 做不到的

还没做：公网实测、微信 / Web Push 的实机验收、开机自启与托盘、diff 卡片、移动端手势。截屏问的原生助手首版只支持 Windows（macOS 暂缓，粘贴截图照旧可用）。

做不到的：扩展的自定义 TUI 组件；接管终端里**正在跑**的那个 pi 进程（网页只接管磁盘上的会话文件，同一个会话同时只有一边写）。

内网通的已知限制（没有端到端加密、没有签名、手机不能当发送端、撤回与编辑只在本机与同协议的端之间生效）写在[内网通](docs/features/peer.md)那一页。

## 环境变量

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_WEB_PORT` | 监听端口 | `7864` |
| `PI_WEB_HOST` | 监听地址，局域网要 `0.0.0.0` | `127.0.0.1` |
| `PI_WEB_STATE` | 状态目录（口令、锁、记录、评审历史） | `%LOCALAPPDATA%\pi-web-client` |
| `PI_WEB_OPEN` | 启动后是否用系统默认浏览器打开页面 | 手动启动时开 |
| `PI_WEB_TUNNEL` | 启动时自动开 trycloudflare 隧道 | 关 |
| `PI_BIN` | 指定 pi 的 `cli.js` | 自动找 |
| `PI_PEER` | `0` 关掉内网通 | 开 |

全部变量（含 `PI_PEER_*` 与调试用的那些）见 [docs/ENV.md](docs/ENV.md)。

## 与别人的东西的关系

- **不是官方客户端。** 这是 [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi)（MIT）的第三方网页前端；仓库跟上游没有隶属关系。
- **商标归各自的主人。** pi、Jira、GitHub、Microsoft、Copilot、微信、WPS 只用来描述「这里能接上它」，没有使用它们的图标或美术资源，也不暗示任何背书。
- **表格对标 Excel 的文件格式与通用叫法**，没有 WPS 或 Microsoft 的素材（见 [docs/SHEET-WPS.md](docs/SHEET-WPS.md)）。
- **Mac 风格是一套自己写的 CSS**；局域网聊天叫「内网通」，与南通艾睦的商业产品无关（D363）。

## 许可

[Apache-2.0](LICENSE) © 2026 Yang-Code01

第三方组件的版权与许可声明按依赖锁文件生成在 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)；设置 → 关于 → 「开源许可」里也能直接看。
