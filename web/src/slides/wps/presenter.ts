/**
 * 演讲者视图（第二阶段，照 WPS 实拍五区：计时器行 / 当前页+下一页+备注 / 缩略图条 / 底部导航）。
 * 浏览器里没有 ribbon，放映角落放一颗悬浮钮唤出这扇浮窗（WPS 是多屏扩展模式自动出，
 * 差异记录在 PLAN.md）。备注第一阶段不解析，照 WPS 实拍显示「无备注」。
 */
import type { Deck } from "./oxml.ts";
import { drawSlide, type RenderCache } from "./render.ts";
import { tr } from "../../i18n/index.ts";
import "./wps.css";

export interface PresenterHost {
  deck: Deck;
  cache: RenderCache;
  cur: () => number;
  goto: (i: number) => void;
  closeShow: () => void;
}

export interface PresenterHandle {
  destroy(): void;
}

const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

function buildHead(timer: HTMLSpanElement, clock: HTMLSpanElement): HTMLElement {
  const head = document.createElement("div");
  head.className = "wps-pres-head";
  timer.className = "wps-pres-timer";
  clock.className = "wps-pres-clock";
  const mk = (txt: string) => {
    const b = document.createElement("button");
    b.className = "wps-pres-hbtn";
    b.textContent = txt;
    return b;
  };
  head.append(timer, mk("⏸"), mk("↺"), mk("⏻"), clock);
  return head;
}

function buildMain(
  curCanvas: HTMLCanvasElement,
  nextCanvas: HTMLCanvasElement,
  notes: HTMLDivElement,
): { main: HTMLElement; nextLabel: HTMLElement } {
  curCanvas.className = "wps-pres-canvas";
  nextCanvas.className = "wps-pres-canvas";
  notes.className = "wps-pres-notes";
  notes.textContent = tr("无备注");
  const nextLabel = document.createElement("div");
  nextLabel.className = "wps-pres-next-label";
  const main = document.createElement("div");
  main.className = "wps-pres-main";
  const side = document.createElement("div");
  side.className = "wps-pres-side";
  side.append(nextLabel, nextCanvas, notes);
  main.append(curCanvas, side);
  return { main, nextLabel };
}

function buildStrip(deck: Deck, goto: (i: number) => void): { strip: HTMLElement; thumbs: HTMLCanvasElement[] } {
  const strip = document.createElement("div");
  strip.className = "wps-pres-strip";
  const thumbs = deck.slides.map((_, i) => {
    const t = document.createElement("canvas");
    t.className = "wps-pres-thumb";
    t.addEventListener("click", () => goto(i));
    return t;
  });
  strip.append(...thumbs);
  return { strip, thumbs };
}

function buildFoot(host: PresenterHost): { foot: HTMLElement; label: HTMLElement } {
  const foot = document.createElement("div");
  foot.className = "wps-pres-foot";
  const prev = document.createElement("button");
  prev.className = "wps-pres-hbtn";
  prev.textContent = "‹";
  prev.addEventListener("click", () => host.goto(Math.max(0, host.cur() - 1)));
  const label = document.createElement("span");
  const next = document.createElement("button");
  next.className = "wps-pres-hbtn";
  next.textContent = "›";
  next.addEventListener("click", () => host.goto(Math.min(host.deck.slides.length - 1, host.cur() + 1)));
  foot.append(prev, label, next);
  return { foot, label };
}

export function openPresenter(host: PresenterHost): PresenterHandle {
  const root = document.createElement("div");
  root.className = "wps-pres";
  const timer = document.createElement("span");
  const clock = document.createElement("span");
  const head = buildHead(timer, clock);
  const curCanvas = document.createElement("canvas");
  const nextCanvas = document.createElement("canvas");
  const notes = document.createElement("div");
  const { main, nextLabel } = buildMain(curCanvas, nextCanvas, notes);
  const { strip, thumbs } = buildStrip(host.deck, host.goto);
  const { foot, label } = buildFoot(host);
  root.append(head, main, strip, foot);
  document.body.append(root);

  let sec = 0;
  let paused = false;
  const tick = window.setInterval(() => {
    if (!paused) sec++;
    timer.textContent = fmt(sec);
    const now = new Date();
    clock.textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  }, 1000);
  const hbtns = head.querySelectorAll<HTMLButtonElement>(".wps-pres-hbtn");
  hbtns[0].addEventListener("click", () => {
    paused = !paused;
    hbtns[0].textContent = paused ? "▶" : "⏸";
  });
  hbtns[1].addEventListener("click", () => {
    sec = 0;
  });
  hbtns[2].addEventListener("click", () => {
    destroy();
    host.closeShow();
  });

  const paint = () => {
    const cur = host.cur();
    const total = host.deck.slides.length;
    const draw = (cv: HTMLCanvasElement, i: number) => {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(2, cv.clientWidth * dpr);
      const h = Math.max(2, cv.clientHeight * dpr);
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
      drawSlide(cv.getContext("2d")!, host.deck, i, cv.width, cv.height, host.cache);
    };
    draw(curCanvas, cur);
    nextLabel.textContent = tr("第 {p1} 张幻灯片", { p1: cur + 1 });
    draw(nextCanvas, Math.min(total - 1, cur + 1));
    thumbs.forEach((t, i) => {
      t.classList.toggle("cur", i === cur);
      draw(t, i);
    });
    label.textContent = tr("第 {p1} 张 / 共 {p2} 张", { p1: cur + 1, p2: total });
  };
  const onResize = () => paint();
  window.addEventListener("resize", onResize);
  paint();
  const poll = window.setInterval(paint, 500);

  const destroy = () => {
    window.clearInterval(tick);
    window.clearInterval(poll);
    window.removeEventListener("resize", onResize);
    root.remove();
  };
  return { destroy };
}
