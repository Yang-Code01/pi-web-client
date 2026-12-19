/**
 * 被壳接管的会话「是什么」：跨代带过去的身份（#1068）。
 *
 * 壳不读会话元数据，这份身份由上一代脑推给它、随 snapshot 交给新脑；旧壳没有这份时，新脑按盘上
 * 线索兜底（普通会话认磁盘元数据，随手问认状态记录 / 临时目录里的会话文件），都认不出就不认 ——
 * 绝不退回默认名「新会话」+ 脑进程工作目录，让幽灵会话混进会话列表。
 */
import { scratchCwd } from "./paths.ts";
import { readMeta } from "./sessionfile.ts";

/** 随手问 (#86): what it is called, and the only tools it ever gets. Not user-settable. */
export const SCRATCH_NAME = "随手问";

/** 第一个非空字符串；一个都没有 → null（拼身份 / 默认名用，避开 `a || b` 链）。 */
export function firstNonEmpty(...values: (string | null | undefined)[]): string | null {
  for (const value of values) if (typeof value === "string" && value) return value;
  return null;
}

export interface SessionIdentity {
  cwd: string;
  file: string | null;
  name: string | null;
  scratch?: boolean;
}

/** 控制通道带来的身份（壳的 snapshot，或脑推给壳的帧）：只信形状对的字段，畸形的一律当「没有身份」。 */
export function parseSessionIdentity(raw: unknown): SessionIdentity | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.cwd !== "string" || !r.cwd) return null;
  return {
    cwd: r.cwd,
    file: typeof r.file === "string" && r.file ? r.file : null,
    name: firstNonEmpty(typeof r.name === "string" ? r.name : null),
    scratch: r.scratch === true,
  };
}

/** 身份不明的接管会话后来拿到会话文件：状态是 `hidden` 就看文件头补齐身份，解锁隐藏；拿不到 → null。 */
export function revealedHiddenPatch(
  file: string,
  fallbackName: string,
): { cwd: string; file: string; name: string; hidden: false } | null {
  const meta = readMeta(file);
  if (!meta) return null;
  return {
    cwd: meta.cwd,
    file: meta.file,
    name: firstNonEmpty(meta.name, meta.firstUserText?.slice(0, 40)) ?? fallbackName,
    hidden: false,
  };
}

export interface IdentityClues {
  /** 壳的 snapshot 带过来的身份（新壳有；旧壳没有 → null）。 */
  shell: SessionIdentity | null;
  /** 磁盘扫描到的会话元数据（普通会话才有；随手问在扫描根之外）。 */
  disk: { cwd: string; file: string | null; name: string | null } | null;
  /** 状态目录里记着的「当前随手问」id。 */
  scratchId: string | null;
  /** 随手问临时会话目录里按 id 找到的会话文件。 */
  scratchFile: string | null;
}

/**
 * 接管一条会话时它是什么：壳快照的身份最准；没有（旧壳）就退回磁盘线索；都认不出给 null。
 * 随手问始终只认自己的中性 cwd 与固定名，哪怕线索里缺了其中一项。
 */
export function resolveAdoptIdentity(id: string, clues: IdentityClues): SessionIdentity | null {
  if (clues.shell) {
    const ident: SessionIdentity = { ...clues.shell };
    if (ident.scratch) {
      ident.cwd = ident.cwd || scratchCwd();
      ident.file = ident.file ?? clues.scratchFile;
      ident.name = firstNonEmpty(ident.name, SCRATCH_NAME);
    }
    return ident;
  }
  if (clues.disk) {
    return { cwd: clues.disk.cwd, file: clues.disk.file, name: clues.disk.name, scratch: false };
  }
  const scratch = clues.scratchFile !== null || (clues.scratchId !== null && clues.scratchId === id);
  if (!scratch) return null;
  return { cwd: scratchCwd(), file: clues.scratchFile, name: SCRATCH_NAME, scratch: true };
}
