# 代码规范（D498，spec #841）

这份文档写**规则和为什么**。规则本身在配置里：`eslint.config.mjs`、`.prettierrc.json`、`tools/size-budget.mjs`。两边对不上时以配置为准，并顺手把这份文档改对。

## 1. 一句话版

```bash
npm run format        # Prettier 全仓格式化（提交时钩子会对暂存文件自动做）
npm run lint          # ESLint（含类型感知规则），约 1.5 分钟
npm run size-budget   # 巨石文件只许变小
npm run typecheck     # tsc + 各种守卫 + 单测，末尾也跑 size-budget
```

提交时 husky + lint-staged 对**暂存文件**跑 `prettier --write` + `eslint`；PR 上 GitHub Actions（`.github/workflows/ci.yml`）跑 `format:check` / `lint` / `size-budget` / `typecheck`，是 `main` 的必过项。

## 2. 两档规则

| 档 | 文件 | 规则 |
|---|---|---|
| **源码（严格）** | `web/src`、`bridge/src`、`bridge/ext`、`peer/src` 下的 `.ts` | `@eslint/js` recommended + typescript-eslint `recommendedTypeChecked` + `stylisticTypeChecked` + 长度 / 复杂度 + 依赖方向 |
| **脚本（宽松）** | `tests/`、`probes/`、`tools/`、`scripts/` 的 `.mjs` / `.js`，以及 `peer/test`、`probes` 的 `.ts`、`web/vite.config.ts` | `@eslint/js` recommended（`.ts` 另加 typescript-eslint `recommended`）；**不套长度上限**——e2e / 探针天生长 |

为什么用 type-checked：它拦的是真 bug —— 没 `await` 的 Promise（`no-floating-promises`）、`any` 往外传染（`no-unsafe-*`）、把对象拼进字符串得到 `[object Object]`（`no-base-to-string`）。这些 `tsc --strict` 不管。

## 3. 防巨石：长度与复杂度

| 规则 | 上限 | 为什么 |
|---|---|---|
| `max-lines`（文件，不计空行与注释） | **800** | `app.ts` 曾经长到 27,692 行；一个文件一个职责，800 行足够写完一个模块 |
| `max-lines-per-function` | **80** | 当年 `onMessage` 一个方法 1,572 行；超过一屏半的函数没人能一眼看懂 |
| `complexity`（圈复杂度） | **15** | 分支太多的函数测不全；拆成查表 / 分派 / 小函数 |

`web/src/i18n/*.ts` 是翻译数据，豁免 `max-lines`。

### 3.1 已经超标的文件：`size-budget.json` 棘轮

ESLint 的存量基线（见 §5）按「每个文件每条规则几次」记，一个已经违反 `max-lines` 的文件再长 5,000 行也还是那 1 次，拦不住。所以超过 800 行的存量文件登记在根目录 `size-budget.json`，**只许变小**：

- 超过预算：`npm run size-budget` 失败。新代码放进独立模块（`XxxHost` 接口 + 类，见 `docs/PLAN-app-split.md` §3），原文件只留转调。
- 变小了：跑 `npm run size-budget -- --tighten` 把预算收紧到当前行数；降到 800 以内会自动出表，交给 ESLint 管。
- **不许手工调大预算。**真的必须加行（例如修 bug 必须改的那几行），先把等量代码搬出去。

已知缺口：已经超标的**函数**在基线里也只算 1 次，继续变长不会被拦（文件级有棘轮兜底）。改这类函数时，顺手把新逻辑写成独立函数。

## 4. 依赖方向

| 规则 | 内容 |
|---|---|
| 包间边界（`import-x/no-restricted-paths`） | `web` / `bridge` / `peer` 互不依赖。唯一例外：`web` 可以 import 前后端必须共用的协议 / 纯函数文件，白名单在 `eslint.config.mjs` 的 `SHARED_BRIDGE` / `SHARED_PEER`。加一项要在 PR 里说明为什么不能各写一份 |
| 不许循环依赖（`import-x/no-cycle`） | `import type` 不算。有环说明两个模块其实是一个，或者缺一个更底层的模块 |
| 不许反向依赖 `app.ts`（`no-restricted-imports`） | 只有 `main.ts` 能 import `App`。拆出去的模块要什么能力就写进自己的 `XxxHost` 接口 |

## 5. 存量违规：bulk suppressions

引入规范时仓库里已有约 9,000 处违规（大头是 `no-unsafe-*` / `any`），记在 `eslint-suppressions.json`（ESLint 自带的 bulk suppressions）。效果：

- **新增**违规（文件里某条规则的次数比基线多）照样报错。
- 修掉了违规：ESLint 会提示基线里有用不上的条目 —— 跑 `npm run lint:prune` 收紧，跟改动一起提交。
- **不许手改这个文件放宽**，也不许 `eslint --suppress-all` 重新生成（那等于把新违规一起洗白）。

## 6. `eslint-disable`

- 必须写理由：`// eslint-disable-next-line <规则> -- 为什么这里是对的`（`eslint-comments/require-description` 强制）。
- 不许整文件关长度 / 复杂度 / 边界规则。
- 用不上的 disable 注释会报错（`reportUnusedDisableDirectives`）。

## 7. 格式

Prettier，取值贴着原有风格：双引号、分号、2 空格、`printWidth: 120`、`trailingComma: all`、LF。Markdown 不格式化（`CHANGELOG` / `DECISIONS` 有手排版）。测试夹具 `bridge/tests/fixtures/` 不动（字节级比对）。

- 全仓格式化那次提交登记在 `.git-blame-ignore-revs`；本地执行一次 `git config blame.ignoreRevsFile .git-blame-ignore-revs`，`git blame` 就会跳过它（GitHub 网页自动认）。
- CSS 里的守卫标记（`/* 不在 #app */`）必须和被豁免的声明**在同一行**；Prettier 把多声明一行拆开时要注意标记跟对行。

## 8. 在制分支怎么跟上

全仓格式化之后，老分支直接 merge / rebase 会大面积冲突。分三步走，冲突只剩「真改动」（`<FMT>` = `.git-blame-ignore-revs` 里登记的那个提交）：

```bash
git fetch origin main
git merge <FMT>~1                 # ① 先跟上格式化之前的那一版（带着 Prettier 配置），正常解冲突
npx prettier --write . && git commit -am "style: 按新规范格式化"   # ② 自己先格式化
git merge -X ours <FMT>           # ③ 此时两边都是格式化后的代码，冲突只可能是格式，取自己这边安全
git merge origin/main             # ④ 再跟上剩下的
npm run lint                      # 修掉新增违规
```

别对 `origin/main` 整个用 `-X ours`：那会把 main 上同一处的真实改动静默丢掉。

## 9. 工具与依赖

都装在根 `package.json` 的 devDependencies：`eslint`（≥9.24，bulk suppressions）、`typescript-eslint`、`eslint-plugin-import-x`、`@eslint-community/eslint-plugin-eslint-comments`、`eslint-config-prettier`、`prettier`、`husky`、`lint-staged`、`globals`。

worktree 注意：根 `node_modules` 平时 junction 回主检出；**这次 PR 合入前**主检出还没有这些依赖，在 worktree 里要先拆掉根目录那条 junction 再 `npm install --ignore-scripts`。合入后主检出 `npm install` 一次，之后 junction 照旧可用。
