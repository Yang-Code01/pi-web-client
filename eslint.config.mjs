// 代码规范（D498，spec #841）。规则与理由见 docs/CODING-STANDARDS.md。
//
// 分两档：
//   - 源码（web/src、bridge/src、bridge/ext、peer/src 的 .ts）：typescript-eslint 的 type-checked 规则
//     + 长度 / 复杂度上限 + 包间边界 + 禁止循环依赖。
//   - 脚本（tests、probes、tools、scripts 等 .mjs/.js，以及不在 tsconfig 里的零散 .ts）：只跑基础 JS 规则，
//     不套长度上限。
//
// 存量违规记在 eslint-suppressions.json（ESLint bulk suppressions），只拦新增的。
// 只许收紧（`npm run lint:prune`），不许手改放宽。
import js from "@eslint/js";
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import prettier from "eslint-config-prettier";
import { importX } from "eslint-plugin-import-x";
import globals from "globals";
import tseslint from "typescript-eslint";

const SRC = ["web/src/**/*.ts", "bridge/src/**/*.ts", "bridge/ext/**/*.ts", "peer/src/**/*.ts"];

// web 可以拿来用的 bridge / peer 文件：只放「协议 / 纯函数」，前后端必须共用同一份定义。
// 新增一项要在 PR 里说明为什么不能各写一份。
const SHARED_BRIDGE = [
  "./src/frames.ts",
  "./src/review-verdicts.ts",
  "./src/review-conv.ts",
  "./src/git-refs.ts",
  // 会话时间统计的协议类型：桥端算、页面画，各写一份会让字段静默漂移（已踩过 truncated / waitMs）。
  "./src/session-stats-protocol.ts",
  // 截屏问（#1111）：热键校验 / 回退链 / 默认提示词与快照形状必须前后端同一口径，
  // 页面录键与桥拒绝时给出的原因码不能各写一份。
  "./src/scratch-shot-protocol.ts",
  // 待答自动呼出（#1117）：快照字段 / action / 本地日期口径由桥算、页面弹窗与设置读同一份。
  "./src/auto-open-protocol.ts",
  // 演示文稿舞台与写回协议（D658）：形状/文本 run/切换/节结构由桥解析、前端自绘，两边共用同一份定义。
  "./src/slides/protocol.ts",

  // 输入框提示词模板（#1123）：默认模板、标题兜底（前 12 字）与长度上限必须两侧同口径，否则桥存下的与页面预览不一致。
  "./src/scratch-prompts-protocol.ts",
  // WSL 虚拟路径语法（#1164 / #1165）：`wsl://`、UNC 归一、`..` 夹在发行版根内，桥与页面必须同一份规则（#1170 评审）。
  "./src/wsl-path.ts",
  // 终端输出去控制码 / 回车重画（#1183）：`term_read` 与页面命令进度条必须清出同样的文字。
  "./src/terminal-plain-text.ts",
];
// 斗地主那几份都是纯函数 / 纯常量，两边必须是同一个定义：
// - rules.ts：牌型与比大小，页面出牌前要预判（与服务端判罚一致）；
// - ai.ts：findMoves 生成「能压住的候选」，页面「提示」与托管共用（策略一处，不两份）；
// - timing.ts：十五秒的思考时间，页面画倒计时环，抄一个数字会静默错开；
// - cards.ts：牌的 id ↔ 点数编码（`rankOf`）。页面排手牌、画记牌器都要它，
//   抄一份 `3 + Math.floor(card / 4)` 在这里是「同一个编码两份」（2026-12-03 排序改动时合并掉的）。
const SHARED_PEER = [
  "./src/sandbox.ts",
  "./src/game/rules.ts",
  "./src/game/ai.ts",
  "./src/game/timing.ts",
  "./src/game/cards.ts",
  "./src/billiards/physics.ts",
  "./src/billiards/table.ts",
  "./src/billiards/ai.ts",
];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      ".scratch/**",
      "probes/out/**",
      "probes/tmp/**",
      "bridge/tests/fixtures/**",
      // TK27 单测离线夹具：上游原版 ES Module 快照，不改写其内部未使用常量
      "peer/test/fixtures/tk27/**",
      "web/prototypes/**",
      "web/public/**",
      // 铁幕黄昏（D599）：按顺序拼成一个作用域的单文件脚本，共享全局 G / 辅助函数，不按模块规则扫
      "web/fps/**",
    ],
  },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  js.configs.recommended,
  comments.recommended,
  {
    rules: {
      // 关规则必须写理由：`// eslint-disable-next-line xxx -- 为什么`
      "@eslint-community/eslint-comments/require-description": ["error", { ignore: [] }],
      "@eslint-community/eslint-comments/disable-enable-pair": ["error", { allowWholeFile: true }],
    },
  },

  // ---- 脚本：宽松档 ----
  {
    files: ["**/*.{mjs,js,cjs}", "probes/**/*.ts", "peer/test/**/*.ts", "web/vite.config.ts"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    files: ["probes/**/*.ts", "peer/test/**/*.ts", "web/vite.config.ts"],
    extends: [tseslint.configs.recommended],
  },

  // ---- 源码：严格档 ----
  {
    files: SRC,
    extends: [tseslint.configs.recommendedTypeChecked, tseslint.configs.stylisticTypeChecked],
    plugins: { "import-x": importX },
    languageOptions: {
      parserOptions: {
        project: ["web/tsconfig.json", "bridge/tsconfig.json", "bridge/tsconfig.ext.json", "peer/tsconfig.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      "import-x/extensions": [".ts", ".mjs", ".js"],
    },
    rules: {
      // 防巨石：新文件 / 新函数的上限。存量见 size-budget.json（文件只许变小）与 eslint-suppressions.json。
      "max-lines": ["error", { max: 800, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true, IIFEs: true }],
      complexity: ["error", 15],

      // 未使用的变量：下划线开头表示「故意不用」
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true },
      ],

      // 依赖方向
      "import-x/no-cycle": ["error", { ignoreExternal: true }],
      "import-x/no-restricted-paths": [
        "error",
        {
          zones: [
            {
              target: "./web/src",
              from: "./bridge",
              except: SHARED_BRIDGE,
              message: "web 不能依赖 bridge 的实现；共享协议见 eslint.config.mjs 的 SHARED_BRIDGE。",
            },
            {
              target: "./web/src",
              from: "./peer",
              except: SHARED_PEER,
              message: "web 不能依赖 peer 的实现；共享协议见 eslint.config.mjs 的 SHARED_PEER。",
            },
            {
              target: ["./bridge/src", "./bridge/ext"],
              from: ["./web", "./peer"],
              message: "bridge 不能依赖 web / peer。",
            },
            { target: "./peer/src", from: ["./web", "./bridge"], message: "peer 不能依赖 web / bridge。" },
          ],
        },
      ],
    },
  },
  {
    // 从 app.ts 拆出来的模块要通过 XxxHost 接口拿 App 的能力，不能反过来 import app.ts（PLAN-app-split §3）。
    files: ["web/src/**/*.ts"],
    ignores: ["web/src/main.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(\\./|(\\.\\./)+)app(\\.ts)?$",
              message: "模块不能 import app.ts：把需要的能力写进自己的 XxxHost 接口（见 docs/PLAN-app-split.md §3）。",
            },
          ],
        },
      ],
    },
  },
  {
    // 翻译表是数据，不是逻辑：不受长度上限约束
    files: ["web/src/i18n/*.ts"],
    rules: { "max-lines": "off" },
  },

  // 最后：关掉与 Prettier 冲突的格式类规则
  prettier,
);
