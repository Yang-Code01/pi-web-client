/**
 * 构建失败时「为什么失败」的取证。
 *
 * worker.log 是整轮流程共用的追加文件，`npm run build` 的 stdout/stderr 都往它尾部灌。
 * 根目录的 `scripts/build.mjs` 让三个包（web / bridge / peer）并行编译，web 内部又是 tsc 与
 * vite 并行：tsc 先红（~8s），vite 还在继续往同一份日志里刷几百行 asset 体积。等构建真正退出
 * 时，日志末尾 12 行全是产物体积表，编译错误早被挤到几千行以前 —— 面板于是只剩「构建失败（退出码 1）」。
 * （2026-12-05 用户截图就是这个现场。）
 *
 * 所以失败原因不能读「日志尾」，只能读「本轮构建新写的那一段」，再从里面挑报错行。
 */
import fs from "node:fs";

const ESC = String.fromCharCode(27);
/** ANSI 颜色转义（vite 会给 ✓/✗、报错染色），日志里剥掉再挑行。 */
const ANSI = new RegExp(`${ESC}\\[[0-9;]*[A-Za-z]`, "g");

/** 「像在解释构建为什么失败」的行。宁少勿多：把 asset 清单也算进来等于没挑。 */
const FAIL_LINE = [
  /\berror TS\d+\b/i,
  /^\s*✗/,
  /^\s*error\b/i,
  /^\s*Error:\s/,
  /\bCould not resolve\b/i,
  /\bTransform failed\b/i,
  /\bBuild failed\b/i,
  /\[vite:[^\]]+\][^\n]*\berror\b/i,
];

/** 读 `file` 里 `offset` 之后新写的部分。读不到（或文件中途被截短）就给空串，让调用方退回退出码。 */
export function readSince(file, offset) {
  try {
    const size = fs.statSync(file).size;
    const from = Number.isInteger(offset) && offset > 0 ? offset : 0;
    if (from >= size) return "";
    const len = size - from;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, buf, 0, len, from);
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString("utf8");
  } catch {
    return "";
  }
}

/**
 * 从一段构建输出里挑出失败原因：优先报错行；一行都挑不到才退回最后几行（至少别交白卷），
 * 最后截到 1600 字，免得把整份输出塞进 state.json。
 */
export function failureLines(text) {
  const lines = String(text ?? "")
    .replace(ANSI, "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd());
  const errors = lines.filter((line) => FAIL_LINE.some((re) => re.test(line)));
  const picked = errors.length
    ? errors.slice(0, 12)
    : lines
        .filter((line) => line.trim())
        .slice(-12)
        .map((line) => line.trim());
  return picked.join("\n").slice(0, 1600);
}
