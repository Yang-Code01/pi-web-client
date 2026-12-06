import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "./paths.ts";

/**
 * D154：这次构建的标识（`<短提交>-<时间戳>`），由 `scripts/build.mjs` 写进 `dist/build-id.json`。
 *
 * 版号（VERSION）是手写的，两次 build 之间不会变，前端没法靠它判断「页面里的 JS 是不是上一版」。
 * 直接跑源码（`node --experimental-strip-types src/index.ts`）时没有 dist，退回版号即可。
 */
const raw: { id?: unknown; webId?: unknown } = (() => {
  try {
    return (
      JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "build-id.json"), "utf8")) ??
      {}
    );
  } catch {
    return {};
  }
})();

export const BUILD_ID: string = typeof raw.id === "string" && raw.id ? raw.id : VERSION;

/**
 * 页面 bundle 里嵌的那个 id（`webId`）。热部署按包编译时只编 bridge 不会动 web 的 bundle，
 * 两者就不再相同；页面「要不要提示刷新」必须拿它比，拿 `BUILD_ID` 比会永远对不上（D497）。
 * 旧格式没有 `webId` 时退回 `BUILD_ID`（那时三包总是一起编）。
 */
export const WEB_BUILD_ID: string = typeof raw.webId === "string" && raw.webId ? raw.webId : BUILD_ID;

/**
 * 磁盘上这份构建声明的壳契约版本（`shellApi`，见 `host/api.ts`）。
 *
 * **每次调用都重读**：壳要拿它跟内存里的 `SHELL_API` 比，判断这次编出来的壳还能不能继续用旧的；
 * 模块加载时读一次的话，热部署编完它永远是启动那一刻的数。
 * 老构建（这个字段还没有的年代）返回 `null`，调用方必须退回保守判据。
 */
export function readShellApiOnDisk(): number | null {
  try {
    const file = JSON.parse(
      fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "build-id.json"), "utf8"),
    ) as { shellApi?: unknown };
    const n = file?.shellApi;
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
