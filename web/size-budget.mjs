#!/usr/bin/env node
/**
 * 行数守卫（docs/PLAN-app-split.md 第 0 阶段）：`size-budget.json` 里登记的文件只许变小。
 *
 * - 超过预算：exit 1。新功能请写成独立模块（Host 接口模式，见 notesheet.ts / PLAN-app-split.md §3），
 *   App 里只留一行转调；真要加行，先在 PR 里说明理由再改预算。
 * - 低于预算：通过，并提示把预算收紧到新的行数（拆分 PR 顺手改，别让余量被下一个功能吃掉）。
 *
 * 行数 = 换行符个数（与 `wc -l` 一致），跨平台不受 CRLF 影响。
 *
 * 用法：node size-budget.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { files } = JSON.parse(fs.readFileSync(path.join(here, "size-budget.json"), "utf8"));

let failed = false;
for (const [rel, budget] of Object.entries(files)) {
  const text = fs.readFileSync(path.join(here, rel), "utf8");
  const lines = (text.match(/\n/g) ?? []).length;
  if (lines > budget) {
    failed = true;
    console.error(`size-budget: ${rel} 有 ${lines} 行，超过预算 ${budget}（+${lines - budget}）。`);
    console.error("  新代码请放进独立模块（Host 接口模式，见 docs/PLAN-app-split.md §3），App 里只留转调。");
  } else if (lines < budget) {
    console.log(`size-budget: ${rel} ${lines} 行，比预算 ${budget} 少 ${budget - lines}：把 web/size-budget.json 收紧到 ${lines}。`);
  }
}
if (failed) process.exit(1);
