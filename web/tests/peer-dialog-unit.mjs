/**
 * 守卫：内网通页面的弹层只能从 `peer/dialog-shell.ts` 造（D552）。
 *
 * 起因：2026-12-06 给预览弹窗接了「顶栏拖动 + 最大化」，但那套是接在 `preview-layer.ts` 里的样板，
 * 谁新开一扇弹窗谁自己抄 —— 2026-12-08 的 PR 卡片（`.modal.ghdetail`）抄漏了，用户当场报
 * 「不支持大小拖动，和整个 dialog 拖动」。统一入口之后还剩一个隐患：下次又有人手写一扇。
 *
 * 两条判据（注释不算）：
 *  - 除 `dialog-shell.ts` 外，`web/src/peer/` 里不许再造 `div.modal*`（`h("div", "modal ghdetail")`
 *    这类、以及模板串里带 `modal` 的）；
 *  - 除 `dialog-shell.ts` 与 `modal-move.ts` 外，不许自己调 `makeModalMovable(...)`（有人绕过入口
 *    自己接，等于把「一处收口」又拆开了）。
 *
 * 另外核对 `main.ts` 的 `modalShell` 只是转调（老调用点保留这个名字）：它体内必须有 `openPeerDialog(`，
 * 不许又把「遮罩 + 标题栏」写回来。
 *
 * 判不了的：一扇弹层用了完全另一个类名（`peer-sheet` 之类）自己拼外壳 —— 静态扫不出来，
 * 靠 `probes/peer-github-cards.mjs`（PR 卡弹层真鼠标拖 / 最大化 / 抓手）与代码评审。
 *
 * Run: node web/tests/peer-dialog-unit.mjs        （已挂在 `npm --prefix web run typecheck`）
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const PEER = path.join(ROOT, "src", "peer");

/** 只认这两个文件能造弹层 / 接外壳。 */
const SHELL = "dialog-shell.ts";
const ENGINE = "modal-move.ts";

let bad = 0;
const fail = (msg) => {
  console.log(` FAIL ${msg}`);
  bad += 1;
};
const ok = (msg) => console.log(`  ok   ${msg}`);

/** 去掉注释（保留换行，行号不变）。 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (_m, pre) => pre);
}

/** 自己接外壳。 */
/** 自己接外壳（用字面量搜索：这条正则的转义在前几轮编辑里被写坏成控制字符过）。 */
const WIRES_CALL = "makeModalMovable(";

