/**
 * 局域网市场 · 上传回归用例包的启动封装（从 ext-manager.ts 搬出来给体积预算腾空间）。
 */
import { tr } from "./i18n/index.ts";
import { openLanUpload } from "./lan-market-e2e.ts";
import { lanE2eCategories } from "./lan-market-query.ts";
import type { LanMarketItem } from "./ext-manager.ts";

export interface LanUploadHost {
  ro: boolean;
  overlay: (node: HTMLElement) => void;
  onStart: (text: string) => void;
  send: (msg: Record<string, unknown>) => void;
}

export function openLanUploadFor(e2eItems: LanMarketItem[], host: LanUploadHost): void {
  openLanUpload({
    categories: lanE2eCategories(e2eItems).map((c) => c.name),
    ro: host.ro,
    // dialog-geom: 上传对话框是 alert 形确认，不装抓手（与「确认安装」同一形制）。
    overlay: host.overlay,
    send: (zips, category) => {
      host.onStart(tr("正在上传 {p1} 个用例包…", { p1: zips.length }));
      host.send({ type: "e2e.upload", zips, category });
    },
  });
}
