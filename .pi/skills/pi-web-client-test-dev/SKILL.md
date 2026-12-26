---
name: pi-web-client-test-dev
description: 给 pi-web-client 起一套隔离的测试环境（bridge + 内网通 peer），口令固定 test，端口自动探测、支持多开。用于验收改动、复现 bug、给用户现场演示，而不碰正式跑在 7864 上的那份。当用户说「起个测试环境」「验一下这个分支」「多开一份对比」「别动我正在用的 web」时使用。
---

# pi-web-client 测试环境

一条命令起一份能和正式实例并存的 web；每份实例独占一套端口，多开互不干扰。

本技能随仓库分发，就在 `.pi/skills/pi-web-client-test-dev/`。pi 在**本仓库或其子目录**里跑时自动发现它（项目级技能，不需要 `pi install`）；换到别的目录跑 pi 就看不见了。

## 先确认，再启动

**不要**在没确认代码来源时启动——否则测的是别人的分支。用 `question` 工具一次问清：

1. **测哪份代码**：当前工作区（列出 `git -C <dir> rev-parse --abbrev-ref HEAD` 与是否有未提交改动）、其它 worktree（`git worktree list`）、指定分支（允许手输分支名）。
2. **几份**（默认 1）。

指定分支没被任何 worktree 检出时，按仓库既有习惯建一个：

```bash
git worktree add <仓库父目录>/<仓库名>-wt/<slug> <branch>   # slug = 分支名去掉 feat/，/ 换成 -
```

测完要么 `node tools/worktree-remove.mjs <path>`（先拆 node_modules 等外链再删，别直接 `git worktree remove`），要么明确告诉用户目录留在哪。

## 启动

脚本在本技能目录的 `bin/env.mjs`，**直接 node 跑，不要包启动器**：

```bash
node <skill>/bin/env.mjs start --dir <仓库或 worktree 绝对路径> [--name t1] [--peers 1] [--build] [--no-open] [--hotdeploy] [--manual ip:port,…]
node <skill>/bin/env.mjs list
node <skill>/bin/env.mjs stop --id t1 | --all
node <skill>/bin/env.mjs ports [--peers 2]
```
- **口令恒为 `test`**：脚本用 `node bridge/dist/index.js --passphrase test` 先写进该实例自己的 state，再正常启动。没有改口令的参数，也不要去改。
- **端口先探再用**：从 17864 起，每个实例要 bridge / peer / announce(UDP) 三个端口（`--peers N` 再各加两个）。探测分两步——先对 127.0.0.1 真连一次，再以 `exclusive` 独占绑定（Windows 上只靠 `listen` 会因为 SO_REUSEADDR「绑得上但抢别人端口」），UDP 单独探。7864 / 7865 / 7866 永远保留给正式实例。
- 端口与实例登记在 `~/.pi/agent/state/pi-web-test-dev/instances.json`，不同 worktree 的实例都在同一张表里，所以多开不需要人工指定端口。
- **state 放哪块盘由你定**：默认 `~/.pi/agent/state/pi-web-test-dev`（Windows 上是 C 盘用户目录）。不想让测试数据占 C 盘就设环境变量 `PI_TEST_STATE_DIR`（如 `E:\yqm\pi-web-test-dev`），`instances.json` 和各实例 state 会整体落在那里；不设就是原来的行为。换机器时按那台机器的磁盘情况决定，脚本不会自己挑盘。
- 缺 `dist` 会自动装依赖并 `npm run build`；已有构建默认复用（输出里写明「复用已有构建 @HEAD」），要重建加 `--build`；工作区脏会提示。
- 启动末尾会**真的 POST `/api/login` 试口令**，打印 `登录自检 HTTP 200（口令 test 生效）`——不是只看 pid。
- **tab 标题是「测试 <实例名>」**：桥按 `PI_WEB_WINDOW_TITLE` 改写主页面标题（D360；`/peer` 页的例外与细节见下面「窗口」一节）。
- **启动完自动开一个新窗口**（下面「窗口」一节）；不想开加 `--no-open`。
- **要验热部署就加 `--hotdeploy`**：热部署默认在 linked worktree 里是禁的（`bridge/src/hotdeploy.ts` 的 `inLinkedWorktree`），测试环境本来就跑在 worktree 里，所以这个开关会给桥注入 `PI_HOTDEPLOY_ALLOW_WORKTREE=1`，面板里的「热部署」才可点；`list` 里开过的实例会带「热部署已放行」。
- **`--manual ip:port` 让两个实例互相发现**：每个实例的组播端口是各自探测出来的，默认谁也看不见谁。通话 / 传文件这类要「两个 peer 在同一张在线表里」的探针（`probes/peer-call-*.mjs`）先把对方的 peer 口写进这边的 `config.json`：
  ```bash
  node <skill>/bin/env.mjs start --dir <目录> --name ca --manual 127.0.0.1:17871 --no-open
  node <skill>/bin/env.mjs start --dir <目录> --name cb --manual 127.0.0.1:17865 --no-open
  ```
  端口就是各自 `start` 输出里的 `peer=`；`--manual` 会**合并**进已有的 `manual` 名单，重启实例后仍然生效。先在两边互发一条消息（或等一轮 announce）再跑探针。

## 启动后自检

```bash
curl -s -m 3 http://127.0.0.1:<bridge>/healthz
curl -s -m 3 -o /dev/null -w "%{http_code}\n" -X POST -H 'content-type: application/json' \
     -d '{"passphrase":"test"}' http://127.0.0.1:<bridge>/api/login      # 期望 200
curl -s -m 3 http://127.0.0.1:<peer>/status                             # 期望 ok:true + 昵称
```

