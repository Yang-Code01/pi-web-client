import type {
  ArtifactDiff,
  ArtifactList,
  GitCommitDetail,
  GitDiff,
  GitDiffFile,
  GitExecResult,
  GitHistory,
  GitInfo,
  GitOpParams,
  GitWorktreeState,
  Me,
  PreviewInfo,
  SessionState,
  SheetEditOp,
  SheetMatches,
  SheetMeta,
  SheetStructOp,
  SheetWindow,
  TrDoc,
  TrDocResp,
  TrJob,
  TrPrefsResp,
  TrSyncResp,
  TunnelState,
} from "./types.ts";
import type { GitRefs } from "./git-refs.ts";
import type {
  JiraDownloadPlan,
  JiraDownloadResult,
  JiraIssue,
  JiraIssueDetail,
  JiraProject,
  JiraRecentItem,
  JiraSearchMeta,
  JiraUserOption,
  RecentKind,
} from "./jira-shared.ts";
import type {
  MailAccountInput,
  MailAccountView,
  MailConfigView,
  MailDetailView,
  MailFolderView,
  MailOAuthLoginView,
  MailOAuthPollView,
  MailPolicyView,
  MailSendInput,
  MailSummary,
} from "./mail-shared.ts";
import type {
  AttendanceCancelResult,
  AttendanceLeave,
  AttendanceReminder,
  AttendanceReminderRule,
  AttendanceOvertime,
  AttendanceRecords,
  AttendanceState,
  AttendanceSubmitResult,
  DnsResult,
  SysNetwork,
  WinnatResult,
  SysOverview,
  SysPorts,
  SysServices,
  SysWorkclock,
  WorkclockAgentResult,
  WorkclockBackfill,
  WorkclockSettings,
} from "./sysmanage-types.ts";
import type { HotdeployRemoveResult, HotdeployRun, HotdeploySnapshot } from "./hotdeploy-types.ts";
import type { CtxInsightData } from "./context-insight-types.ts";
import type {
  GithubStateView,
  IssueDetailView,
  IssueRow,
  IssuesView,
  PullDetailView,
  PullRow,
  PullsView,
} from "./github-shared.ts";

/** 上传暂存区落盘后回给页面的那份文件。 */
export type UploadedFile = { path: string; name: string; size: number };

/**
 * D110: bridge 的错误响应是 `{ error, code?, params? }`。`error` 是中文兜底，`code` 才是给界面
 * 翻译用的键（`errText()` 拿 `code` + `params` 查词典）。两个字段都挂到 Error 上，认不出 `code`
 * 的地方仍然能用 `err?.message` 显示兜底句。
 */
async function failOf(
  res: Response,
  text: string,
): Promise<Error & { code?: string; params?: Record<string, string | number> }> {
  let message = text;
  let code: string | undefined;
  let params: Record<string, string | number> | undefined;
  try {
    const body = JSON.parse(text);
    message = body.error ?? text;
    code = body.code;
    params = body.params;
  } catch {
    /* keep raw text */
  }
  return Object.assign(new Error(message || `HTTP ${res.status}`), { status: res.status, code, params });
}

/** Small helper for the JSON POST routes; keeps the body shape in one place. */
function postJson<T>(path: string, body: unknown): Promise<T> {
  return req<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init });
  if (!res.ok) {
    const error = await failOf(res, await res.text().catch(() => ""));
    if (error.code === "session_not_found" && typeof window !== "undefined") {
      let sessionId = "";
      try {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
        sessionId = typeof body?.sessionId === "string" ? body.sessionId : "";
      } catch {
        // Requests without a JSON body can carry the session id in their query string.
      }
      if (!sessionId) sessionId = new URL(path, window.location.href).searchParams.get("id") ?? "";
      window.dispatchEvent(new CustomEvent("pi-session-not-found", { detail: { sessionId } }));
    }
    throw error;
  }
  return (await res.json()) as T;
}

/** `/api/stat` 的回答：文件夹、文件、不存在，或者不给看（权限）。 */
export type PathInfo = { path: string; kind: "dir" | "file" | "missing" | "denied"; parent: string | null };

/** #499：目录清单里的一条。`rel` 只在「包含子目录」的命中里出现。 */
export type DirEntry = { name: string; kind: "dir" | "file"; size?: number; mtime?: number; rel?: string };
export type DirSortKey = "name" | "size" | "mtime";
export type DirPageQuery = {
  q?: string;
  offset?: number;
  limit?: number;
  sort?: DirSortKey;
  dir?: "asc" | "desc";
  sub?: boolean;
  /** false = 只列目录（连总数也不算文件）。 */ files?: boolean;
};
/** 归一化之后的一页：永远有 `entries` / `total`，调用方不用再判旧桥。 */
export type DirPage = {
  path: string;
  parent: string | null;
  total: number;
  truncated: boolean;
  entries: DirEntry[];
  volumes?: { root: string; total: number; free: number }[];
  error?: string;
  /** D110：让前端把中文错误换成本地语言（`dirs_missing` / `dirs_unreadable`）。 */
  errCode?: string;
  /** 还有条目没量到大小/时间：先按名字显示，隔一会儿再问一次。 */
  statsPending?: boolean;
  /** false = 旧桥，整目录一次给完；此时筛选由前端自己过滤、排序控件不显示。 */
  paged: boolean;
};

