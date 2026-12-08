# PLAN · 内网通语音通话与屏幕共享

> 状态：设计已定，待实施（2026-12-08 与用户逐轮确认，决定记在 `docs/DECISIONS.md` D552）。
> 本文是实施依据；改设计先改这里，再改 D552。

## 1. 目标

在内网通里加入两件事：

1. **语音通话**：1:1 直接呼叫；群里一键呼叫所有在线成员，群里留一张「通话中」卡片，点卡片进会。
2. **通话中共享屏幕**：共享整个屏幕 / 某个窗口 / 某个标签页，能带系统声音；群里同时只有一个人共享，发起人可以强制停止。

不做摄像头、不录音、不做远程控制、不做通话转移。

## 2. 已定的事

这些是用户逐轮确认过的，实施时不要再拿出来问：

| 题目 | 结论 |
| --- | --- |
| 场景 | 1:1 与群通话都要 |
| 群规模 | **上限 50 人**（等于群成员上限） |
| 群呼叫方式 | **所有在线成员一起响铃**，群里留「通话中」卡片 |
| 共享内容 | 文档之外还要放**视频 / 动画**，需要 30fps 与足够码率 |
| 谁承担中转 | **群通话的 SFU 永远由发起者承担**；1:1 走 P2P |
| 1:1 与群的分工 | 1:1 浏览器之间直连；群通话所有参与者连到发起者的 peer 进程 |
| 开麦 | 进群会议**默认静音**；1:1 默认不静音；开麦人数不限 |
| 转发哪几路 | SFU 只转发**当前最响的 6 路**，其余人听不到 |
| 共享并发 | **任何人可共享，同时只有一人**；发起人可强制停止 |
| 共享声音 | 请求系统 / 标签页声音，能拿到就转发 |
| 共享画质 | 按人数**自适应降档** |
| 发起者网络 | Wi-Fi / 低性能时**提示后仍允许发起**，不阻断 |
| 主持人权限 | 只有**全员静音**与**强制停止共享**；不能单独静音 / 移除 / 转让 |
| 来电时主页面 | 主页面开着就响铃；接听后**自动打开内网通面板**并接通 |
| 通话中关面板 | 通话继续；主页面留一条**通话浮条**，点浮条恢复面板 |
| 勿扰 | 不响铃，只弹通知；来电方看到「对方勿扰 / 未接」 |
| 通话记录 | **每一条都写历史**（含未接、被拒、忙线） |
| 刷新 | 刷新后自动重连（`sessionStorage` 存 callId + token） |
| 兼容 | 旧版本没有 `call` capability 时按钮禁用并说明原因 |

## 3. 总体架构

```
1:1（P2P）
  呼叫方页面 ──HTTP 信令──▶ 呼叫方 peer ◀──HTTP 信令── 被叫方页面
        │                                               │
        └──────────── WebRTC 媒体直连（不过 peer） ──────┘

群通话（发起者即 SFU）
  参与者页面 ──HTTP 信令──▶ 发起者 peer（werift SFU）
        ▲                          │
        └── WebRTC：上行 1 路麦 + 1 路共享视频 + 1 路共享声音
                     下行 6 路最响音频 + 1 路共享视频 + 1 路共享声音
```

三条边界：

- **媒体不过桥**。WebRTC 的 UDP 直接在浏览器与浏览器 / 发起者 peer 之间走，`bridge` 不转发媒体。
- **活动通话的信令也不走桥**。页面直接连发起者 peer 的 `http://<host>:7865/call/*`；桥的 `PeerHost.request()` 有 4 秒硬超时，长轮询走桥会被掐断。
- **桥只负责「响铃」与「状态提示」**。peer 收到邀请后 `POST /api/peer/call/push` 给桥，桥通过已有 `/ws` 广播；主页面与内网通页面都听这一条，所以面板关着也能响。

### 3.1 为什么 1:1 用 P2P、群用 SFU

