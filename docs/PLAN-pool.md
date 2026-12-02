# 规格：内网通里的中式八球（桌球）

> 状态：已定稿待实现（2026-12-02）。决策编号见 `docs/DECISIONS.md` 的 D501–D505；术语见 `GLOSSARY.md` 的「桌球」一组。
> 这份文档是**唯一口径**：规则编号、字段名、端点名、参数名都以此为据。与某家球会的规则文本冲突时，以本文的表为准。

## 0 一句话

在内网通「游戏」页加第二张卡「桌球」：开一张球桌、把邀请卡发到某个人或某个群，两台机器打中式八球（1v1，可选一盘或三盘两胜），拿到卡但没座位的人可以围观。权威状态在**开桌那台机器的 peer 进程内存**里；页面永远只跟本机桥说话。

## 1 不在这一版里

- 跳球、擦杆（皮头）、球杆外观、三维视角
- 观众聊天、观众表情、观众席位上限以外的排队
- 手机 / 平板这类**纯触屏设备**上的游戏（入口、球桌、卡上的「加入」按钮都不出现，见 §16）
- 排行榜、服务端仲裁、跨桌匹配
- 与斗地主共用一套「游戏桌」壳（合并 PR #835 时再做，见 §19）

## 2 术语

| 词 | 意思 | 不要用 |
| --- | --- | --- |
| **台面** | 球桌的**内沿矩形**：2540 × 1270 mm（9 尺），坐标系原点在左上内角，x 向右、y 向下，单位 mm | 「桌面」（那是牌桌的） |
| **球** | 16 颗：`0` 白球、`1`–`7` 全色、`8` 黑、`9`–`15` 花色 | |
| **白球 / 母球** | `id = 0` 那颗，只有它可以被摆与被打 | 统一叫**白球** |
| **目标球** | 白球以外在台上的球 | 「子球」 |
| **分球** | 开球后按第一颗合法进袋的球定下的两组：`solid`（1–7）/ `stripe`（9–15） | 「花色」「小/大号」 |
| **8 号球** | 清完自己那组之后才能打的胜负球 | |
| **开球线** | `x = 635 mm` 那条线；**手中球**时可放区是 `x ≤ 635` | |
| **置球点** | `(1905, 635)`，三角框顶角所在点；8 号球在开球重摆时回到这里 | 「顶点」「脚点」 |
| **手中球** | 对方犯规后你获得的状态：白球可放到台面任意合法位置（开球时受开球线限制） | **「自由球」**（那是斯诺克的意思）、「手里球」 |
| **指袋** | 打 8 号球前必须先点一个袋口，进别的袋算输 | 「指定球」 |
| **一杆** | 一次出杆（从击球到所有球静止） | 「一步」 |
| **一轮** | 一次轮到某人，**可能包含连续多杆**（进球续杆）；犯规或不进球才换人 | 「回合」（本仓库不用「回合」） |
| **一盘** | 从开球到一方打进 8 号球定胜负 | **「局」**（台球里「局」常指整场，本仓库不用） |
| **一场** | 一盘或三盘两胜；记在房间态的比分就是这一场 | 「一局」「match」 |
| **犯规** | §10 那张判定表里标「犯规」的情形，后果统一是「换人 + 对手手中球 + 自己连续犯规 +1」 | |
| **托管** | 连续三次犯规/超时之后，座位由最简 AI 代打 | |
| **观战** | 拿到邀请卡但没有座位的人只读看台，最多 4 人 | 「旁观」 |
| **桌号 / 桌令牌** | 4 位数字 / 16 位十六进制，与斗地主同一副形状（D490 的卡能同时装两个游戏） | 「邀请码」 |
| **邀请卡** | 聊天线程里那条 `kind:"text"` + `game:{kind:"pool",…}` 的消息 | |

## 3 常量

