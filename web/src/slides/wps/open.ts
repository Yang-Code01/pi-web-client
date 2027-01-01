/**
 * 放映入口。
 * - .pptx：桥端 /raw/<token>/<rel> 拿字节 → 解包 → 预解码 → 开放映（第一阶段）。
 * - .ppt：MS-PPT 二进制 web 侧解不动，走桥端 /api/slides/raster（WPS 自己的 kwpsconvert
 *   ppt2photo 逐页栅格，2026-12 第二阶段）—— 内容保真度即 WPS 本尊。
 * 坏包 / 取字节失败抛错：调用方（app.ts）失败时报警告，用户可从标题栏选「使用默认程序
 * 打开」（老 D209 PDF 翻页浮层已在本 PR 移除，见 DECISIONS D661/D662）。
 */
import type { PreviewInfo } from "../../types.ts";
import type { Deck, Shape } from "./oxml.ts";
import { parsePptx } from "./oxml.ts";
import { primeImages, type RenderCache } from "./render.ts";
import { openWpsShow, type ShowHandle } from "./show.ts";
import { openPresenter, type PresenterHandle } from "./presenter.ts";

async function nativeDeck(info: PreviewInfo): Promise<Deck> {
  const res = await fetch(`/raw/${info.token}/${info.rel}`);
  if (!res.ok) throw new Error(`/raw 取字节失败：${res.status}`);
  const deck = await parsePptx(await res.arrayBuffer());
  if (!deck.slides.length) throw new Error("包里一页幻灯片都没有");
  return deck;
}

/** .ppt：桥端栅格 → 每页一张满幅 pic 的 Deck（转场留空：栅格路拿不到转场设置）。 */
async function rasterDeck(info: PreviewInfo): Promise<Deck> {
  const start = await fetch("/api/slides/raster", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: info.token }),
  });
  if (!start.ok) throw new Error(`栅格启动失败：${start.status}`);
  const { pages } = (await start.json()) as { pages: number };
  const slides: Deck["slides"] = [];
  const cx = 12192000;
  let cy = 6858000;
  for (let i = 1; i <= pages; i++) {
    const res = await fetch(`/api/slides/raster?token=${encodeURIComponent(info.token)}&page=${i}`);
    if (!res.ok) throw new Error(`第 ${i} 页栅格取不到：${res.status}`);
    const blob = new Uint8Array(await res.arrayBuffer());
    if (i === 1) {
      const bmp = await createImageBitmap(new Blob([blob]));
      cy = Math.round((cx * bmp.height) / bmp.width);
      bmp.close();
    }
    const shape: Shape = {
      kind: "pic",
      id: i,
      name: `page-${i}`,
      xfrm: { x: 0, y: 0, w: cx, h: cy },
      blob,
    };
    slides.push({ shapes: [shape] });
  }
  return { cx, cy, slides, theme: { colors: new Map(), majorFont: "", minorFont: "" } };
}

/** 同一文件去重：重复打开先关旧浮层再开新的（叠层会各挂一份 window keydown，一次按键翻所有放映）。 */
const activeShows = new Map<string, ShowHandle>();
const pendingShows = new Map<string, Promise<ShowHandle>>();

export function openWpsShowFor(
  info: PreviewInfo,
  onExit: () => void,
  actions?: { reveal?: () => void; openSystem?: () => void },
): Promise<ShowHandle> {
  const key = info.abs || info.token;
  const inflight = pendingShows.get(key);
  if (inflight) return inflight;
  const p = openShow(key, info, onExit, actions);
  pendingShows.set(key, p);
  // 清理挂平：派生 Promise 不能跟 reject 且无人接（unhandledRejection）
  p.then(
    () => pendingShows.delete(key),
    () => pendingShows.delete(key),
  );
  return p;
}

/** 同一时刻只允许一份放映：开新的先关所有旧层（跨文件叠层会各挂一份 window 捕获 keydown，
 *  一次按键翻两份、Esc 全关）；代际护住「取字节期间又开了另一份」的竞态。 */
let openGen = 0;

async function openShow(
  key: string,
  info: PreviewInfo,
  onExit: () => void,
  actions?: { reveal?: () => void; openSystem?: () => void },
): Promise<ShowHandle> {
  const gen = ++openGen;
  for (const h of activeShows.values()) h.close();
  activeShows.clear();
  const deck = /\.ppt$/i.test(info.name) ? await rasterDeck(info) : await nativeDeck(info);
  const cache: RenderCache = { images: new Map() };
  await primeImages(cache, deck);
  let presenter: PresenterHandle | null = null;
  const handle = openWpsShow(
    deck,
    cache,
    () => {
      activeShows.delete(key);
      presenter?.destroy();
      presenter = null;
      onExit();
    },
    {
      name: info.name,
      onReveal: actions?.reveal,
      onOpenSystem: actions?.openSystem,
      presenter: (host) => {
        presenter?.destroy();
        presenter = openPresenter(host);
      },
    },
  );
  if (gen !== openGen) {
    handle.close(); // 更新的一次打开请求已接管，这份即退
    return handle;
  }
  activeShows.set(key, handle);
  return handle;
}
