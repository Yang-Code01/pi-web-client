# 中八实时帧（#943）

滚球阶段房主 peer 以 60Hz 推 NDJSON 帧，桥 `/peer-ws` 转成 `gameFrame`，客人用最近两帧插值。帧不落盘、不进聊天历史，也不是权威状态。

## 帧率

- 默认 60Hz；低配回退 30Hz。
- 开桌时读环境变量 `PI_BILLIARDS_FRAME_HZ=30`（`peer/src/index.ts` → `BilliardsService` → `BilliardsFrames`）。
- 代码里 `frames.setHz(30)` 可运行时切到 30Hz；目前产品只在开桌时按 env 固定。
