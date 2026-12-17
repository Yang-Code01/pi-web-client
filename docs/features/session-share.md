# 会话分享

把当前这段 pi 会话直接交给内网通里的同事：对方先看到一张「会话护照」卡，点开能读履历，再选自己的目录新建一条带完整上下文的新会话。它解决的是「把调试现场原样搬过去」，不是导出附件再让人自己找。

## 怎么用

- 在聊天里输入 `/sent-chat-to-someone`，或点会话头顶那颗分享图标。
- 弹层里是当前会话的标题、来源目录、消息 / 工具 / 字节统计，以及内网通好友多选。在线与离线都能选；离线的人进 outbox，上线后补投。
- 发送时桥先导出**当前分支**的原始 JSONL，经内网通文件通道发给每个收件人，再发一条带 `sessionShare` 载荷的文字消息作为卡片。文字只放元数据，完整会话在文件里。
- 收件人看到卡片后可以：
  - **点开预览**：只读履历，用户 / 助手 / 工具卡都在，没有输入框，不能写回；连续的工具调用收成默认折叠的「N 个操作」组，展开才逐张看（D575）。中间没写正文的助手轮（只想了没说话、或被你中断的那一轮）不占行、也不切组，所以跨越好几轮的命令会连成同一组；只有模型报错却没打出正文的那一轮会单独留一行红字「模型调用出错：…」（D576）；
  - **下载 JSONL**：归档，或在终端里手动 `/import`；
  - **基于它新建会话**：走主界面的「开新会话」弹层，带来源横幅，选自己的本地目录；桥用 pi 的 `forkFrom` 建新 id、新 cwd、`parentSession` 指向收到的文件。原会话与对方的文件都不动。

## 边界

- `/share` 仍然是「上传到 Radius / 私有 gist 生成链接」，不合并、不加别名。
- 分享的是当前分支，不是整棵会话树；正在跑的会话可能只到上一个完整条目。
- 完整会话可能含提示词、工具参数、命令输出与读过的文件内容；发送前有警告，**不做自动脱敏或密钥扫描**。
- 预览与接受只对回环开放（公网 / 隧道页面可以看卡片，但读不到本机会话，也不能 fork）。
- 旧版 peer / 页面只看到 fallback 文字与 JSONL 文件，不会因为新载荷被拒收；之后可手动 `/import`。
- 没有新的持久队列或云归档：沿用内网通现有收件箱、outbox 与保留规则。
- 接受后的 fork 不携带发送者的 API key、系统提示词、技能或启动参数；接收端用自己的模型与权限默认值。
- 分享出去的历史会洗掉 provider 连接绑定的重放痕迹（thinking / text 签名、`responseId`、工具调用 `|itemId` 与 `thoughtSignature`），只留可移植的内容。否则接收端用自己的连接继续聊天时，Copilot Responses 等 provider 会拒绝重放旧连接的 item state（401 `input item ID does not belong to this connection`）。

## 协议与实现位置

- 卡片载荷：`peer/src/session-share.ts`（`v:1`，标题 / 来源 cwd / 统计 / 文件 id、大小、sha256；整包上限 8 KB）。
- 消息字段：`peer/src/message-extras.ts` 的 `sessionShare`，与 `announce` / `game` 同一套收发校验；仍是 `kind:"text"`，没有新 kind。
- 桥端端点：`bridge/src/peer-session-share-api.ts`
  - `POST /api/peer/session-share/send`：一次快照、逐人「文件 → 卡片」，返回每人 `sent` / `queued` / `failed`；
  - `GET /api/peer/session-share/preview?peer=&id=`：校验大小 / sha / 会话头 `version === 3`，返回最多 500 条、约 2 MB 的只读 items；
  - `POST /api/peer/session-share/accept`：重新校验后 `forkFrom`，同一 `(peer, 卡片)` 用 sidecar 去重，重复接受返回 `dup: true`。
  - 快照写入与 fork 之后都走 `portableEntries`（`bridge/src/peer-session-share.ts`）：去掉上面说的连接绑定 state，旧版发送的文件也在 fork 时补洗；旧版已接受的会话重新点「基于它新建会话」（`dup: true`）时，按 sidecar 缺 `portable` 标记补洗那个会话文件并记上标记。
- 页面：`web/src/session-share.ts`（发送弹层）、`web/src/peer/main.ts`（卡片 / 预览 / 待宿主接手）、`web/src/peer-handoff.ts` 的 `pi-session-share-open`、`web/src/new-session-sheet.ts` 的 `source` 预设。
- 预览聚合（D575 / D576）：分组是纯函数 `web/src/peer/session-share-group.ts`（连续 `tool`/`bash` 成组，其余 kind 断组；正文为空的助手轮整条跳过、不断组，带 `errorMessage` 的例外，单测 `web/tests/session-share-preview-unit.mjs`），渲染在 `session-share-card.ts` 的 `shareGroup()` 与 `shareItemNodes()`（气泡只在正文非空时画）；桥端与 `v:1` 协议不动。
- 宿主交接只用同源 `postMessage`；内网通 iframe 不直接操作主界面的新会话弹层。

## 怎么验

```bash
npm run test:session-share   # 真实临时会话 + 真实 pi forkFrom：当前分支 / 图片 / 新 id/cwd/parentSession / 重复接受 / Copilot item state 洗掉后能继续聊
node --test peer/test/session-share.test.ts
```

页面这条缝用测试实例手工走一遍：输入命令 → 选在线 / 离线好友 → 发送 → 收件人看卡片 → 预览 → 基于它新建 → 选目录 → 新会话打开。开发时可用 `pi-web-client-test-dev` 起两份隔离实例，不碰正式 7864 与 `~/.pi`。

## 相关

- [内网通](peer.md) —— 文件通道、outbox、回执、记录包（笔记的卡片，不要与会话护照混用）。
- 决策：`docs/DECISIONS.md` 的 D572。
- 术语：`GLOSSARY.md` 的「会话分享」「会话护照」「分享快照」「接受」。
