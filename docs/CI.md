# CI 门禁与 worktree 钩子（D539）

这个仓库的检查分两种跑法：**本地钩子**（提交前）和 **GitHub Actions**（`checks` job：
`format:check` / `lint` / `size-budget` / `typecheck`）。两者都不能靠「记得跑」。

## 事故：2026-12-05 main 连红四次

时间线（UTC）：

| 时间 | 事件 |
| --- | --- |
| 15:45 / 16:03 | PR `fix/hotdeploy-no-hardcoded-proxy` 的 CI 红（`eslint` 报 `.pi/skills/bridge-update/bin/restart.mjs:83 no-useless-assignment`） |
| 16:04 / 16:05 | 这两个 PR 仍然被合进 main（#910 / #912） |
| 16:04–16:07 | main 的 `ci` 连红 4 次（`16e200a8`、`c01918aa`、`0b80cf8f` …） |
| 16:12 | PR #913 修掉那一行，main 转绿 |
| 17:39 | 又一次：PR #918 的 CI 还在 `in_progress` 就被合并 |

两条根因，缺一条都不会出事：

1. **worktree 里的钩子根本没跑。** `core.hooksPath` 是相对路径 `.husky/_`，git 按**当前检出**的根去解析。
   主检出跑过 `npm install`（prepare → husky）才有 `.husky/_`；`git worktree add` 出来的检出只带
   版本库里的 `.husky/pre-commit`，没有 `.husky/_`，git 就静默认为「没有钩子」。agent 的代码又都
   在 worktree 里提交 —— pre-commit 的 lint-staged 一次都没执行过。
   验证：在任一 worktree 里 `git config --get core.hooksPath` 是 `.husky/_`，
   `git rev-parse --git-path hooks` 指向的目录不存在。
2. **main 的 ruleset 没有 required status checks。** `main-protection`（id 26613808）只有
   deletion / non_fast_forward / pull_request（0 个必需 approve，也没有必过检查），所以
   `mergeStateStatus` 再难看，`gh api -X PUT .../merge` 也能合。`ci.yml` 开头那句
   「合入后要由仓库主人在 main 的 ruleset 里把 `checks` 设为必过项（D498）」一直没落地。

## 现在的三层

1. **服务端（唯一硬门）：** ruleset `main-protection` 里加 `required_status_checks`，
   上下文是 `checks`（`ci.yml` 的 job 名），`strict_required_status_checks_policy: false`
   （不强求 PR 先 rebase 到最新 main）。红着、没跑、还在跑 —— 合不上，谁都一样（`bypass_actors` 为空）。
   改法（仓库主人）：

   ```bash
   gh api repos/Yang-Code01/pi-web-client/rulesets/26613808 > /tmp/main-protection.json
   # 编辑 rules[]，追加：
   #   {"type":"required_status_checks","parameters":{
   #     "strict_required_status_checks_policy":false,
   #     "do_not_enforce_on_create":false,
   #     "required_status_checks":[{"context":"checks"}]}}
   gh api -X PUT repos/Yang-Code01/pi-web-client/rulesets/26613808 --input /tmp/main-protection.json
   ```

   改完回读确认：`gh api repos/Yang-Code01/pi-web-client/rulesets/26613808 --jq '.rules[].type'`
   里要有 `required_status_checks`。

2. **检出侧（提交时就拦）：** `core.hooksPath` 固定成主检出 `.husky/_` 的绝对路径 ——
   共享配置，改一次所有 worktree（含以后新开的）都生效，husky 的 `h` 会用 `$0` 反推
   `.husky/pre-commit`，执行时 cwd 仍是当前检出，所以 lint-staged 盘的是这个检出的暂存文件。

   ```bash
   node tools/hooks-path.mjs            # 幂等；新克隆 npm install 的 prepare 会自动跑
   node tools/hooks-path.mjs --check    # 只检查
   ```

   钩子仍可被 `--no-verify` 绕过 —— 所以这只是「便宜的一层」，真门在服务端。

3. **合并侧（提示 + 兜底）：** 合 PR 一律走

   ```bash
   node tools/merge-pr.mjs            # 当前分支的 PR
   node tools/merge-pr.mjs 916        # 指定 PR
   node tools/merge-pr.mjs --dry-run  # 只看检查
   ```

   它先读 HEAD 的 check-runs（要求全部 completed 且 success / neutral / skipped）和
   老式 commit status（有就必须 success），任一项不绿或一个 check-run 都没有就退出 1；
   全绿才 `PUT /pulls/<n>/merge`。它替代 `gh pr merge`（后者会被 ruleset 误判 BLOCKED），
   也替代直接 `gh api -X PUT …/merge`（那条路不核对检查）。

## 更快地过门禁（配套工具）

工具用法、实测耗时与预计收益以 `docs/agents/efficiency.md` 为准（这里是门禁相关的速查；别处不再复述细节）：

- **开 worktree：** `node tools/worktree-add.mjs <branch>`（默认从 `main` 建 `F:/pi-web-client-wt/<branch>`，自动跑
  `hooks-path` 并连回 root / web / bridge / peer 四个 `node_modules`）；可选 `--base <ref>`、`--dir <路径>`、
  `--no-deps`，`--detach <ref>` 给纯只读评审用。删除仍只走 `tools/worktree-remove.mjs`。
- **并行 typecheck：** 根 `npm run typecheck` = `node tools/typecheck.mjs`（七项并行；失败项输出附在末尾，
  超 120 行保留首 10 + 尾 110 行，中间省略）。实测冷缓存约 34s（最慢 web typecheck，原串行相加约 48s+）。
- **lint 缓存 / PR 状态 / size-budget 基线：** `npm run lint` 带 `--cache`（异常用 `lint:no-cache`）；
  `node tools/pr-status.mjs [PR 号] [--json]` 一条命令拿齐 PR 状态，`DIRTY` 时直接提示先解冲突；
  size-budget 报错会带相对 `origin/main` 的 `+A/-D`。
- **规矩文本：** 根 `AGENTS.md`「执行效率」段 + `docs/agents/efficiency.md`（耗时分析、预计节省）+
  `.pi/skills/pr-review-fix/SKILL.md`（评审 + 修复流程）。

## 自检清单（改完 CI 相关东西后各跑一次）

- 故意造一次错：在任一 worktree 里往某个 `.mjs` 写一行 `let x = 1; x = 2;` 并 `git commit`，
  应当被 pre-commit 的 eslint 拦住（`no-useless-assignment`）。
- `node tools/hooks-path.mjs --check` 在**主检出和任一 worktree** 里都应退出 0。
- 拿一个 CI 红的 PR（或临时把某个测试改红推上去）跑 `node tools/merge-pr.mjs --dry-run <n>`，
  应退出 1 并列出红的那项。
- ruleset 回读里有 `required_status_checks`，上下文是 `checks`。
- `npm run typecheck` 全绿且耗时明显短于串行；故意把某处改红时，只有那项报 ✗，失败输出附在末尾（超 120 行保留首 10 + 尾 110 行）。
- `node tools/pr-status.mjs <号>` 在一个 DIRTY 的 PR 上应直接给出「先解冲突」提示且不查检查；在正常 PR 上给出检查计数。
- `node tools/worktree-add.mjs feat/smoke-test` 建出的目录里四个 `node_modules` 可解析、`node tools/hooks-path.mjs --check` 退出 0。
