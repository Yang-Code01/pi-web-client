#!/usr/bin/env node
/**
 * 文档守卫（README 改成「枢纽 + 分册」之后的门禁）。
 *
 * 它只管**机器判得了**的四件事，判不了的（说得对不对、语气、图好不好看）交给 review：
 *
 * 1. **双向链接**：README 里链到的 `docs/features/*.md` 都存在，且每一页都被 README 链到 ——
 *    分册页写了没人看见，比没写还糟。
 * 2. **环境变量对账**：README / `docs/ENV.md` / 分册页里写出的 `PI_*` 变量，代码里真的在读；
 *    反过来，代码里读到的 `PI_*` 必须出现在 `docs/ENV.md`（我们的「全表」）。
 * 3. **图片存在**：文档里 `![...](docs/shots/x.png)` 引的图真的在仓库里。
 * 4. **站内链接**：`[文字](相对路径)` 指向的本地文件真的存在（`#锚点` 不管）。
 *
 * 为什么挂在 typecheck 上：这几条都是「改一个 rename 就静默失效」的东西，`npm run typecheck`
 * 是每个人合并前必跑的那一条（C1 现状），放这里不需要多记一条命令。
 *
 * 用法：`node tools/docs-check.mjs`（`--list` 只打印配对关系，不判错）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const README = path.join(ROOT, "README.md");
const FEATURES = path.join(ROOT, "docs/features");
const ENV_DOC = path.join(ROOT, "docs/ENV.md");
const CODE_DIRS = ["bridge/src", "bridge/ext", "peer/src", "scripts", "web/scripts"];
/** 少数测试缝 fixture 读的是 `docs/ENV.md` 公开登记的变量（不是脚本间内部缝），也纳入对账。 */
const CODE_FILES = ["bridge/tests/fixtures/fake-wsl.mjs"];
const WHY =
  "D 记录：README 是枢纽，细节在 docs/features/。改到某块功能就顺手改它那一页；" +
  "加一个 PI_* 环境变量就同时补 docs/ENV.md。";

const problems = [];

const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/");
const read = (p) => fs.readFileSync(p, "utf8");
const exists = (p) => fs.existsSync(p);

/** 递归收某个目录下的文件（只收给定后缀；传数组就按多个后缀收）。 */
function walk(dir, exts, out = []) {
  if (!exists(dir)) return out;
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) walk(full, exts, out);
    else if (exts.some((ext) => item.name.endsWith(ext))) out.push(full);
  }
  return out;
}

/** 正文里所有 `](#…)` 之外的本地链接目标。 */
function localLinks(text) {
  const out = [];
  const re = /\]\(([^)\s]+)\)/g;
  let m;
  while ((m = re.exec(text))) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    out.push(target);
  }
  return out;
}

const PI_RE = /\bPI_[A-Z0-9_]+\b/g;
/** 文档里的 `PI_PEER_*` 这类「前缀 + 星号」不是变量名，别拿它去对账。 */
const isPlaceholder = (name) => name.endsWith("_");

/** 页面 + README + ENV 里提到的变量名。 */
function mentionedVars(text) {
  return new Set((text.match(PI_RE) ?? []).filter((name) => !isPlaceholder(name)));
}

/** 代码里真的读到 / 分派到的变量名（`process.env.X` / `env.X` / `PI_X: …`）。 */
function codeVars() {
  const names = new Set();
  const re = /(?:\bprocess\.env|\benv|\bp\.env)\.(PI_[A-Z0-9_]+)/g;
  const files = [
    ...CODE_DIRS.flatMap((dir) => walk(path.join(ROOT, dir), [".ts", ".mjs", ".js"])),
    ...CODE_FILES.map((rel) => path.join(ROOT, rel)),
  ];
  for (const file of files) {
    const text = read(file);
    let m;
    while ((m = re.exec(text))) names.add(m[1]);
  }
  return names;
}

/** 图片缺了给一句图片的话，其余一律说「文件」——一条目标只报一次（以前两张函数会报两遍）。 */
function checkLinks(file, text) {
  for (const target of localLinks(text)) {
    const bare = target.split("#")[0];
    if (!bare) continue;
    const abs = path.resolve(path.dirname(file), bare);
    if (exists(abs)) continue;
    const what = /\.(png|jpe?g|gif|webp|svg)$/i.test(bare) ? "图片" : "文件";
    problems.push(`${rel(file)}：${what}不存在 ${target}`);
  }
}

/** 结构本身没了（README / 分册目录被改名或搬走）：一句人话就退，别抛 ENOENT 堆栈。 */
function fail(message) {
  console.error("✗", message);
  console.error(WHY);
  process.exit(1);
}

// ------------------------------------------------------------------ 1. 双向链接
if (!exists(README)) fail(`找不到 ${rel(README)}（README 改名了？）`);
if (!exists(FEATURES)) fail(`找不到 ${rel(FEATURES)}/（分册目录被移走了？）`);
if (!exists(ENV_DOC)) fail(`找不到 ${rel(ENV_DOC)}（环境变量的全表没了）`);
const pages = fs
  .readdirSync(FEATURES)
  .filter((n) => n.endsWith(".md"))
  .sort();
const readmeText = read(README);
const linked = new Set(
  localLinks(readmeText)
    .map((t) => t.split("#")[0])
    .filter((t) => t.includes("docs/features/")),
);
for (const page of pages) {
  const href = `docs/features/${page}`;
  if (!linked.has(href)) problems.push(`README.md 没有链到 ${href}（分册页写了没人看见）`);
}
// 链到不存在的分册页不用在这里再报一次：下面的 checkLinks 会过 README 的所有本地链接。

// ------------------------------------------------------------------ 2. 变量对账
const inCode = codeVars();
// 三份 README 与整个 docs/ 都在范围内：链接改名时它们也得有人管（它们同样是「首页」）。
const EXTRA_DOCS = ["README.en.md", "README.ja.md", "docs/README.md", "docs/TESTING.md"].map((n) => path.join(ROOT, n));
const docs = [README, ENV_DOC, ...EXTRA_DOCS, ...pages.map((n) => path.join(FEATURES, n))];
const mentioned = new Set();
for (const file of docs) {
  if (!exists(file)) fail(`找不到 ${rel(file)}（它被改名或搬走了？）`);
  const text = read(file);
  for (const name of mentionedVars(text)) mentioned.add(name);
  checkLinks(file, text);
}
for (const name of mentioned) {
  if (!inCode.has(name)) problems.push(`文档里写了 ${name}，但代码里没有任何地方读它（改名了？）`);
}
const envText = read(ENV_DOC);
const inEnvDoc = mentionedVars(envText);
for (const name of inCode) {
  if (!inEnvDoc.has(name)) problems.push(`代码里读了 ${name}，但 docs/ENV.md 没有写它`);
}

// ------------------------------------------------------------------ 输出
if (process.argv.includes("--list")) {
  console.log(`分册页 ${pages.length} 个，README 链到 ${linked.size} 个`);
  console.log(`代码里的 PI_* 变量 ${inCode.size} 个，ENV.md 写了 ${inEnvDoc.size} 个`);
  // `--list` 按声明是「只看对应关系」：给了它就不再当门禁用，不要拿 exit 1 打断调用它的脚本。
  process.exit(0);
}

if (problems.length) {
  for (const line of problems) console.error("✗", line);
  console.error(`\n${problems.length} 处文档问题。${WHY}`);
  process.exit(1);
}
console.log(`✓ 文档守卫：${pages.length} 页分册、${inCode.size} 个 PI_* 变量、链接与图片都对得上`);