- 1:1 只有两路上行，P2P 最省资源，也符合用户「不要为两个人起一个服务器」的直觉。信令由**呼叫方 peer** 中转，媒体直连；呼叫方 peer 在通话建立后挂掉也不影响媒体。
- 群通话是 50 人 × 49 路，全互联 mesh 不可能（2450 路音频、约 100Mbps 且每人 49 个编码器）。发起者内嵌 SFU 是唯一不引入外部服务的做法；每人只上行 1 路，SFU 只转发最响 6 路。

### 3.2 1:1 的 P2P 失败兜底

局域网里 Chrome 的 mDNS host candidate 通常能直连；遇到 AP 隔离、防火墙、多网卡时可能失败。1:1 先尝试 P2P，**8 秒**内没连上就自动切到呼叫方 peer 的 SFU（同一套 `/call/*` 信令，页面只换 `mode`）。UI 显示「正在建立直连…」→「已切换到中转」。这样 1:1 不需要用户手动重拨。

## 4. 信令

### 4.1 端点

发起者 peer 的 HTTP server 增加以下端点。全部只认 `callId + token + nodeId`，不认 cookie；`/call/*` 单独加 CORS（`Access-Control-Allow-Origin: *`，允许 `content-type`，处理 `OPTIONS`），因为页面在 `:7864`、peer 在 `:7865`。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/call/rtc` | 提交 offer / answer / ICE candidate / `bye` / 控制消息（静音、共享开始/停止、心跳） |
| `GET` | `/call/events?since=N` | 长轮询取事件（answer、ICE、roster、share、mute、activeSpeakers、ended），最多挂 25 秒 |
| `GET` | `/call/info` | 取当前通话摘要（模式、主持人、标题、参与者、共享者、状态） |
| `POST` | `/call/join` | 用邀请里的 token 换一个「已加入」会话；返回 transceiver 布局版本 |
| `POST` | `/call/leave` | 主动离开（不是主持人时只移除自己） |

`/call/rtc` 与 `/call/events` 的 body / query 都带 `token`；token 与 `nodeId` 绑定，换 nodeId 直接 403。

### 4.2 令牌

- 每个被邀请的成员一张**独立 token**（32 字节随机，base64url），不是全群共用。
- 发起者 peer 内存里存 `token → { callId, nodeId, expiresAt }`；通话结束或 6 小时后失效。
- 每个 token 只能建立一个 WebRTC 连接；重连时同一 nodeId 可以用同一 token 替换旧连接（旧 PC 延迟 5 秒关闭）。
- 限流：同一 IP 每秒最多 20 个 `/call/*` 请求；单 call 最多 50 个参与者；超了回 429 / 409。
- 明文 HTTP + 明文 token 只防误连，不防局域网抓包；威胁模型见 §5.5 与 §8。

### 4.3 邀请与响铃

```
呼叫方页面 ──POST /api/peer/call/start──▶ 本机 peer
本机 peer  ──POST /peer/inbox (kind:"call-invite")──▶ 每个在线成员 peer
成员 peer  ──POST http://127.0.0.1:<bridge>/api/peer/call/push──▶ 桥
桥         ──WS {type:"peer.call", event:"ring"}──▶ 主页面 / 内网通页面
```

- `call-invite` 带 `{ callId, mode, groupId?, title, hostNodeId, hostAddr, hostPort, token, expiresAt, members }`。`hostAddr` 由**接收方**从 `req.socket.remoteAddress` 取（去掉 `::ffff:`），这是它实际能连到的地址，比让发起者猜网卡可靠。
- 邀请走已有的 peer→peer HTTP（`/peer/inbox`），不走桥。对端离线时发送失败，该成员记为「未邀请」，不排队。
- 成员 peer 收到邀请后：写一条 `call` 历史（`state:"ringing"`）、把 token 与 host 地址存在内存、向桥 push 一条 ring。桥只做广播，不落盘。
- 主页面收到 ring：若内网通面板没开，显示来电横幅并响铃；若面板开着，iframe 自己显示来电界面，主页面不重复。
- 接听：页面 `POST /api/peer/call/accept` 给本机 peer（短请求，走桥代理没问题）→ 本机 peer 回 `{ signalUrl, token }` 并通知发起者 peer → 发起者停止响铃，页面开始 WebRTC。主页面接听时先打开面板，再把 `signalUrl/token` 用 `postMessage` 交给 iframe；iframe 也可以自己拉 `/api/peer/call/state` 拿同一份。接听请求带一个 `tabId`（`sessionStorage` 里的随机值），peer 记下 `acceptedBy`；其他标签再接就回 `busy`。
- 拒绝 / 勿扰 / 忙线：本机 peer 直接回发起者，理由分别是 `declined` / `dnd` / `busy`；发起者 UI 显示对应文案。勿扰时本机只弹一条通知，不响铃。
- 30 秒没人接：发起者发 `call-cancel`，双方历史写 `missed`。

### 4.4 连接建立

浏览器先建 `RTCPeerConnection`，按固定顺序加 transceiver，再发 offer。SFU 按 offer 的 m-line 顺序认领，不靠 mid 字符串。

**1:1（P2P，3 条 m-line）**

| 顺序 | 方向（呼叫方） | 内容 |
| --- | --- | --- |
| 1 | sendrecv | 麦克风音频 |
| 2 | sendrecv | 共享视频（先不挂 track） |
| 3 | sendrecv | 共享声音（先不挂 track） |

**群（参与者 → SFU，11 条 m-line）**

| 顺序 | 方向（参与者） | 内容 |
| --- | --- | --- |
| 1 | sendonly | 麦克风音频 |
| 2 | sendonly | 共享视频（先 `replaceTrack(null)`） |
| 3 | sendonly | 共享声音（先 `replaceTrack(null)`） |
| 4–9 | recvonly | 6 路「最响」音频槽 |
| 10 | recvonly | 共享声音 |
| 11 | recvonly | 共享视频 |

> 3 上 + 6 路音频槽 + 1 路共享声 + 1 路共享视频 = 11。代码里用常量 `GROUP_TRANSCEIVER_LAYOUT = ["mic","screen","shareAudio","voice1"…"voice6","shareAudioIn","screenIn"]`，版本号 `layout:1`；加槽位就升版本，旧客户端被拒绝并提示「请刷新页面」。

- 共享视频与共享声音**预协商**，共享开始时只 `replaceTrack`，不重新协商，避免 50 人同时 renegotiate。
- 1:1 的屏幕共享同样预协商；共享开始时 `replaceTrack(track)`，结束时 `replaceTrack(null)`。
- 群通话里参与者的 6 个音频槽由 SFU 动态分配；槽位里没有声音时 track 是静音的，页面不用管。
- 页面把 6 路音频分别挂到 6 个 `<audio>`（或一个 `MediaStream` 里 6 条 track）播放；共享声音单独一个 `<audio>`，音量可单独调。

### 4.5 事件长轮询

`GET /call/events?callId=…&token=…&nodeId=…&since=N`

- 有事件立刻返回 `{ events:[…], next }`；没有就挂 25 秒，超时返回空数组，页面立刻重连。
- 事件类型：`answer`、`ice`、`joined`、`left`、`share-started`、`share-stopped`、`muted`、`active-speakers`、`quality`、`ended`、`error`。
- 页面用 `since` 保证不丢事件；断线重连从最后一条 `next` 继续。
- 长轮询直连 peer，不经过桥，所以不受桥的 4 秒超时影响。

## 5. SFU

### 5.1 转发模型

- **RTP 级转发，不解码不重编码**。收到某人的 track 后，把 RTP 包改写 SSRC / sequence / timestamp 后写给订阅者的 sender。这是 50 人能成立的前提，也是本设计**最大的技术风险**（见 §5.5）。
- **音频**：每人一路 Opus（48kHz 单声道，约 32kbps）。SFU 读 RTP 头扩展 `urn:ietf:params:rtp-hdrext:ssrc-audio-level` 得到音量；没有这个扩展就退回对 Opus payload 做能量估算（不准，只作兜底）。
- **最响 6 路**：每 250ms 重算一次，按 500ms 滑动平均排序；正在说话的人保留槽位 2 秒（hangover），避免第一个字被切。新说话的人抢占「最久没说话」的槽。听者自己的 track 不参与自己的槽。
- **视频**：同时只有一路。共享者的视频 track 通过 `replaceTrack` 挂到每个订阅者的视频 sender 上；停止共享时 `replaceTrack(null)`。订阅者看到 track 变 mute，UI 显示「共享已结束」。
- **共享声音**：单独一路，转发给除共享者外的所有人，不参与「最响 6 路」排序。
- **自适应画质**：SFU 把当前人数档位发给共享者（`quality` 事件），共享者用 `sender.setParameters()` 改 `maxBitrate` / `maxFramerate` / `scaleResolutionDownBy`：

| 参与人数 | 分辨率 | 帧率 | 码率 |
| --- | --- | --- | --- |
| ≤ 8 | 1080p | 30 | 4 Mbps |
| 9–20 | 720p | 30 | 2.5 Mbps |
| 21–50 | 720p | 15 | 1.5 Mbps |

- 共享者端 `contentHint = "motion"`（用户要放视频 / 动画）；以后可以加「优化文字」开关切 `detail`。
- 共享者上行始终只有 1 路；SFU 出口 = 订阅人数 × 码率。50 人时约 49 × 1.5 ≈ **73.5Mbps**，加上音频约 10Mbps，**发起者必须是有线千兆**。

### 5.2 参与者与状态

- `join` 后 SFU 给每个参与者建一个 `RTCPeerConnection`，加入 roster；`leave` / 心跳超时 15 秒 / ICE 断开 15 秒后移除。
- 心跳：页面每 5 秒发一条 `ping` 控制消息；SFU 回 `pong` 顺带下发当前 roster 版本。
- roster 变更广播 `joined` / `left`；页面更新人数、头像墙、群卡片上的「N 人」。
- 重连：页面刷新后从 `sessionStorage` 读 `callId + token + nodeId`，重新 `join`；SFU 关掉旧 PC、保留参与者位置，其他人只看到一次短暂的「重连中」。
- 主持人：`hostNodeId` 永远是发起者。主持人权限只有两个：
  - `mute-all`：广播给所有参与者，客户端本地静音并更新状态；SFU 同时把「已静音」的人从最响 6 路候选里剔除（协作式，不是安全边界）。
  - `stop-share`：SFU 直接 `replaceTrack(null)` 并广播 `share-stopped`。
- 主持人挂断 = **结束全员**（发 `ended`，SFU 关闭所有 PC）；其他参与者挂断 = 只移除自己。
- 主持人关标签页 = 离开但 SFU 继续（见 §8 表格）；此时没有主持人，`mute-all` / `stop-share` 不可用，直到主持人从卡片重进。

### 5.3 资源预算（50 人）

| 项 | 数量 | 估算 |
| --- | --- | --- |
| WebRTC PC（发起者） | 50 | 每 PC 11 transceiver |
| 音频转发 | 6 × 50 = 300 路 | 300 × 32kbps ≈ 9.6Mbps 出口 |
| 视频转发 | 49 路 | 49 × 1.5Mbps ≈ 73.5Mbps 出口 |
| 音频解码 | 0（RTP 转发） | — |
| 视频解码 | 0（RTP 转发） | — |
| UDP 端口 | 每 PC 一个（werift 默认） | 约 50 个；Windows 防火墙需放行 node.exe 的专用网络 |
| CPU 目标 | 8 核现代桌面 | < 60%，丢包 < 0.1% |

如果 50 人压测达不到，**不要悄悄降级**：把实测数字带回来，和用户重新定上限（20 / 30）或换外部 SFU。

### 5.4 依赖

- `werift@0.29.3`（纯 TypeScript，无原生模块），固定精确版本，不加 `^`。
- 只放在 `peer` 的 `dependencies`；`peer` 目前零 runtime 依赖，这是第一颗，PR 里要说明体积与安装影响。
- 不引入 LiveKit / mediasoup / pion 之类外部服务；那会多一个常驻进程和一套部署。

### 5.5 风险与验证顺序

1. **werift 能否把一个远端 track 转发给多个 sender 而不重编码** —— 这是 50 人视频共享的生死线。阶段 4 第一件事就是写一个最小 spike：1 个发送端 + 10 个接收端，量 CPU 与出口码率；如果 werift 的 `replaceTrack` 会重编码，就改用手工 RTP 转发（`receiver.onRtp` → 改写 SSRC/seq → `sender.sendRtp`），再压 50。
2. **50 个 PC 的 CPU / 内存** —— 阶段 3 先用纯音频跑 50 客户端（每人 32kbps），量发起者 CPU、内存、出口码率；视频转发在阶段 4 的 10 接收端 spike 通过后再跑 50 客户端。
3. **UDP 端口与防火墙** —— 首次群通话 Windows 可能弹防火墙；文档与 UI 提示「允许专用网络」。端口范围固定成 40000–40100 更好排查。
4. **没有 TURN** —— 只支持同一局域网 / 可直达的网段；跨 NAT、VPN、AP 隔离不保证。1:1 有 SFU 兜底，群通话没有。
5. **主持人信任** —— SFU 在发起者机器上，媒体在发起者处解密；发起者理论上能录音。群通话首次使用时给一条一次性提示。

## 6. 数据与历史

### 6.1 历史条目

`peer/src/history.ts` 的 `EntryKind` 增加 `"call"`，`Entry` 增加可选 `call?: CallPayload`：

```ts
export interface CallPayload {
  callId: string;
  mode: "direct" | "group";
  state: "ringing" | "active" | "ended" | "missed" | "declined" | "busy" | "dnd" | "failed";
  host: string;                 // nodeId
  title?: string;               // 群名 / 对方昵称
  startedAt: number;
  endedAt?: number;
  participants?: { nodeId: string; nickname?: string; joinedAt?: number; leftAt?: number }[];
  sharer?: string;
  reason?: "hangup" | "timeout" | "declined" | "busy" | "dnd" | "error" | "interrupted";
}
```

- `Entry.text` 仍写一句退化文本（`"语音通话"` / `"未接来电"` / `"群通话 12:34"`）。旧客户端可能直接忽略不认识的 kind；`Entry.text` 只是兜底，不保证旧页面一定显示。
- 历史是 append-only：状态变化 = 追加同 `callId` 的新 `call` 条目；读取时按 `callId` 折叠，最后一条为准。`foldEntries()` 里加一条 `call` 分支。旧客户端可能直接忽略不认识的 kind；`Entry.text` 只是兜底，不保证旧页面一定显示。
- 1:1 条目落在双方各自的 1:1 线程；群条目落在群线程。发起者写 `ringing` → `active` → `ended`；被叫写 `ringing` → `active/declined/dnd/busy/missed`。
- 群成员没被邀请（离线）就没有条目；这是现有「离线消息不补」的口径。

### 6.2 线协议

在 `peer/src/messages.ts` 增加三种消息（都带 `v:1`，只发给声明了 `call` capability 的 peer）：

| kind | 方向 | 作用 |
| --- | --- | --- |
| `call-invite` | 发起者 → 每个在线成员 | 带 token、host 地址、模式、标题、成员表；接收方写历史并响铃 |
| `call-update` | 发起者 → 已邀请成员 | 加入 / 离开 / 共享开始停止 / 结束；接收方追加历史条目 |
| `call-cancel` | 发起者 → 未接成员 | 超时 / 发起者取消；接收方写 `missed` |

- 旧 peer 不认识这些 kind，会在 `/peer/inbox` 校验时拒绝；发起者先看 capability，不会发给旧 peer。
- 群通话的「通话中」卡片不是广播消息，是每个成员本地根据 `call-invite` / `call-update` 写出来的历史条目；这样离线成员不会看到一张永远「进行中」的卡片。
- 主持人崩溃 / 重启后对账：发起时把 `callId` 写进状态目录的 `calls.json`，结束时删掉；启动时读这个文件，对每个仍在的 call 追加 `ended`（`reason:"interrupted"`），再清空。不要扫全部历史文件。

### 6.3 capability

`peer/src/discovery.ts` 的 `PEER_CAPABILITIES` 增加 `CALL_CAPABILITY = "call-v1"`：

- 在线列表里没有这个 capability 的 peer，1:1 通话按钮禁用，提示「对方版本不支持通话」。
- 群通话只邀请有 capability 的在线成员；群里其他人显示「N 人版本不支持，未邀请」。
- 旧版本看到新版本多一个 capability 会忽略，不影响现有功能。

## 7. 界面

### 7.1 入口

- 1:1 会话标题栏：一颗电话图标。对方离线 / 无 capability / 自己是自聊线程 → 禁用并给 title 说明。
- 群会话标题栏：同一颗图标，点开确认框「将呼叫 N 位在线成员」→「发起」。
- 只读更新组、`announceOnly` 群：不显示。
- 通话中再次点：回到通话界面，不重复发起。

### 7.2 来电

- 主页面：顶部中间一张玻璃横幅（头像、昵称、「语音通话」、接听 / 拒绝），同时用 Web Audio 合成两音铃声；勿扰时只弹通知、不响铃。
- 内网通面板开着：iframe 右栏滑入来电卡、舞台压暗，主页面不重复显示。
- 30 秒无操作自动拒绝（`timeout`），发起者看到「无人接听」。
- 接听后主页面自动打开内网通面板，并把通话交给 iframe。

### 7.3 通话界面

内网通 iframe 内**整页工作台**（不是浮层窗口）。2026-12-08 三套样张三选一，采用 **B · 工作台**：

- **左栏（群通话）**：宽 248px，标题下是成员名单与搜索；每行头像、昵称、主持人 / 共享者标签、静音图标、说话高亮条。1:1 时收起左栏，主区居中两人。
- **中栏舞台**：默认头像墙（群）或双人（1:1）；有人共享时视频占满舞台，头像墙缩成底部一条。空舞台用深色渐变 + 淡网格，不画假内容。
- **右栏**：宽 292px，从上到下是通话信息（对象 / 开始 / 时长 / 网络）、共享状态（谁在共享、停止共享 / 共享我的屏幕）、主持人菜单（仅主持人：全员静音、停止共享；不提供单人静音 / 移出 / 转让）、动态（加入、离开、共享开始结束）。
- **底部 dock**：浮在舞台底部中央，麦克风、共享屏幕、成员、更多、挂断；群通话显示说话者头像与时长。
- **来电**：面板开着时右栏滑入来电卡（头像、昵称、「邀请你加入…」、拒绝 / 接听），舞台压暗，不遮工作区；主页面横幅仍按 7.2。
- **50 人**：成员名单滚动；头像墙按可用高度滚动；说话高亮来自 SFU `active-speakers`，不同时渲染 50 路视频。
- **文体**：只用 `docs/UI-STYLE.md` 的材质、圆角、字号、阴影、动效 token；图标是手绘线性 SVG，不加 emoji。

> 选型记录：A 剧场（全屏舞台 + 底部成员条）和 C 极简（聊天气泡 + 底部胶囊）保留在 `.scratch/peer-call/prototype/` 里作对照，不进入产品。

### 7.4 主页面通话浮条

- 面板关闭且通话中：iframe **隐藏但不销毁**。`closeSheet()` 先把 iframe 移到一个常驻的隐藏容器（`#peer-call-keepalive`），再移除 sheet；否则 `closeSheet()` 连 iframe 一起删掉，通话就断了。隐藏用 `display:none` 还是移出视口，实施时用探针确认音频不断。主页面顶部中间显示浮条：头像、标题、计时、麦克风、挂断、展开。
- 浮条在 `#app` 内，定位用 `calc(var(--vh1) * N)`，不写裸 `vh`；字号 150% 下不能盖住输入框或跑出屏幕。
- iframe 每秒 `postMessage` 一次 `{type:"peer-call-state", active, muted, sharing, participants, durationSec, title}`；父页缓存 `peerCallActive`，`closeSheet()` 时据此决定「隐藏」还是「销毁」。
- 父页发 `{type:"peer-call-command", cmd:"toggle-mute"|"hangup"|"show"}` 给 iframe；消息都校验 `ev.source === frame.contentWindow` 与 `ev.origin === location.origin`。
- iframe 的 `allow` 增加 `microphone; display-capture; autoplay`（保留 `fullscreen`）。

### 7.5 历史卡片

- 1:1：灰条样式，电话图标 + 「语音通话」+ 状态 + 时长；未接红色「未接来电」，被拒「已拒绝」，勿扰「对方勿扰」，忙线「对方正在通话中」。
- 群：会议卡片，标题「群通话」+ 群名 + 状态 + 人数 + 时长；进行中显示「进入会议」，结束显示「已结束」。
- 卡片由 `kind:"call"` 条目渲染；旧客户端可能忽略；新页面用 `Entry.text` 兜底。
- 点击进行中的群卡片 = 加入；点击结束的 1:1 卡片 = 回拨。

### 7.6 风格与文案

- 只用 `docs/UI-STYLE.md` 的材质、圆角、字号、阴影、动效 token；图标是手绘线性 SVG，不加 emoji。
- 所有文案走 `tr()`，补 `web/src/i18n/en.ts` / `ja.ts`；`npm --prefix web run typecheck` 会查。
- 说话高亮环用强调色，静音角标用危险色；强调色实底上不要再放可读文字（D417 的教训）。

## 8. 边界与失败

| 场景 | 行为 |
| --- | --- |
| 对方离线 | 1:1 立即失败「对方不在线」；群通话不邀请离线成员 |
| 对方忙线 | 自动回 `busy`，来电方显示「正在通话中」 |
| 对方勿扰 | 不响铃，本机弹通知；来电方显示「对方勿扰」 |
| 30 秒不接 | `missed`，双方历史各写一条 |
| 被叫拒绝 | `declined`，呼叫方停止响铃 |
| 主持人挂断 | 结束全员，所有人回会话列表，历史写 `ended` |
| 主持人关标签页 | SFU 继续，主持人标「已离开」；没有主持人权限，直到重进 |
| 主持人进程崩溃 / 机器睡眠 | 所有参与者 ICE 断开，10 秒后显示「通话已中断」；各 peer 写 `ended(reason:"interrupted")`；主持人重启后按 §6.2 对账 |
| 参与者掉线 | SFU 15 秒后移除，其他人看到「X 已离开」；掉线者 30 秒内可用同一 token 重连 |
| 刷新页面 | 从 `sessionStorage` 读 callId/token 自动重连；独立 `/peer` 页刷新同理 |
| 多标签 | 先接的标签赢；其他标签收到 `busy`，提示「通话已在另一标签接听」 |
| 旧版本 | 没有 `call-v1` capability：按钮禁用，群邀请跳过 |
| 页面不是 localhost | `navigator.mediaDevices` 在非安全上下文不存在，通话按钮禁用并提示「请用 127.0.0.1 打开」 |
| 隧道 / 公网 HTTPS | 页面是 HTTPS 而 peer 是 HTTP，混合内容被浏览器拦；通话不支持隧道，只支持局域网 |
| 只读群 / 自聊 | 不显示通话入口 |
| 发起者 Wi-Fi | 确认框里提示「无线发起 50 人通话可能卡顿」，允许继续 |
| 共享者共享系统声音且外放 | 提示戴耳机，否则会把别人的声音再传回去 |
| 共享中第二个人点共享 | 回 409「有人正在共享」，等主持人停止或对方结束 |

## 9. 实施阶段

每一阶段一个 PR，前一个合了再开下一个；不在 main 上改。

### 阶段 1（本 PR）：设计文档

- `docs/peer-call.md`（本文）、`GLOSSARY.md` 术语、`docs/DECISIONS.md` D552。
- 不改代码。

### 阶段 2：peer 通话核心 + 1:1

- `peer/src/call/{types,service,token,http,wire}.ts`：会话、token、邀请、接受 / 拒绝 / 取消、历史条目、capability、限流。
- `peer/src/http.ts` 早期转调 `call/http.ts`；`peer/src/discovery.ts` 加 capability；`peer/src/history.ts` 加 kind；`peer/src/messages.ts` 加三种 wire kind。
- `bridge/src/peer.ts` 传 `PI_BRIDGE_PORT`；`bridge/src/index.ts` 加 `/api/peer/call/push`（校验 `PI_BRIDGE_TOKEN`）并 `broadcast`；`PeerHost` 加 accept/decline/state 转调。
- `web/src/peer/call.ts` + `call-ui.ts`：1:1 P2P、来电、通话界面、历史卡片；`web/src/peer/main.ts` 只做转调。
- `web/src/peer-call-host.ts` + `web/src/app.ts`：主页面来电横幅、浮条、iframe 保活。
- 测试：`peer/tests/call-unit.mjs`（token / 邀请 / 超时 / 拒绝 / 勿扰 / capability / 历史折叠）、`probes/peer-call.mjs`（两页假麦克风接通、静音、挂断、浮条、历史卡片）。

### 阶段 3：群通话 SFU

- `peer/src/call/sfu.ts` + `audio-level.ts`：werift PC、11 条 m-line、最响 6 路、roster、心跳、重连、主持人控制。
- 群通话 UI：头像墙、说话高亮、主持人菜单、群卡片加入。
- 测试：`peer/tests/call-sfu.mjs`（6 客户端 CI 冒烟）、`peer/tests/call-load.mjs`（50 客户端**纯音频**手动压测，不进 CI）、`probes/peer-call-group.mjs`。
- **门禁**：50 客户端纯音频压测通过才允许合入；不过就把数字带回来重新定上限。

### 阶段 4：屏幕共享

- 1:1 与群的 `getDisplayMedia`、预协商 track、`replaceTrack`、系统声音、自适应码率、共享者 UI。
- 先做 10 接收端 spike 验证 werift 能否把远端 track 转给多个 sender 而不重编码；不行就改手工 RTP 转发（见 §5.5）。
- 测试：`probes/peer-call-share.mjs`（Chromium `--auto-select-desktop-capture-source`，断言收到视频帧、停止后 track mute、第二个人共享被拒、主持人强制停止）。
- **门禁**：10 接收端 spike + 50 客户端「音频 + 720p15 共享」压测通过才允许合入。

### 阶段 5：打磨

- 刷新重连、多标签、勿扰、忙线、30 秒超时、主持人崩溃对账、50 人 UI、150% 字号探针、i18n 补全、文档更新。

## 10. 测试计划

- **单元**：token 过期 / 换 nodeId / 重放；邀请 fan-out；超时；拒绝；勿扰；忙线；capability 过滤；历史折叠；限流；50 人上限。
- **SFU 单元**：6 路选择（含 hangover 与抢占）、音量排序、静音剔除、共享切换、roster 增删。
- **压测（阶段 3）**：50 个 werift 客户端，每人 32kbps 纯音频；量发起者 CPU、内存、出口码率（目标约 10Mbps）、丢包、端到端延迟。目标 CPU < 60%、丢包 < 0.1%。
- **压测（阶段 4）**：50 个 werift 客户端，每人 32kbps 音频 + 1 路 720p15 共享视频；量发起者 CPU、内存、出口码率（目标约 73.5Mbps + 10Mbps）、丢包、端到端延迟。目标 CPU < 60%、丢包 < 0.1%。
- **探针**：
  - `probes/peer-call.mjs`：两页接通、音频 track、静音、挂断、历史卡片、浮条。
  - `probes/peer-call-group.mjs`：群卡片、三人进会、最响 6 路、主持人全员静音、主持人挂断。
  - `probes/peer-call-share.mjs`：共享视频帧、系统声音、自适应档位、强制停止。
  - `probes/peer-call-layout.mjs`：100% / 150% 字号、窄版、浮条不挡输入框。
- **手动**：两台真机（有线 + Wi-Fi）、Windows 防火墙首次提示、勿扰、多标签、刷新、主持人关标签、主持人杀进程。
- **回归**：`npm run lint`、`npm --prefix web run typecheck`、`npm run size-budget`、现有 peer 探针。

## 11. 不做 / 以后

- 摄像头视频、录制、通话转移、语音留言、通话中文字聊天（先用群聊）、设备选择（先用系统默认）、TURN、跨网段 / 公网、移动端、共享时远程控制。
- 如果以后要跨网段，先引入 TURN（或外部 SFU），那是另一个设计。

## 12. 名词

见 `GLOSSARY.md` 的「语音通话」「群通话」「会议卡片」「通话主机」「通话令牌」「共享屏幕」「最响 6 路」「通话浮条」。决定与理由见 D552。
