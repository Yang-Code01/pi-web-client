/**
 * 生成 `web/src/peer/pinyin-table.ts` —— 内网通 @ 候选层靠拼音首字母 / 全拼筛人时要用的「常用字 → 拼音」表。
 *
 * 为什么不是运行时依赖：候选层要在离线、零依赖的页面里按键筛人，多带一个 npm 包（pinyin-pro 及其词典）
 * 比这张表大一个数量级；表本身是静态数据，一次生成、随仓走。
 *
 * 覆盖范围：GB2312 一级字库（0xB0A1–0xD7F9，3755 个常用汉字）—— 中文名字几乎不会跑出这一档。
 * 多音字取 pinyin-pro 给的常用音（比如「行」→ xing，「乐」→ le）。查不到的字，运行时退回汉字子串匹配，
 * 不会因为缺表就筛不出来。
 *
 * 用法（本机跑过一次就够，产物一起提交）：
 *   mkdir -p /tmp/pygen && cd /tmp/pygen && npm init -y && npm i pinyin-pro
 *   node tools/gen-pinyin-table.mjs
 * 脚本会从 `PINYIN_PRO_DIR`（默认就是当前目录的 node_modules）找 pinyin-pro。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { REPO } from "./paths.mjs";

const require = createRequire(path.join(process.env.PINYIN_PRO_DIR || process.cwd(), "noop.js"));
const { pinyin } = require("pinyin-pro");

/** GB2312 一级字库：两个字节，第一字节 0xB0–0xD7，第二字节 0xA1–0xFE。 */
function gb2312Level1() {
  const dec = new TextDecoder("gbk");
  const out = [];
  for (let hi = 0xb0; hi <= 0xd7; hi++) {
    for (let lo = 0xa1; lo <= 0xfe; lo++) {
      const ch = dec.decode(Uint8Array.from([hi, lo]));
      if (ch.length === 1 && ch !== "\ufffd") out.push(ch);
    }
  }
  return out;
}

const chars = gb2312Level1();
if (chars.length < 3000) throw new Error(`GB2312 解码只拿到 ${chars.length} 个字，TextDecoder("gbk") 可能不可用`);

/**
 * 按「读音组」分组：`音节1/音节2:汉字串`，用 `|` 隔开。读的时候反着建成「字 → 音节数组」的 Map。
 *
 * 多音字把**所有**读音都收进来（`multiple: true`）：按字单独生成，没法用「姓氏在词头」那个上下文
 * （pinyin('曾伟', {surname:'head'}) 会得到 zeng wei，但单字只能拿到 ceng）。所以「曾」同时记 ceng / zeng，
 * 筛人时任一个读音都能命中 —— 名字里这一档误差比多存几 KB 贵。
 */
const groups = new Map();
let missing = 0;
let polyphonic = 0;
for (const ch of chars) {
  const raw = pinyin(ch, { toneType: "none", type: "array", multiple: true });
  const syls = [...new Set((Array.isArray(raw) ? raw : [raw]).filter((x) => /^[a-z]+$/.test(x)))];
  if (!syls.length) {
    missing++;
    continue;
  }
  if (syls.length > 1) polyphonic++;
  const key = syls.join("/");
  groups.set(key, (groups.get(key) ?? "") + ch);
}

const packed = [...groups.entries()]
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([key, list]) => `${key}:${list}`)
  .join("|");

const file = `/**
 * 常用汉字 → 拼音（音节，不带声调）。
 *
 * **这张表是生成的，不要手改**：\`node tools/gen-pinyin-table.mjs\` 重跑，说明在脚本头部。
 * 覆盖 GB2312 一级字库 ${chars.length - missing} 个字（共 ${chars.length} 个码位，缺 ${missing} 个），
 * 其中 ${polyphonic} 个多音字带多个读音（\`/\` 分隔，第一个是最常用的那个）。
 * 按音节分组存成一条字符串，首次使用时才解析成 Map —— 内网通页面没打开候选层就一分钱不花。
 */
export const PINYIN_GROUPS =
  "${packed}";
`;

const out = path.join(REPO, "web", "src", "peer", "pinyin-table.ts");
fs.writeFileSync(out, file);
console.log(
  `写出 ${path.relative(REPO, out)}：${chars.length - missing} 个字（${polyphonic} 个多音）/ ${groups.size} 个读音组，` +
    `${(file.length / 1024).toFixed(1)} KB`,
);
