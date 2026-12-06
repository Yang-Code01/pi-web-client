/**
 * 把原型打成一份自包含的 HTML（`weather.html`）：样式、数据、脚本全部内联。
 *
 * 为什么要单文件：预览面板是用 `/api/preview?...` 的 iframe 打开的，
 * 相对路径的 `<script type="module" src>` 会解析到那个端点下面，加载不到；
 * 而单文件在任何地方（预览、file://、静态服务器）都能直接跑。
 *
 * Run: node web/prototype/weather/build.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const DIR = import.meta.dirname;

/** 找到 esbuild：优先当前检出，其次主检出（worktree 里没有 node_modules）。 */
function findEsbuild() {
  const gitCommon = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: DIR,
    encoding: "utf8",
  }).trim();
  const mainRoot = path.dirname(gitCommon);
  const candidates = [
    path.join(DIR, "..", "..", "..", "node_modules", ".bin", "esbuild"),
    path.join(mainRoot, "node_modules", ".bin", "esbuild"),
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error(`找不到 esbuild，试过：\n${candidates.join("\n")}`);
}

const read = (...p) => fs.readFileSync(path.join(DIR, "src", ...p), "utf8");

const esbuild = findEsbuild();
const js = execFileSync(
  esbuild,
  [path.join(DIR, "src", "app.mjs"), "--bundle", "--format=iife", "--log-level=warning"],
  {
    cwd: DIR,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  },
);
const css = read("styles.css");
const data = JSON.stringify(JSON.parse(read("data.json"))); // 快照压成一行，别让格式化把它撑大

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>天气（原型）</title>
<style>${css}</style>
</head>
<body>
<script>window.WX_DATA = ${data};</script>
<script>${js}</script>
</body>
</html>
`;

fs.writeFileSync(path.join(DIR, "weather.html"), html);
console.log(`wrote weather.html ${(html.length / 1024).toFixed(0)}KB (esbuild: ${esbuild})`);
