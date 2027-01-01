/**
 * 放映入口。
 * - .pptx：桥端 /raw/<token>/<rel> 拿字节 → 解包 → 预解码 → 开放映（第一阶段）。
 * - .ppt：MS-PPT 二进制 web 侧解不动，走桥端 /api/slides/raster（WPS 自己的 kwpsconvert
 *   ppt2photo 逐页栅格，2026-12 第二阶段）—— 内容保真度即 WPS 本尊。
 * 坏包 / 取字节失败抛错：调用方（app.ts）失败时报警告，用户可从标题栏选「使用默认程序
 * 打开」（老 D209 PDF 翻页浮层已在本 PR 移除，见 DECISIONS D661/D662）。
 */
import type { PreviewInfo } from "../../types.ts";
import { errText, tr } from "../../i18n/index.ts";
import type { Deck, Shape } from "./oxml.ts";
import { parsePptx } from "./oxml.ts";
import { primeImages, type RenderCache } from "./render.ts";
import { openWpsShow, type ShowHandle } from "./show.ts";
import { openPresenter, type PresenterHandle } from "./presenter.ts";

async function nativeDeck(info: PreviewInfo): Promise<Deck> {
  const res = await fetch(`/raw/${info.token}/${info.rel}`);
  if (!res.ok) throw new Error(tr("/raw 取字节失败：{p1}", { p1: res.status }));
  const deck = await parsePptx(await res.arrayBuffer());
  if (!deck.slides.length) throw new Error(tr("包里一页幻灯片都没有"));
  return deck;
}

/** .ppt：桥端栅格 → 每页一张满幅 pic 的 Deck（转场留空：栅格路拿不到转场设置）。 */
async function rasterDeck(info: PreviewInfo): Promise<Deck> {
  const start = await fetch("/api/slides/raster", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: info.token }),
  });
  if (!start.ok) {
    // 桥端 fail() 会带 code/message：读出来给用户，别只留状态码；文案走 tr 不硬编码中文
    // 桥端 fail() 的体是 {error, code}：读 error 才是服务端给的原因
    const body = (await start.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw new Error(tr("栅格启动失败：{p1}", { p1: body?.error ?? body?.code ?? start.status }));
  }
  const { pages } = (await start.json()) as { pages: number };
  const slides: Deck["slides"] = [];
  const cx = 12192000;
  // 各页字节互不依赖，并行拉（桥端 rasterPage 是纯缓存读取、无先后序）；第 1 页定画幅高
  const bufs = await Promise.all(
    Array.from({ length: pages }, (_, i) => i + 1).map(async (i) => {
      const res = await fetch(`/api/slides/raster?token=${encodeURIComponent(info.token)}&page=${i}`);
      if (!res.ok) throw new Error(tr("第 {p1} 页栅格取不到：{p2}", { p1: i, p2: res.status }));
      return new Uint8Array(await res.arrayBuffer());
    }),
  );
  let cy = 6858000;
  if (bufs[0]) {
    const bmp = await createImageBitmap(new Blob([bufs[0]]));
    cy = Math.round((cx * bmp.height) / bmp.width);
    bmp.close();
  }
  for (const [i, blob] of bufs.entries()) {
    const shape: Shape = {
      kind: "pic",
      id: i + 1,
      name: `page-${i + 1}`,
      xfrm: { x: 0, y: 0, w: cx, h: cy },
      blob,
    };
    slides.push({ shapes: [shape] });
  }
  return { cx, cy, slides, theme: { colors: new Map(), majorFont: "", minorFont: "" } };
}

/** 同一时刻只允许一份放映：开新的先关所有旧层；token 护「取字节期间又点了别的/又点同一份」的竞态，最后一次点击赢。 */
const activeShows = new Map<string, ShowHandle>();
let openGen = 0;

