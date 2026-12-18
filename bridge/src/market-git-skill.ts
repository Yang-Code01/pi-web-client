/**
 * git 技能仓库的 SKILL.md frontmatter 写入（issue #1027 / D606）。
 *
 * 市场元数据随内容同一 commit 演进；发布时把表单里的 name / description / category / dependencies
 * 写进仓库根 SKILL.md 的顶层 frontmatter，其余键与正文原样保留。
 */
export interface SkillMarketFields {
  name?: string;
  description?: string;
  category?: string;
  dependencies?: string;
}

const KEYS: (keyof SkillMarketFields)[] = ["name", "description", "category", "dependencies"];

function yamlValue(key: string, raw: string): string[] {
  const value = String(raw ?? "");
  if (!value) return [];
  if (value.includes("\n")) {
    return [`${key}: |`, ...value.split(/\r?\n/).map((line) => `  ${line}`)];
  }
  // 纯 ASCII 安全词用裸值；其余用双引号包起来，frontmatter() 会去掉外层引号。
  if (/^[A-Za-z0-9_./-][A-Za-z0-9 _./()+-]*$/.test(value) && !value.includes(":")) return [`${key}: ${value}`];
  return [`${key}: ${JSON.stringify(value)}`];
}

function isBlockHead(line: string): boolean {
  return /^[A-Za-z0-9_-]+:\s*[>|][+-]?\s*$/.test(line);
}

function findClose(lines: string[]): number {
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") return i;
  }
  return -1;
}

function wantedKeys(fields: SkillMarketFields): Set<keyof SkillMarketFields> {
  return new Set(KEYS.filter((k) => fields[k] !== undefined));
}

function skipBlock(lines: string[], at: number, closeIdx: number): number {
  let i = at;
  while (i + 1 < closeIdx && (!lines[i + 1].trim() || /^\s/.test(lines[i + 1]))) i++;
  return i;
}

function keepLines(lines: string[], closeIdx: number, wanted: Set<keyof SkillMarketFields>): string[] {
  const kept: string[] = [];
  for (let i = 1; i < closeIdx; i++) {
    const line = lines[i];
    const m = /^([A-Za-z0-9_-]+):/.exec(line);
    const key = m?.[1] as keyof SkillMarketFields | undefined;
    if (key && wanted.has(key)) {
      // 替换掉的键如果原来是块标量，连它的缩进正文一起跳过。
      if (isBlockHead(line)) i = skipBlock(lines, i, closeIdx);
      continue;
    }
    kept.push(line);
  }
  return kept;
}

function insertedLines(fields: SkillMarketFields, wanted: Set<keyof SkillMarketFields>): string[] {
  const out: string[] = [];
  for (const key of KEYS) {
    if (!wanted.has(key)) continue;
    out.push(...yamlValue(key, fields[key] ?? ""));
  }
  return out;
}

/** 更新 / 插入顶层市场元数据字段；原文件没有 frontmatter 就在开头建一段。 */
export function updateSkillFrontmatter(text: string, fields: SkillMarketFields): string {
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const lines = src.split(/\r?\n/);
  const hasHead = lines[0]?.trim() === "---";
  const closeIdx = hasHead ? findClose(lines) : -1;
  if (hasHead && closeIdx < 0) throw new Error("SKILL.md 的 frontmatter 缺少闭合的 ---");
  const wanted = wantedKeys(fields);
  const kept = closeIdx > 0 ? keepLines(lines, closeIdx, wanted) : [];
  const fm = ["---", ...kept, ...insertedLines(fields, wanted), "---"];
  const body = closeIdx > 0 ? lines.slice(closeIdx + 1) : lines;
  return [...fm, ...body].join(eol);
}
