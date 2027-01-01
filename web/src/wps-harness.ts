/**
 * 开发 harness（不进主界面）：直接解 fixtures 里的样件开放映，
 * 供 probes/wps-show.mjs 与 WPS 实拍做差分校准。
 */
import { parsePptx } from "./slides/wps/oxml.ts";
import { primeImages, type RenderCache } from "./slides/wps/render.ts";
import { openWpsShow, type ShowHandle } from "./slides/wps/show.ts";
import { openPresenter } from "./slides/wps/presenter.ts";

const deckName = new URLSearchParams(window.location.search).get("pptx") ?? "wps-sample-16x9.pptx";
const res = await fetch(`/tests/fixtures/${encodeURIComponent(deckName)}`);
const buf = await res.arrayBuffer();
const deck = await parsePptx(buf);
const cache: RenderCache = { images: new Map() };
(window as unknown as Record<string, unknown>).__dbg = new URLSearchParams(window.location.search).has("dbg");
await primeImages(cache, deck);
let handle: ShowHandle | null = openWpsShow(
  deck,
  cache,
  () => {
    document.title = "wps-show-exited";
  },
  {
    presenter: (host) => openPresenter(host),
  },
);
const w = window as unknown as Record<string, unknown>;
w.__deck = deck;
w.__show = () => handle;
w.__reopen = () => {
  handle = openWpsShow(deck, cache, () => {
    document.title = "wps-show-exited";
  });
};
document.title = "wps-show-ready";
