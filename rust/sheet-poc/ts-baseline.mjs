// TS 侧基准：单进程跑一个 xlsx，输出与 Rust `bench` 可比的 JSON。
// 用法：node --experimental-strip-types rust/sheet-poc/ts-baseline.mjs <file.xlsx>
import fs from "node:fs";
import { readBook, readWindow } from "../../bridge/src/sheet/xlsx.ts";

const file = process.argv[2];
if (!file) {
  console.error("usage: ts-baseline.mjs <file.xlsx>");
  process.exit(1);
}
const t0 = performance.now();
const buf = fs.readFileSync(file);
const t1 = performance.now();
const book = readBook(buf);
const t2 = performance.now();
const sheet = book.meta.sheets[0];
const win = readWindow(buf, book, sheet.name, 0, 87, 0, 99);
const t3 = performance.now();
const win2 = readWindow(buf, book, sheet.name, 400, 487, 0, 99);
const t4 = performance.now();
const json = JSON.stringify(win);
const t5 = performance.now();
const ru = process.resourceUsage();
const mem = process.memoryUsage();
console.log(
  JSON.stringify({
    file: file.split(/[\\/]/).pop(),
    name: sheet.name,
    tier: sheet.tier,
    rows: sheet.rows,
    cols: sheet.cols,
    msReadFile: +(t1 - t0).toFixed(1),
    msBook: +(t2 - t1).toFixed(1),
    msWindow: +(t3 - t2).toFixed(1),
    msScroll: +(t4 - t3).toFixed(1),
    msJson: +(t5 - t4).toFixed(1),
    jsonKB: Math.round(json.length / 1024),
    maxRssMB: Math.round(ru.maxRSS / 1024),
    rssMB: Math.round(mem.rss / 1048576),
    cells: win.rows.reduce((n, r) => n + r.cells.length, 0),
  }),
);
void win2;