```ts
TABLE_W = 2540; TABLE_H = 1270;   // 台面内沿（mm）
BALL_R  = 28.575;                 // 球半径（球径 57.15）
HEAD_STRING_X = 635;              // 开球线
FOOT_SPOT = { x: 1905, y: 635 };  // 置球点
POCKETS = [                       // 6 个袋口中心 + 进袋判定半径
  { x: 0,    y: 0,    r: 45, id: "tl" }, { x: 1270, y: 0,    r: 50, id: "tm" },
  { x: 2540, y: 0,    r: 45, id: "tr" }, { x: 0,    y: 1270, r: 45, id: "bl" },
  { x: 1270, y: 1270, r: 50, id: "bm" }, { x: 2540, y: 1270, r: 45, id: "br" },
];
TURN_MS = 45_000;      // 一轮的思考时间
OFFLINE_MS = 90_000;   // 这么久没有请求 = 掉线，释放座位
MAX_TIMEOUTS = 3;      // 连续超时/犯规到这个数就托管
MAX_WATCHERS = 4;
TABLE_ID_RE = /^\d{4}$/;  TOKEN_RE = /^[0-9a-f]{16}$/;
```

袋口只做「球心进圈即落袋」，**不做袋角碰撞**（球贴着袋口也不弹），所以进球比真台略容易 —— 调参面板里 `sinkR` 可以再收紧。

开球摆球：三角框顶角在置球点、朝开球端指，8 号球在第三排正中，两个底角一 `solid` 一 `stripe`，其余随意但**固定种子**（同一 `rackNo` 摆同一副，便于复现与 fixture）。

## 4 权威与通路

```
页面 → 本机桥 /api/peer/pool/* → 本机 peer /pool/* → 房主 peer /peer/pool/*
```

- 页面一次都不直连远端；局域网写入口的信任模型与 `/peer/inbox` 一致（来源地址 + 自报 `nodeId`）。
- 房主 = 开桌那台机器；桌只活在它的内存里，进程退出即散（与 D488 一致）。
- 页面读的永远是本机回环（`loopback` 判定同 `peer/src/http.ts`），跨机请求由本机 peer 出站。

## 5 状态机

`PoolTable`（`pool/src/table.ts`，不碰网络、不碰文件、不碰时钟；`tick(now)` 由外面的 500ms 定时器推）：

```ts
type Phase = "room" | "placing" | "aiming" | "settling" | "ended";

interface PoolTable {
  tableId: string; token: string;
  host: string; hostName: string;
  seats: [Seat|null, Seat|null];        // 2 个座位，绑 nodeId
  watchers: { nodeId: string; nickname: string; lastSeen: number }[];
  phase: Phase;
  rev: number;                          // 每次状态变化 +1
  rackId: string;                       // 本盘标识（幂等去重键之一）
  rackNo: number;                       // 第几盘（1 起）
  bestOf: 1 | 3;
  race: [number, number];               // 各赢几盘
  breaker: 0 | 1;                       // 本盘谁开球
  turn: 0 | 1;                          // 轮到谁
  balls: Ball[];                        // 16 颗（含已离台的）
  groups: [Group|null, Group|null];     // "solid" | "stripe" | null（开放台面）
  inHand: 0 | 1 | null;                 // 谁有手中球
  onBreak: boolean;                     // 本杆是开球（限制开球线）
  call: PocketId | null;                // 本杆指袋（只有打 8 号球时才要求）
  foulStreak: [number, number];         // 各自连续犯规次数
  deadlineAt: number;                   // 本轮的截止时刻（页面自己算剩余秒）
  lastShot: ShotReplay | null;          // 最近一杆的帧 + 事件（§9）
  result: RackResult | null;            // 本盘结果（ended 时）
  events: TableEvent[];                 // 表情 / 快捷语 / 座位变化，显示完就丢
  closed: boolean;
}
```

`phase` 的流转：

```
room ──两人都 ready──▶ placing ──出杆(带 cue)──▶ settling ──▶ aiming ──…
  ▲                        │                        │            │
  └────────本盘结束─────────┴────────犯规/未进球换人──┴────────────┘
ended（bestOf 打满）
```

- `placing`：本杆开始时白球需要摆（开球 / 手中球）。`aiming` 的球桌在接到 `shoot` 时若 `inHand` 非空或 `onBreak`，同样按 `placing` 校验 `cue`。
- 一杆在 `settling` 期间拒绝新的 `shoot`（返回 409 + 快照），页面播完帧才允许出杆。
- 一杆算完立刻回到 `aiming`（续杆）或换人后 `placing`（若对手拿到手中球）或 `aiming`。

## 6 座位、房间与赛制

