/**
 * 幻灯片 PDF 纸面对照的 LibreOffice 驱动（D658）。
 *
 * 与表格的 `sheet/pdf.ts` 同一套做法（`--headless` + 独立临时 profile），区别只在这里给**幻灯片**用：
 * - 查找顺序：`PI_SOFFICE` → Windows 两处安装目录 → macOS `/Applications/LibreOffice.app/...` → `PATH` 里的 `soffice`；
 * - 探测时真的跑一次 `soffice --version`（超时 5 秒）确认它能执行，不只看文件存在；
 * - **不用 WPS 的 `wpscli`**：WPS 官方帮助写明 `ppt2pdf` / `ppt2photo` 需登录且 VIP（退出码 100/101），
 *   不能当免费本地引擎依赖。
 */
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PdfConvertError } from "../docpdf/service.ts";

const TIMEOUT_MS = 180_000;

export function sofficeCandidates(): string[] {
  const out: string[] = [];
  if (process.env.PI_SOFFICE) out.push(process.env.PI_SOFFICE);
  if (process.platform === "win32") {
    out.push(
      path.join(programFilesDir("ProgramFiles") ?? "C:\\Program Files", "LibreOffice", "program", "soffice.exe"),
      path.join(
        programFilesDir("ProgramFiles(x86)") ?? "C:\\Program Files (x86)",
        "LibreOffice",
        "program",
        "soffice.exe",
      ),
    );
  } else if (process.platform === "darwin") {
    out.push("/Applications/LibreOffice.app/Contents/MacOS/soffice");
  }
  out.push("soffice");
  return out;
}

let probed: { available: boolean; exe: string | null } | null = null;

export function probeSoffice(force = false): { available: boolean; exe: string | null } {
  if (probed && !force) return probed;
  for (const exe of sofficeCandidates()) {
    try {
      if (exe.includes("/") || exe.includes("\\")) {
        if (!fs.existsSync(exe)) continue;
      }
      execFileSync(exe, ["--version"], {
        timeout: 5000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      probed = { available: true, exe };
      return probed;
    } catch {
      // 试下一个候选
    }
  }
  probed = { available: false, exe: null };
  return probed;
}

let activeChild: { kill: () => void } | null = null;

export function killSoffice(): void {
  try {
    activeChild?.kill();
  } catch {
    // ignore
  }
  activeChild = null;
}

export async function convertWithSofficeSlides(abs: string, workDir: string): Promise<string> {
  const probe = probeSoffice();
  const exe = probe.exe ?? process.env.PI_SOFFICE ?? "soffice";
  const profile = path.join(workDir, "lo-profile");
  await fs.promises.mkdir(profile, { recursive: true });
  const outDir = path.join(workDir, "out");
  await fs.promises.mkdir(outDir, { recursive: true });

  await new Promise<void>((resolve, reject) => {
    const proc = execFile(
      exe,
      [
        "--headless",
        "--norestore",
        "--nolockcheck",
        "--nodefault",
        "--convert-to",
        "pdf",
        "--outdir",
        outDir,
        `-env:UserInstallation=${pathToFileURL(profile).href}`,
        abs,
      ],
      { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        activeChild = null;
        if (!err) {
          resolve();
          return;
        }
        const code = (err as NodeJS.ErrnoException).code;
        const said = `${String(stdout ?? "")} ${String(stderr ?? "")}`.trim();
        if (code === "ENOENT") {
          reject(new PdfConvertError("slides_pdf_powerpoint", `找不到 LibreOffice（${exe}）`));
        } else if (code === "ETIMEDOUT" || /timed out/i.test((err as Error).message)) {
          reject(new PdfConvertError("slides_pdf_timeout", `LibreOffice 转换超时（${TIMEOUT_MS / 1000} 秒）`));
        } else {
          reject(new PdfConvertError("slides_pdf_failed", `LibreOffice 转换失败：${said.slice(-300) || err.message}`));
        }
      },
    );
    activeChild = proc;
  });

  const names = (await fs.promises.readdir(outDir)).filter((n) => n.toLowerCase().endsWith(".pdf"));
  if (!names.length) throw new PdfConvertError("slides_pdf_failed", "LibreOffice 没有生成 PDF 文件");
  return path.join(outDir, names[0]);
}

function programFilesDir(key: string): string {
  const fallback = key === "ProgramFiles" ? "C:\\Program Files" : "C:\\Program Files (x86)";
  return process.env[key] ?? fallback;
}
