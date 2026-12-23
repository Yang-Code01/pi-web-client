# 让 AI 会话更快：耗时的根因与配套工具

分析对象是 2026-12-23 的 `codeReview` 会话（PR #1113，46m 15s 跨度 / 226 次工具调用 / 159 次模型请求）：

| 项 | 时长 | 占比 | 说明 |
| --- | --- | --- | --- |
| AI 活跃 | 46m 32s | 100% | 比跨度还多 17s，几乎没有人在等 |
| 模型 | 37m 46s | 81% | 纯生成 + 提交排队，不是仓库能直接改的 |
| 工具 | 8m 45s | 19% | 其中 bash 8m 26s（96%），`cd` 前缀 135 次 |
| 计划（todo） | 0s | 0% | 建了计划但 40 多次工具调用里几乎没更新 |
| 压缩 | 8 次 · 1 次失败 | — | 每次大段摘要重发原文，失败那次白烧一轮 |

按线索复盘后，能缩短的是三块：**工具等待（约 6m）**、**从会话行为看出的模型轮次浪费（约 6–10m）**、**桌面窗口/补丁返工**。
模型本身的 38m 不含截断/排队，这是不可控开销；目标是把它从 159 次请求压到 ~110–130 次（每轮别重读、别长推理），而不是改模型。

## 一、工具耗时：前 10 名里的根因

| 排名 | 耗时 | 操作 | 根因 | 省法 |
| --- | --- | --- | --- | --- |
| 1 | 2m 55s | `cd /f/temp-review-1113`：lint → format:check → typecheck 串行 | 在 `/tmp` 另开目录并 `npm install`，冷缓存跑全量 lint；三件事本可并行 | 用 `tools/worktree-add.mjs` 复用主检出 node_modules；`npm run typecheck` 并行；`eslint --cache` 二次快 |
| 2 | 47s | `vite build` | 纯评审没改前端也在 build | 评审时只跑 `tsc` / 定向检查，除非改了 web 才 build 且与检查并行 |
| 3 | 40s | bridge / web `npm run typecheck` | 根 `typecheck` 7 条命令串行，且只改了 2 个文件 | 定向 `npx tsc` 或直接 `tools/typecheck.mjs` 并行（见下） |
| 4 | 25s | `git ls-remote refs/pull/1113/*` + `gh api actions/runs` | 用询问式查询拼 PR 状态，网络几次往返 | `tools/pr-status.mjs` 一条 `gh pr view --json` 拿齐 |
| 5 | 22s | `git fetch origin main` + `merge-tree` | 网络慢，无超时保护 | 单次 fetch 加 `timeout 10`；PR 状态走 `pr-status` |
| 6 | 16s | 两次 `gh api check-runs` 逐条查 | PR 冲突（DIRTY）时 CI **根本不会跑**，查也白查 | `pr-status` 在 `mergeStateStatus=DIRTY` 时直接提示先解冲突 |
| 7 | 13s | `prettier --check` + `size-budget` + bridge typecheck 串行 | 可以同一回并行 | `tools/typecheck.mjs`；定向 prettier/eslint 同条命令并行跑 |
| 8 | 12s | `ln -s peer/node_modules` + 全量 eslint | 临时目录缺依赖要手工连 | `worktree-add.mjs` 自动连 root/web/bridge/peer 四个 |
| 9 | 9.3s | `git fetch origin main feat/scratch-shot` + `gh issue view 1111` | 两件无关的事串在一起还多一次 fetch | 同一轮并行；`gh issue view` 输出用 `--jq` 裁字段 |
| 10 | 8.9s | `tsc -p tsconfig.json`（bridge） | 与前面 web typecheck 重复 | 改动只涉及哪些包就只跑哪些包的 `tsc` |

按类型：bash 155 次 / 8m 26s；read 30 次 / 2.3s；ask_user_question 2 次 / 13s（等用户，正常）。
`cd` 前缀 cmd 135 次里有大量「一次 bash 只干一件事」——同一主题的 grep/sed/read 本可合一条命令。

失败记录里一半是「向成长文件打补丁」的返工：`cat > patch.mjs` 写完发现锚点不唯一 / 引号没转对，连改 `index-patch2/3/4.mjs` 四版；另一半是 `compress` 的超长摘要被拒，以及 `git worktree add --detach` 撞上已存在的目录或分支。
其中 `size-budget` 失败 4 次最贵：每轮都是「改 `index.ts` → 报超 → 删空行/挪函数 → `--tighten` → 再跑一次」，根因是改之前没看 `size-budget.json` 的预算，也没把新接线先放进独立模块。

