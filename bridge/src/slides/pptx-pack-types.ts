/**
 * 包访问层重导出（`pptx-slide-read.ts` 共用，避免跨模块循环 import）。
 */
export {
  attachCharts,
  baseShapeCtxForBundle,
  readRelsOf,
  readXmlPartOf,
  readPartBytes,
  spTreeOf,
  type PackAccess,
} from "./pptx-masters.ts";
