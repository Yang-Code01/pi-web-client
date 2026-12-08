# 中八实时帧（#943）

滚球阶段房主 peer 以 60Hz 推 NDJSON 帧，桥 `/peer-ws` 转成 `gameFrame`，客人用最近两帧插值。帧不落盘、不进聊天历史，也不是权威状态。

## 帧率

- 默认 60Hz；低配回退 30Hz。
- 开桌时读环境变量 `PI_BILLIARDS_FRAME_HZ=30`（`peer/src/index.ts` → `BilliardsService` → `BilliardsFrames`）。
- 代码里 `frames.setHz(30)` 可运行时切到 30Hz；目前产品只在开桌时按 env 固定。

## AI（#944）

`peer/src/game/billiards/ai.ts` 只做几何规划，确定性、单档：找合法目标 → 找袋口 → 幽灵球 → 白球→幽灵点 / 目标球→袋口两条路径 → 按距离与切角估力度。零塞、零杆角。

看不到进球线就安全球：先找直线没被挡的最近合法目标；全被挡就打一库（镜像按**球心**碰库的位置算，薄切 1.7R 避免白球跟球进袋）；连一库都没有就 `target: null`，`playBilliardsAiTurn` 不出发。电脑和人类走同一套 `aim / call / shoot` 门；人机桌固定 1 号座「电脑」，不接邀请。

细节与代价见 `D547`。

## 托管 / 离线（#945）

好友对局里，一座 **45 秒**没有任何请求（`state` 轮询也算，口径同 D510）就进托管：房主那台 peer 用电脑那一套（`playBilliardsAiTurn`，先摆自由球再 aim/call/shoot，思考 1 秒）替**当前该出杆的那一座**打，规则不变。

- 快照里能看见：`seats[].online` 与 `hostTakeover`（被托管的座位号，结算后为 `null`）；页面写「乙（离线）」与「乙 离线，房主托管这一杆」。
- **任何恢复请求立刻交还**：页面重新轮询、出杆、或带 T3 的座位口令 `join` 回原座，托管当场取消（`heartbeat()` → `clearTakeover()`）。断线重连回原座、离开判负、关桌 410 这些语义都没改。
- **和 60 秒球钟的先后**：`tick()` 在瞄准/摆球阶段也烧球钟，单次最多补 5 秒；在线但一直不出杆的人 60 秒时由 table 的 0.12 力度轻推，离线 45 秒由房主托管，谁先到按谁。
- 托管只在联机桌（两座、非人机桌）跑；练习桌与人机桌的电脑座永远 `online`。

细节与代价见 `D548`；测试 `peer/test/billiards-match.test.ts`、`billiards-remote.test.ts`，探针 `probes/billiards-match.mjs` 第 5b/5c 段。## 战绩与聊天成绩（#946）

- **落盘**：`statePath("game","billiards-scores.json")`（`BilliardsService({ scorePath })` 可换），与斗地主的 `game/scores.json` 分开两个文件。册子结构 `{ nodeId, wins, losses, recent(20), updatedAt, seen(100) }`，按 `host:tableId:roundId` 去重，和 D510 的 `ScoreStore` 同一套幂等做法。
- **什么时候记**：整场打完（一方先到 2 局）、一方离开、房主关桌。练习台（单人）**不计**；人机桌算（电脑那一座不记）。房主主动关桌 / 离开 = 这一场判负（`reason: "abandon"`）。
- **接口**：`GET /api/peer/billiards/scores`（页面 → 桥 → 本机 peer `/game/billiards/scores`），返回 `{ nodeId, wins, losses, recent, updatedAt, me }`。胜率与「最近 10 场」由页面算（SPEC §2.6）。不进局域网口：客人读的是自己这一台的账本。
- **聊天帧**：结算时同时给对手投一条 `gameResult`，`kind:"billiards"`，带 `winner / seat / seatNames / score / reason`，**故意不带 `delta`**。旧客户端的 `normalizeResult` 见到非 `doudizhu` 的 kind 直接返回 null，于是只显示这帧的 `text`（`中八成绩：你输给 甲（对手离开）`）。同一场发给两个座位的正文不同（主客按 `seat` 换）。
- **来路**：客人这台只认「自己坐过那张桌（内存里最近 4 张）+ 发件人就是那桌房主」的成绩，重投按 `roundId` 去重（评审 #10）。
- **页面**：中八大厅的「战绩」块（胜 / 负 / 局数 / 胜率 + 最近 10 场；两秒内不重复拉、失败保留旧内容）；聊天里的结果卡在 `web/src/peer/billiards-result-card.ts`；离开 / 关桌的场不报比分，只写原因。

细节与取舍见 `D549`。