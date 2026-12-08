# 中八实时帧（#943）

滚球阶段房主 peer 以 60Hz 推 NDJSON 帧，桥 `/peer-ws` 转成 `gameFrame`，客人用最近两帧插值。帧不落盘、不进聊天历史，也不是权威状态。

## 帧率

- 默认 60Hz；低配回退 30Hz。
- 开桌时读环境变量 `PI_BILLIARDS_FRAME_HZ=30`（`peer/src/index.ts` → `BilliardsService` → `BilliardsFrames`）。
- 代码里 `frames.setHz(30)` 可运行时切到 30Hz；目前产品只在开桌时按 env 固定。

## AI（#944）

`peer/src/game/billiards/ai.ts` 只做几何规划，确定性、单档：找合法目标 → 找袋口 → 幽灵球 → 白球→幽灵点 / 目标球→袋口两条路径 → 按距离与切角估力度。零塞、零杆角。

看不到进球线就安全球：先找直线没被挡的最近合法目标；全被挡就打一库（镜像按**球心**碰库的位置算，薄切 1.7R 避免白球跟球进袋）；连一库都没有就 `target: null`，`playBilliardsAiTurn` 会朝最近合法目标轻推 0.3 力度，不空转到 60 秒球钟。电脑和人类走同一套 `aim / call / shoot` 门；人机桌固定 1 号座「电脑」，不接邀请。

细节与代价见 `D547`。

## 托管 / 离线（#945）

好友对局里，一座 **45 秒**没有任何请求（`state` 轮询也算，口径同 D510）就进托管：房主那台 peer 用电脑那一套（`playBilliardsAiTurn`，先摆自由球再 aim/call/shoot，思考 1 秒）替**当前该出杆的那一座**打，规则不变。

- 快照里能看见：`seats[].online` 与 `hostTakeover`（被托管的座位号，结算后为 `null`）；页面写「乙（离线）」与「乙 离线，房主托管这一杆」。
- **任何恢复请求立刻交还**：页面重新轮询、出杆、或带 T3 的座位口令 `join` 回原座，托管当场取消（`heartbeat()` → `clearTakeover()`）。断线重连回原座、离开判负、关桌 410 这些语义都没改。
- **和 60 秒球钟的先后**：`tick()` 在瞄准/摆球阶段也烧球钟，单次最多补 5 秒；在线但一直不出杆的人 60 秒时由 table 的 0.12 力度轻推，离线 45 秒由房主托管，谁先到按谁。
- 托管只在联机桌（两座、非人机桌）跑；练习桌与人机桌的电脑座永远 `online`。

细节与代价见 `D548`；测试 `peer/test/billiards-match.test.ts`、`billiards-remote.test.ts`，探针 `probes/billiards-match.mjs` 第 5b/5c 段。

## 战绩与聊天成绩（#946）

- **落盘**：`statePath("game","billiards-scores.json")`（`BilliardsService({ scorePath })` 可换），与斗地主的 `game/scores.json` 分开两个文件。册子结构 `{ nodeId, wins, losses, recent(20), updatedAt, seen(100) }`，按 `host:tableId:roundId` 去重，和 D510 的 `ScoreStore` 同一套幂等做法。
- **什么时候记**：整场打完（一方先到 2 局）、一方离开、房主关桌。练习台（单人）**不计**；人机桌算（电脑那一座不记）。房主主动关桌 / 离开 = 这一场判负（`reason: "abandon"`）。
- **接口**：`GET /api/peer/billiards/scores`（页面 → 桥 → 本机 peer `/game/billiards/scores`），返回 `{ nodeId, wins, losses, recent, updatedAt, me }`。胜率与「最近 10 场」由页面算（SPEC §2.6）。不进局域网口：客人读的是自己这一台的账本。
- **聊天帧**：结算时同时给对手投一条 `gameResult`，`kind:"billiards"`，带 `winner / seat / seatNames / score / reason`，**故意不带 `delta`**。旧客户端的 `normalizeResult` 见到非 `doudizhu` 的 kind 直接返回 null，于是只显示这帧的 `text`（`中八成绩：你输给 甲（对手离开）`）。同一场发给两个座位的正文不同（主客按 `seat` 换）。
- **来路**：客人这台只认「自己坐过那张桌（内存里最近 4 张）+ 发件人就是那桌房主」的成绩，重投按 `roundId` 去重（评审 #10）。
- **页面**：中八大厅的「战绩」块（胜 / 负 / 局数 / 胜率 + 最近 10 场；两秒内不重复拉、失败保留旧内容）；聊天里的结果卡在 `web/src/peer/billiards-result-card.ts`；离开 / 关桌的场不报比分，只写原因。

