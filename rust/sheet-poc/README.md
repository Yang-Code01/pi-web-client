# sheet-poc — 用 Rust 复刻 xlsx 读取引擎的可行性验证与 bridge sidecar

对应 TS 引擎：`bridge/src/sheet/`（22 个模块，约 8.5k 行；核心读取在 `xlsx.ts` 947 行，加上 `zip.ts`、`struct.ts`、`styles.ts`、`numfmt.ts`、`cf.ts`、`calc.ts`、`functions.ts` 等）。

PoC 只做了**读取链路的核心**：zip 中央目录按需解压 → workbook 元信息/尺寸/tier → 流式解析 sheet XML、只保留窗口内的格 → 输出与 TS `readWindow` 同形的 JSON。用同一批夹具对比，证明瓶颈部分可以明显提速，同时把「要补多少东西才算完整」摆清楚。

**已接入 bridge（2026-12）**：`src/sidecar.rs` 编译成 `sheet-sidecar`，bridge 的 `bridge/src/sheet/index.ts` 对简单工作簿走 Rust 快路径（`rust-sidecar.ts` 通信、`rust-hydrate.ts` 水合），复杂工作簿或 sidecar 异常自动回退 TS 引擎。`npm start` / `npm run build:bridge` 会优先用本机 `cargo` 构建并复制二进制到 `bridge/dist/sheet-sidecar`；没装 Rust 工具链（或本地构建失败）时，自动从 GitHub Release `sheet-sidecar-prebuilt` 下载按当前源码哈希命名的预编译包（`.github/workflows/sheet-sidecar.yml` 按 Windows / macOS / Linux 构建并发布，带 `SHA256SUMS`），都取不到才警告并跳过。开关、路径与内网镜像见 `docs/ENV.md` 的 `PI_SHEET_RUST` / `PI_SHEET_SIDECAR` / `PI_SHEET_PREBUILT_BASE`。

## 已实现

- `src/zip.rs`：读中央目录、按偏移解压所需 part（store/deflate，含 Zip64），不需要解整包。
- `src/book.rs`
  - `read_book`：sheet 列表与关系、维度/`rows`/`cols`/`cells`、`tier`（≤10 万格 full / ≤100 万 light / 更多 none）、共享字符串、合并格、冻结窗格、隐藏行列、列宽/默认行高、`gridLines`、`noCache` 计数。
  - `read_window`：quick-xml 流式扫 sheet XML，只保留窗口内单元格（inlineStr / 共享串 / 数字 / bool / error / 公式原文 / `noCache`），范围不夹回；`tier=none` 直接报错 `sheet_too_big`。
- `src/main.rs`：`meta <file>`、`window <file> <sheet> <r0> <r1> <c0> <c1>`、`bench <file> <r0> <r1> <c0> <c1>`。
- `src/sidecar.rs`：给 bridge 用的长驻进程（stdin/stdout JSON 行协议，`open` / `window`；简单工作簿判定 `is_simple`、未实现特性报 `reason` 交给 TS 回退）。

没移植（TS 里仍在、对应差异见下）：样式表 + 数字格式 `numfmt`、条件格式 `cf`、公式求值 `calc`/`functions`、引用资源 `refs`（链接/批注/图片等）、筛选/数据验证、搜索与写入。也就是说：**核心 IO/解析可搬，整包重写工作量不小**。

## 跑起来

环境：Rust stable（已用 1.90 左右构建）；Node ≥ 22.19（沿用仓库要求）。

```bash
cargo build --release --manifest-path rust/sheet-poc/Cargo.toml
node rust/sheet-poc/bench.mjs          # 生成夹具 → 构建 → 逐夹具跑 TS 与 Rust 对照表
node --experimental-strip-types rust/sheet-poc/parity.mjs   # 逐格/元信息对比
```