/** 旧桥的整目录答案折成同一份形状：目录在前、文件在后，没带大小/时间（再由 fileStats 补）。 */
function legacyPage(raw: {
  path: string;
  parent: string | null;
  dirs: string[];
  files?: string[];
  volumes?: { root: string; total: number; free: number }[];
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
    error: raw.error,
    errCode: raw.errCode,
    paged: false,
  };
}

/** 缺了少哪块功能的 id：和 `bridge/src/deps.ts` 的 `PackageId` 同一组值（前端不 import 桥的源码，所以抄一份）。 */
export type DepPackageId = "subagents" | "questionnaire" | "todo" | "web-access";

/** 一个“本项目需要”的 pi 包：来源、下限版本、缺了少哪块功能、现在装没装。 */
export interface DepPackageStatus {
  source: string;
  name: string;
  /** 最低可接受版本；null = 不写下限。 */
  version: string | null;
  /** 缺了少哪块功能：id，文案在 app.ts 的 depsFeature() 里用 tr() 写。 */
  id: DepPackageId;
  installed: boolean;
  foundVersion: string | null;
  /** 装了但低于下限：下次 npm install 会升上去（D393）。 */
  behind: boolean;
}

/** `scripts/bootstrap.mjs` 跑完留在状态目录里的结果。 */
export interface DepsBootstrap {
  at: number;
  ok: boolean;
  error: string | null;
  installed: string[];
  skipped: string[];
  pi: string | null;
}

/** `/api/deps`：pi 够不够新 + 四个扩展在不在、要不要升（只读，只问本地 `pi list`）。 */
export interface DepsReport {
  pi: { version: string; min: string; ok: boolean };
  packages: DepPackageStatus[];
  /** 可选包（例如 billion-context）：没装不拦人，界面自己决定要不要灰掉。 */
  optional: { name: string; id: string; installed: boolean }[];
  /** 缺的个数（只数「根本没有」的）。 */
  missing: number;
  /** 下次 npm install 要动的个数：缺的 + 低于下限的（D393）。 */
  pending: number;
  ready: boolean;
  bootstrap: DepsBootstrap | null;
  command: string;
}

