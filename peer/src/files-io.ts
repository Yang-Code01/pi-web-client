/**
 * 收发文件时那两件纯文件系统的小事：落盘时「同名不覆盖」起个新名、算内容的 sha256。
 *
 * 拆出来只为给 `files.ts` 的行数预算让位（D498、`docs/PLAN-app-split.md` §3），逻辑没变。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";

/** `dir` 里 `name` 没被占就用它，否则 `名字 (2).ext`、`名字 (3).ext`…（QQ / 微信的规矩）。 */
export function uniqueInboxPath(dir: string, name: string): string {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let candidate = path.join(dir, name);
  for (let n = 2; fs.existsSync(candidate); n++) candidate = path.join(dir, `${base} (${n})${ext}`);
  return candidate;
}

/** 文件内容的 sha256：大文件也只读一遍（流式，不整份进内存）。 */
export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    pipeline(fs.createReadStream(file), hash).then(() => resolve(hash.digest("hex")), reject);
  });
}
