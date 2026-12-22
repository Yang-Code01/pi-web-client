import { tr } from "./i18n/index.ts";

/** 评审意见抬头与内网通预填共用的 PR 段：`PR #号 标题（head → base）`（缺的字段按既有规则省略 / ? 占位）。 */
export function pullHeadline(pull: { pr: string | number; title?: string; head?: string; base?: string }): string {
  const title = pull.title ? ` ${pull.title}` : "";
  const head = pull.head ?? "";
  const base = pull.base ?? "";
  const refs =
    head !== "" || base !== ""
      ? tr("（{p1} → {p2}）", { p1: head !== "" ? head : "?", p2: base !== "" ? base : "?" })
      : "";
  return tr("PR #{p1}{p2}{p3}", { p1: String(pull.pr), p2: title, p3: refs });
}

/** 抬头里的仓库段：`仓库：owner/name`。 */
export function repoHeadline(repo: string): string {
  return tr("仓库：{p1}", { p1: repo });
}

/** 把抬头各段连起来（语言相关的分号）。 */
export function joinHeadline(bits: readonly string[]): string {
  return bits.join(tr("；"));
}
