/**
 * 市场包的 zip 打包 / 解包（协议 §6 的 `payload/**` 约定）。
 *
 * 从 `market-lan.ts` 摘出来的一份纯工具：e2e 用例（D561）也要打同样的包，
 * 而 `market-lan.ts` 是登记在 `size-budget.json` 里的巨石文件，只许变小。
 */
import fs from "node:fs";
import path from "node:path";
import { Unzip, UnzipInflate, zipSync } from "fflate";

export const MAX_FILE = 16 * 1024 * 1024;
export const MAX_TOTAL = 64 * 1024 * 1024;
export const MAX_FILES = 400;

export function safeName(raw: string): string {
  const s = String(raw ?? "").trim();
  // 按原因分条报（与 e2e 侧的 `checkName` 同一口径）：只说「不能有路径分隔符」会让粘了 70 字名字的人靠猜。
  if (!s) throw new Error("名字不能为空");
  if (s === "." || s === "..") throw new Error("名字不能是「.」或「..」");
  if (s.length > 64) throw new Error("名字最多 64 个字符");
  if (/[/\\\0]/.test(s)) throw new Error("名字不能包含路径分隔符");
  return s;
}

/**
 * zip 里的文件名必须落在 `payload/` 下，不接受 `..` / NUL / `node_modules`。
 * 盘符与绝对路径在这一层挡不到（`payload/C:/x` 是合法相对名），真正兜住它们的是
 * `writePayload` 里的 `path.resolve` + 前缀校验 —— 别人看到这里没有盘符判断也别慌。
 */
export function safeRelative(name: string): string {
  const p = name.replace(/\\/g, "/");
  if (!p.startsWith("payload/") || p.includes("\0") || p.split("/").includes("..") || p.includes("node_modules/"))
    return "";
  const rel = p.slice("payload/".length);
  return rel && !rel.endsWith("/") ? rel : "";
}

/** 报错文案里的「16 MB / 64 MB」跟着常量走：改阈值时提示不能还写旧数。 */
function mb(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

/**
 * 上传的那种用例包：文件名不限 `payload/`（人手做的包常常直接把 `CASE.md` 放在根上或一层目录里）。
 * 盘符、`..`、NUL、`node_modules` 仍一律拒，返回 "" 就是「这个条目不计」。
 */
function safeRelativeAny(name: string): string {
  const p = name.replace(/\\/g, "/");
  if (!p || p.endsWith("/") || p.includes("\0")) return "";
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return "";
  if (p.split("/").includes("..") || p.includes("node_modules/")) return "";
  return p;
}

/** 流式解包 + 限额那一段（`extractPayload` 与 `extractAnyZip` 共用）：名字怎么算由 `mapName` 定。 */
function walkZip(zip: Buffer, mapName: (name: string) => string): Map<string, Uint8Array> {
  // 用流式解包，不先 `unzipSync`：限额要按条目声明的原始大小在**解压前**挡一道（压缩比高的包
  // 否则能把内存吃光），而每条真实解出多少字节也要能核对 —— `unzipSync` 会按声明大小预分配、
  // 数据更多时静默截断，拿它的产物比长度永远对得上，等于没检查。
  const out = new Map<string, Uint8Array>();
  const unzipper = new Unzip();
  unzipper.register(UnzipInflate);
  let total = 0;
  // 真实解出来的总字节：带 data descriptor（bit 3）的包 fflate 不给 originalSize，
  // 那时上面的声明值全是 -1，只有这条「边解边数」能挡住 deflate 炸弹。
  let real = 0;
  let count = 0;
  let failure = "";
  unzipper.onfile = (file) => {
    const rel = mapName(file.name);
    if (!rel) return;
    // 声明大小可能缺（fflate 的类型是可选的）：缺就按「不知道」处理，后面不做长度核对。
    const declared = file.originalSize ?? -1;
    if (++count > MAX_FILES) throw new Error(`文件太多（上限 ${MAX_FILES}）`);
    if (declared > MAX_FILE) throw new Error(`单文件太大（上限 ${mb(MAX_FILE)}）：${rel}`);
    total += Math.max(declared, 0);
    if (total > MAX_TOTAL) throw new Error(`解压后总量超过 ${mb(MAX_TOTAL)}`);
    const chunks: Uint8Array[] = [];
    let got = 0;
    file.ondata = (err, chunk, final) => {
      if (err) {
        failure = err instanceof Error ? err.message : String(err);
        return;
      }
      got += chunk.length;
      real += chunk.length;
      // 先量再存：超限的那一份不要往内存里堆，后面也别再处理它。
      if (got > MAX_FILE) {
        failure = `单文件太大（上限 ${mb(MAX_FILE)}）：${rel}`;
        return;
      }
      if (real > MAX_TOTAL) {
        failure = `解压后总量超过 ${mb(MAX_TOTAL)}`;
        return;
      }
      chunks.push(chunk);
      if (!final) return;
      // 声明的 originalSize 与真解出来的字节数对不上 = 头在撒谎，装进去只会是半截文件。
      if (declared >= 0 && got !== declared) failure = `包里的文件大小与声明的对不上：${rel}`;
      else out.set(rel, concat(chunks, got));
    };
    file.start();
  };
  unzipper.push(new Uint8Array(zip), true);
  if (failure) throw new Error(failure);
  return out;
}

/** `payload/**` 形状的市场包（协议 §6）：只有这一层下面的文件算数。 */
export function extractPayload(zip: Buffer): Map<string, Uint8Array> {
  return walkZip(zip, safeRelative);
}

/** 上传的用例包：什么形状都收，校验与归一在 `packUploadedZip` 里做（D566）。 */
export function extractAnyZip(zip: Buffer): Map<string, Uint8Array> {
  return walkZip(zip, safeRelativeAny);
}

/** 按已知总长拼起来（`Buffer.concat` 只吃 Buffer，这里拿到的是 Uint8Array 片段）。 */
function concat(chunks: Uint8Array[], size: number): Uint8Array {
  const one = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    one.set(c, at);
    at += c.length;
  }
  return one;
}