- 开桌的人立刻坐 0 号位；第二个人坐 1 号位；再来的人当观众（§14）。
- 两人都 `ready` 才开第一盘；一盘结束（`ended`）后回 `room` 显示比分，再点 `ready` 开下一盘。
- `bestOf = 3` 时先赢两盘者 `ended`，比分显示「2 : 1」。
- **开球顺序**：第一盘房主（0 号位）开球；之后每盘由**上一盘输的人**开球。
- 掉线（90s 无请求）或托管到本盘结束的人释放座位，剩下的人回 `room`；有空位才允许再 invites / 开下一盘。
- 房主随时可关桌（二次确认）：局中关 = 本盘作废、对方弹「房主关桌了」；任何人在局中点「离开」= 本盘交给托管打完、座位立刻释放（与 D489 一致）。

## 7 一杆 = 一个离散动作

```ts
type PoolAction =
  | { kind: "ready"; on: boolean }
  | { kind: "shoot";
      cue?: { x: number; y: number };      // 只在 placing / inHand 时需要，其余必须缺省
      angle: number;                       // 弧度，0 = +x
      power: number;                       // 0.05 ~ 1
      spin: { fwd: number; side: number }; // 各 -1 ~ 1；fwd>0 跟杆、fwd<0 低杆
      call?: PocketId }                    // 打 8 号球时必填（"tl"|"tm"|"tr"|"bl"|"bm"|"br"）
  | { kind: "emote"; to: 0 | 1; id: string }
  | { kind: "quick"; id: string }
  | { kind: "leave" } | { kind: "close" };
```

**校验顺序**（`apply()` 里逐条，错就抛 `PoolError`，带 `status` 与 `snapshot`）：

1. `closed` → 410「这张桌已经散了」
2. 没有座位（观众）→ 403
3. 不是 `turn` → 409「还没轮到你」
4. `rev` 不等于当前 → 409 + 快照（页面重放一次，最多 4 次，同 #835）
5. `rackId` 不等于当前盘 → 409 + 快照
6. 同一 `(rackId, rev, seat)` 已经执行过 → 幂等返回快照（`applied` 集合）
7. `shoot` 且该摆白球：`cue` 必填、在可放区内（开球 → `x ≤ 635`，手中球 → 全台）、与所有在台球心距 ≥ `2·BALL_R + 0.5`、不出界；否则 409 + 快照（不消耗 rev）
8. `shoot` 且不该摆白球：`cue` 必须缺省或与当前白球位置差 < 0.5 mm；否则 409
9. 打 8 号球（`groups[seat]` 已清完）而没有 `call` → 409「打 8 号球要先指袋」
10. 不打 8 号球却给了 `call` → 忽略（不报错）
11. `power` / `spin` / `angle` 越界或非有限数 → 400

**为什么把摆位并进出杆**：犯规后的手中球与开球线都是玩家拖一下的事，单开一个 act 会让 rev 多动一次、页面多一次轮询、对手在拖动过程中看到白球乱跳。并进来之后「rev 只为一件事动一次」，而对手看到白球换位的那一刻就是出杆的那一刻 —— 台球里本来就是这样的。

## 8 物理内核（`pool/src/physics.ts`）

球在台面上**始终贴地**，所以不需要三维姿态：每颗球只有三组量。

```ts
interface BallState {
  id: number;
  x: number; y: number;        // 球心（mm）
  vx: number; vy: number;      // 球心速度（mm/s）
  u: number;                   // 滑转量：沿 v 的 v − rω（>0 前滑，<0 后滑）
  s: number;                   // 侧旋（绕竖直轴，无量纲）
  onTable: boolean;
}
```

**步进**：固定 `dt = 1/480 s`，每步先求本步内**最早**的接触（球球 / 库边 / 袋口），推进到那个时刻、解算、再继续 —— 这样「第一个碰撞是谁」是精确的，不靠步末重叠判定，事件流才可信。一杆最长虚拟时间 20 s（9600 步 × 16 球，实测个位数毫秒）。

**静止判据**：所有球 `|v| < 5 mm/s` 且 `|u| < 5 mm/s` 连续 10 步。

**摩擦与旋转**：

- 滑动阶段（`u ≠ 0`）：库仑摩擦把 `u` 拉向 0，同时反过来加减 `v`（这就是拉杆 / 跟杆的来源）。
- 滚动阶段（`u = 0`）：滚动阻力让 `|v|` 指数衰减。
- `s` 独立指数衰减（`spin_decay`）。

**碰撞**：