- 夹具生成在 `.scratch/rust-sheet-poc/fixtures/`（不入库，脚本会按需重建；stress 系列来自 `bridge/tests/fixtures/make-xlsx.mjs`，lean 系列是把 stress 的 `<conditionalFormatting>` 去掉，因为 Rust 未实现 CF，公平对比只看 lean 的部分）。
- 直接跑 CLI：
  `rust/sheet-poc/target/release/sheet-poc.exe meta <file.xlsx>`
  `… window <file.xlsx> <sheetName> 0 87 0 99`
- `bench.mjs` 对每个夹具开独立的 TS 进程和 Rust 进程；`ts-baseline.mjs` 是 TS 侧单夹具基准，字段与 Rust `bench` 对齐。

## 基准（2026-12-18，本机 Windows，单次运行、独立进程，波动约 ±20%，看量级）

每格为 `TS → Rust（TS/Rust）`；`book` 是读表元信息，`首窗` 是 `readWindow(0..87)`，`滚动` 是 `readWindow(400..487)`，`JSON` 是 `JSON.stringify(win)`，RSS 为峰值工作集。

| 夹具 | tier | 读表 book ms | 首窗 0-87 ms | 滚动 400-487 ms | JSON ms | 峰值 RSS MB |
| --- | --- | --- | --- | --- | --- | --- |
| stress-2w.xlsx | full | 111.2 → 7.9 (14.0×) | 64.4 → 7.9 (8.2×) | 15.1 → 5.4 (2.8×) | 5.4 → 1.5 (3.6×) | 115.0 → 6.7 (17.2×) |
| lean-2w.xlsx | full | 44.6 → 5.1 (8.7×) | 49.8 → 6.4 (7.8×) | 13.3 → 4.3 (3.1×) | 2.7 → 0.9 (3.1×) | 102.0 → 6.6 (15.5×) |
| stress-10w.xlsx | full | 325.3 → 32.3 (10.1×) | 85.5 → 6.3 (13.7×) | 89.5 → 15.1 (5.9×) | 3.6 → 0.7 (5.0×) | 147.0 → 8.0 (18.4×) |
| lean-10w.xlsx | full | 93.1 → 32.2 (2.9×) | 81.7 → 7.2 (11.4×) | 67.0 → 12.5 (5.4×) | 2.8 → 0.9 (3.0×) | 125.0 → 8.0 (15.6×) |
| stress-40w.xlsx | light | 206.1 → 135.8 (1.5×) | 139.2 → 7.4 (18.7×) | 84.1 → 16.8 (5.0×) | 4.2 → 1.1 (3.8×) | 182.0 → 9.2 (19.8×) |
| lean-40w.xlsx | light | 208.2 → 132.5 (1.6×) | 130.4 → 7.2 (18.1×) | 74.3 → 14.2 (5.2×) | 3.4 → 0.9 (3.9×) | 181.0 → 9.2 (19.7×) |
| stress-100w.xlsx | light | 502.7 → 310.4 (1.6×) | 276.2 → 7.9 (34.9×) | 66.1 → 13.1 (5.1×) | 2.9 → 1.1 (2.6×) | 216.0 → 11.4 (18.9×) |
| lean-100w.xlsx | light | 477.4 → 313.5 (1.5×) | 262.1 → 7.3 (36.1×) | 73.5 → 17.4 (4.2×) | 2.5 → 2.2 (1.2×) | 216.0 → 11.4 (18.9×) |

读法提醒：

- **100 万格 light 表**：首窗 7.3ms vs 262ms（约 36×），滚动 17ms vs 73ms（约 4×），峰值 RSS 11.4MB vs 216MB（约 19×；TS 含 Node 基线，Rust 是独立进程）。这是「窗口读取」的核心收益。
- **读表 book（light 全表扫元信息）**只有 1.5×：Rust 的流式 XML 解析要整表扫 `extras`/`noCache`，100w 的 31MB 解压 XML 约 300ms；TS 首窗里还额外做了 `readSheetRefs` 全表扫描，Rust 侧没做 refs 扫描（所以首窗数字对 Rust 略有利，这部分是未移植项，后续要在 Rust 补上或单独评估）。
- full 档（2w/10w）的 TS `book` 包含条件格式构建，去掉 CF 的 lean 档才可比；Rust 目前没有 CF，所以 stress 与 lean 同时列出，报告结论以 lean 为准。
- Rust 窗口 JSON 约 409KB，TS lean 约 443KB（TS 每格多 `s` 字段；full 档还有 `fx` 到 630KB）；跨进程协议传 JSON 时 Node 侧 `JSON.parse` 与 IPC 未计入本表，按经验是几毫秒量级，仍远小于 TS 首窗的 260ms 级。