失败先看 `<state 根目录>/<id>/bridge.err.log`（peer 的日志在同目录 `peer-*.out.log`；默认根目录 `~/.pi/agent/state/pi-web-test-dev`）。

## 窗口：脚本自己开，tab 是「测试 <实例名>」

`start` 成功后会**自己开一个新的浏览器窗口**（Windows 先按 App Paths / 标准安装路径找到 `msedge.exe` 再 `--new-window`；macOS 先试 Edge 再回退 `open`；Linux `xdg-open`），并且等 Edge 的窗口标题里真的多出一条**等于「测试 <id>」**的才报「新开了一个：测试 t1」—— 只多出一条别的标题不算成功。退出码什么都证明不了：Edge 常驻时丢 URL 只会在后台开标签，用户看到的还是「没打开」。

- **标题从哪来**：`PI_WEB_WINDOW_TITLE=测试 <实例名>` 交给桥，桥把 `index.html` 的 `<title>` 和 `window.__piWindowTitle` 一起换掉（D360）。打开主页面就是「测试 <id>」，进了某个会话变成「测试 <id> · 会话名」。两个例外：`/peer`（内网通）页固定是「内网通 · pi」；这段前缀是**实例数据**，不跟界面语言切换。
- **不想要窗口**：加 `--no-open`，只打印地址（CI、或用户就想贴链接时）。
- **没开成**（输出 `没等到标题是「测试 <id>」的新窗口` 或 `没找到 Edge，交给默认浏览器了`）：把地址发出来让用户自己点，**别反复重开**。手动再开一次：
  ```bash
  powershell -NoProfile -Command "Start-Process msedge -ArgumentList '--new-window','http://127.0.0.1:<bridge>/'"
  ```
  页面首次打开要输口令 `test`。
- **开完别再问「要现在打开吗」**：窗口已经开着、标题也核过了；只有 `--no-open` 或没开成时才把地址发出来让用户自己点。开窗是本技能交付的一部分（D360），不是顺手替用户开个产物；仓库里没有相反的规定。

## 多开

- 同一份代码起两份（两个身份 / 并发）：`--name t1`、`--name t3`，端口自动错开。
- 两份不同代码（不同 worktree 或分支）：各自 `start --dir <目录>`，`list` 里同时可见。
- 同一个 `--name` 不能重复，重名会直接拒绝并提示先 stop。

## 收尾

`stop --all` 之后告诉用户两件事：① 端口已经放掉；② state 目录 `<state 根目录>/<id>/` 还在（登录状态、peer 的 nodeId、内网通的历史与收件箱；默认根目录 `~/.pi/agent/state/pi-web-test-dev`），要干净就删。

## 坑

- **不要碰 7864**：那是用户正在用的正式实例。脚本把 7864/7865/7866 硬编码保留。
- **口令一直 401、口令文件本身却是对的**时，先怀疑环境串味而不是口令：agent 常常就是被正式桥 spawn 出来的子进程，身上带着 `PI_HOST_LINK=\\.\pipe\pi-web-brain-7864` 这类「壳 ↔ 脑」接线。漏给测试实例的话，新实例的脑会照 `index.ts` 的规矩**改成监听零号口**、把流量交给**正式桥**，于是 17864 上收到的 `/api/login` 压根不经过它的 state 目录 —— 表现就是口令怎么输都 401（`state/<id>/bridge.out.log` 里还可能莫名出现一次 `login ok`）。脚本的 `inheritEnv()` 已经把这批变量（`PI_HOST_*`、`PI_WEB_LOOPBACK*`、`PI_WEB_ALLOW_FILE` / `_SETTINGS_FILE` / `_WORKFLOW_FILE` / `_ROOT` / `_STATE`、`PI_PEER_*` 端口与昵称、`PI_CODING_AGENT` / `PI_SESSION_*`）在 spawn 前剔掉；**手工**用 `node bridge/dist/index.js` 起实例时记得自己不带这些。
- **不要用启动器（`Start-Process` 之类）起这些进程**：子进程会继承 bash 管道，工具调用会挂到超时；直接 `node <skill>/bin/env.mjs`。（Windows 上额外注意：`$_` 会被 MSYS 展开成 `/usr/bin/bash`；含中文的 `.ps1` 必须存 UTF-8 **with BOM**。）
- 判断成败看 HTTP 状态码，不看退出码（Windows `Start-Process` 永远返回 0）。
- 本机历史遗留：`.scratch/peer-test/` 那套老实例不在本技能的 registry 里，`list` 看不到；先停掉它，再用本技能重起一份。
- 早于 #45 的分支没有 `peer/`：脚本会跳过 peer 并提示「只能测主页面」，此时只有 bridge 端口。
- 杀进程之后端口要几百毫秒才放掉（Windows 走 `taskkill /T /F`，POSIX 给进程组发 `SIGTERM`，见 `bin/env.mjs` 的 `killTree()`）；脚本等 600ms 再报结果，别手动去抢刚释放的端口。
- 脚本本身跨平台（`process.platform` 分支）；但 17864 起的独占端口探测只在 Windows 验过，mac/Linux 上先跑 `ports` 看一眼结果再起。
- 一定要用 `--name` 起第二个时，名字写进昵称（`测试机 t3`），多实例的在线列表里能一眼分清。