- 球球（等质量）：沿法向恢复 `e_bb`，切向由 `u` 与 `s` 产生 throw（目标球方向偏 `k_throw · s`）。
- 库边：法向恢复 `e_c`，切向摩擦 `μ_c`；`s` 给切向速度 `k_cushion · s` 并改变反弹角。
- 入袋：球心到袋口中心距离 < `sinkR` 即落袋，立刻 `onTable = false` 并停止参与碰撞。
- 出杆：`v0 = 600 + 6400 · power`（mm/s，0.6–7.0 m/s）；`u0 = k_fwd · spin.fwd · v0`；`s0 = spin.side`。

**参数表**（全部可调，见 §8.2）：

| 参数 | 默认 | 管什么 |
| --- | --- | --- |
| `muSlide` | 0.20 | 滑转摩擦：拉杆/跟杆能撑多远 |
| `muRoll` | 0.01 | 滚动摩擦：滚多远 |
| `eBall` | 0.95 | 球球恢复 |
| `eCushion` | 0.75 | 库边法向恢复 |
| `muCushion` | 0.20 | 库边切向摩擦 |
| `kThrow` | 0.02 | 侧旋 → 目标球偏向 |
| `kCushion` | 0.35 | 侧旋 → 库边切向速度 |
| `kFwd` | 0.60 | 前后旋 → 初始滑转量 |
| `spinDecay` | 1.2 /s | 侧旋衰减 |
| `sinkR` | 45 / 50 mm | 进袋判定半径（角袋 / 中袋） |

### 8.1 事件流（规则层唯一的输入）

```ts
type ShotEvent =
  | { t: number; type: "hit"; a: number; b: number }      // 球-球，按发生顺序
  | { t: number; type: "cushion"; ball: number }          // 球-库（含袋角外的库段）
  | { t: number; type: "pot"; ball: number; pocket: PocketId }
  | { t: number; type: "stop" };
```

规则层只看四件事：**第一个 `hit` 里有没有白球、白球先碰到谁**；**白球碰球之后（首个 hit 之后）有没有 `pot` 或 `cushion`**；**进了哪些球**；**白球有没有 `pot`**。所有犯规判定都落在这四件事上 —— 所以物理层必须吐事件，不能只吐最终球位。

### 8.2 调参面板

`/peer.html?tune=1`（只有回环、只有开发用；不放进游戏页，避免变成要给玩家维护的功能）：

- 摆球（点一下放一颗、拖一下挪位置）、清台、按 §3 摆标准开局
- 十个参数各一根滑杆，改完立刻生效
- 出杆（角度 / 力度 / 塞），画轨迹残影与最终停位
- **「存为基准杆」**：导出 `{ balls, shot, expect }`，`expect` 是母球停位、进袋球集合、首个 hit 的球号；导出的 JSON 直接进 `pool/test/fixtures/*.json`，由 `physics.test.ts` 逐条回归

## 9 帧格式与回放

```ts
interface ShotReplay {
  rev: number;            // 这一杆执行前的 rev
  rackId: string;
  durMs: number;          // 虚拟时长
  fps: 30;
  /**
   * 每帧 16 颗球 × 2 个 int16（x、y，量化 0.1 mm，差值编码）；已离台的球写 -32768。
   * 整段 base64。240 帧 ≈ 20 KB。
   */
  frames: string;
  events: ShotEvent[];    // 与帧同一时间轴，页面用来对齐音效/文案
}
```

- 30 fps 关键帧，页面线性插值；一杆超过 20 s 时只留每 3 帧一帧（`fps` 同时改 10）。
- `lastShot` 只活在内存里，**不进快照落盘**；但它**进 state 快照**（§9.1）。
- **不画球面旋转**：帧里只有位置。

### 9.1 落后与刷新

`state.lastShot` 里带着最近一杆。页面逻辑：

- `lastShot.rev > 已播过的 rev` → 播一遍帧，播完才允许出杆
- 出杆者本地先画「白球到击球点」（乐观回显），300 ms 内被服务端 state 覆盖
- 409 带快照回来 → 用快照的 `lastShot` 重放，最多 4 次（同 #835 的教训：三人同时点会连挤两次）

## 10 规则判定表（`pool/src/rules.ts`，纯函数）

输入：`balls`（打前）、`groups`、`seat`（本杆是谁打）、`call`、事件流。输出：`{ foul?, lose?, potted: number[], continue: boolean, nextGroups }`。