细节与取舍见 `D549`。

## 收尾与验收（#947）

T8 收的是「能验收」：i18n 无缺键、三套主题与 150% 字号在 480×300 / 320×240 下不溢出、音效跟声音开关走、一个总探针把双视角 / 拖拽出杆 / 自由球 / 指袋 / 结算 / 断线托管串起来。取舍见 `D550`。

- **音效**（`web/src/peer/billiards-sound.ts`）：订阅快照事件，不逐帧、也不逐次碰撞 —— 新 `rack:shot` 且 `phase === "rolling"` 响出杆；首次看到 `snapshot.result` 按 `potted.length` 响落袋（最多 4 声）或犯规；`state.result` 首次出现响胜 / 负。合成在 `web/src/peer/game-sfx.ts`（WebAudio、无音频资源）：`billiardsCue(power)` / `billiardsPocket(count)` / `billiardsFoul()`，沿用 `Sfx` 的 `peer.gameSfx` 开关（默认关，D514），面板顶栏 🔊 / 🔇 即时切换并记住。**不做碰球 / 碰库逐次声**：`gameFrame` 只带位置、没有碰撞事件，靠位移猜出来的声音是假细节。
- **布局**：`.bl-panel` 里 `hidden` 必须压过作者的 `display:flex`（`.bl-panel > [hidden] { display: none }`），否则大厅与球桌同时显示、球桌被挤到窗口外。面板高度 ≤320px 进紧凑档（收 padding / gap、工具栏与控件单行、隐藏座位行与力度提示、旋转盘 60→40px）；≤170px 再收掉标题。**480×300 下台面仍有 ≥120px 高**（`probes/billiards-practice.mjs` 第 2 段守着）。旋转盘尺寸由 CSS 定、`paintSpin()` 按 `clientWidth` 重画，避免 60px 像素图被拉伸。
- **总探针** `node probes/billiards.mjs`：先跑三个既有探针（practice / match / ai，任一非零退出即失败），再用精简场景验开桌 → 拖拽出杆（`shoot` + 出杆声）→ 静音后仍能出杆且不响 → 三主题 × 100% / 150% × 480×300、mac-midnight × 150% × 320×240 的溢出与截图。`PI_BILLIARDS_ENGINE=firefox` 换引擎（子探针仍用默认 chromium；配 `PI_BILLIARDS_SKIP_CHILDREN=1` 只跑精简场景）。
- **截图**（`.scratch/` 已忽略）：`.scratch/billiards/acceptance/<engine>/01-<theme>-100-480.png`、`02-150-<theme>-150-480.png`、`03-narrow-150-mac-midnight-150-320.png`；子探针自己的图在 `.scratch/billiards-{practice,match,ai}/`。
- **辅助与输入**：顶栏「辅助」开关瞄准虚线与幽灵球（默认开，只影响本机视角）；拖杆时力度条按 `aim.power` 填充；球桌聚焦后 ←→ 微调 0.5°、空格出杆，瞄准角每 120ms 回写服务端，60 秒球钟按它轻推。细节见 `D551`。

- **两浏览器**：chromium 跑完四个探针全绿；firefox 跑精简场景（`PI_BILLIARDS_SKIP_CHILDREN=1 PI_BILLIARDS_ENGINE=firefox`）全绿，三主题 / 150% / 窄版底栏都在窗口内，没有引擎专属 CSS 问题。
