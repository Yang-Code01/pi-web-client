/** `npm run build:exe`：用 Windows 自带的 .NET Framework 编译器把 launcher/launcher.cs 编成仓库根的 pi-web-client.exe。 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const csc = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
if (process.platform !== "win32" || !fs.existsSync(csc)) {
  console.error(`只能在 64 位 Windows 上编译，需要 ${csc}`);
  process.exit(1);
}

const out = path.join(root, "pi-web-client.exe");
const args = [
  "/nologo",
  "/target:winexe",
  "/optimize+",
  "/codepage:65001",
  "/r:System.Windows.Forms.dll",
  `/out:${out}`,
];
const r = spawnSync(csc, [...args, path.join(root, "launcher", "launcher.cs")], {
  stdio: "inherit",
  windowsHide: true,
});
if (r.status !== 0) process.exit(r.status ?? 1);
console.log(`✓ ${out}（${Math.ceil(fs.statSync(out).size / 1024)} KB）`);