| # | 情形 | 判定 |
| --- | --- | --- |
| R1 | 白球进袋 | 犯规 |
| R2 | 白球一个球都没碰到（空杆） | 犯规 |
| R3 | 白球先碰到的不是自己组的球（开放台面时先碰 8 号） | 犯规 |
| R4 | 白球碰到球之后，既没有球进袋、也没有球碰库 | 犯规 |
| R5 | 8 号球在自己组未清完时进袋 | **本盘输** |
| R6 | 打 8 号球时进的是非 `call` 的袋 | **本盘输** |
| R7 | 打 8 号球时白球与 8 号同进 | **本盘输** |
| R8 | 不犯规、且进了自己组的球 | **续杆**（同一轮再打一杆） |
| R9 | 不犯规、但只进了对方组的球或没进球 | 换人（不算犯规） |
| R10 | 犯规 | 换人 + 对手**手中球** + 自己 `foulStreak +1`、对方清零 |
| R11 | `foulStreak` 达到 3 | **本盘输**（连续三次犯规判负） |
| R12 | 开球：白球没碰到球 / 没有球进袋且没有球碰库 | 犯规，白球放回开球线后重开（`breaker` 不变） |
| R13 | 开球时 8 号球进袋 | 8 号球重置于置球点（被占则沿中轴向后最近空位），其余照 R8/R9 判 |
| R14 | 开放台面：开球后第一颗合法进袋的非 8 号球定组（同杆进两颗不同类型时按事件顺序取第一颗） | 定组 |

**犯规不消耗「这一杆」的进球**：犯规时若同时进了自己的球，球留在袋里、不摆回（与通行规则一致），只是换人。

## 11 时间、掉线、托管

- `deadlineAt = 换到某人那一刻 + 45 s`。页面自己算剩余秒数（三台机器的钟不用对齐）。
- 超时 = **空杆**：白球不动、不罚手中球、`foulStreak +1`、换人。**为什么不是罚手中球**：挂着的人每 45 秒白送对手一个手中球会让局面崩，而空杆已经足够惩罚。
- `foulStreak` 达到 3 → 本盘剩下的部分**托管**（不是判负；判负只给 R11 的连续犯规，超时不算犯规，只算 `foulStreak` 的「不活跃计数」）。
  - 实现上超时与犯规各记一个计数，任何一个到 3 都进托管；连续犯规判负只看犯规那个。
- 托管 AI：`ghost ball` —— 对自己组里每一颗球、每个袋口算「目标球到袋口的连线反向延长 2r」，选第一个白球能直线到达且路径干净的；力度按距离给；不做走位、不做防守、不拆自己组以外的球。打不进就换人。
- 90 s 没有请求 → 掉线：释放座位、`rev + 1`、剩下的人回 `room`。

## 12 端点

**局域网**（`peer/src/pool/http.ts`，与 `/peer/inbox` 同信任模型）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/peer/pool/join` | body `{tableId, token, nodeId, nickname}` → `{state, seat: 0\|1\|null}`。令牌不对 → 403；桌号不认识 → 404；已散 → 410。**满座不是错误**：`seat: null` 就是观众 |
| GET | `/peer/pool/state?tableId&token&nodeId` | `{state}`；同样 403/404/410 |
| POST | `/peer/pool/act` | body `{tableId, token, nodeId, act, rev, rackId}` → `{state}`；409 带 `state` |

**回环**（只给本机页面，非 loopback → 403）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/pool/open` | `{bestOf}` → `{tableId, token, host}` |
| POST | `/pool/invite` | `{to: string[]}` → `{ok, sent}`；正文「XXX 邀请你来打桌球」 |
| POST | `/pool/join` | `{tableId, token}` → `{state, seat}`，本机 peer 去远端 join |
| GET | `/pool/state` | 本机当前所在的桌（房主就是自己的桌、客人就是远端那张）→ `{state}`；没在桌上 → `{state: null}` |
| POST | `/pool/act` | `{act, rev, rackId}` |
| POST | `/pool/leave` / `/pool/close` | |
| GET | `/pool/scores` | §13 |

**桥**：`/api/peer/pool/*` → 本机 peer 的同名回环端点（转口照 `bridge/src/peer-game.ts` 的样式；409 要把 `state` 原样带回去，别只留 `error`）。

## 13 邀请卡与成绩

**卡**（借 `kind:"text"`，与 D490 同一原则：老版本收到只当一条普通文本，不会 400）：

