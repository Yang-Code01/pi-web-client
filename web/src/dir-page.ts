/**
 * 目录清单与路径判定的对外类型 + 旧桥答案归一（#499）。
 *
 * 从 `api.ts` 拆出来（D498 行数棘轮）：类型与纯归一逻辑不占请求层的位置；`api.ts` 原样
 * re-export，调用方仍从 `./api.ts` 拿这些类型。
 */

/** `/api/stat` 的回答：文件夹、文件、不存在，或者不给看（权限）。 */
export interface PathInfo {
  path: string;
  kind: "dir" | "file" | "missing" | "denied";
  parent: string | null;
}

/** #499：目录清单里的一条。`rel` 只在「包含子目录」的命中里出现。 */
export interface DirEntry {
  name: string;
  kind: "dir" | "file";
  size?: number;
  mtime?: number;
  rel?: string;
}
export type DirSortKey = "name" | "size" | "mtime";
export interface DirPageQuery {
  q?: string;
  offset?: number;
  limit?: number;
  sort?: DirSortKey;
  dir?: "asc" | "desc";
  sub?: boolean;
  /** false = 只列目录（连总数也不算文件）。 */ files?: boolean;
  /** 文件弹层 / 文件管理器带它：根目录额外返回 `wslDistros`。 */
  wsl?: boolean;
}
/** 归一化之后的一页：永远有 `entries` / `total`，调用方不用再判旧桥。 */
export interface DirPage {
  path: string;
  parent: string | null;
  total: number;
  truncated: boolean;
  entries: DirEntry[];
  volumes?: { root: string; total: number; free: number }[];
  /** 根目录启用了 WSL 时才有：发行版名（已过滤 docker-*）。 */
  wslDistros?: string[];
  error?: string;
  /** D110：让前端把中文错误换成本地语言（`dirs_missing` / `dirs_unreadable`）。 */
  errCode?: string;
  /** 还有条目没量到大小/时间：先按名字显示，隔一会儿再问一次。 */
  statsPending?: boolean;
  /** false = 旧桥，整目录一次给完；此时筛选由前端自己过滤、排序控件不显示。 */
  paged: boolean;
}

/** 旧桥的整目录答案折成同一份形状：目录在前、文件在后，没带大小/时间（再由 fileStats 补）。 */
export function legacyPage(raw: {
  path: string;
  parent: string | null;
  dirs: string[];
  files?: string[];
  volumes?: { root: string; total: number; free: number }[];
  wslDistros?: string[];
  error?: string;
  errCode?: string;
}): DirPage {
  return {
    path: raw.path,
    parent: raw.parent,
    total: raw.dirs.length + (raw.files?.length ?? 0),
    truncated: false,
    entries: [
      ...raw.dirs.map((name) => ({ name, kind: "dir" as const })),
      ...(raw.files ?? []).map((name) => ({ name, kind: "file" as const })),
    ],
    volumes: raw.volumes,
    wslDistros: raw.wslDistros,
    error: raw.error,
    errCode: raw.errCode,
    paged: false,
  };
}
