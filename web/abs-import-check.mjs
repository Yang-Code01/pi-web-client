// 守卫：源码里的模块路径不许是绝对路径。
//
// #838 拆 app.ts 时，脚本把 TypeScript 推断出来的类型原样写进了接口：
//   readonly execRuns: import("E:/yqm/pi-web-client-wt/app-split-seven/web/src/types").BgRunView[];
// 在那个 worktree 里一切正常（路径存在），worktree 一删 build:web 就 TS2307，npm start 起不来。
// 所以只要 import / export from / import() / require() 的路径以盘符、`/`、`\` 或 `file:` 开头就报错。
// 扫 web/src、bridge/src、peer/src 三处；挂在 web 的 typecheck 里。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const roots = ["web/src", "bridge/src", "peer/src"].map((d) => path.join(repo, d));
const EXT = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
// 模块路径出现的四种写法：from "x" / import "x" / import("x") / require("x")
const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])([^"'\n]+)\1/g;
const ABS = /^(?:[A-Za-z]:[\\/]|[\\/]|file:)/;

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // 没有这个目录（老分支没有 peer/）就跳过
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (EXT.test(e.name)) yield p;
  }
}

const bad = [];
for (const root of roots) {
  for (const file of walk(root)) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // 注释里提到的路径（「来自 `/api/dirs`」）不算
      for (const m of line.matchAll(SPEC)) {
        if (ABS.test(m[2])) bad.push(`${path.relative(repo, file).replaceAll("\\", "/")}:${i + 1}  ${m[2]}`);
      }
    });
  }
}

if (bad.length) {
  console.error(
    "abs-import-check: 模块路径不能写绝对路径（换台机器或删掉 worktree 就找不到了），改成相对路径的 import：",
  );
  for (const b of bad) console.error("  " + b);
  process.exit(1);
}
console.log("abs-import-check: ok");