/** 这一串类名里有没有**单独一项**就叫 `modal`。 */
function makesModalNode(literals) {
  return literals.some((body) => body.split(/[\s`$]+/).includes("modal"));
}

/**
 * 把每一条 `h(...)` 调用整段抠出来（括号配平，跨行也算）。
 *
 * 按行匹配从前漏过两种写法：`h("div", ["modal", extraClasses(cls)].filter(Boolean).join(" "))`
 * 这种数组拼类名，以及 `h(` 与类名分成两行——`dialog-shell.ts` 自己用的正是第一种。有人把入口
 * 那行抄到别的文件，按行的正则照样绿（第 4 轮评审打出来的）。所以这里先括号配平切调用，再看里面。
 */
function hCalls(code) {
  const out = [];
  const open = /\bh\s*\(/g;
  let m;
  while ((m = open.exec(code)) !== null) {
    const from = m.index + m[0].length - 1;
    let depth = 0;
    let quote = null;
    let i = from;
    for (; i < code.length; i += 1) {
      const ch = code[i];
      if (quote) {
        if (ch === "\\") i += 1;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    out.push({ start: m.index, text: code.slice(m.index, i + 1) });
    open.lastIndex = i + 1;
  }
  return out;
}

/** 抠一段源码里的字符串 / 模板串字面量内容（手写扫描：正则里的转义在几轮编辑里已经被写坏过两次）。 */
function literals(text) {
  const out = [];
  let quote = null;
  let cur = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") {
        cur += text[i + 1] ?? "";
        i += 1;
        continue;
      }
      if (ch === quote) {
        out.push(cur);
        quote = null;
        cur = "";
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      cur = "";
    }
  }
  return out;
}

/** 返回违规行：`[{ line, text }]`。 */
export function findHandRolled(source, file = "") {
  const code = stripComments(source);
  const rawLines = source.split("\n");
  const hits = [];
  const exempt = file === SHELL || file === ENGINE;
  const lineOf = (offset) => code.slice(0, offset).split("\n").length;
  if (!exempt) {
    for (const call of hCalls(code)) {
      // 第一个实参必须是 `"div"`：`h("span", …)` 这种不算。
      if (!/^\s*h\s*\(\s*["']div["']/.test(call.text)) continue;
      if (!makesModalNode(literals(call.text))) continue;
      const line = lineOf(call.start);
      hits.push({ line, text: (rawLines[line - 1] ?? "").trim(), what: "自己造 div.modal" });
    }
  }
  if (file !== ENGINE && file !== SHELL) {
    for (let at = code.indexOf(WIRES_CALL); at >= 0; at = code.indexOf(WIRES_CALL, at + 1)) {
      const line = lineOf(at);
      hits.push({ line, text: (rawLines[line - 1] ?? "").trim(), what: "绕过入口自己接 makeModalMovable" });
    }
  }
  return hits;
}

/** `modalShell` 必须只剩转调：{} 体内要出现 `openPeerDialog(`。 */
export function modalShellIsWrapper(source) {
  const code = stripComments(source);
  const at = code.indexOf("function modalShell(");
  if (at < 0) return true; // 搬走了也算（本守卫只管「又手写回去」）
  const body = code
    .slice(at, at + 600)
    .split("\n")
    .slice(0, 8)
    .join("\n");
  return body.includes("openPeerDialog(");
}

// ---------------------------------------------------------------- 自检：判据本身不能静默失效

const POSITIVE = [
  [`const modal = h("div", "modal ghdetail");`, ""],
  ["const m = h('div', `modal ${cls}`);", ""],
  [`const m = h("div", ["modal", cls].filter(Boolean).join(" "));`, "main.ts"],
  [
    `const m = h(
  "div",
  "modal ghdetail",
);`,
    "main.ts",
  ],
  ["makeModalMovable(modal, head, {});", "gh-sheet.ts"],
];
const NEGATIVE = [
  [`const d = openPeerDialog({ layer, close, title });`, "main.ts"],
  [`// const modal = h("div", "modal ghdetail");`, "gh-sheet.ts"],
  [`const modal = h("div", "modal ghdetail");`, SHELL],
  [`const modal = h("div", "modalities");`, "main.ts"],
  [`const acts = h("div", "modal-acts");`, "gh-sheet.ts"],
  [`const head = h("div", "modal-drag");`, "gh-sheet.ts"],
  [`const row = h("span", "modal ghdetail");`, "main.ts"],
  [`const m = h("div", cls);`, "main.ts"],
  [`makeModalMovable(modal, head, {});`, SHELL],
];
POSITIVE.forEach(([src, file], i) => {
  if (findHandRolled(src, file).length) ok(`自检 正例 ${i + 1} 被抓到`);
  else fail(`自检 正例 ${i + 1} 没抓到：${src}`);
});
NEGATIVE.forEach(([src, file], i) => {
  const hits = findHandRolled(src, file);
  if (hits.length) fail(`自检 反例 ${i + 1} 被误报：${hits[0].text}`);
  else ok(`自检 反例 ${i + 1} 放过`);
});
if (
  findHandRolled(`function x() {\n const d = openPeerDialog({});\n}`, "main.ts").length === 0 &&
  modalShellIsWrapper(`function x() {}`)
)
  ok("自检：没有 modalShell 时不报");
else fail("自检：没有 modalShell 时误报（或 openPeerDialog 被当成手拼弹层）");
if (modalShellIsWrapper(`function modalShell(t) {\n const s = h("div", "scrim");\n return s;\n}`) === false)
  ok("自检：modalShell 手写回去会被抓到");
else fail("自检：modalShell 手写回去没被抓到");
if (modalShellIsWrapper(`function modalShell(t) {\n return openPeerDialog({});\n}`)) ok("自检：modalShell 转调算合规");
else fail("自检：modalShell 转调被误报");

// ---------------------------------------------------------------- 扫源码

const files = fs
  .readdirSync(PEER)
  .filter((n) => n.endsWith(".ts") && !n.endsWith(".d.ts"))
  .map((n) => path.join(PEER, n));
if (!files.length) fail("web/src/peer 下没找到 .ts —— 路径变了？");

for (const file of files) {
  const name = path.basename(file);
  const src = fs.readFileSync(file, "utf8");
  for (const hit of findHandRolled(src, name)) fail(`${name}:${hit.line} ${hit.what}（${hit.text}）`);
}
const mainSrc = fs.readFileSync(path.join(PEER, "main.ts"), "utf8");
if (!modalShellIsWrapper(mainSrc)) fail("main.ts 的 modalShell 不是转调：外壳又手写回去了，请走 dialog-shell.ts");
else ok("main.ts 的 modalShell 只是转调");

// 入口本身要在：删了 dialog-shell.ts 上面那些豁免就变成「无人管」。
const shellSrc = fs.readFileSync(path.join(PEER, SHELL), "utf8");
if (!/export function openPeerDialog\(/.test(shellSrc) || !/makeModalMovable\(/.test(shellSrc))
  fail(`${SHELL} 没接上 makeModalMovable —— 统一入口被拆了`);
else ok("dialog-shell.ts 仍接拖动 / 最大化 / 抓手");

console.log(bad ? `\n${bad} 条失败` : "\n全过");
process.exit(bad ? 1 : 0);
