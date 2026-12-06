/**
 * 记住「上次看的那一页」（#883）。
 *
 * 关掉弹窗、甚至关掉整个网页之后再打开，不该回到列表页从头找：把当前 hash 与滚动位置存下来，
 * 下次起来先跳回同一个 topic / 同一条链，位置也放回原处。位置按 hash 分开记 —— 列表页记它的
 * 滚到哪儿，学习页记它自己的，互不覆盖。
 *
 * 存在 localStorage 而不是内存：刷新 iframe、重启浏览器都算「下次打开」。超过一个月的不认，
 * 免得半年前看的一页在换了工作区之后还硬跳过去。
 */
const KEY = "pi.learning.place";
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;
/** 一页内容分几帧才长出来（几张图、几次请求），往后再试这么久；仍旧不够高就把能滚的滚到底。 */
const RESTORE_MS = 2500;

interface Place {
  hash: string;
  tops: Record<string, number>;
  at: number;
}

/** 会滚的那一列：三种页各有一个，列表页是整页滚。 */
const CANDIDATES = [".tp-list", ".tp-map-board", ".ln-thread", ".rl-list", ".ln-rows", ".ln-list"];

let place: Place = { hash: "", tops: {}, at: 0 };
let watching = false;
let pending = 0;

function load(): Place {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { hash: "", tops: {}, at: 0 };
    const got = JSON.parse(raw) as Partial<Place>;
    if (typeof got.hash !== "string" || typeof got.at !== "number") return { hash: "", tops: {}, at: 0 };
    if (Date.now() - got.at > MAX_AGE) return { hash: "", tops: {}, at: 0 };
    const tops: Record<string, number> = {};
    if (got.tops && typeof got.tops === "object") {
      for (const [hash, top] of Object.entries(got.tops)) {
        if (typeof top === "number" && Number.isFinite(top) && top > 0) tops[hash] = top;
      }
    }
    return { hash: got.hash, tops, at: got.at };
  } catch {
    // 私有模式 / 手改坏了：当作没记过，别让学习页起不来。
    return { hash: "", tops: {}, at: 0 };
  }
}

function save(): void {
  if (!place.hash) return;
  place.at = Date.now();
  try {
    localStorage.setItem(KEY, JSON.stringify(place));
  } catch {
    // 存不下（配额、私有模式）就算了：记住位置是锦上添花，不是功能本身。
  }
}

export function scroller(): HTMLElement | null {
  for (const selector of CANDIDATES) {
    const hit = document.querySelector<HTMLElement>(selector);
    if (hit && hit.scrollHeight - hit.clientHeight > 4) return hit;
  }
  const page = document.scrollingElement;
  return page instanceof HTMLElement && page.scrollHeight - page.clientHeight > 4 ? page : null;
}

/** 上次看的那一页（没有或过期就是空串）。 */
export function lastHash(): string {
  place = load();
  return place.hash;
}

/** 换页之后认领这一页（滚动位置的登记交给下面那个全局监听）。 */
export function bindScrollSaver(hash: string): void {
  place.hash = hash;
  save();
}

/**
 * 滚动发生在哪一列上每页都不一样（学习页 .tp-list、地图 .tp-map-board…），而且它要等内容长出来
 * 才滚得动 —— 换页那一刻往往还拿不到。所以监听挂在 window 的捕获阶段：元素滚动的 scroll 不冒泡，
 * 但捕获能收到，一次挂好，后面换页不用重挂。
 */
function watchScroll(): void {
  if (watching) return;
  watching = true;
  window.addEventListener("scroll", onScroll, { passive: true, capture: true });
}

function onScroll(ev: Event): void {
  const target = ev.target;
  if (!(target instanceof HTMLElement)) return;
  // 只认真正在滚的那一列（别的块也可能带 overflow，滚它不算「这一页滚到哪儿」）。
  if (target !== scroller()) return;
  if (pending) return;
  pending = requestAnimationFrame(() => {
    pending = 0;
    const box = scroller();
    if (!box) return;
    place.hash = location.hash || "#/";
    place.tops[place.hash] = Math.round(box.scrollTop);
    save();
  });
}

/** 内容还在往外长：等到能滚到那个位置再放回去。 */
export function restoreScroll(hash: string): void {
  const want = place.tops[hash] ?? 0;
  if (want <= 0) return;
  const started = performance.now();
  const tick = (): void => {
    const box = scroller();
    if (box && box.scrollHeight - box.clientHeight >= want - 2) {
      box.scrollTop = want;
      return;
    }
    if (performance.now() - started > RESTORE_MS) {
      if (box) box.scrollTop = want;
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// 关窗 / 关页面时最后记一次：滚动事件之后的 rAF 可能还没跑。
window.addEventListener("pagehide", () => {
  if (pending) cancelAnimationFrame(pending);
  pending = 0;
  const box = scroller();
  if (!box) return;
  place.hash = location.hash || "#/";
  place.tops[place.hash] = Math.round(box.scrollTop);
  save();
});

watchScroll();