/** 加载浮层：栅格转换最长达 120 秒，没提示界面毫无反应，用户会以为没点上。 */
let loadOv: HTMLElement | null = null;
let loadTimer: ReturnType<typeof setTimeout> | null = null;
function clearLoadTimer(): void {
  if (loadTimer !== null) {
    clearTimeout(loadTimer);
    loadTimer = null;
  }
}
function hideLoad(): void {
  // 未触发的定时器也要取消：先点慢速 .ppt、400ms 内又点秒开的 .pptx 时，
  // 旧定时器仍会挂出胶囊盖在新放映上（直到旧栅格请求结束，最长约 120s）
  clearLoadTimer();
  loadOv?.remove();
  loadOv = null;
}
function showLoad(): () => void {
  // 400ms 内就绪就不挂：秒开的 deck 不让胶囊一闪而过，也不留不可见挡点击层
  clearLoadTimer();
  let ov: HTMLElement | null = null;
  const timer = setTimeout(() => {
    loadTimer = null;
    ov = document.createElement("div");
    ov.className = "wps-load";
    ov.textContent = tr("正在准备放映…");
    document.body.append(ov);
    loadOv = ov;
  }, 400);
  loadTimer = timer;
  return () => {
    // 只清自己的定时器：旧请求的 dismiss 不能误杀新请求刚挂的
    if (loadTimer === timer) clearLoadTimer();
    ov?.remove();
    if (loadOv === ov) loadOv = null;
  };
}

/** 站内放映入口（app.ts 只留转调）：先挂加载浮层，deck 就绪移除；失败 console.warn + 交 notice 回调。 */
/** 失败兑底浮层：预览已关、放映窗没建，挂可操作入口（默认程序/文件管理器），不只留一条 toast。 */
let failOv: HTMLElement | null = null;
function showFail(err: unknown, deps: { reveal?: () => void; openSystem?: () => void }): void {
  failOv?.remove(); // 连续失败不层层叠加
  const ov = document.createElement("div");
  failOv = ov;
  ov.className = "wps-fail";
  const msg = document.createElement("span");
  msg.className = "wps-fail-msg";
  msg.textContent = tr("打不开站内放映：{p1}", { p1: errText(err) });
  const rev = document.createElement("button");
  rev.className = "wps-pres-hbtn";
  rev.textContent = tr("在文件管理器中显示");
  rev.addEventListener("click", () => deps.reveal?.());
  const sys = document.createElement("button");
  sys.className = "wps-pres-hbtn";
  sys.textContent = tr("使用默认程序打开");
  sys.addEventListener("click", () => {
    deps.openSystem?.();
    ov.remove();
  });
  const x = document.createElement("button");
  x.className = "wps-pres-hbtn";
  x.textContent = "✕";
  x.addEventListener("click", () => ov.remove());
  ov.append(msg, rev, sys, x);
  document.body.append(ov);
}

export function openSlidesFeedback(info: PreviewInfo, deps: { reveal?: () => void; openSystem?: () => void }): void {
  // 上一次失败的浮层与旧加载胶囊不能盖在这次放映画面上（z-index 4300 > 放映 4000）
  failOv?.remove();
  failOv = null;
  hideLoad();
  const dismiss = showLoad();
  openWpsShowFor(info, () => undefined, { reveal: deps.reveal, openSystem: deps.openSystem })
    .catch((err) => {
      console.warn("WPS 放映打开失败：", err);
      showFail(err, deps);
    })
    .finally(() => dismiss());
}

export function openWpsShowFor(
  info: PreviewInfo,
  onExit: () => void,
  actions?: { reveal?: () => void; openSystem?: () => void },
): Promise<ShowHandle | null> {
  const key = info.abs || info.token;
  return openShow(key, ++openGen, info, onExit, actions);
}

async function openShow(
  key: string,
  token: number,
  info: PreviewInfo,
  onExit: () => void,
  actions?: { reveal?: () => void; openSystem?: () => void },
): Promise<ShowHandle | null> {
  for (const h of activeShows.values()) h.close();
  activeShows.clear();
  try {
    const deck = /\.(ppt|pps)$/i.test(info.name) ? await rasterDeck(info) : await nativeDeck(info);
    const cache: RenderCache = { images: new Map() };
    await primeImages(cache, deck);
    // 过期请求不挂窗：新请求接管，避免抢焦点再被拆、键盘翻页失灵
    if (token !== openGen) return null;
    let presenter: PresenterHandle | null = null;
    let self: ShowHandle | null = null;
    const handle = openWpsShow(
      deck,
      cache,
      () => {
        // 过期请求自杀时不能顺手删掉同 key 新放映的登记（否则之后开别的文件关不掉它）
        if (self !== null && activeShows.get(key) === self) activeShows.delete(key);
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
    self = handle;
    activeShows.set(key, handle);
    return handle;
  } catch (err) {
    // 过期请求的失败不打扰用户（新请求有自己的报错）
    if (token !== openGen) return null;
    throw err;
  }
}
