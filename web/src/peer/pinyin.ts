/**
 * 内网通 @ 候选层的拼音筛选：中文名字按「首字母 / 全拼」都能筛到（输入 `zw` / `zhangwei` → 张伟）。
 *
 * 数据在 `pinyin-table.ts`（GB2312 一级字库，由 `tools/gen-pinyin-table.mjs` 生成）。表首次用到才解析，
 * 不开候选层就一分钱不花。查不到的字不报错，退化成汉字子串匹配 —— 名字里混进生僻字时照样能筛。
 */

import { PINYIN_GROUPS } from "./pinyin-table.ts";

/** 字 → 读音数组（第一个最常用）。`/` 分隔的多音字顺序就是生成时 pinyin-pro 的顺序。 */
let index: Map<string, string[]> | null = null;

function table(): Map<string, string[]> {
  if (index) return index;
  const map = new Map<string, string[]>();
  for (const group of PINYIN_GROUPS.split("|")) {
    const cut = group.indexOf(":");
    if (cut < 0) continue;
    const readings = group.slice(0, cut).split("/");
    for (const ch of group.slice(cut + 1)) map.set(ch, readings);
  }
  index = map;
  return map;
}

/** 一个字的读音（多音字可能有多个）；表里没有就返回空数组。 */
export function readingsOf(ch: string): string[] {
  return table().get(ch) ?? [];
}

/** 变体上限：名字里多音字多了不至于算出几千个组合，够筛就行。 */
const MAX_VARIANTS = 24;

/**
 * 把名字展开成若干「全拼」和「首字母」串：默认每个字取常用读音，再逐个字换成它的其它读音。
 * 一次只换一个字 —— 名字里同时有两三个多音字且都要立刻换掉的组合，实际筛不到也没人这么打字。
 */
function variants(name: string): { full: string[]; initials: string[] } {
  const chars = [...name].filter((ch) => readingsOf(ch).length);
  const full: string[] = [];
  const initials: string[] = [];
  const primary = chars.map((ch) => readingsOf(ch)[0]).join("");
  if (primary) {
    full.push(primary);
    initials.push(chars.map((ch) => readingsOf(ch)[0][0]).join(""));
  }
  for (let i = 0; i < chars.length && full.length < MAX_VARIANTS; i++) {
    for (const reading of readingsOf(chars[i]).slice(1)) {
      const alt = chars.map((ch, j) => (j === i ? reading : readingsOf(ch)[0])).join("");
      if (!full.includes(alt)) full.push(alt);
      const ini = chars.map((ch, j) => (j === i ? reading[0] : readingsOf(ch)[0][0])).join("");
      if (!initials.includes(ini)) initials.push(ini);
    }
  }
  return { full, initials };
}

/**
 * 拼音匹配打分：`2` = 前缀命中（优先排前），`1` = 中间命中，`0` = 不匹配。
 * `query` 只该传小写拉丁字母；混进汉字由调用方的子串匹配负责。
 */
export function pinyinScore(name: string, query: string): 0 | 1 | 2 {
  if (!query || !/^[a-z]+$/.test(query)) return 0;
  const { full, initials } = variants(name);
  let score: 0 | 1 | 2 = 0;
  for (const text of [...full, ...initials]) {
    if (text.startsWith(query)) return 2;
    if (text.includes(query)) score = 1;
  }
  return score;
}
