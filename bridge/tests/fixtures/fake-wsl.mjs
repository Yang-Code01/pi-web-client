/**
 * 测试替身：顶掉 `wsl.exe`（`PI_WSL_EXEC_HELPER` 指向本脚本时，桥用 `node <本脚本>` 拉起），
 * 协议与真 `wsl.exe` 相同：
 *   - `-l -q`：把 `PI_WSL_FAKE_DISTROS`（缺省 `PI_WSL_DISTROS`）写成 UTF-16LE（带 BOM）输出；
 *   - `-d <发行版> -- sh -c <脚本> sh <Linux 路径...>`：按 `PI_WSL_FAKE_MAP`（JSON：
 *     `{ "<发行版>": { "/links/bin": "d", "/links/docs": "e" } }`）逐条输出 `d` / `e` / `-`
 *     （目录 / 存在的非目录 / 不存在）；映射里没写的路径回 `e`。
 * `PI_WSL_FAKE_FAIL=1` 时直接以 1 退出（模拟本机 wsl.exe 起不来 / 没有发行版）。
 * `PI_WSL_FAKE_LOG` 非空时每次调用追加一行 JSON（argv），测试用它数起了几次进程。
 */
import fs from "node:fs";

const args = process.argv.slice(2);
const logFile = process.env.PI_WSL_FAKE_LOG;
if (logFile) fs.appendFileSync(logFile, `${JSON.stringify(args)}\n`);
if (process.env.PI_WSL_FAKE_FAIL === "1") process.exit(1);

if (args.includes("-l")) {
  const raw = process.env.PI_WSL_FAKE_DISTROS ?? process.env.PI_WSL_DISTROS ?? "";
  const names = raw
    .split(/[,\r\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const text = names.length ? `${names.join("\r\n")}\r\n` : "";
  process.stdout.write(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
  process.exit(0);
}

const at = args.indexOf("-d");
const sep = args.indexOf("--");
if (at === -1 || sep === -1) process.exit(2);
const distro = args[at + 1];
const paths = args.slice(sep + 1).slice(4);
let map = {};
try {
  map = JSON.parse(process.env.PI_WSL_FAKE_MAP ?? "{}")[distro] ?? {};
} catch {
  map = {};
}
const out = paths.map((p) => {
  const kind = map[p];
  return kind === "d" || kind === "e" || kind === "-" ? kind : "e";
});
if (out.length) process.stdout.write(`${out.join("\n")}\n`);