```jsonc
{
  "kind": "text",
  "text": "阿秋 邀请你来打桌球",
  "game": { "kind": "pool", "tableId": "1234", "token": "0123456789abcdef",
            "host": "<nodeId>", "hostName": "阿秋" }
}
```

`game.kind` 缺失时按 `ddz` 解释（合并 #835 之后两边共用这一个字段）。卡上只有一颗「加入」：拿到卡的人点它 → 本机 `POST /pool/join` → 有座位就坐、没座位就观战；409/410 就地变灰写明原因。

**成绩**：`~/.pi-peer/pool/scores.json`

```ts
interface PoolScores {
  nodeId: string;
  racks: { win: number; lose: number };
  streak: number;                       // 正 = 连胜、负 = 连败
  matches: {                            // 最近 20 场
    at: number; tableId: string; rackKey: string;
    win: boolean; bestOf: 1 | 3; score: [number, number]; opponent: string;
  }[];
}
```

按**盘**记胜负与连胜，按**场**记一条 `matches`（去重键 `tableId:rackKey`）。成绩由房主在每盘结束投递给两人（`kind:"text"` + `gameResult:{kind:"pool", …}`），各机 peer 自己落盘 —— 与 D490 同一路。

## 14 观战

- 有令牌但两个座位都有人 → 观众；`MAX_WATCHERS = 4`；超出 → 409「看的人满了」。
- 观众只读：`GET /pool/state` 500 ms 一轮，不进 `rev`、不进托管、不算掉线、不写成绩。
- state 里观众只带 `{nodeId, nickname}`；台面上挂一颗「2 人观战中」。
- 观众同样能看 `lastShot` 的重放（这正是「快照带最近一杆」的收益）。

## 15 前端（`web/src/peer/pool/`）

- `pool-page.ts`：游戏页里的「桌球」卡与入口接线（Host 接口模式，照 `notesheet.ts` / `sheet-host.ts`）
- `pool-room.ts`：房间态（两个座位、比分、赛制、邀请、准备、观众头像）
- `pool-table.ts`：球桌——轮询、状态机投影、帧回放、出杆提交
- `pool-render.ts`：canvas 绘制
- `pool-aim.ts`：输入与瞄准
- `pool.css`

### 15.1 投影（伪 3D）

台面按一个**固定的梯形投影**画（库边有厚度、远端窄一点），实现成两个唯一入口：

```ts
project(p: { x: number; y: number }): { sx: number; sy: number };
unproject(p: { sx: number; sy: number }): { x: number; y: number };
```

- 内部是一段单应变换（8 个系数，算一次常驻）；**没有相机移动、没有缩放**，所以 `unproject(project(p))` 必须逐点回到 `p`（单测断这个）。
- 所有屏幕坐标（鼠标、探针断言）都经 `unproject` 变成台面坐标再进规则层；所有绘制都经 `project`。**别在别处手算这两个函数。**
- canvas 按 `devicePixelRatio` 缩放（不涉及 `#app` 的 `zoom`：内网通页不在 `#app` 里）。

### 15.2 绘制分层

台呢 → 袋口 → 球阴影（椭圆）→ 球（渐变圆 + 号码/条纹）→ 瞄准层（射线、ghost 圆）→ 回放层。

### 15.3 输入（只支持鼠标；手机不显示见 §16）

- 在白球附近按下 → 拖方向与力度（拖得越远力度越大，上限处显示满力）→ 松手出杆
- 手中球 / 开球：先拖白球到合法位置（非法位置实时变红且不可落）→ 再瞄准
- 打 8 号球：先点袋口（高亮），再瞄准
- 塞：白球旁一枚九宫格，点哪儿就是击球点
- 键盘：`←/→` 调角度 0.2°、`↑/↓` 调力度、`Shift` 加方向键调塞
- 辅助：瞄准射线 + 目标球 ghost 圆（默认开、可关，存 `localStorage.pi.pool.aim`）；完整预测线只在练习模式

### 15.4 轮询

可见时 500 ms `GET /pool/state`，`rev` 不变不重画；正在播帧或鼠标按着拖动时推迟重画（同 #835 的教训：500 ms 重画会换掉正在按的节点）。

## 16 可见性与开关

