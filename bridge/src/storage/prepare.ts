/**
 * 新位置能不能用、怎么备好（D658）：校验 → 建目录 → 收紧权限 → 真的建一个目录链接试一下。
 *
 * 拒绝的理由都按「选了它以后会怎么坏」来定，每一条都带稳定的 `code`，页面按它翻译。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { stateDir, writeJson } from "../paths.ts";
import type { StorageCheck } from "./protocol.ts";
import { bulkPath, MARKER, storageRoots } from "./layout.ts";
import { codeOf, isInside, linkDir, samePath } from "./tree.ts";

const FOLDER = "pi-web-client";
/** 搬完之后那块盘至少还得剩这么多：顶着 0 字节写，SQLite 和日志先坏。 */
export const HEADROOM = 1024 * 1024 * 1024;

export class StorageError extends Error {
  readonly code: string;
  readonly params: Record<string, string | number>;
  constructor(code: string, message: string, params: Record<string, string | number> = {}) {
    super(message);
    this.code = code;
    this.params = params;
  }
}

interface Marker {
  app: string;
  /** 这份数据是哪个状态目录的；别的实例 / 别的用户的不能混用。 */
  home: string;
  note: string;
  /** 权限收紧成功没有：记在这里，隔多久再选中它都知道别的账号读不读得到。 */
  aclOk: boolean;
}

function readMarker(base: string): Marker | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(base, MARKER), "utf8")) as Marker;
    return raw?.app === FOLDER ? raw : null;
  } catch {
    return null;
  }
}

function isEmptyOrMissing(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch (err) {
    if (codeOf(err) === "ENOENT") return true;
    throw err;
  }
}

/** 往上找，离得最近的那个已经存在的目录（问剩余空间、查 git 都要一个真目录）。 */
function existingAncestor(dir: string): string {
  let at = path.resolve(dir);
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  return at;
}

export function freeBytes(dir: string): number | null {
  try {
    const st = fs.statfsSync(existingAncestor(dir));
    return st.bavail * st.bsize;
  } catch {
    return null;
  }
}

function insideRepo(dir: string): string | null {
  for (let at = existingAncestor(dir); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, ".git"))) return at;
    if (path.dirname(at) === at) return null;
  }
}

/**
 * 用户选的目录 → 真正放数据的目录：在里面套一层 `pi-web-client`，这样选盘符根也不会撒一地。
 * 选中的本来就是我们以前建的那个（带标记文件）就直接用，好让「继续」「换回去」选得中。
 */
function baseFor(picked: string): string {
  return readMarker(picked) ? picked : path.join(picked, FOLDER);
}

/** 选的目录能不能当新位置；能就返回真正的位置，不能就抛 `StorageError`。不写盘。 */
export function resolveTarget(input: string): string {
  const picked = String(input ?? "").trim();
  if (!picked || !path.isAbsolute(picked)) throw new StorageError("storage_not_absolute", "要选一个完整的目录路径");
  // UNC（`\\server\share`、`\\wsl.localhost`）做不了目录链接，SQLite 放网络盘上也会坏。
  // 映射成盘符的网络盘（`Z:`）要还原成真实路径才看得出来。
  if (/^[\\/]{2}/.test(picked) || /^[\\/]{2}/.test(realPath(picked)))
    throw new StorageError("storage_network", "网络位置不行，要选这台电脑上的盘");
  if (!fs.statSync(picked, { throwIfNoEntry: false })?.isDirectory())
    throw new StorageError("storage_no_dir", `没有这个目录：${picked}`, { dir: picked });

  const base = path.resolve(baseFor(picked));
  for (const root of storageRoots()) {
    if (isInside(base, root.home))
      throw new StorageError("storage_inside_home", "这就在默认位置里面，换一个别的目录", { dir: root.home });
  }
  const repo = insideRepo(base);
  if (repo)
    throw new StorageError("storage_in_repo", `${repo} 是 git 仓库，git clean 会把数据一起删掉，换一个目录`, {
      dir: repo,
    });
  const marker = readMarker(base);
  if (marker && !samePath(marker.home, stateDir()))
    throw new StorageError("storage_taken", `${base} 里是另一份 pi-web-client 的数据（${marker.home}）`, {
      dir: base,
      home: marker.home,
    });
  if (!marker && !isEmptyOrMissing(base))
    throw new StorageError("storage_not_empty", `${base} 里已经有别的东西了，换一个目录`, { dir: base });
  return base;
}

function realPath(dir: string): string {
  try {
    return fs.realpathSync.native(dir).replace(/^\\\\\?\\(?!UNC)/, "");
  } catch {
    return dir;
  }
}

/**
 * 新位置里已经有以前搬过去的数据，就不许再往里复制。
 *
 * 复制是「让那边变得和这边一样」，多出来的会删掉。盘坏了用 `--storage-default` 从空的开始、后来盘又接回来，
 * 再选同一个位置的话，那块盘上唯一的一份就会被这边的空目录冲掉。
 */
export function assertNoLeftover(base: string): void {
  for (const root of storageRoots()) {
    for (const dir of root.dirs) {
      const at = bulkPath(base, root.id, dir);
      if (!isEmptyOrMissing(at))
        throw new StorageError(
          "storage_leftover",
          `${base} 里还有以前搬过去的数据，复制会把它盖掉。先把它挪走，或者换一个目录`,
          {
            dir: base,
          },
        );
    }
  }
}

