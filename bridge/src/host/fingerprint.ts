/**
 * 壳自己的身份：编译产物的指纹、磁盘上那份构建的 build id。
 *
 * 从 `host.ts` 搬出来的（D541）：那边是巨石文件，只许变小；这两件事也不认识壳的业务，只读磁盘。
 * 指纹只在「磁盘上这份构建没声明对外契约版本」时当保守兜底用（老构建、build-id.json 被删/写坏）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * `dist/host.js` + `dist/host/*.js` 的内容指纹。
 *
 * 只算壳真正加载的那几个文件：脑的文件（`dist/*.js`）换得比壳勤得多，算进去会让每个脑改动
 * 都表现得像「壳也变了」。
 */
export function shellFingerprint(root: string): string {
  const dir = path.join(root, "bridge", "dist");
  const hash = crypto.createHash("sha256");
  const walk = (d: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js") && (d.endsWith("host") || p === path.join(dir, "host.js"))) {
        try {
          hash.update(fs.readFileSync(p));
        } catch {
          /* 读不到就不进指纹 */
        }
      }
    }
  };
  walk(dir);
  return hash.digest("hex").slice(0, 12);
}

/** 磁盘上这份构建的 id（`scripts/build.mjs` 写的）；读不出来就是空串。 */
export function buildIdOnDisk(root: string): string {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, "bridge", "dist", "build-id.json"), "utf8")) as {
      id?: unknown;
    } | null;
    return typeof raw?.id === "string" ? raw.id : "";
  } catch {
    return "";
  }
}
