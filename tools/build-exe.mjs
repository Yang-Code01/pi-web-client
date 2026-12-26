/**
 * `npm run build:exe`：用 Windows 自带的 .NET Framework 编译器把 `launcher/*.cs` 编成仓库根的 pi-web-client.exe。
 *
 * WebView2 SDK 首次编译时从 nuget.org 下载，钉死版本与 sha256，解到 `launcher/lib/`（不进库）。
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SDK = "1.0.4443.33";
const SDK_SHA256 = "a570cb0767db31c525040c4f889aa32cedbd71ff92d5fc2e0e98b85f9530d44b";
const SDK_URL = `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${SDK}/microsoft.web.webview2.${SDK}.nupkg`;
const SDK_FILES = [
  "lib/net462/Microsoft.Web.WebView2.Core.dll",
  "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
  "runtimes/win-x64/native/WebView2Loader.dll",
];

const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "launcher");
const lib = path.join(src, "lib");
const windir = process.env.WINDIR || "C:\\Windows";
const csc = path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");

function die(message) {
  console.error(message);
  process.exit(1);
}

async function ensureSdk() {
  const stamp = path.join(lib, "version.txt");
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8") === SDK) return;
  console.log(`下载 WebView2 SDK ${SDK}…`);
  const res = await fetch(SDK_URL, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) die(`下载失败：HTTP ${res.status} ${SDK_URL}`);
  const pkg = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash("sha256").update(pkg).digest("hex");
  if (got !== SDK_SHA256) die(`WebView2 SDK 校验不符：期望 ${SDK_SHA256}，实际 ${got}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-webview2-"));
  try {
    const zip = path.join(tmp, "sdk.zip");
    fs.writeFileSync(zip, pkg);
    // 系统自带的 bsdtar 认 zip；PATH 里可能先碰到 Git 的 GNU tar，它不认。
    const tar = path.join(windir, "System32", "tar.exe");
    const r = spawnSync(tar, ["-xf", zip, "-C", tmp, ...SDK_FILES], { stdio: "inherit", windowsHide: true });
    if (r.status !== 0) {
      // die() 直接 process.exit，不经过 finally，这里先清干净。
      fs.rmSync(tmp, { recursive: true, force: true });
      die("解压 WebView2 SDK 失败");
    }
    fs.mkdirSync(lib, { recursive: true });
    for (const f of SDK_FILES) fs.copyFileSync(path.join(tmp, f), path.join(lib, path.basename(f)));
    fs.writeFileSync(stamp, SDK);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.platform !== "win32" || !fs.existsSync(csc)) die(`只能在 64 位 Windows 上编译，需要 ${csc}`);
await ensureSdk();

const out = path.join(root, "pi-web-client.exe");
const refs = [
  "System.Windows.Forms.dll",
  "System.Drawing.dll",
  "System.Web.Extensions.dll",
  // csc 不会自己加 facade；WebView2 的 net462 版引用了它。
  path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "System.Runtime.dll"),
  path.join(lib, "Microsoft.Web.WebView2.Core.dll"),
  path.join(lib, "Microsoft.Web.WebView2.WinForms.dll"),
];
const args = [
  "/nologo",
  "/target:winexe",
  "/platform:x64",
  "/optimize+",
  "/codepage:65001",
  `/win32icon:${path.join(src, "app.ico")}`,
  ...refs.map((r) => `/r:${r}`),
  `/out:${out}`,
  path.join(src, "*.cs"),
];
const r = spawnSync(csc, args, { stdio: "inherit", windowsHide: true });
if (r.status !== 0) die("编译失败。如果提示文件被占用，先从右下角图标退出 pi-web-client 再编。");
console.log(`✓ ${out}（${Math.ceil(fs.statSync(out).size / 1024)} KB）`);