/**
 * 把一份已经在内存里的文件表打成 zip（上传的用例包要换名字重打，D566）。
 * `extra` 是放在根上的附加文件（`manifest.json`）：安装时只认 `payload/**`，它不会跟着落进用例目录。
 */
export function zipFromFiles(
  files: Map<string, Uint8Array>,
  prefix = "payload/",
  extra: Record<string, Uint8Array> = {},
): Buffer<ArrayBufferLike> {
  const entries: Record<string, Uint8Array> = { ...extra };
  let total = 0;
  if (files.size > MAX_FILES) throw new Error(`文件太多（上限 ${MAX_FILES}）`);
  for (const [rel, data] of files) {
    if (data.length > MAX_FILE) throw new Error(`单文件太大（上限 ${mb(MAX_FILE)}）：${rel}`);
    total += data.length;
    if (total > MAX_TOTAL) throw new Error(`打包后总量超过 ${mb(MAX_TOTAL)}`);
    entries[`${prefix}${rel}`] = data;
  }
  return Buffer.from(zipSync(entries, { level: 6 }));
}

/** 把本机目录打成 `payload/**` 的 zip（一键发布）。`prefix` 指 zip 里那层目录（e2e 用例按用例名分层）。 */
export function zipDirectory(dir: string, prefix = "payload/"): Buffer<ArrayBufferLike> {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`找不到目录：${abs}`);
  const files: Record<string, Uint8Array> = {};
  let count = 0;
  let total = 0;
  const walk = (cur: string, rel: string): void => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const name = ent.name;
      if (name === "node_modules" || name === ".git" || name === "market-installed.json") continue;
      // `.market-meta.json` 是本机的安装出处（publisher / sha256）；重新发布时不能把它打进包，
      // 否则对方用例目录里会多一份「上一台机器装的」元数据（D248 / D561）。
      if (name === ".market-meta.json") continue;
      const next = path.join(cur, name);
      const relNext = rel ? `${rel}/${name}` : name;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        walk(next, relNext);
        continue;
      }
      if (!ent.isFile()) continue;
      if (++count > MAX_FILES) throw new Error(`文件太多（上限 ${MAX_FILES}）`);
      // 先 stat 再读：目录里躺着一个几 GB 的录像时，别先把它整份吃进内存再报「太大了」。
      const size = fs.statSync(next).size;
      if (size > MAX_FILE) throw new Error(`单文件太大（上限 ${mb(MAX_FILE)}）：${relNext}`);
      total += size;
      if (total > MAX_TOTAL) throw new Error(`打包后总量超过 ${mb(MAX_TOTAL)}`);
      files[`${prefix}${relNext}`] = new Uint8Array(fs.readFileSync(next));
    }
  };
  walk(abs, "");
  return Buffer.from(zipSync(files, { level: 6 }));
}

export function writePayload(files: Map<string, Uint8Array>, dest: string): void {
  const root = path.resolve(dest);
  // 先整包校验、再落盘：边写边校验的话，越界那条抛错时前面的文件已经写进去，库里留下半装的空壳。
  const plan: [string, Uint8Array][] = [];
  for (const [rel, data] of files) {
    const out = path.resolve(root, rel);
    if (out !== root && !out.startsWith(root + path.sep)) throw new Error(`路径越界：${rel}`);
    plan.push([out, data]);
  }
  fs.mkdirSync(root, { recursive: true });
  for (const [out, data] of plan) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, Buffer.from(data));
  }
}
