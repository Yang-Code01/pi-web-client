/**
 * 老式二进制 `.ppt`（MS-PPT）只读入口门面：
 * - `ppt-store.ts`：CFB → persist 目录 → 母版/页引用骨架；
 * - `ppt-render.ts`：Escher 形状与文字样式合成 → 统一舞台 `SlidesSlide`。
 */
export { loadPptBinary, readPptBinarySlide, readPptBinaryMedia, type BinaryPptDoc } from "./ppt-render.ts";
