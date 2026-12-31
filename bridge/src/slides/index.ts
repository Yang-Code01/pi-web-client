/**
 * 幻灯片的 PDF 纸面对照（D209 + D658）：把 pptx/ppt 家族导出成 PDF，前端用 iframe 对照原稿排版。
 *
 * D658 起引擎链改为两级（`slidesPdfEngineInfo()` 如实报告当前用哪一级）：
 * 1. **PowerPoint COM**（Windows 且已装 PowerPoint）：排版最忠实，与 D209 完全一致；
 * 2. **LibreOffice**（macOS / Linux，或 Windows 没装 PowerPoint 时）：若本机装了 `soffice` 则自动兜底。
 * 两者都没有时 `slidesAvailable()` 为 `false`——前端仍然自绘 OOXML 画布，只把「纸面对照」页签提示不可用。
 *
 * 与表格的页面视图共用 `docpdf/service.ts`（排队 + 缓存 + 两阶段 + 失败记录）。缓存目录 `slides-pdf` 会清理
 * （保 50 份 / 7 天）。
 */
import { createPdfService, PdfConvertError, type PdfStatus } from "../docpdf/service.ts";
import { countSlides } from "./pages.ts";
import { convertWithPowerpoint, killPowerpoint, MAX_PAGES, probePowerpoint } from "./powerpoint.ts";
import { convertWithSofficeSlides, killSoffice, probeSoffice } from "./libreoffice.ts";

export type SlidesPdfStatus = PdfStatus;

export class SlidesPdfError extends PdfConvertError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = "SlidesPdfError";
  }
}

const MAX_BYTES = 50 * 1024 * 1024;

function currentEngineKind(): "powerpoint" | "libreoffice" | "none" {
  if (probePowerpoint().available) return "powerpoint";
  if (probeSoffice().available) return "libreoffice";
  return "none";
}

export function slidesPdfEngineInfo(): {
  available: boolean;
  label: string;
  kind: "powerpoint" | "libreoffice" | "none";
} {
  const kind = currentEngineKind();
  return {
    kind,
    available: kind !== "none",
    label: kind === "powerpoint" ? "PowerPoint" : kind === "libreoffice" ? "LibreOffice" : "",
  };
}

const service = createPdfService({
  dir: "slides-pdf",
  prefix: "slides_pdf",
  engine: {
    label: "Office",
    available: () => currentEngineKind() !== "none",
    missingMessage: () =>
      process.platform === "win32"
        ? "这台机器既没装 PowerPoint，也没找到 LibreOffice，打不开纸面对照（可直接看左侧自绘页）"
        : "这台机器没找到 PowerPoint 或 LibreOffice，打不开纸面对照（可直接看自绘页，或用本机 WPS 打开）",
    convert: async (abs, workDir) => {
      // 每次都按当前机器实况选：Windows 有 COM 优先 COM，否则 LibreOffice
      if (probePowerpoint().available) return convertWithPowerpoint(abs, workDir);
      return convertWithSofficeSlides(abs, workDir);
    },
    kill: () => {
      killPowerpoint();
      killSoffice();
    },
  },
  timeoutMs: 180_000,
  maxBytes: MAX_BYTES,
  precheck: async (abs) => {
    const pages = await countSlides(abs);
    if (pages !== null && pages > MAX_PAGES) {
      return { code: "slides_pdf_pages", message: `这份演示文稿有 ${pages} 页，超过 ${MAX_PAGES} 页上限` };
    }
    return null;
  },
  retain: { count: 50, days: 7 },
});

export function slidesPdfKey(abs: string, mtimeMs: number): string {
  return service.keyOf(abs, mtimeMs);
}

export function slidesPdfStatus(abs: string, mtimeMs: number, retry = false): Promise<SlidesPdfStatus> {
  return service.status(abs, mtimeMs, retry);
}

export function slidesPdfFile(id: string): Promise<{ file: string } | null> {
  return service.file(id);
}

/** 本机能不能站内转 PDF：有 PowerPoint（Windows）或 LibreOffice 就能。 */
export function slidesAvailable(): boolean {
  return service.available();
}

export function slidesProbe(): { available: boolean; exe: string | null } {
  const ppt = probePowerpoint(true);
  if (ppt.available) return ppt;
  const lo = probeSoffice(true);
  return { available: lo.available, exe: lo.exe };
}

export { countSlides, MAX_PAGES };
