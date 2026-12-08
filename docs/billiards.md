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
- **和 60 秒球钟的先后**：联机路径上球钟只在**滚球**时间里走（`advance()` 只在 `rolling` 阶段被调用），瞄准/摆球阶段不烧，所以「人不动」总是先到 45 秒这一档；球钟只在滚球时先到，那时按球钟（0.12 力度轻推一杆）。
- 托管只在联机桌（两座、非人机桌）跑；练习桌与人机桌的电脑座永远 `online`。

细节与代价见 `D548`；测试 `peer/test/billiards-match.test.ts`、`billiards-remote.test.ts`，探针 `probes/billiards-match.mjs` 第 5b/5c 段。