/** 预检：会放在哪、要多少、剩多少。`need` 还没统计出来时传 `null`。 */
export function checkTarget(input: string, need: number | null): StorageCheck {
  const base = resolveTarget(input);
  return { base, needBytes: need, free: freeBytes(base) ?? 0 };
}

export function assertRoom(base: string, need: number): void {
  const free = freeBytes(base);
  if (free !== null && free - need < HEADROOM)
    throw new StorageError("storage_no_space", `空间不够：要 ${need} 字节，只剩 ${free} 字节`, { need, free });
}

/**
 * Windows 自带的命令行工具要写全路径：从 Git Bash 里起的桥，PATH 里排在前面的是 MSYS 那套同名程序 ——
 * 它的 `whoami` 不认 `/user`，权限就悄悄没收紧（端到端测试里真撞上了）。
 */
function system32(exe: string): string {
  return path.join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", exe);
}

/** 当前用户的 SID：按名字授权在域账号离线时会解析失败，SID 不会。 */
function currentSid(): string | null {
  try {
    const out = execFileSync(system32("whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 10_000,
    });
    return /"(S-1-[\d-]+)"/.exec(out)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * 只留本人、系统、管理员能进。
 *
 * 用户目录本来就是私有的，而数据盘的根默认放行「Authenticated Users 可改、Users 可读」（本机 E 盘实测）：
 * 不收紧的话，搬过去的会话日志、笔记、收件箱就对这台电脑上的其他账号全公开了。
 * 要在复制之前做，后面写进来的文件才会继承它。返回 `false` = 那块盘不支持权限（exFAT / FAT）。
 */
export function restrictAccess(dir: string): boolean {
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(dir, 0o700);
      return true;
    } catch {
      return false;
    }
  }
  const sid = currentSid();
  if (!sid) return false;
  const full = (who: string): string => `*${who}:(OI)(CI)F`;
  try {
    // S-1-5-18 = SYSTEM，S-1-5-32-544 = Administrators。写 SID，组名在不同语言的 Windows 上不一样。
    execFileSync(
      system32("icacls.exe"),
      [dir, "/inheritance:r", "/grant:r", full(sid), full("S-1-5-18"), full("S-1-5-32-544"), "/Q"],
      { stdio: "ignore", windowsHide: true, timeout: 30_000 },
    );
    return true;
  } catch {
    return false;
  }
}

/** 真的建一个目录链接、隔着它写读一次：盘行不行，试过才算，不靠猜文件系统类型。 */
function probeLink(base: string): void {
  const link = path.join(stateDir(), `.link-probe-${process.pid}`);
  const file = `.probe-${process.pid}`;
  try {
    fs.rmSync(link, { force: true });
    linkDir(base, link);
    fs.writeFileSync(path.join(link, file), "ok");
    if (fs.readFileSync(path.join(base, file), "utf8") !== "ok") throw new Error("写进去的和读到的不一样");
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new StorageError("storage_link", `这个位置做不了目录链接：${why}`, { why });
  } finally {
    fs.rmSync(path.join(base, file), { force: true });
    try {
      fs.unlinkSync(link);
    } catch {
      /* 没建成 */
    }
  }
}

/**
 * 把新位置备好。返回权限有没有收紧成功；以前收紧过的不再来一遍 —— `icacls` 会把权限一路传给已有的每个文件，
 * 接着上次复制时那里可能已经有几万个了。
 */
export function prepareTarget(base: string): boolean {
  const known = readMarker(base)?.aclOk === true;
  fs.mkdirSync(base, { recursive: true });
  const aclOk = known || restrictAccess(base);
  const marker: Marker = {
    app: FOLDER,
    home: stateDir(),
    aclOk,
    note: "pi-web-client 的数据目录。别直接删或挪走：在「设置 → 连接与设置 → 存储位置」里搬。 / Data folder of pi-web-client. Move it from Settings → Storage location, not by hand.",
  };
  writeJson(path.join(base, MARKER), marker);
  probeLink(base);
  return aclOk;
}

/** 新位置还在不在：盘拔了、盘符变了，这个文件就读不到。 */
export function targetAlive(base: string): boolean {
  return fs.existsSync(path.join(base, MARKER));
}

/** 真的删掉了，而不是那块盘没接上：目录不在，但放它的地方还在。分不清就当没删。 */
export function surelyGone(dir: string): boolean {
  if (fs.existsSync(dir)) return false;
  return fs.existsSync(path.dirname(dir)) || (process.platform === "win32" && fs.existsSync(path.parse(dir).root));
}

/** 数据都搬走之后，把空掉的目录和标记收掉；里面还有东西就原样留着。 */
export function retireTarget(base: string): void {
  if (!readMarker(base)) return;
  for (const sub of ["bridge", "peer"]) {
    try {
      fs.rmdirSync(path.join(base, sub));
    } catch {
      /* 没有 / 还不空 */
    }
  }
  if (fs.readdirSync(base).some((name) => name !== MARKER)) return;
  fs.rmSync(path.join(base, MARKER), { force: true });
  try {
    fs.rmdirSync(base);
  } catch {
    /* 刚好有人放了东西进来：留着 */
  }
}