## parity 对照结果

`parity.mjs` 覆盖 9 个现成夹具（rich / report / cond / formula / styled / calc / valid / filter / refs），比较已实现的 meta 键与 core 格字段（`r,c,k,t,v,f,noCache`）：

- **完全一致**：`rich.xlsx / 销量`、`cond.xlsx / 条件格式`（core 格，CF 的 `fx` 未比）、`valid.xlsx / 表单`、`filter.xlsx / 筛选`、`refs.xlsx / 链接`（core，链接/批注等 extras 未比），以及 `report.xlsx` 的 `明细`/`参数` 表、`formula.xlsx` 的 `说明` 表、`calc.xlsx` 的 `另一张` 表。
- **预期差异（未移植能力导致）**：
  - `report.xlsx / 报表`、`styled.xlsx / 销售明细` + `说明`：数字格式 `numfmt`（如金额 `¥1,234.50`、日期 `2025-01-21` 仍是序列号 `45678`）；`styled.xlsx` 还多出纯样式空格和 `s` 字段。
  - `formula.xlsx / 销量`、`calc.xlsx / 计算`：TS 对 `noCache` 公式格会跑计算引擎填值（`SUM`、`IF`、`ROUND`、字符串拼接）；Rust 保留公式原文和 `noCache:true`，`t` 为空。
  - `cond.xlsx`：`fx` 条件格式字段未输出。
- 也就是说：**已实现部分的解析语义与 TS 对齐**（包括实体解码、共享串、公式原文、合并/冻结/隐藏行列、tier 判定）；剩下的差异全部落在明确列出的缺口上。

## 结论与建议

1. **可行**：把「读 xlsx → 窗口格 JSON」搬到 Rust，首窗可快 1 个数量级、内存约 1/19，滚动/翻页也有 4× 左右。对 bridge 的大表打开卡顿/内存占用是直接收益。
2. **瓶颈上限**：book 阶段的全表扫（元信息/extras/noCache）目前只有 1.5×；如果目标包括打开 100 万格以上的表，需要把这步改成更快的字节级扫描（或在协议里允许延迟取 extras）。
3. **不要直接整包重写**：剩余 8.5k 行 TS 里样式/数字格式/CF/引用/公式计算占了大头，计算引擎还有独立测试约束。更现实的路线是 sidecar 进程（bridge 启动一个 Rust 常驻/按需进程，stdin/stdout JSON 或二进制帧）：Rust 负责 zip+readBook+readWindow 的核心路径，TS 保留现有编排；协议层只传窗口 JSON（当前 409KB，可压缩/分块），并补齐 styles/numfmt/CF/refs，公式计算可先继续留在 TS 的 `noCache` 分支里，按需要再迁。
4. 后续若立项，建议先拿真实业务 xlsx（不只是夹具）做一轮覆盖率/耗时分布统计，再决定哪些子模块必须进 Rust、哪些留在 TS。

## 验证方式

- `node rust/sheet-poc/bench.mjs --no-build`：对照基准表（`--json` 输出原始数据）。
- `node --experimental-strip-types rust/sheet-poc/parity.mjs`：预期看到 `rich/cond/valid/filter/refs` OK 与 4 类已知差异（`report/styled/formula/calc` 共 10 组）。
- bridge 接入后的回归：`node --experimental-strip-types --test bridge/tests/sheet-rust-unit.mjs`（Rust 快路径与 TS 引擎逐格一致；sidecar 未构建时自动跳过）。`PI_SHEET_RUST=0` 可强制走 TS 引擎做对照。
