#!/usr/bin/env node
/**
 * 行数棘轮（D498，spec #841；前身是 web/size-budget.mjs，docs/PLAN-app-split.md 第 0 阶段）。
 *
 * 新文件的长度由 ESLint `max-lines`（800）管；但 ESLint 的存量基线按「违规次数」计，一个已经超标的文件
 * 再长 5000 行也还是那 1 次，拦不住。所以已超标的文件登记在根目录 `size-budget.json`，**只许变小**：
 *
 * - 超过预算：exit 1。新代码请放进独立模块（Host 接口模式，见 docs/PLAN-app-split.md §3）。
 * - 低于预算：通过，并提示 `npm run size-budget -- --tighten` 把预算收紧（别让余量被下一个功能吃掉）。
 * - 降到 800 行以内：`--tighten` 会把它从表里删掉，之后由 ESLint `max-lines` 接管。
 *
 * 行数 = 换行符个数（与 `wc -l` 一致），跨平台不受 CRLF 影响。
 *
 * 用法：
 *   node tools/size-budget.mjs              检查
 *   node tools/size-budget.mjs --tighten    把每项预算收紧到当前行数（只降不升），写回 size-budget.json
 *   node tools/size-budget.mjs --init       表不存在时，按当前超过 800 行的源码文件生成（表已存在则拒绝）
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TABLE = path.join(ROOT, "size-budget.json");
const LIMIT = 800; // 与 eslint.config.mjs 的 max-lines 一致
const SRC_DIRS = ["web/src", "bridge/src", "bridge/ext", "peer/src"];
const EXEMPT = /^web\/src\/i18n\//; // 翻译表是数据
const WHY =
  "D498 / docs/CODING-STANDARDS.md：登记的文件只许变小。功能 PR 超了就把新代码放进独立模块；变小后跑 `npm run size-budget -- --tighten` 收紧。不许手工调大。";

const countLines = (abs) => (fs.readFileSync(abs, "utf8").match(/\n/g) ?? []).length;
const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join("/");

/**
 * 工作区相对基线（origin/main 优先，没有就 main）的增/删行数；拿不到就返回 null，不影响判定。
 * 报错里带上它，是为了让 agent 一眼看出「我新加了 40 行」而不是存量超了，直接去搬新增代码而不是删空行凑数。
 */
function diffVsBase(file) {
  for (const base of ["origin/main", "main"]) {
    try {
      const out = execFileSync("git", ["-C", ROOT, "diff", "--numstat", base, "--", file], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 8000,
      }).trim();
      if (!out) return { base, add: 0, del: 0 };
      const [add, del] = out.split("\n")[0].split("\t");
      if (!/^\d+$/.test(add) || !/^\d+$/.test(del)) return { base, add: 0, del: 0 };
      return { base, add: Number(add), del: Number(del) };
    } catch {
      /* 没有这个基线，试下一个 */
    }
  }
  return null;
}

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith(".ts")) yield p;
  }
}

const write = (files) => {
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(TABLE, JSON.stringify({ _why: WHY, limit: LIMIT, files: sorted }, null, 2) + "\n");
};

const arg = process.argv[2];

if (arg === "--init") {
  if (fs.existsSync(TABLE)) {
    console.error("size-budget: size-budget.json 已存在；只能 --tighten 收紧，不能重新生成。");
    process.exit(1);
  }
  const files = {};
  for (const d of SRC_DIRS)
    for (const abs of walk(path.join(ROOT, d))) {
      const r = rel(abs);
      if (EXEMPT.test(r)) continue;
      const n = countLines(abs);
      if (n > LIMIT) files[r] = n;
    }
  write(files);
  console.log(`size-budget: 登记了 ${Object.keys(files).length} 个超过 ${LIMIT} 行的文件。`);
  process.exit(0);
}

const { files } = JSON.parse(fs.readFileSync(TABLE, "utf8"));
let failed = false;
const next = {};
for (const [r, budget] of Object.entries(files)) {
  const abs = path.join(ROOT, r);
  if (!fs.existsSync(abs)) {
    console.log(`size-budget: ${r} 已不存在，--tighten 会把它从表里删掉。`);
    continue;
  }
  const n = countLines(abs);
  if (n > budget) {
    failed = true;
    console.error(`size-budget: ${r} 有 ${n} 行，超过预算 ${budget}（+${n - budget}）。`);
    console.error("  新代码请放进独立模块（Host 接口模式，见 docs/PLAN-app-split.md §3），这里只留转调。");
    const d = diffVsBase(r);
    if (d && d.add === 0) {
      console.error(
        `  相对 ${d.base} 没有新增行（+0/-${d.del}）：是存量超了 ${n - budget} 行，先 rebase 或搬旧代码，别删空行凑行数。`,
      );
    } else if (d) {
      console.error(
        `  相对 ${d.base}：+${d.add} / -${d.del} 行；把新增的至少 ${n - budget} 行（整块逻辑或接线）搬进独立模块，` +
          "别删空行、别合并声明凑行数。",
      );
    }
  } else if (n < budget && arg !== "--tighten") {
    console.log(
      `size-budget: ${r} ${n} 行，比预算 ${budget} 少 ${budget - n}：跑 npm run size-budget -- --tighten 收紧。`,
    );
  }
  if (n > LIMIT) next[r] = Math.min(n, budget);
}
if (failed) process.exit(1);
if (arg === "--tighten") {
  write(next);
  console.log(`size-budget: 已收紧，剩 ${Object.keys(next).length} 个文件在表里。`);
}