export const api = {
  me: () => req<Me>("/api/me"),
  /** D389 提醒中心：整份清单（平时靠 WS 的 `reminders` 帧，刷新 / 重连时取一次）。 */
  reminders: () => req<{ items: any[]; muted: string[]; settings: any; badge: number }>("/api/reminders"),
  /** 本项目需要什么（pi 版本 + 三个扩展）。只读；装是 `npm install` 的 postinstall 干的。 */
  deps: () => req<DepsReport>("/api/deps"),
  login: (passphrase: string) =>
    req<{ ok: true }>("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase }),
    }),
  logout: () => req<{ ok: true }>("/api/logout", { method: "POST" }),
  sessions: () => req<{ sessions: SessionState[]; tunnel: TunnelState }>("/api/sessions"),
  /** 设置 → 工具 → 上下文洞察：跨会话聚合（全体 / 分项目共用一份快照）。 */
  contextInsights: () => req<CtxInsightData>("/api/context/insights"),
  dirs: (path: string, files = false) =>
    req<{
      path: string;
      parent: string | null;
      dirs: string[];
      files?: string[];
      /** D62: used/total per drive root, only when listing the roots (empty path). */
      volumes?: { root: string; total: number; free: number }[];
      error?: string;
    }>(`/api/dirs?path=${encodeURIComponent(path)}${files ? "&files=1" : ""}`),
  /**
   * #499：一页目录清单。筛选、排序、递归都在桥端做，`total` 是过滤后的总数。
   * 旧桥没有 `page=1`：它照样答 dirs/files 名字数组，这里把它们折成 entries（`paged: false`），
   * 调用方据此退回「整目录一次给完 + 本地筛选」。
   */
  dirsPage: (path: string, q: DirPageQuery = {}) =>
    req<Partial<DirPage> & { path: string; parent: string | null; dirs: string[]; files?: string[] }>(
      `/api/dirs?page=1&path=${encodeURIComponent(path)}&q=${encodeURIComponent(q.q ?? "")}` +
        `&offset=${q.offset ?? 0}&limit=${q.limit ?? 200}&sort=${q.sort ?? "name"}&dir=${q.dir ?? "asc"}` +
        `${q.sub ? "&sub=1" : ""}&files=${q.files === false ? "0" : "1"}`,
    ).then((raw): DirPage =>
      Array.isArray(raw.entries)
        ? {
            ...legacyPage(raw),
            ...raw,
            entries: raw.entries,
            total: raw.total ?? raw.entries.length,
            truncated: raw.truncated === true,
            paged: true,
          }
        : legacyPage(raw),
    ),
  /** D62: sizes/mtimes for one directory, asked for separately so the file rows can paint first. */
  fileStats: (path: string) =>
    req<{ files: { name: string; size: number; mtime: number }[] }>(
      `/api/dirs?path=${encodeURIComponent(path)}&stats=1`,
    ),
  /**
   * 输入路径跳转：先问这条路径是文件夹、文件还是没有。/api/dirs 对文件答 ENOTDIR，读起来像坏了的
   * 文件夹，所以「进入 / 高亮父目录那一行 / 报错」这三条路要在请求列表之前先分清楚。
   */
  statPath: (path: string) => req<PathInfo>(`/api/stat?path=${encodeURIComponent(path)}`),
  clipboardFiles: () => req<{ paths: string[] }>("/api/clipboard-files"),
  /**
   * Q-021: branch of the repo containing `dir`, or null when it is not in one.
   * D240: 公网 / 局域网访客登录后也能读，不再按来源回 null。`fresh` skips the bridge's 5s cache.
   */
  git: async (dir: string, fresh = false): Promise<GitInfo | null> => {
    if (!dir) return null;
    const out = await req<{
      repo: string | null;
      branch?: string;
      detached?: boolean;
      empty?: boolean;
      dirty?: number;
    }>(`/api/git?dir=${encodeURIComponent(dir)}${fresh ? "&fresh=1" : ""}`);
    if (!out.repo) return null;
    return {
      repo: out.repo,
      branch: out.branch ?? "",
      detached: out.detached === true,
      empty: out.empty === true,
      dirty: out.dirty ?? 0,
    };
  },
  /**
   * D235: 分支操作工作台「历史」tab 的两列。桥回 `{repo:null, code}` 时抛错
   * （`empty` / `base_unknown` / 读不到），界面用 `errText()` 翻成人话。`fresh` 在 fetch 或写操作之后用一次。
   */
  gitHistory: async (dir: string, base = "", n = 80, fresh = false): Promise<GitHistory> => {
    const out = await req<GitHistory & { repo: string | null; code?: string; error?: string }>(
      `/api/git/history?dir=${encodeURIComponent(dir)}${base ? `&base=${encodeURIComponent(base)}` : ""}&n=${n}${fresh ? "&fresh=1" : ""}`,
    );
    if (!out.repo) throw Object.assign(new Error(out.error ?? "读不了分支历史"), { code: out.code });
    return out;
  },
  /** D235: 工作台里那个手动 fetch。失败也回 200 + `{ok:false, code, error}`，这里统一抛。 */
  gitFetch: async (dir: string): Promise<{ at: number; remote: string }> => {
    const out = await req<{ ok: boolean; at?: number; remote?: string; code?: string; error?: string }>(
      "/api/git/fetch",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dir }),
      },
    );
    if (!out.ok) throw Object.assign(new Error(out.error ?? "git fetch 失败"), { code: out.code });
    return { at: out.at ?? Date.now(), remote: out.remote ?? "origin" };
  },
  /**
   * #392 目录与仓库：展开一层时批量问「这些直接子目录里哪些自己是仓库」。
   * 值只可能是子目录自己的仓库（父仓库里的普通目录回 null）。D240: 公网 / 局域网同样可问。
   */
  gitProbe: async (
    dir: string,
    names: string[],
    fresh = false,
  ): Promise<{ probes: Record<string, GitInfo | null>; truncated: boolean }> => {
    const out = await postJson<{ probes?: Record<string, GitInfo | null>; truncated?: boolean }>("/api/git/probe", {
      dir,
      names,
      fresh,
    });
    const probes: Record<string, GitInfo | null> = {};
    for (const name of names) {
      const info = out.probes?.[name];
      probes[name] = info && info.repo ? info : null;
    }
    return { probes, truncated: out.truncated === true };
  },
  /** D235: 工作台的仓库状态（逐文件暂存/改动/冲突）。 */
  gitState: (dir: string) => postJson<GitWorktreeState>("/api/git/state", { dir }),
  /** D235: 本地 + 远程分组的分支列表，给切换、合并和对照检索用。 */
  gitRefs: (dir: string) => postJson<GitRefs>("/api/git/refs", { dir }),
  /** D235: 当前分支 vs 对照 / 单条提交 vs 父提交的并排富视图。 */
  gitDiff: (dir: string, base = "", target = "HEAD", commit = "", worktree = false) =>
    postJson<GitDiff>("/api/git/diff", { dir, base, target, commit, worktree }),
  /**
   * D289: 历史里点一行 → 这条提交的详情。桥端只读元信息 + `--numstat` 文件名，
   * **不读 blob**，所以比 `gitDiff(commit)` 便宜得多；单个文件的并排差异再点着拉 `gitCommitFile`。
   */
  gitCommit: async (dir: string, sha: string): Promise<GitCommitDetail> => {
    const out = await postJson<GitCommitDetail & { ok?: boolean; code?: string; error?: string }>("/api/git/commit", {
      dir,
      sha,
    });
    if (!out.sha) throw Object.assign(new Error(out.error ?? "读不了这条提交"), { code: out.code });
    return out;
  },
  /**
   * D289: 提交详情里点开某个文件时，才拉这一份并排差异（根提交左侧是空树）。
   * 只给 `@@` 块 + 3 行上下文，`from` 是块序号 —— 滚到底再要下一页，所以改在文件后半段的
   * 提交也看得到（整篇文件按行号硬对齐那套做不到这点）。
   */
  gitCommitFile: async (dir: string, sha: string, path: string, old = "", from = 0): Promise<GitDiffFile> => {
    const out = await postJson<GitDiffFile & { ok?: boolean; code?: string; error?: string }>("/api/git/commit-file", {
      dir,
      sha,
      path,
      old,
      from,
    });
    if (!out.path) throw Object.assign(new Error(out.error ?? "读不了这个文件的差异"), { code: out.code });
    return out;
  },
  /**
   * D235: 只发 id + 结构化 params，真正的 argv 由桥端白名单拼。
   * git 自己失败时也回 200 + 完整结果（退出码/stderr/state），界面据此画失败卡；
   * 只有 HTTP 层的错误才由 req() 抛出。
   */
  gitOp: (dir: string, id: string, params: GitOpParams = {}) =>
    postJson<GitExecResult>("/api/git/op", { dir, id, params }),
  /** Bytes of an image on the bridge machine, as a File the composer can attach. */
  image: async (path: string): Promise<File> => {
    const res = await fetch(`/api/image?path=${encodeURIComponent(path)}`, { credentials: "same-origin" });
    if (!res.ok) throw await failOf(res, await res.text().catch(() => ""));
    const blob = await res.blob();
    return new File([blob], path.split(/[\\/]/).pop() ?? "image", { type: blob.type });
  },
  /**
   * #455 「从本设备选文件」：非图片原件直传桥的上传暂存区。用 XHR 是为了拿到上传进度；
   * 返回的绝对路径再插进输入框，模型用工具去读。
   */
  uploadFile: (sessionId: string, file: File, onProgress: (ratio: number | null) => void): Promise<UploadedFile> => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const query = new URLSearchParams({ session: sessionId, name: file.name || "file" });
      xhr.open("POST", `/api/uploads?${query.toString()}`);
      xhr.withCredentials = true;
      xhr.upload.onprogress = (ev) => {
        onProgress(ev.lengthComputable && ev.total ? ev.loaded / ev.total : null);
      };
      xhr.onload = () => {
        let body: any = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          body = null;
        }
        if (xhr.status >= 200 && xhr.status < 300 && typeof body?.path === "string") resolve(body);
        else {
          // 旧桥没有这个路由：404 且没有 JSON 错误体，别把它报成「会话不存在」。
          const code = body?.code ?? (xhr.status === 404 ? "unsupported" : "upload");
          reject(Object.assign(new Error(body?.error ?? `HTTP ${xhr.status}`), { status: xhr.status, code }));
        }
      };
      xhr.onerror = () => reject(Object.assign(new Error("network"), { code: "network" }));
      xhr.send(file);
    });
  },
  /** 批量上传中途失败时回滚已经落盘的那几份；删不掉也不该盖住真正的失败原因。 */
  removeUpload: (sessionId: string, path: string): Promise<{ ok: boolean }> =>
    postJson<{ ok: boolean }>("/api/uploads/remove", { session: sessionId, path }).catch(() => ({ ok: false })),
  preview: (sessionId: string, path: string) =>
    req<PreviewInfo>("/api/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, path }),
    }),
  /**
   * D208: 产物弹窗的两条数据。
   * 列表由页面把重放历史时收到的 write/edit 与 open_preview 递过去（路径 + 工具 + 次数 + 是否交付），桥负责解析/查基线/算行数；
   * 差异按路径单独取，切文件时只多拉这一份。
   */
  artifactsList: (
    sessionId: string,
    items: { path: string; tool: string; writes: number; delivered?: boolean; mentioned?: boolean }[],
  ) =>
    req<ArtifactList>("/api/artifacts/list", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, items }),
    }),
  artifactDiff: (sessionId: string, path: string) =>
    req<ArtifactDiff>("/api/artifacts/diff", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, path }),
    }),
  /** D166: sheet metadata and one visible row window, both keyed by the /api/preview grant token. */
  sheetMeta: (token: string) =>
    req<SheetMeta>("/api/sheet/meta", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    }),
  /** #112: ask the bridge to lay out the page view (or report it already done); returns a ready|pending|failed id. */
  sheetPdf: (token: string, retry = false) =>
    req<{ id: string; status: "ready" | "pending" | "failed"; error?: string; code?: string }>("/api/sheet/pdf", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, retry }),
    }),
  /** #112: the byte endpoint the iframe points at once the page view is ready. */
  sheetPdfUrl: (id: string, token: string) =>
    `/api/sheet/pdf?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`,
  /** D209: same two-stage contract as the page view, but PowerPoint lays the deck out. */
  slidesPdf: (token: string, retry = false) =>
    req<{ id: string; status: "ready" | "pending" | "failed"; error?: string; code?: string }>("/api/slides/pdf", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, retry }),
    }),
  slidesPdfUrl: (id: string, token: string) =>
    `/api/slides/pdf?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`,
  sheetWindow: (token: string, sheet: string, r0: number, r1: number, c0: number, c1: number) =>
    req<SheetWindow>("/api/sheet/window", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, sheet, r0, r1, c0, c1 }),
    }),
  /** #107: whole-sheet search, server side — the page only ever holds one visible window. */
  sheetFind: (token: string, sheet: string, q: string) =>
    req<SheetMatches>("/api/sheet/find", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, sheet, q }),
    }),
  /** #432: write edited cells back into the workbook (bridge patches the sheet XML and re-zips). */
  sheetEdit: (token: string, sheet: string, ops: SheetEditOp[]) =>
    req<{ mtime: number; size: number; cells: number }>("/api/sheet/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, sheet, ops }),
    }),
  /** #434: 合并 / 插入删除行列 / 排序，立刻写回。 */
  sheetStruct: (token: string, sheet: string, op: SheetStructOp) =>
    req<{ mtime: number; size: number; rows: number }>("/api/sheet/struct", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, sheet, op }),
    }),
  /** #427: one image from the workbook, addressed by its zip part inside this sheet's meta. */
  sheetMediaUrl: (token: string, sheet: string, id: string) =>
    `/api/sheet/media?token=${encodeURIComponent(token)}&sheet=${encodeURIComponent(sheet)}&id=${encodeURIComponent(id)}`,
  /** D166/#106 出口: hand the previewed workbook to this desktop's own program (Excel). */
  openFile: (token: string) =>
    req<{ ok: boolean; message: string }>("/api/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    }),
  /** Write an edited text file back. 409 means the file changed on disk while it was open. */
  save: (sessionId: string, body: { path: string; text: string; mtime: number; size: number; copy?: boolean }) =>
    req<{ path: string; mtime: number; size: number }>("/api/save", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, ...body }),
    }),
  /** 预览里的翻译对照：翻一份、缓存在桥的状态目录、可改译文、可把改动写回原文。 */
  trDoc: (sessionId: string, path: string, lang: string) =>
    postJson<TrDocResp>("/api/translate/doc", { sessionId, path, lang }),
  /** 本机偏好：不传 `model` / `concurrency` 只读，传了就写。 */
  trPrefs: (model?: string, concurrency?: number) =>
    postJson<TrPrefsResp>("/api/translate/prefs", {
      ...(model === undefined ? {} : { model }),
      ...(concurrency === undefined ? {} : { concurrency }),
    }),
  /** `at`：页面视口在整篇的 0–1 位置，桥拿它决定先翻哪一节（D392 修订）。 */
  trStart: (
    sessionId: string,
    body: { path: string; lang: string; provider: string; model: string; force?: boolean; at?: number },
  ) => postJson<{ job: TrJob }>("/api/translate/start", { sessionId, ...body }),
  trJob: (id: string) => req<{ job: TrJob }>(`/api/translate/job?id=${encodeURIComponent(id)}`),
  trCancel: (id: string) => postJson<{ ok: boolean }>("/api/translate/cancel", { id }),
  trSave: (sessionId: string, body: { path: string; lang: string; text: string }) =>
    postJson<{ doc: TrDoc }>("/api/translate/save", { sessionId, ...body }),
  trSync: (sessionId: string, body: { path: string; lang: string; provider?: string; model?: string }) =>
    postJson<TrSyncResp>("/api/translate/sync", { sessionId, ...body }),
  trApply: (id: string) =>
    postJson<{ path: string; mtime: number; size: number; backup: string }>("/api/translate/apply", { id }),
  /** D69: open the folder holding this file in the desktop's own file manager (local / LAN only). */
  reveal: (path: string) =>
    req<{ ok: boolean; message: string }>("/api/reveal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path }),
    }),
  tunnel: (action: "start" | "stop") =>
    req<{ tunnel: TunnelState }>("/api/tunnel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    }),
  /** 邮箱面板。授权码只存桥那边，这里从来看不到它。 */
  mailConfig: () => req<MailConfigView>("/api/mail/config"),
  mailSaveAccount: (body: MailAccountInput) =>
    postJson<{ ok: true; account: MailAccountView }>("/api/mail/accounts", body),
  mailDeleteAccount: (id: string) =>
    req<{ ok: true }>(`/api/mail/accounts/${encodeURIComponent(id)}`, { method: "DELETE" }),
  mailTestAccount: (id: string) =>
    postJson<{ ok: boolean; imap: { ok: boolean; error?: string }; smtp: { ok: boolean; error?: string } }>(
      `/api/mail/accounts/${encodeURIComponent(id)}/test`,
      {},
    ),
  // Microsoft 登录：start 拿设备码，poll 问一次「授权完了吗」，logout 清令牌。
  // 令牌始终在桥那边，这三条请求与响应里都不含它。
  mailOAuthStart: (accountId: string) =>
    postJson<{ ok: true; login: MailOAuthLoginView }>("/api/mail/oauth/start", { accountId }),
  mailOAuthPoll: (accountId: string) =>
    postJson<{ ok: true } & MailOAuthPollView>("/api/mail/oauth/poll", { accountId }),
  mailOAuthCancel: (accountId: string) => postJson<{ ok: true }>("/api/mail/oauth/cancel", { accountId }),
  mailOAuthLogout: (accountId: string) =>
    postJson<{ ok: true; account?: MailAccountView }>("/api/mail/oauth/logout", { accountId }),
  mailSavePolicy: (patch: Partial<MailPolicyView>) =>
    postJson<{ ok: true; policy: MailPolicyView }>("/api/mail/policy", patch),
  mailFolders: (account?: string) =>
    req<{ folders: MailFolderView[] }>(`/api/mail/folders${account ? `?account=${encodeURIComponent(account)}` : ""}`),
  mailMessages: (p: { account?: string; folder?: string; limit?: number; offset?: number; unread?: boolean }) => {
    const q = new URLSearchParams();
    if (p.account) q.set("account", p.account);
    if (p.folder) q.set("folder", p.folder);
    if (p.limit) q.set("limit", String(p.limit));
    if (p.offset) q.set("offset", String(p.offset));
    if (p.unread) q.set("unread", "1");
    const qs = q.toString();
    return req<{ folder: string; messages: MailSummary[] }>(`/api/mail/messages${qs ? `?${qs}` : ""}`);
  },
  mailMessage: (p: { account?: string; folder?: string; uid: number }) => {
    const q = new URLSearchParams({ uid: String(p.uid) });
    if (p.account) q.set("account", p.account);
    if (p.folder) q.set("folder", p.folder);
    return req<{ message: MailDetailView; attachmentsAllowed: boolean }>(`/api/mail/message?${q.toString()}`);
  },
  /** 发送与存草稿走同一条路：`draft: true` 时桥只往草稿箱里写。 */
  mailSend: (body: MailSendInput) =>
    postJson<{ ok: true; messageId?: string; draftUid?: number }>("/api/mail/send", body),
  /** 附件直链（`inline:true` 给正文 <img>）。人自己点的不看「取附件」那个 AI 开关（D264）。 */
  mailAttachmentUrl: (p: { account?: string; folder?: string; uid: number; index: number; inline?: boolean }) => {
    const q = new URLSearchParams({ uid: String(p.uid), index: String(p.index) });
    if (p.account) q.set("account", p.account);
    if (p.folder) q.set("folder", p.folder);
    if (p.inline) q.set("inline", "1");
    return `/api/mail/attachment?${q.toString()}`;
  },
  /** #248：Jira 面板。token 只在桥那边，这里拿到的是掩码；保存失败会抛带 `code` 的错。 */
  jiraConfig: () =>
    req<{ configured: boolean; siteUrl: string; email: string; keyMask: string; readonly: boolean }>(
      "/api/jira/config",
    ),
  jiraSave: (body: { siteUrl: string; email: string; apiKey: string }) =>
    req<{
      ok: true;
      me: { accountId: string; displayName: string; email: string; timezone: string; avatarUrl: string };
    }>("/api/jira/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  jiraClear: () => req<{ ok: true }>("/api/jira/config", { method: "DELETE" }),
  jiraMe: () =>
    req<{ accountId: string; displayName: string; email: string; timezone: string; avatarUrl: string }>("/api/jira/me"),
  /** #249：桥固定查「分配给我 + 未解决」；refresh 绕过桥的 60 秒缓存（D203）。 */
  jiraIssues: (refresh = false) => req<{ issues: JiraIssue[] }>(`/api/jira/issues${refresh ? "?refresh=1" : ""}`),
  jiraRecent: (kind: RecentKind, refresh = false) =>
    req<{ kind: RecentKind; items: JiraRecentItem[]; skipped: number }>(
      `/api/jira/recent?kind=${kind}${refresh ? "&refresh=1" : ""}`,
    ),
  jiraProjects: (refresh = false) =>
    req<{ projects: JiraProject[] }>(`/api/jira/projects${refresh ? "?refresh=1" : ""}`),
  /** #257：结构化条件由页面拼 query，桥端负责校验、拼 JQL 与关注者降级。#407：工单号模糊时回 `fuzzy`（D243）。 */
  jiraSearch: (params: string) =>
    req<{
      issues: JiraIssue[];
      nextPageToken?: string;
      isLast: boolean;
      degraded?: { watchers: boolean };
      fuzzy?: { token: string; fallback?: boolean };
    }>(`/api/jira/search${params ? `?${params}` : ""}`),
  /** #257：类型 / 优先级 / 项目内状态。`project` 为空时 `statuses` 也是空的。 */
  jiraSearchMeta: (project?: string) =>
    req<JiraSearchMeta>(`/api/jira/meta${project ? `?project=${encodeURIComponent(project)}` : ""}`),
  /** #257：人员选择器的候选。桥端 403 时回 `{users: [], unavailable: true}`。 */
  jiraUsers: (q: string) =>
    req<{ users: JiraUserOption[]; unavailable?: boolean }>(`/api/jira/users?q=${encodeURIComponent(q)}`),
  /** #250：单工单详情。key 只做形状校验（桥端权威）；description 是 ADF，由页面转文本（D204）。 */
  jiraIssue: (key: string) => req<JiraIssueDetail>(`/api/jira/issues/${encodeURIComponent(key)}`),
  /** #251：附件根目录。隧道访客只能读；写入由桥回 403 `tunnel_readonly`。 */
  jiraAttachRoot: () => req<{ root: string | null }>("/api/jira/attachments/root"),
  jiraSetAttachRoot: (root: string) =>
    req<{ ok: true; root: string }>("/api/jira/attachments/root", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root }),
    }),
  /** #251 / #407：把这单的附件收下来。`conflict` = 撞到同名文件时怎么办：不带 → 409 带清单（先问），`skip` 跳过已存在的、其余照下，`overwrite` 全部重写。 */
  jiraDownload: (key: string, conflict?: "skip" | "overwrite") =>
    req<JiraDownloadResult>(
      `/api/jira/issues/${encodeURIComponent(key)}/download${conflict ? `?conflict=${conflict}` : ""}`,
      { method: "POST" },
    ),
  /** #407：只算不写 —— 每个附件会落到哪、是不是已经在目录里；交接前判断「还缺几个」也用它。只读，隧道也允许。 */
  jiraDownloadPlan: (key: string) => req<JiraDownloadPlan>(`/api/jira/issues/${encodeURIComponent(key)}/download`),
  /** #252/D209：这单在本机已经下过几个文件；没下过时 `{ dir: null, count: 0 }`。只读磁盘，隧道也允许。
   *  file 级的 `path` 是桥拼好的绝对路径（页面不该自己拼分隔符）。 */
  jiraDownloaded: (key: string) =>
    req<{
      dir: string | null;
      count: number;
      files?: { name: string; path: string; size: number; mtime: number }[];
    }>(`/api/jira/issues/${encodeURIComponent(key)}/downloaded`),
  /** #266：本机管理。读本机与局域网；公网拿到的已经由桥打码。 */
  sysOverview: () => req<SysOverview>("/api/sys?section=overview"),
  sysNetwork: () => req<SysNetwork>("/api/sys?section=network"),
  sysPorts: () => req<SysPorts>("/api/sys?section=ports"),
  sysServices: () => req<SysServices>("/api/sys?section=services"),
  /** 写只有 DNS；桥端本机/局域网预授权，公网 403。每次应用都会在主机桌面弹 UAC。 */
  sysDnsApply: (guid: string, servers: string[]) =>
    req<DnsResult>("/api/sys/dns", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ guid, servers }),
    }),
  sysDnsRestore: (guid: string) =>
    req<DnsResult>("/api/sys/dns/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ guid }),
    }),
  sysWinnatRestart: () => req<WinnatResult>("/api/sys/winnat/restart", { method: "POST" }),
  /** 上下班：读只列最近 30 天；写（工时、工作日、记录器开关、回填）公网 403。 */
  sysWorkclock: () => req<SysWorkclock>("/api/sys?section=workclock"),
  sysWorkclockSettings: (patch: Partial<Pick<WorkclockSettings, "hours" | "workdays" | "notify">>) =>
    req<WorkclockSettings>("/api/sys/workclock/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }),
  /** 装 / 卸常驻记录器（写 HKCU 的 Run 项，不要管理员）。 */
  sysWorkclockAgent: (action: "install" | "uninstall") =>
    req<WorkclockAgentResult>("/api/sys/workclock/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    }),
  /** 提权读 Security 日志回填历史：解锁看 4624 的 LogonType，锁屏看 4800/4801。一次 UAC。 */
  sysWorkclockBackfill: () => req<WorkclockBackfill>("/api/sys/workclock/backfill", { method: "POST" }),
  // ---- 考勤（本机管理第六页）。隧道访客在桥端就 404，这里不用再判。）
  attendanceState: () => req<AttendanceState>("/api/attendance/state"),
  attendanceRecords: (start: string, end: string) =>
    req<AttendanceRecords>(`/api/attendance/records?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`),
  attendanceSaveConfig: (body: { apiBase: string; pageBase: string; account: string }) =>
    req<{ ok: true }>("/api/attendance/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  attendanceLogin: (body: { account: string; password: string }) =>
    postJson<{ ok: true; userName: string; workNoMask: string }>("/api/attendance/login", body),
  attendanceLogout: () => req<{ ok: true }>("/api/attendance/logout", { method: "POST" }),
  /** 已存的本机密码（桥端 DPAPI 解密）。设置页拿来回填密码框，眼睛按钮只切 input 的 type。 */
  attendancePassword: () => req<{ password: string }>("/api/attendance/password"),
  attendanceOvertime: () => req<AttendanceOvertime>("/api/attendance/overtime"),
  attendanceOvertimeSubmit: (body: Record<string, unknown>) =>
    postJson<AttendanceSubmitResult>("/api/attendance/overtime", body),
  /** 不带 `confirm` 的那一发只拿回 `needConfirm`，页面据此让人再点一次。 */
  attendanceOvertimeCancel: (code: number, confirm = false) =>
    req<AttendanceCancelResult>(`/api/attendance/overtime/cancel?code=${code}${confirm ? "&confirm=1" : ""}`, {
      method: "POST",
    }),
  attendanceLeave: () => req<AttendanceLeave>("/api/attendance/leave"),
  attendanceLeaveSubmit: (body: Record<string, unknown>) =>
    postJson<AttendanceSubmitResult>("/api/attendance/leave", body),
  attendanceLeaveCancel: (code: number, type: string, confirm = false) =>
    req<AttendanceCancelResult>(
      `/api/attendance/leave/cancel?code=${code}&type=${encodeURIComponent(type)}${confirm ? "&confirm=1" : ""}`,
      { method: "POST" },
    ),
  attendancePurge: () => req<{ ok: true }>("/api/attendance/config", { method: "DELETE" }),
  attendanceReminder: () => req<AttendanceReminder>("/api/attendance/reminder"),
  attendanceReminderSave: (rule: AttendanceReminderRule) =>
    req<AttendanceReminder>("/api/attendance/reminder", { method: "PUT", body: JSON.stringify(rule) }),
  /** 立刻发一条测试通知（走系统通知，不受「页面在前台就不弹」的限制）。 */
  attendanceReminderTest: () => postJson<{ sent: number; failed: number }>("/api/attendance/reminder/test", {}),
  /** 热部署：换分支 → 编译 → 换进程。写接口只在桥端本机/局域网放行，公网 403。 */
  hotdeploy: () => req<HotdeploySnapshot>("/api/hotdeploy"),
  hotdeployLog: (lines = 160) => req<{ lines: string[] }>(`/api/hotdeploy/log?lines=${lines}`),
  hotdeployRun: (branch: string, stash = false) =>
    postJson<{ ok: boolean; run: HotdeployRun }>("/api/hotdeploy/run", { branch, ...(stash ? { stash: true } : {}) }),
  hotdeployRemoveWorktree: (path: string, force = false) =>
    postJson<HotdeployRemoveResult>("/api/hotdeploy/remove-worktree", { path, force }),
  /** 有壳时唯一那个「一次性全停」的入口：壳 → 收会话 → 退出。没壳（旧桥）会 404。 */
  hostStop: () => postJson<{ ok: boolean; stopping: boolean }>("/api/host/stop", {}),
  notifyTest: () => req<{ push: number; wechat: string }>("/api/notify-test", { method: "POST" }),
  subscribe: (sub: PushSubscriptionJSON) =>
    req<{ ok: true }>("/api/push/subscribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(sub),
    }),
};

/**
 * GitHub 通道（`bridge/src/github.ts`）。面板与链接卡共用这一组，不在两处各拼一串 URL。
 * 账号与凭据只在桥那边：这里只能看到登录名与「PAT 存好了」。
 */
export const githubApi = {
  state: (sessionId: string, cwd: string) =>
    req<GithubStateView>(`/api/github/state?sessionId=${encodeURIComponent(sessionId)}&cwd=${encodeURIComponent(cwd)}`),
  pulls: (sessionId: string, cwd: string, repo?: string) =>
    req<PullsView>(
      `/api/github/pulls?sessionId=${encodeURIComponent(sessionId)}&cwd=${encodeURIComponent(cwd)}` +
        (repo ? `&repo=${encodeURIComponent(repo)}` : ""),
    ),
  /**
   * PR 详情。`repo` 来自**链接卡**：卡片可能指向别的仓库，不传它就落到「当前会话 cwd 那个仓库」，
   * 于是点别的仓库的卡会显示本仓同号的 PR（评审抓到的错数据）。
   */
  pull: (sessionId: string, cwd: string, number: number, repo?: string) =>
    req<PullDetailView>(
      `/api/github/pr?sessionId=${encodeURIComponent(sessionId)}&cwd=${encodeURIComponent(cwd)}&number=${number}` +
        (repo ? `&repo=${encodeURIComponent(repo)}` : ""),
    ),
  /** 聊天里的链接卡只要一行（一次 REST，不拉文件差异）。仓库直接拿链接里的那个，不按会话算。 */
  card: (repo: string, number: number, kind: "pull" | "issue" = "pull") =>
    // issue 撞上 PR 号时桥明确回 `issue: null`（不是缺字段）：类型得照实写。
    req<{ ok: boolean; pull?: PullRow | null; issue?: IssueRow | null }>(
      `/api/github/card?repo=${encodeURIComponent(repo)}&number=${number}${kind === "issue" ? "&kind=issue" : ""}`,
    ),
  /**
   * 没有会话的页（内网通的详情弹层）用的 PR 详情：仓库来自卡片的链接，不传 cwd / sessionId
   * —— 桥那边 `repoAccess()` 只在**没有** `repo` 时才按 cwd 算，账号自然也回落到全局设置。
   */
  pullDetail: (repo: string, number: number) =>
    req<PullDetailView>(`/api/github/pr?repo=${encodeURIComponent(repo)}&number=${number}`),
  /** 同上，issue 一侧。返回 `kind: "pull"` 时说明这一号其实是 PR，调用方改走 `pullDetail()`。 */
  issueDetail: (repo: string, number: number) =>
    req<IssueDetailView>(`/api/github/issue?repo=${encodeURIComponent(repo)}&number=${number}`),
  /** 列表第二颗页签：本仓库所有开着的 issue（桥已经把 PR 滤掉）。 */
  issues: (sessionId: string, cwd: string, repo?: string) =>
    req<IssuesView>(
      `/api/github/issues?sessionId=${encodeURIComponent(sessionId)}&cwd=${encodeURIComponent(cwd)}` +
        (repo ? `&repo=${encodeURIComponent(repo)}` : ""),
    ),
  /**
   * issue 详情。跟 `pull` 一样，`repo` 来自链接卡（卡片可能指向别的仓库）。
   * 返回 `kind: "pull"` 时说明这一号其实是 PR，调用方改走 `pull()`。
   */
  issue: (sessionId: string, cwd: string, number: number, repo?: string) =>
    req<IssueDetailView>(
      `/api/github/issue?sessionId=${encodeURIComponent(sessionId)}&cwd=${encodeURIComponent(cwd)}&number=${number}` +
        (repo ? `&repo=${encodeURIComponent(repo)}` : ""),
    ),
  /** 会话级临时换号；`login` 给空串就回到「继承工作区」。 */
  setAccount: (sessionId: string, login: string) => postJson<{ ok: true }>("/api/github/account", { sessionId, login }),
  /** 记成这个**工作区**的默认账号（写 `<cwd>/.pi/settings.json`，跟着仓库走）。 */
  setProjectAccount: (cwd: string, login: string) =>
    postJson<{ ok: true; file: string }>("/api/github/project-account", { cwd, login }),
  /** 存一枚 fine-grained PAT：桥先拿它问一次 `/user`，认不出是谁就不存。 */
  putPat: (token: string) => postJson<{ ok: true; login: string; encrypted: boolean }>("/api/github/pat", { token }),
  deletePat: (login: string) =>
    req<{ ok: true }>(`/api/github/pat?login=${encodeURIComponent(login)}`, { method: "DELETE" }),
};
