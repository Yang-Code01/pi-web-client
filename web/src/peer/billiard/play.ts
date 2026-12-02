// 桌面图标台球 · 交互与主循环（只依赖 engine + view，不碰网络）
//
// 手感照原版：光标位置实时决定方向，按下开始蓄力（1.5s 往返三角波），
// 松手时如果光标还在台面上就出杆。

import { BilliardTable, type Pt } from "./engine";
import { BilliardView, DARK_COLORS, type ViewColors } from "./view";

export interface PlayHooks {
  /** 一杆已出（power 是 0…1 的力度） */
  onShot?: (power: number, aim: Pt) => void;
  /** 球全停下来了；pocketed 是本局累计进球 */
  onSettled?: (info: { pocketed: number; whiteSunk: boolean }) => void;
  /** 每帧（渲染后） */
  onFrame?: (table: BilliardTable) => void;
}

export const CHARGE_CYCLE_SECONDS = 1.5;

export class BilliardPlay {
  private raf = 0;
  private heldSince = 0;
  private holding = false;
  private pointer: Pt | null = null;
  private last = 0;
  private disposers: (() => void)[] = [];

  constructor(
    private canvas: HTMLCanvasElement,
    private table: BilliardTable,
    private view: BilliardView,
    private hooks: PlayHooks = {},
    colors: ViewColors = DARK_COLORS,
  ) {
    this.view.setColors(colors);
  }

  start(): void {
    const onPointerMove = (e: PointerEvent): void => {
      const p = this.view.toTable(e.clientX, e.clientY);
      this.pointer = p;
      if (this.table.phase === "ready") this.table.aimAt(p.x, p.y);
    };
    const onPointerDown = (e: PointerEvent): void => {
      if (e.button !== 0) return;
      const p = this.view.toTable(e.clientX, e.clientY);
      this.pointer = p;
      if (this.table.phase === "ball_in_hand") {
        this.table.placeWhite(p.x, p.y);
        return;
      }
      if (this.table.phase !== "ready") return;
      this.holding = true;
      this.heldSince = performance.now();
      this.table.aimAt(p.x, p.y);
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // 合成事件（探针 / 无指针设备）拿不到 capture，不影响蓄力
      }
      e.preventDefault();
    };
    const onPointerUp = (e: PointerEvent): void => {
      if (!this.holding) return;
      this.holding = false;
      const p = this.view.toTable(e.clientX, e.clientY);
      const inside = this.insideTable(p);
      const power = this.table.charge;
      this.table.charge = 0;
      if (!inside) return;
      if (this.table.shoot(Math.max(0, power))) this.hooks.onShot?.(power, this.table.aim);
    };
    const onLeave = (): void => {
      this.pointer = null;
    };
    this.on(this.canvas, "pointermove", onPointerMove);
    this.on(this.canvas, "pointerdown", onPointerDown);
    this.on(this.canvas, "pointerup", onPointerUp);
    this.on(this.canvas, "pointerleave", onLeave);
    this.on(this.canvas, "contextmenu", (e) => e.preventDefault());
    this.last = performance.now();
    const loop = (now: number): void => {
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      this.tick(now, dt);
      this.view.draw(now);
      this.hooks.onFrame?.(this.table);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const off of this.disposers) off();
    this.disposers = [];
  }

  private tick(now: number, dt: number): void {
    if (this.holding && this.table.phase === "ready") {
      const phase = ((now - this.heldSince) / 1000 / CHARGE_CYCLE_SECONDS) % 2;
      this.table.charge = 1 - Math.abs(phase - 1);
      if (this.pointer) this.table.aimAt(this.pointer.x, this.pointer.y);
    }
    const movingBefore = this.table.moving();
    this.table.update(dt);
    if (movingBefore && this.table.phase === "ready") {
      this.hooks.onSettled?.({ pocketed: this.table.pocketed, whiteSunk: this.table.white.sunk });
    }
  }

  private insideTable(p: Pt): boolean {
    const g = this.table.geo;
    return p.x >= g.left && p.x <= g.right && p.y >= g.top && p.y <= g.bottom;
  }

  private on<K extends keyof HTMLCanvasElementEventMap>(
    el: HTMLCanvasElement,
    type: K,
    fn: (e: HTMLCanvasElementEventMap[K]) => void,
  ): void {
    el.addEventListener(type, fn as EventListener);
    this.disposers.push(() => el.removeEventListener(type, fn as EventListener));
  }
}
