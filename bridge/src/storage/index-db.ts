/**
 * 全盘文件索引的库文件放哪（D658）。
 *
 * 以前它直接躺在状态目录顶层。文件做不了目录链接，搬不走，而它恰好是最大的单个文件（本机 2.6 GB），
 * 所以收进自己的子目录；老位置上的那份开机时改个名挪过去。
 */
import fs from "node:fs";
import path from "node:path";
import { statePath } from "../paths.ts";

/**
 * 返回这次该开哪个库文件。
 *
 * 挪不动就先用老位置的：热部署观察那几秒，上一个脑还开着它。主库挪成了才挪 `-wal` / `-shm` ——
 * 反过来的话，主库没挪成而日志先走了，这个库就坏了。
 */
export function fileIndexDb(): string {
  const file = statePath("filesearch", "filesearch.db");
  const legacy = statePath("filesearch.db");
  if (!fs.existsSync(legacy) || fs.existsSync(file)) return file;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.renameSync(legacy, file);
  } catch {
    return legacy;
  }
  for (const suffix of ["-wal", "-shm"]) {
    try {
      fs.renameSync(legacy + suffix, file + suffix);
    } catch {
      /* 上次正常关库就没有这两个 */
    }
  }
  return file;
}
