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