## 二、模型轮次：会话行为里的浪费

- **压缩 8 次**：摘要里大段复述源码与工具原文，导致单块过长、重发成本高、其中一次直接失败。
  → 规则压缩到「事实 / 路径行号 / 结论 / 待办」，单块不超过 6,000 字符；超过 40 条消息就分成 2–3 块再压。
- **计划零耗时**：`todo` 建了 5 次，整条会话里却没有按状态机更新（面板显示「全 ○」），让用户以为没进度，也让自己丢了锚点。
  → 计划写在 `.scratch/<feature>/PLAN.md`（≤150 行），`todo` 每项一行、开始前标 `in_progress`、做完立刻 `completed`。
- **重复读/重复跑**：`scratch-shot.ts` 等 4 个文件各出现 2 次读取；同一条 `node -e` 补丁脚本跑 2 次（1s×2）；`subagent` 的 `status` 轮询 2 次，artifact 再整份读回。
  → 读过的文件不重读；等待用完成通知不轮询；subagent 只回 ≤40 行结论 + 证据路径，主会话不重读整份报告。
- **单回合长推理**：一轮里把批量的 200+ 行源码全部塞进思考再输出；机械核对轮（grep、校验、收尾）也在 high thinking。
  → 评审两轴与长计划派 subagent；机械核对时把 thinking 临时调低。
- **一回合只调一次 grep**：造成大量「定位」回合。把同一主题的 grep/sed/read 合并进一条 bash（`echo "=== ==="` 分隔），独立调用在同一条消息里并行发。

## 三、配套工具与规矩

| 工具 / 规矩 | 位置 | 用途 |
| --- | --- | --- |
| `node tools/worktree-add.mjs <branch>` | `tools/worktree-add.mjs` | 建 worktree + 调 `hooks-path` + 连 root/web/bridge/peer 的 node_modules；`--base <ref>` / `--dir <路径>` / `--no-deps` / `--detach <ref>`（纯评审用） |
| 并行 typecheck | `tools/typecheck.mjs`（`npm run typecheck`） | notices / spawn-hidden / bridge·peer·web tsc / size-budget / docs-check 七项并行，约等于最慢那条 |
| `eslint --cache` | `package.json` 的 `lint` | 二次全量 lint 快得多；`.eslintcache` 已进 `.gitignore`；缓存坏了用 `npm run lint:no-cache` |
| `node tools/pr-status.mjs [n] [--json]` | `tools/pr-status.mjs` | 一次拿齐 mergeable / mergeStateStatus / reviewDecision / checks 计数；DIRTY 时直接提示「先解冲突，CI 不会跑」 |
| `size-budget` 报错带基线 | `tools/size-budget.mjs` | 超预算时多打一行「相对 origin/main +A/-D」，告诉你该搬新增代码而不是删空行 |
| 压缩 / 计划 / 回合 / 查询 / 补丁 / 推理 | 根 `AGENTS.md`「执行效率」段 | 下次会话开场的硬规矩 |

**对 PR 1113 这类评审+修复会话的预计效果**（坦白说，模型生成占 81%，省不了大头）：

- 工具等待 8m 45s → 约 2–3m（合并查询、并行校验、去掉临时目录重装、不重复 build/lint），**省约 6m**。
- 模型轮次 159 → 约 115–130（少读重复文件、少 1–2 轮补丁返工、少 3–4 轮查询与轮询、少 1 次压缩失败），**按平均每轮 14s 估算省 5–8m**。
- 合计从 46m 降到约 30–34m，**约 25–35%**；纯查询/评审类会话受益更大（查询类瓶颈集中在 gh/git 工具等待上）。
- 若同时把评审两轴 + 长计划交给 subagent（各自独立上下文、thinking high 只在子会话），主会话的生成时间还能再降一截，但这依赖模型档位配置而不是仓库代码。

## 与现有文档 / 脚本的关系

- `docs/CI.md` 门禁三层不变；新增的只是「检出侧更快」的 `worktree-add.mjs` 与「并行的自检」。
- `.pi/skills/pr-review-fix/SKILL.md` 把这套流程串成可复用的评审+修复步骤。
- `docs/TESTING.md` 的 typecheck 说明同步改成并行写法。
