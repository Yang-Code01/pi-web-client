# 终端

桥里挂着 `node-pty`，点顶栏「终端」（就在「产物」旁边）得到的是一个**真的 shell**，输出直接回到页面；起始目录就是这个会话的 cwd。

它是**浮在页面上的 dialog**，不是第三个栏位。

## 多开

- **没有上限**（D501），开到第 13 个才会提醒一次。每个标签一个独立进程，`×` 只关自己那个。
- 头部按**人 / AI** 分成两段主控（D506）：每段一个图标 + 计数 + 一块叠块（当前那台的状态点、名字、状态或退出码，后面两条窄边表示还有一叠）。点开是这一段的展开条，横排本段全部终端块：切过去、右键、`×` 关一台；「人」那段还有「＋ 新建」与「清掉已退出的」。空的「AI 的」整段不显示。
- `－` 只是**最小化**：dialog 收回那颗按钮（按钮亮着、写着数量），标签和桥里的进程都照旧在跑，再点一下回到原样。

## 浮窗

- 标题栏空白处拖动整块，右下角那只角同时改宽高，顶边只改高；双击标题栏或抓取带复原。
- 位置和大小记在浏览器里，刷新还在。
- 关掉页面再回来，会按桥里的活进程把标签重建（`term.list` + 全量回放），但不会自己弹窗。
- 层级：终端与文件预览谁最后被点 / 聚焦谁就在前面；整条层带仍在口令框与底部抽屉之下 —— 能盖住工具的只有真正的模态。

## 剪贴板

- `Ctrl+V`（macOS 是 `⌘V`）与 `Ctrl+Shift+V`（macOS 是 `⌘Shift+V`）把剪贴板文字粘进终端；xterm 会自己把 `\r\n` 归一成 `\r`，shell 开了 bracketed paste 时整段一次交过去。右键菜单里的复制 / 粘贴也照常。
- 拖选文字后 `Ctrl+C`（macOS `⌘C`）把选区复制到剪贴板；**没有选区时照旧是终端中断（`^C`）**。
- 这两个键是 `term-dock.ts` 里 `attachCustomKeyEventHandler` 交给浏览器的：xterm 在 Windows / Linux 把 `Ctrl+V` 当 C0 控制字符 `^V`（`\x16`）发给 pty 并 `preventDefault`，不让路就永远触发不了 `paste`。

## 头部状态

- 头部叠块与展开条里的状态点跟着输出走：最后一块输出不到 1.5 秒时是「正在输出」，之后自己回「空闲」；`term.exit` 到了是 ✓ / ✗N。输出一到就亮，不用先点头部。

## shell

新建时可选 PowerShell / Git Bash / cmd（macOS / Linux 用 `$SHELL`）；默认跟着平台，Windows 上是 PowerShell。

## AI 那一半

agent 也能开终端：它的 `term_run` / `term_read` / `term_send` / `term_kill` 就落在这扇窗的「AI 的」那一段里 —— 命令跑在网页终端里，你随时能看、能输入、能停，它不会弹桌面窗口抢你的焦点。它在跑的命令也会显示在输入框上方的[命令进度条](chat-and-approval.md#命令进度条)里，不打开终端就能看进度、停掉。需要管理员权限的命令也能从这里要（会先问你）。

## 边界

- **只有本机与局域网可用**：走公网隧道时禁用（真 shell 落在别人的机器上，不是能靠口令兜住的事）。
- 终端里的进程属于桥：桥重启，它们就没了。
- 它不读你的 pi 会话，也不被 pi 的审批闸门管 —— 闸门管的是 agent 发起的命令，你手打的命令由你自己负责。

## 用例

```bash
node probes/terminal-multi.mjs       # 多开：标签切换 + 两条独立 pty 流不串（真桥 + 真 PowerShell）
node probes/term-clipboard.mjs       # 剪贴板（Ctrl+V / Ctrl+Shift+V / 选区 Ctrl+C）与头部「正在输出」（真桥 + 真 PowerShell）
node probes/term-dialog.mjs          # 拖动 / 缩放 / 最小化 / 刷新后几何仍在
node bridge/tests/shells.mjs         # 终端可选 shell（Windows / macOS / Linux）
```
