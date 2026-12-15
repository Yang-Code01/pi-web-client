/**
 * 中八 3D 场景控制器：Three 渲染、相机、球杆/辅助线、输入与轨迹回放。
 * 规则与物理不在这里：单机由 BilliardsTable 算，联机由房主算好 trajectory 后回放。
 */
import * as THREE from "three";
import {
  type BallState,
  type BallTrack,
  type PhysicsEvent,
  type ShotParams,
} from "../../../peer/src/billiards/physics.ts";
import { BilliardsSfx } from "./billiards-sfx.ts";
import { createBilliardsWorld, HALF_L, HALF_W, R, X_MAX, Z_MAX, type BilliardsWorld } from "./billiards-world.ts";

export type SceneMode = "aim" | "place" | "ballInHand" | "locked";
export type BilliardsCameraMode = "third" | "first";

export interface BilliardsSceneCallbacks {
  onShoot(params: ShotParams): void;
  onPlaceCue(x: number, z: number): void;
  onMoveBall(num: number, x: number, z: number): void;
  onPower(power: number): void;
  onCameraMode(mode: BilliardsCameraMode): void;
}

interface RenderBall {
  num: number;
  mesh: THREE.Mesh;
  pos: THREE.Vector3;
  pocketed: boolean;
}

interface ReplayState {
  tracks: Map<number, BallTrack>;
  events: PhysicsEvent[];
  t: number;
  nextEvent: number;
  duration: number;
  prevPos: Map<number, THREE.Vector3>;
  lastSoundPos: Map<number, THREE.Vector3>;
  finalBalls: BallState[];
  onDone: (() => void) | null;
}

