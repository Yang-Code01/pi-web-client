// PROTOTYPE 构建脚本：把纯模块 engine.js 内联进 template-logic.html，产出单文件可双击打开的 logic.html。
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const dir = path.dirname(fileURLToPath(import.meta.url));
const engine = readFileSync(path.join(dir, "engine.js"), "utf8");
const tpl = readFileSync(path.join(dir, "template-logic.html"), "utf8");
writeFileSync(
  path.join(dir, "logic.html"),
  tpl.replace("/*__ENGINE_INLINE__*/", () => engine),
);
console.log("built logic.html");
