#!/usr/bin/env node
/**
 * 「铁幕黄昏」本体打包：`web/fps/` 的游戏源码 + npm 里的 three@0.170.0
 * → `web/public/fps/iron-dusk.html`（内联样式与 IIFE 脚本，零外网请求，离线可用）。
 *
 * 源码是按顺序拼接的一套脚本（`web/fps/src/NN-*.js`，共享同一作用域，沿用单文件的写法），
 * 由 esbuild 解析 `three` / `three/addons/*` 并压成一个包，再塞进 HTML 模板。
 * 输出目录是构建产物（已进 .gitignore）：`npm run dev` 与 `scripts/build.mjs` 都会先跑本脚本。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const web = path.resolve(import.meta.dirname, "..");
const srcDir = path.join(web, "fps");
const outDir = path.join(web, "public", "fps");
const require = createRequire(path.join(web, "package.json"));
const esbuild = require("esbuild");

const files = fs
  .readdirSync(path.join(srcDir, "src"))
  .filter((f) => f.endsWith(".js"))
  .sort();
const game = files.map((f) => `// ---- ${f} ----\n${fs.readFileSync(path.join(srcDir, "src", f), "utf8")}`).join("\n");

const result = await esbuild.build({
  stdin: { contents: game, resolveDir: srcDir, sourcefile: "iron-dusk.js", loader: "js" },
  bundle: true,
  format: "iife",
  target: "es2022",
  minify: true,
  legalComments: "none",
  write: false,
  logLevel: "warning",
});
// 内联进 <script> 时正文里不能出现 `</script`（字符串里的也一样）
const js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const css = fs.readFileSync(path.join(srcDir, "style.css"), "utf8");
const html = fs
  .readFileSync(path.join(srcDir, "index.html"), "utf8")
  .replace("/*__FPS_STYLE__*/", () => css)
  .replace("/*__FPS_SCRIPT__*/", () => js);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "iron-dusk.html"), html);
console.log(`铁幕黄昏已打包 → web/public/fps/iron-dusk.html（${(html.length / 1024).toFixed(0)} KB）`);