- **入口**：与 #835 同一个隐藏入口 —— 「我 → 更新公告」2 秒内连点 5 次 → 口令 `tcyqm` → `localStorage.peer.gameUnlocked = 1`。第 5 页「游戏」里只有一张「桌球」卡（#835 合并后会多一张「斗地主」）。
- **纯触屏设备不显示**：判据 `matchMedia("(pointer: coarse) and (hover: none)")` 为真时，导航里没有「游戏」项、球桌不渲染、卡上的「加入」按钮不出现（卡退化成普通文本）、点它也不跳转。带触屏的笔记本（同时有 hover）**仍然可以玩**。
  - 这个判据只写一处（`pool-playable.ts` 一个函数），入口、卡片、球桌、探针都读它。
- i18n：所有文案走 `tr("中文原文")`，`en.ts` / `ja.ts` 各补一条（`web/i18n-check.mjs` 会拦）。

## 17 验收

`probes/pool.mjs`（两份隔离 peer + 一个桥，照 `probes/dou-dizhu.mjs` 的形状）。

**协议段**

1. 开桌 → 4 位桌号 + 16 位令牌；`bestOf` 写进 state
2. 邀请卡落进对方聊天记录：`kind:"text"`、正文含「打桌球」、`game.kind === "pool"`
3. 加入 → `seat: 0/1`；第三人加入 → `seat: null` 且出现在 `watchers`
4. 第 5 个人加入 → 409
5. 开球摆白球到开球线外 → 409；摆到压球位置 → 409；合法位置 → 200
6. 不轮到的人 `act` → 409；`rev` 落后 → 409 且带快照；同一 `(rackId, rev, seat)` 重放 → 200 且 `rev` 不变
7. 打 8 号球不指袋 → 409；指袋后进错袋 → 本盘输
8. 一杆后 `lastShot.frames` 非空、`fps === 30`、`events` 里有 `hit`
9. 白球进袋 → 下一杆 `inHand` 是对手
10. 连续三次空杆 → 进托管；连续三次犯规 → 本盘输
11. 三盘两胜：`race` 到 2 就 `ended`
12. 关桌后别人 join → 410

**页面段**（Playwright，两台，`newContext({ locale: "zh-CN" })`）

13. 口令解锁 → 「游戏」页出现「桌球」卡
14. 开桌 → 房间态两个座位、比分 0 : 0
15. 邀请浮层 → 发给通讯录里一个人 → 对方收到卡 → 点「加入」进球桌
16. 两人 `ready` → 球摆好、白球在开球线后
17. 拖拽出杆 → 帧播放 → 球停下 → 换人
18. 指袋 UI：打 8 号球时点袋口高亮、不出杆时按钮禁用
19. 观众能看到球与回放、没有出杆按钮
20. 纯触屏上下文（`hasTouch: true, isMobile: true`）里导航没有「游戏」项
21. 没有脚本异常

截图：`.scratch/pool/shots/{room,table,aim,watch}.png`。

## 18 分批（一份 PR，三段 commit）

1. `pool/` 物理内核 + 事件流 + 单测 + 调参面板（无 UI、无端点也能跑）
2. 桌状态机 + 规则 + 端点 + 桥 + **单机练习页**（本地 peer 当房主，一个人能打）
3. 对战（座位 / 邀请卡 / 观战）+ 帧回放 + 成绩 + 房间态 + `probes/pool.mjs`

每一段自己站得住：第 1 段有单测，第 2 段能一个人打，第 3 段能两个人打。

## 19 风险与债

| 风险 | 缓解 |
| --- | --- |
| 完整刚体调参吃掉大头 | 参数表 + `?tune=1` 面板 + 基准杆 fixture 进单测 |
| 伪 3D 变换吃一遍所有坐标 | `project` / `unproject` 是唯一入口，单测断往返，探针量像素 |
| 一份 PR 做到能对战 = 体量与 #835 相当，评审很痛 | commit 分三段，可分段评审 |
| 与 #835 合并冲突 | 已知且集中：`peer/src/messages.ts` 的白名单、`peer/src/history.ts` 的 `Entry`、`bridge` 的转发表。合并时以 `game.kind` 分流 |

**记在账上的债**

- 桌球先用**独立命名空间** `/peer/pool/*`、`/pool/*`、`/api/peer/pool/*`；#835 合进来后统一改名（斗地主去 `/peer/game/ddz/*`），见 D505。
- #835 的文档用的 D488–D490 与 main 撞号；桌球占 **D501–D505**，#807 合进来时往上顺延。
- 术语统一成台球口径（「一盘」）之后，斗地主那边「一局」的文案与 GLOSSARY 定义要跟着改。
