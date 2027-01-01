import type { PreviewInfo } from "./types.ts";

export function rawUrl(info: PreviewInfo): string {
  return `/raw/${info.token}/${info.rel}`;
}

/** 桥端 WPS COM 转换端点：老格式 → docx 字节（桥路径在 web 侧的归口与 rawUrl 同处）。 */
export function wordConvertUrl(info: PreviewInfo): string {
  return `/api/word/docx?token=${encodeURIComponent(info.token)}`;
}

/** A link inside a previewed document is relative to that document, not to the session cwd. */
export function resolveFrom(docAbs: string, p: string): string {
  let target = p;
  try {
    target = decodeURIComponent(p);
  } catch {
    /* keep */
  }
  if (/^[A-Za-z]:[\\/]/.test(target) || target.startsWith("/") || target.startsWith("\\")) return target;
  const sep = docAbs.includes("\\") ? "\\" : "/";
  const dir = docAbs.slice(0, Math.max(docAbs.lastIndexOf("\\"), docAbs.lastIndexOf("/")));
  return `${dir}${sep}${target.replace(/[\\/]/g, sep)}`;
}

/** D388：同一份文件的不同写法（分隔符、大小写、尾斜杠）归一成一个键。 */
export function normPath(p: string | null | undefined): string {
  return (p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normPath(a);
  return na !== "" && na === normPath(b);
}

export function hostOf(raw: string): string {
  try {
    return new URL(raw).host || raw.slice(0, 80);
  } catch {
    return raw.slice(0, 80);
  }
}

/** `/raw/<token>/<rel>` 里的 rel 换成绝对路径（root 来自 PreviewInfo，D63）。 */
export function absFromRel(root: string, rel: string): string {
  const sep = root.includes("\\") ? "\\" : "/";
  let out = root.replace(/[\\/]+$/, "");
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      out = out.replace(/[\\/][^\\/]+$/, "");
      continue;
    }
    out += sep + seg;
  }
  return out;
}
