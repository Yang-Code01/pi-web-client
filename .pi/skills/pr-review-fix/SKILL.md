---
name: pr-review-fix
description: 评审一个 PR / 分支并按评审意见修复、推到可合状态（省时间的标准流程）：一条命令开 worktree、一条命令查 PR 状态、两轴评审派 subagent、定向检查并行跑、等用户说合并才合。当用户说「评审这个分支 / PR」「按 review 意见改」「审一下再修」「review 并修好」「帮我过一遍这个 PR」时使用。
---

# PR 评审 + 修复（省时间版）

目标：用最少的工具等待和模型轮次把 PR 推到「检查全绿、可合」。依据见 `docs/agents/efficiency.md`；
硬规矩在根 `AGENTS.md` 的「执行效率」段。

## 0. 先看 PR 卡在哪（一条命令，别发一串 gh api）

```bash
node tools/pr-status.mjs <PR 号>
```

- `mergeStateStatus=DIRTY` / `CONFLICTING`：**有冲突，CI 不会跑**。直接解冲突并 push，别 `ls-remote` /
  `check-runs` / `check-suites` 连问。
- 检查红/黄：看失败项名称，再去 Actions 或 `node tools/pr-status.mjs --json` 拿细节。

## 1. 开 worktree（别 `git archive` 到 /tmp 重装依赖）

```bash
node tools/worktree-add.mjs review/pr-<号>   # 要建分支；只读评审可加 --detach origin/<branch>
cd F:/pi-web-client-wt/review/pr-<号>
```

脚本自动跑 `hooks-path` 并把 root / web / bridge / peer 的 `node_modules` 连回主检出，省一次 npm install。
评审期间**别删 worktree**；收尾走 `node tools/worktree-remove.mjs <目录>`。

## 2. 评审：两轴并行，报告只要结论

- 用两条 subagent（或一次 parallel workflow）分别看 **Standards**（编码规范、AGENTS.md 红线）和
  **Spec**（对应 issue / PR 描述 / 测试期望），输入给它们：PR 号 / 分支、改动范围、相关 issue。
- 要求它们**只回 ≤ 40 行**：结论 + 每条证据带 `文件:行号`；完整报告落盘时主会话只读路径、不读整份。
- 拉 PR diff 用 `gh pr diff <号>` 一次拉全量，不逐 commit 翻。
- 主会话别在同一轮里把整批源码塞进来重推一遍；只核验 subagent 给的证据行。

## 3. 修复：先计划，再动手

- 计划写进 `.scratch/<feature>/PLAN.md`（≤ 150 行），`todo` 每项一行；开始前标 `in_progress`、做完立刻 `completed`。
- `bridge/src/index.ts` 这类在 `size-budget.json` 里顶格的文件：动手前 `wc -l` + 看预算；**新接线放独立模块，
  `index.ts` 只留一行转调**，别删空行或合并声明凑行数；`size-budget` 报错会告诉你相对 `origin/main` 新增了几行。
- 补丁锚点先 `grep -n` 确认唯一再写；对成长文件优先用编辑器替换，别 `cat > patch.mjs` 反复改四版。
- 改完同类文件就 `read` 一次确认，别让同一个文件读两遍。

## 4. 验证：并行 + 定向，不要串行全量

```bash
# 迭代期（单条命令，只查改动文件）
npx prettier --check <改过的文件> && npx eslint <改过的文件> --cache

# 提交前几条独立检查并行（同一条消息里多个 bash，或一次跑完）
npm run typecheck                       # tools/typecheck.mjs：7 项并行
npm run format:check
```

- `npm run typecheck` 内部已并行；迭代期只改 1–2 个文件时不必反复跑全量，用定向 `tsc` / `eslint` 即可。
- 未改 `web/` 时不必 `vite build`；要 build 就与检查放在同一轮并行。
- 等 CI 用完成通知（不要轮询）；需要时跑一次 `node tools/pr-status.mjs` 看当前状态。`mergeStateStatus` 不是 `CLEAN` 时别指望 CI 绿。

## 5. 收尾

- 提交、push、`gh pr create`（已有 PR 则直接 push）；**停在「已推送、等用户说合并」**。
- 用户明确说合并后：`node tools/merge-pr.mjs <PR>`（核 check-runs 全绿）→
  `node tools/worktree-remove.mjs <目录>` → `git branch -d <branch>`。
- 压缩摘要单块 ≤ 6,000 字符，只留事实 / 路径 / 结论 / 待办；> 40 条消息拆 2–3 块压。
