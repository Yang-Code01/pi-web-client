/** 远程路径拼接 / 取上级 / 默认起始目录（Linux 与 Windows 两套分隔符）。 */

export function defaultRemotePath(os: string): string {
  return os === "windows" ? "C:\\" : "/";
}

export function joinPath(os: string, dir: string, name: string): string {
  if (os === "windows") return dir.endsWith("\\") ? dir + name : `${dir}\\${name}`;
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

export function parentPath(os: string, p: string): string {
  if (os === "windows") {
    const parts = p.split("\\").filter(Boolean);
    if (parts.length <= 1) return p;
    const next = parts.slice(0, -1).join("\\");
    return next.length === 2 && next.endsWith(":") ? `${next}\\` : next;
  }
  if (p === "/") return "/";
  const idx = p.lastIndexOf("/");
  return idx <= 0 ? "/" : p.slice(0, idx);
}