const POWER_CYCLE_MS = 2400;
const DEFAULT_CAM = { theta: 0.55, phi: 0.92, r: 2.95 };
const FP_DIST = 0.38;
const FP_H = 0.19;
const FP_DEFAULT_PITCH = -0.1;
const CUSH_D = 0.045;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export class BilliardsScene {
  private readonly world: BilliardsWorld;
  private readonly stage: HTMLElement;
  private readonly cb: BilliardsSceneCallbacks;
  private readonly sfx = new BilliardsSfx();
  private readonly balls = new Map<number, RenderBall>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly tablePlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndc = new THREE.Vector2();
  private readonly hit = new THREE.Vector3();
  private readonly guideLine: THREE.Line;
  private readonly ghostBall: THREE.Mesh;
  private readonly contactDot: THREE.Mesh;
  private readonly cueGroup: THREE.Group;
  private readonly camCur = { ...DEFAULT_CAM };
  private readonly camGoal = { ...DEFAULT_CAM };
  private readonly camTarget = new THREE.Vector3(0, 0.02, 0);
  private readonly fpPos = new THREE.Vector3();
  private readonly fpLook = new THREE.Vector3();
  private readonly aimDir = new THREE.Vector3(1, 0, 0);
  private readonly camRight = new THREE.Vector3(1, 0, 0);
  private readonly tmpCamDir = new THREE.Vector3();
  private readonly shake = { amp: 0, t: 0 };
  private readonly resizeObs: ResizeObserver;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  private mode: SceneMode = "locked";
  private camMode: BilliardsCameraMode = "third";
  private fpPitch = FP_DEFAULT_PITCH;
  private hitX = 0;
  private hitY = 0;
  private elevation = 0;
  private guideOn = true;
  private charging = false;
  private chargeT0 = 0;
  private power = 0;
  private lastPowerSent = -1;
  private rotating = false;
  private lastX = 0;
  private lastY = 0;
  private lastChargeX = 0;
  private draggingBall: RenderBall | null = null;
  private replay: ReplayState | null = null;
  private pendingShot = false;
  private strikeAnim: {
    t0: number;
    fromPos: THREE.Vector3;
    fromQuat: THREE.Quaternion;
    dir: THREE.Vector3;
    dist: number;
  } | null = null;
  private active = true;
  private raf = 0;
  private lastTs = performance.now();
  private disposed = false;

  constructor(stage: HTMLElement, cb: BilliardsSceneCallbacks) {
    this.stage = stage;
    this.cb = cb;
    this.world = createBilliardsWorld(stage);
    const scene = this.world.scene;

    const guideMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.72 });
    this.guideLine = new THREE.Line(new THREE.BufferGeometry(), guideMat);
    this.guideLine.frustumCulled = false;
    scene.add(this.guideLine);

    const ghostMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    });
    this.ghostBall = new THREE.Mesh(new THREE.SphereGeometry(R, 28, 18), ghostMat);
    scene.add(this.ghostBall);

    const dotMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.contactDot = new THREE.Mesh(new THREE.CircleGeometry(0.012, 24), dotMat);
    this.contactDot.rotation.x = -Math.PI / 2;
    scene.add(this.contactDot);

    this.cueGroup = this.buildCue();
    scene.add(this.cueGroup);

    const canvas = this.world.canvas;
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    canvas.addEventListener("pointermove", (e) => this.onPointerMove(e));
    canvas.addEventListener("pointerup", (e) => this.onPointerUp(e));
    canvas.addEventListener("pointercancel", () => this.cancelPointer());
    canvas.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });

    this.onKeyDown = (e) => this.handleKey(e);
    window.addEventListener("keydown", this.onKeyDown);
    this.resizeObs = new ResizeObserver(() => this.relayout());
    this.resizeObs.observe(stage);
    this.relayout();
    this.lastTs = performance.now();
    this.raf = requestAnimationFrame((now) => this.frame(now));
  }

  private buildCue(): THREE.Group {
    const group = new THREE.Group();
    const shaftMat = new THREE.MeshStandardMaterial({ color: "#c79a63", roughness: 0.45, metalness: 0.05 });
    const tipMat = new THREE.MeshStandardMaterial({ color: "#2a4f8a", roughness: 0.7 });
    const shaftGeo = new THREE.CylinderGeometry(0.0055, 0.0105, 1.45, 18);
    shaftGeo.translate(0, 0.725, 0);
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    shaft.castShadow = true;
    const tipGeo = new THREE.CylinderGeometry(0.0068, 0.0068, 0.022, 16);
    tipGeo.translate(0, 0.011, 0);
    const tip = new THREE.Mesh(tipGeo, tipMat);
    group.add(tip);
    shaft.position.y = 0.022;
    group.add(shaft);
    return group;
  }

  // ---------------------------------------------------------------- 对外接口

  setActive(on: boolean): void {
    this.active = on;
  }

  setMode(mode: SceneMode): void {
    this.mode = mode;
    if (mode !== "aim") {
      this.charging = false;
      this.power = 0;
      this.emitPower(0);
    }
  }

  getMode(): SceneMode {
    return this.mode;
  }

  setSpin(spinX: number, spinY: number): void {
    this.hitX = clamp(spinX, -1, 1);
    this.hitY = clamp(spinY, -1, 1);
  }

  setElevation(deg: number): void {
    this.elevation = clamp(deg, 0, 60);
  }

  setGuide(on: boolean): void {
    this.guideOn = on;
  }

  setSound(on: boolean): void {
    this.sfx.enabled = on;
    if (on) this.sfx.ensure();
  }

  getSound(): boolean {
    return this.sfx.enabled;
  }

  setCameraMode(mode: BilliardsCameraMode): void {
    this.camMode = mode === "first" ? "first" : "third";
    if (this.camMode === "first") this.fpPitch = FP_DEFAULT_PITCH;
    this.cb.onCameraMode(this.camMode);
  }

  getCameraMode(): BilliardsCameraMode {
    return this.camMode;
  }

  toggleCamera(): void {
    this.setCameraMode(this.camMode === "first" ? "third" : "first");
  }

  resetView(): void {
    if (this.camMode === "first") this.fpPitch = FP_DEFAULT_PITCH;
    else Object.assign(this.camGoal, DEFAULT_CAM);
  }

  topView(): void {
    this.setCameraMode("third");
    this.camGoal.theta = 0;
    this.camGoal.phi = 0.05;
    this.camGoal.r = 3.05;
  }

  getAim(): number {
    return Math.atan2(this.aimDir.z, this.aimDir.x);
  }

  relayout(): void {
    const w = Math.max(1, this.stage.clientWidth);
    const h = Math.max(1, this.stage.clientHeight);
    this.world.renderer.setSize(w, h, false);
    this.world.camera.aspect = w / h;
    this.world.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- 状态同步

  /** 把快照里的球位同步到场景；回放期间不打断动画，除非 immediate。 */
  setBalls(balls: BallState[], immediate = false): void {
    if (this.replay && !immediate) return;
    this.ensureBalls(balls);
    for (const b of balls) {
      const rb = this.balls.get(b.num);
      if (!rb) continue;
      rb.pocketed = Boolean(b.pocketed);
      rb.mesh.visible = !b.pocketed;
      if (!b.pocketed) {
        rb.pos.set(b.x, b.y || R, b.z);
        rb.mesh.position.copy(rb.pos);
      }
    }
  }

  private ensureBalls(balls: BallState[]): void {
    for (const b of balls) {
      if (this.balls.has(b.num)) continue;
      const mesh = this.world.makeBallMesh(b.num);
      this.world.scene.add(mesh);
      const pos = new THREE.Vector3(b.x, b.y || R, b.z);
      mesh.position.copy(pos);
      const rb: RenderBall = { num: b.num, mesh, pos, pocketed: Boolean(b.pocketed) };
      mesh.visible = !b.pocketed;
      this.balls.set(b.num, rb);
    }
  }

  /** 取消一次等待服务端回应的出杆（请求被拒时恢复可瞄准）。 */
  cancelShot(): void {
    this.pendingShot = false;
    this.strikeAnim = null;
    if (!this.replay) this.setMode("aim");
  }

  /** 回放一段轨迹（本地击球 / 联机 lastReplay 共用）。 */
  playReplay(trajectory: BallTrack[], events: PhysicsEvent[], finalBalls: BallState[], onDone?: () => void): void {
    const tracks = new Map<number, BallTrack>();
    let duration = 0;
    for (const tr of trajectory) {
      tracks.set(tr.num, tr);
      const last = tr.frames.length ? tr.frames[tr.frames.length - 1][0] : 0;
      if (last > duration) duration = last;
    }
    for (const b of finalBalls) this.ensureBalls([b]);
    this.applyReplayStart(tracks);
    const prevPos = new Map<number, THREE.Vector3>();
    for (const [num, rb] of this.balls) prevPos.set(num, rb.pos.clone());
    this.replay = {
      tracks,
      events: [...events].sort((a, b) => a.t - b.t),
      t: 0,
      nextEvent: 0,
      duration: Math.max(0.05, duration),
      prevPos,
      lastSoundPos: new Map(),
      finalBalls,
      onDone: onDone ?? null,
    };
    this.pendingShot = false;
    this.charging = false;
  }

  private applyReplayStart(tracks: Map<number, BallTrack>): void {
    for (const [num, tr] of tracks) {
      const rb = this.balls.get(num);
      if (!rb || tr.frames.length === 0) continue;
      const [t, x, y, z] = tr.frames[0];
      void t;
      rb.pocketed = false;
      rb.mesh.visible = true;
      rb.pos.set(x, y || R, z);
      rb.mesh.position.copy(rb.pos);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    window.removeEventListener("keydown", this.onKeyDown);
    this.sfx.dispose();
    this.world.dispose();
  }

  // ---------------------------------------------------------------- 指针与键盘

  private tableHit(e: PointerEvent): THREE.Vector3 | null {
    const rect = this.world.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    this.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.world.camera);
    const hit = this.raycaster.ray.intersectPlane(this.tablePlane, this.hit);
    return hit ? this.hit.clone() : null;
  }

  private onPointerDown(e: PointerEvent): void {
    this.sfx.ensure();
    if (e.button === 2) {
      if (this.replay || this.charging) return;
      this.rotating = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.world.canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0 || this.replay || this.pendingShot) return;
    if (this.mode === "place") {
      this.pickDraggable(e);
      return;
    }
    if (this.mode === "ballInHand") return;
    if (this.mode !== "aim" || !this.cueBall()) return;
    if (this.camMode === "third") this.updateAimFromPointer(e);
    this.charging = true;
    this.chargeT0 = performance.now();
    this.power = 0;
    this.lastChargeX = e.clientX;
    this.world.canvas.setPointerCapture(e.pointerId);
  }

  private pickDraggable(e: PointerEvent): void {
    const hit = this.tableHit(e);
    if (!hit) return;
    let best: RenderBall | null = null;
    let bestD = 0.11;
    for (const b of this.balls.values()) {
      if (b.pocketed) continue;
      const d = Math.hypot(b.pos.x - hit.x, b.pos.z - hit.z);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    if (!best) return;
    this.draggingBall = best;
    this.world.canvas.setPointerCapture(e.pointerId);
  }

  private onPointerMove(e: PointerEvent): void {
    if (this.rotating) {
      this.rotateBy(e.clientX - this.lastX, e.clientY - this.lastY);
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      return;
    }
    if (this.draggingBall) {
      const hit = this.tableHit(e);
      if (!hit) return;
      const b = this.draggingBall;
      b.pos.set(clamp(hit.x, -X_MAX, X_MAX), R, clamp(hit.z, -Z_MAX, Z_MAX));
      b.mesh.position.copy(b.pos);
      return;
    }
    if (this.mode === "ballInHand") {
      this.previewCueBall(e);
      return;
    }
    if (this.mode !== "aim" || this.replay) return;
    if (this.charging) {
      const dx = e.clientX - this.lastChargeX;
      this.lastChargeX = e.clientX;
      if (dx !== 0) this.turnAim(dx * 0.0032);
    } else if (this.camMode === "third") {
      this.updateAimFromPointer(e);
    }
  }

  private rotateBy(dx: number, dy: number): void {
    if (this.camMode === "first") {
      this.turnAim(dx * 0.0032);
      this.fpPitch = clamp(this.fpPitch - dy * 0.0028, -0.6, 0.45);
    } else {
      this.camGoal.theta -= dx * 0.0055;
      this.camGoal.phi = clamp(this.camGoal.phi - dy * 0.0055, 0.06, 1.42);
    }
  }

  private turnAim(delta: number): void {
    const a = Math.atan2(this.aimDir.z, this.aimDir.x) + delta;
    this.aimDir.set(Math.cos(a), 0, Math.sin(a));
  }

  private updateAimFromPointer(e: PointerEvent): void {
    const cue = this.cueBall();
    if (!cue) return;
    const hit = this.tableHit(e);
    if (!hit) return;
    const dx = hit.x - cue.pos.x;
    const dz = hit.z - cue.pos.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.03) return;
    this.aimDir.set(dx / len, 0, dz / len);
  }

  private previewCueBall(e: PointerEvent): void {
    const cue = this.cueBall();
    if (!cue) return;
    const hit = this.tableHit(e);
    if (!hit) return;
    cue.pos.set(clamp(hit.x, -X_MAX, X_MAX), R, clamp(hit.z, -Z_MAX, Z_MAX));
    cue.mesh.position.copy(cue.pos);
  }

  private onPointerUp(e: PointerEvent): void {
    if (e.button === 2) {
      this.rotating = false;
      return;
    }
    if (e.button !== 0) return;
    if (this.draggingBall) {
      const b = this.draggingBall;
      this.draggingBall = null;
      this.cb.onMoveBall(b.num, b.pos.x, b.pos.z);
      return;
    }
    if (this.mode === "ballInHand") {
      const cue = this.cueBall();
      if (!cue) return;
      const hit = this.tableHit(e);
      if (!hit) return;
      this.cb.onPlaceCue(clamp(hit.x, -X_MAX, X_MAX), clamp(hit.z, -Z_MAX, Z_MAX));
      return;
    }
    if (!this.charging) return;
    this.charging = false;
    if (this.mode === "aim" && !this.replay && !this.pendingShot) {
      this.fireShot(Math.max(0.06, this.power));
    }
    this.power = 0;
    this.emitPower(0);
  }

  private cancelPointer(): void {
    this.rotating = false;
    this.draggingBall = null;
    this.charging = false;
    this.power = 0;
    this.emitPower(0);
  }

  private fireShot(power: number): void {
    const cue = this.cueBall();
    if (!cue) return;
    const p = clamp(power, 0.06, 1);
    this.pendingShot = true;
    this.sfx.ensure();
    this.sfx.cue(p, this.panFor(cue.pos.x, cue.pos.z));
    this.shake.amp = Math.max(this.shake.amp, 0.0015 + p * 0.0045);
    this.shake.t = Math.min(this.shake.t, 0.02);
    this.computeFpPose();
    this.strikeAnim = {
      t0: performance.now(),
      fromPos: this.cueGroup.position.clone(),
      fromQuat: this.cueGroup.quaternion.clone(),
      dir: this.aimDir.clone().normalize(),
      dist: (0.11 + p * 0.34) * Math.cos((this.elevation * Math.PI) / 180) + 0.006,
    };
    this.cb.onShoot({
      aim: Math.atan2(this.aimDir.z, this.aimDir.x),
      power: p,
      spinX: this.hitX,
      spinY: this.hitY,
      elevation: this.elevation,
    });
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    if (this.replay || this.charging || this.camMode === "first") return;
    this.camGoal.r = clamp(this.camGoal.r * Math.exp(e.deltaY * 0.0012), 1.15, 4.8);
  }

  private handleKey(e: KeyboardEvent): void {
    if (!this.active || this.replay) return;
    const el = document.activeElement as HTMLElement | null;
    const tag = el?.tagName ?? "";
    if (tag === "INPUT" || tag === "TEXTAREA" || el?.isContentEditable) return;
    if (this.handleAimKeys(e) || this.handleLetterKeys(e) || this.handleSpaceKey(e)) e.preventDefault();
  }

  private handleAimKeys(e: KeyboardEvent): boolean {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return false;
    this.turnAim(e.key === "ArrowLeft" ? 0.004 : -0.004);
    return true;
  }

  private handleLetterKeys(e: KeyboardEvent): boolean {
    const k = e.key.toLowerCase();
    if (k === "r") this.resetView();
    else if (k === "v") this.toggleCamera();
    else return false;
    return true;
  }

  private handleSpaceKey(e: KeyboardEvent): boolean {
    if (e.key !== " " || this.mode !== "aim" || this.charging || this.pendingShot) return false;
    this.fireShot(Math.max(0.35, this.power));
    return true;
  }

  private emitPower(p: number): void {
    if (Math.abs(p - this.lastPowerSent) < 0.01 && p !== 0) return;
    this.lastPowerSent = p;
    this.cb.onPower(p);
  }

  // ---------------------------------------------------------------- 渲染循环

  private frame(now: number): void {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
    this.lastTs = now;
    if (this.charging) {
      this.power = ((now - this.chargeT0) % POWER_CYCLE_MS) / POWER_CYCLE_MS;
      this.emitPower(this.power);
    }
    if (this.replay) this.stepReplay(dt);
    this.updateCamera(dt);
    this.updateGuide(now);
    this.world.renderer.render(this.world.scene, this.world.camera);
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private stepReplay(dt: number): void {
    const rp = this.replay;
    if (!rp) return;
    rp.t += dt;
    for (const tr of rp.tracks.values()) this.applyTrackFrame(rp, tr);
    this.handleReplayEvents(rp);
    this.sfx.flush();
    this.updateRolling(rp, dt);
    if (rp.t >= rp.duration) this.finishReplay(rp);
  }

  private applyTrackFrame(rp: ReplayState, tr: BallTrack): void {
    const rb = this.balls.get(tr.num);
    if (!rb || tr.frames.length === 0) return;
    const frames = tr.frames;
    if (rp.t <= frames[0][0]) return;
    if (rp.t >= frames[frames.length - 1][0]) {
      if (rb.mesh.visible) {
        const f = frames[frames.length - 1];
        rb.pos.set(f[1], f[2] || R, f[3]);
        rb.mesh.position.copy(rb.pos);
      }
      return;
    }
    let i = 1;
    while (i < frames.length && frames[i][0] < rp.t) i++;
    const a = frames[i - 1];
    const b = frames[i];
    const span = b[0] - a[0] || 1;
    const k = (rp.t - a[0]) / span;
    rb.pos.set(a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k || R, a[3] + (b[3] - a[3]) * k);
    rb.mesh.position.copy(rb.pos);
  }

  private handleReplayEvents(rp: ReplayState): void {
    while (rp.nextEvent < rp.events.length && rp.events[rp.nextEvent].t <= rp.t) {
      const ev = rp.events[rp.nextEvent++];
      this.fireEvent(ev);
    }
  }

  private fireEvent(ev: PhysicsEvent): void {
    const pan = this.panFor(ev.x, ev.z);
    if (ev.kind === "cue") {
      this.shake.amp = Math.max(this.shake.amp, 0.0015 + ev.power * 0.0045);
    } else if (ev.kind === "clack") {
      this.sfx.clack(ev.impulse, pan);
      this.shake.amp = Math.max(this.shake.amp, Math.min(0.006, ev.impulse * 0.0009));
    } else if (ev.kind === "rail") {
      this.sfx.cushion(ev.impulse, pan);
    } else if (ev.kind === "pocket") {
      this.sfx.pocket(pan);
      const rb = this.balls.get(ev.num);
      if (rb) {
        rb.pocketed = true;
        rb.mesh.visible = false;
      }
    }
  }

  private updateRolling(rp: ReplayState, dt: number): void {
    let total = 0;
    for (const [num, rb] of this.balls) {
      const prev = rp.lastSoundPos.get(num);
      if (prev && rb.mesh.visible) total += prev.distanceTo(rb.pos) / dt;
      rp.lastSoundPos.set(num, rb.pos.clone());
    }
    this.sfx.updateRolling(total);
  }

  private finishReplay(rp: ReplayState): void {
    this.setBalls(rp.finalBalls, true);
    this.sfx.updateRolling(0);
    const done = rp.onDone;
    this.replay = null;
    this.strikeAnim = null;
    if (done) done();
  }

  // ---------------------------------------------------------------- 相机

  private cueBall(): RenderBall | null {
    return this.balls.get(0) ?? null;
  }

  private computeFpPose(): void {
    const cue = this.cueBall();
    if (!cue || cue.pocketed) return;
    const d = this.aimDir.clone().normalize();
    const cy = Math.cos(this.fpPitch);
    const sy = Math.sin(this.fpPitch);
    this.fpPos.set(cue.pos.x - d.x * FP_DIST, FP_H, cue.pos.z - d.z * FP_DIST);
    this.fpLook.set(this.fpPos.x + d.x * 1.6 * cy, this.fpPos.y + 1.6 * sy, this.fpPos.z + d.z * 1.6 * cy);
  }

  private updateCamera(dt: number): void {
    const k = 1 - Math.exp(-14 * dt);
    this.camCur.theta += (this.camGoal.theta - this.camCur.theta) * k;
    this.camCur.phi += (this.camGoal.phi - this.camCur.phi) * k;
    this.camCur.r += (this.camGoal.r - this.camCur.r) * k;
    const cam = this.world.camera;
    const sp = Math.sin(this.camCur.phi);
    if (this.camMode === "first") {
      if (!this.replay) this.computeFpPose();
      cam.position.copy(this.fpPos);
      cam.lookAt(this.fpLook);
    } else {
      cam.position.set(
        this.camTarget.x + this.camCur.r * sp * Math.sin(this.camCur.theta),
        this.camTarget.y + this.camCur.r * Math.cos(this.camCur.phi),
        this.camTarget.z + this.camCur.r * sp * Math.cos(this.camCur.theta),
      );
      cam.lookAt(this.camTarget);
    }
    cam.updateMatrixWorld();
    cam.getWorldDirection(this.tmpCamDir);
    this.camRight.set(-this.tmpCamDir.z, 0, this.tmpCamDir.x).normalize();
    if (this.shake.amp > 1e-4) {
      this.shake.t += dt;
      const decay = Math.exp(-this.shake.t * 17);
      if (decay < 0.015) this.shake.amp = 0;
      else {
        const a = this.shake.amp * decay;
        const tt = performance.now() / 1000;
        cam.translateX(Math.sin(tt * 137) * a);
        cam.translateY(Math.cos(tt * 157) * a * 0.7);
        cam.rotateZ(Math.sin(tt * 163) * a * 1.1);
      }
    }
  }

  private panFor(x: number, z: number): number {
    const cam = this.world.camera.position;
    const dx = x - cam.x;
    const dz = z - cam.z;
    const d = Math.hypot(dx, dz) + 0.6;
    return clamp(((dx * this.camRight.x + dz * this.camRight.z) / d) * 0.9, -0.7, 0.7);
  }

  // ---------------------------------------------------------------- 球杆与辅助线

  private isAimPhase(): boolean {
    return this.mode === "aim" && !this.replay && !this.pendingShot;
  }

  private cueAlive(cue: RenderBall | null): boolean {
    return Boolean(cue && !cue.pocketed);
  }

  private strikeAge(now: number): number {
    const a = this.strikeAnim;
    if (!a) return Infinity;
    const age = now - a.t0;
    if (age >= 100) {
      this.strikeAnim = null;
      return Infinity;
    }
    return age;
  }

  private updateGuide(now: number): void {
    const cue = this.cueBall();
    const showAim = this.isAimPhase();
    const live = this.cueAlive(cue);
    const strikeElapsed = this.strikeAge(now);
    const showStrike = Number.isFinite(strikeElapsed);
    const showGuide = this.guideOn && showAim && live;
    const showCue = live && (showAim || showStrike);
    this.guideLine.visible = showGuide;
    this.ghostBall.visible = false;
    this.contactDot.visible = false;
    this.cueGroup.visible = showCue;
    if (!cue || !showCue) return;
    if (showStrike && this.strikeAnim) {
      const k = clamp(strikeElapsed / 60, 0, 1);
      const e = 1 - Math.pow(1 - k, 3);
      this.cueGroup.position
        .copy(this.strikeAnim.fromPos)
        .addScaledVector(this.strikeAnim.dir, this.strikeAnim.dist * e);
      this.cueGroup.quaternion.copy(this.strikeAnim.fromQuat);
      return;
    }
    const dir = this.aimDir.clone().normalize();
    this.placeCueStick(cue, dir);
    if (showGuide) this.drawGuideLine(cue, dir);
  }

  private placeCueStick(cue: RenderBall, dir: THREE.Vector3): void {
    const th = (this.elevation * Math.PI) / 180;
    let pull = 0.11 + this.power * 0.34;
    const hx = -dir.x;
    const hz = -dir.z;
    const exitDist = (halfX: number, halfZ: number): number => {
      let t = Infinity;
      if (hx > 1e-4) t = Math.min(t, (halfX - cue.pos.x) / hx);
      else if (hx < -1e-4) t = Math.min(t, (-halfX - cue.pos.x) / hx);
      if (hz > 1e-4) t = Math.min(t, (halfZ - cue.pos.z) / hz);
      else if (hz < -1e-4) t = Math.min(t, (-halfZ - cue.pos.z) / hz);
      return t;
    };
    const distNose = exitDist(HALF_L, HALF_W);
    const backRoom = distNose - R - 0.018;
    if (backRoom < pull) pull = Math.max(0, backRoom);
    const tipPos = new THREE.Vector3(
      cue.pos.x - dir.x * (R + pull) * Math.cos(th),
      R + this.hitY * R * 0.8,
      cue.pos.z - dir.z * (R + pull) * Math.cos(th),
    );
    const tipY = tipPos.y;
    const horizTip = (R + pull) * Math.cos(th);
    const needAngle = (d: number, h: number): number => {
      const denom = d - horizTip;
      if (!(denom > 0.012) || denom > 1.42) return 0;
      return Math.atan2(Math.max(0, h - tipY), denom);
    };
    const distWoodIn = exitDist(HALF_L + CUSH_D, HALF_W + CUSH_D);
    let thVisual = th + 0.055;
    thVisual = Math.max(thVisual, needAngle(distNose, 0.042 + 0.016), needAngle(distWoodIn, 0.06 + 0.019));
    thVisual = Math.min(thVisual, 1.1);
    const back3 = new THREE.Vector3(hx * Math.cos(thVisual), Math.sin(thVisual), hz * Math.cos(thVisual)).normalize();
    this.cueGroup.position.copy(tipPos);
    this.cueGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), back3);
  }

  private firstBallHit(cue: RenderBall, dir: THREE.Vector3): { t: number; ball: RenderBall } | null {
    let best: { t: number; ball: RenderBall } | null = null;
    const twoR = 2 * R;
    for (const b of this.balls.values()) {
      if (b === cue || b.pocketed) continue;
      const px = b.pos.x - cue.pos.x;
      const pz = b.pos.z - cue.pos.z;
      const proj = px * dir.x + pz * dir.z;
      if (proj <= 0) continue;
      const perp2 = px * px + pz * pz - proj * proj;
      if (perp2 >= twoR * twoR) continue;
      const t = proj - Math.sqrt(twoR * twoR - perp2);
      if (t > 0 && (!best || t < best.t)) best = { t, ball: b };
    }
    return best;
  }

  private cushionDistance(cue: RenderBall, dir: THREE.Vector3): number {
    let tCush = Infinity;
    if (dir.x > 1e-6) tCush = Math.min(tCush, (X_MAX - cue.pos.x) / dir.x);
    if (dir.x < -1e-6) tCush = Math.min(tCush, (-X_MAX - cue.pos.x) / dir.x);
    if (dir.z > 1e-6) tCush = Math.min(tCush, (Z_MAX - cue.pos.z) / dir.z);
    if (dir.z < -1e-6) tCush = Math.min(tCush, (-Z_MAX - cue.pos.z) / dir.z);
    return tCush;
  }

  private drawGuideLine(cue: RenderBall, dir: THREE.Vector3): void {
    const hit = this.firstBallHit(cue, dir);
    let bestT = hit ? hit.t : Infinity;
    let hitBall: RenderBall | null = hit ? hit.ball : null;
    const tCush = this.cushionDistance(cue, dir);
    if (tCush < bestT) {
      bestT = tCush;
      hitBall = null;
    }
    if (!Number.isFinite(bestT) || bestT < 0) return;
    const endX = cue.pos.x + dir.x * bestT;
    const endZ = cue.pos.z + dir.z * bestT;
    const positions = new Float32Array([cue.pos.x + dir.x * R, 0.008, cue.pos.z + dir.z * R, endX, 0.008, endZ]);
    this.guideLine.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.guideLine.geometry.computeBoundingSphere();
    this.contactDot.position.set(endX, 0.009, endZ);
    this.contactDot.visible = true;
    if (hitBall) {
      this.ghostBall.position.set(endX, R, endZ);
      this.ghostBall.visible = true;
    }
  }
}
