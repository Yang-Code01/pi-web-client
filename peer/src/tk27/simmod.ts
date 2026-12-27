/**
 * 原版 TK27 `src/sim`、`src/net`、`src/gore` 模块的类型窄接口。
 * 运行时全部用 `importCachedModule` 动态 import 缓存目录里的原版文件，不改原版一个字符。
 */
import { importCachedModule } from "./assets.ts";

export interface V3Cmd {
  b: number;
  yaw: number;
  pitch: number;
}

export interface MoveState extends Record<string, number> {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  lean: number;
  lx: number;
  lz: number;
  inj: number;
  hold: number;
  down: number;
  spr: number;
  sky: number;
  mt: number;
  mk: number;
  lad: number;
  air: number;
  slide: number;
  ground: number;
  duck: number;
  prev: number;
}

export interface GunState extends Record<string, number> {
  ammo: number;
  slot: number;
  load: number;
  draw: number;
  mel: number;
  ads: number;
  shots: number;
  nt: number;
  nb: number;
  nx: number;
  ny: number;
  nz: number;
  ux: number;
  uy: number;
  uz: number;
  nk: number;
  spray: number;
  top: number;
}

export interface WeaponInfo {
  id?: string;
  name: string;
  round?: unknown;
  shell?: boolean;
  rocket?: boolean;
  melee?: boolean;
  pellets?: number;
  range: number;
  dmg: number;
  near: number;
  far: number;
  low: number;
}

export interface ClassInfo {
  id: string;
  index: number;
  name: string;
  hp: number;
  top?: number;
  speed: number;
  guns: string[];
  ladder?: never;
}

export interface ModeInfo {
  id?: string;
  name: string;
  limit: number;
  time: number;
  size?: number;
  respawn: number;
  shield: number;
  heal: number;
  regen?: number;
  pace: number;
  near: [number, number];
  teams?: boolean;
  ladder?: string[];
  each?: number;
  cls?: string;
  traffic?: boolean;
  once?: boolean;
  [k: string]: unknown;
}

export interface BodyHit {
  t: number;
  part: string;
  zone: string;
}

export interface Bullet {
  on: boolean;
  i: number;
  w: WeaponInfo;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  way: number;
  n: number;
  met?: Set<number>;
  [k: string]: unknown;
}

export interface ShotSpec {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  wide: number;
  n: number;
  by: number;
}

export interface DoorInfo {
  i: number;
  id: string;
  at: number[];
  dx: number;
  dz: number;
  w: number;
  h: number;
  goal: number;
  side: number;
  p: number;
  rate: number;
  how?: string;
  broken: number;
  slide: number;
  mat: string;
  mate?: DoorInfo | null;
}

export interface PaneInfo {
  i: number;
  broken: number;
  [k: string]: unknown;
}

export interface FixturesObj {
  doors: DoorInfo[];
  panes: PaneInfo[];
  moving: Set<DoorInfo>;
  toggle(d: DoorInfo, x: number, z: number): DoorInfo[];
  set(d: DoorInfo, goal: number, side: number, p?: number): void;
  pick(
    s: MoveState,
    eye: number[],
    yaw: number,
    pitch: number,
    base?: SimWorld,
  ): { door: DoorInfo; far: number } | null;
  smash(q: PaneInfo | DoorInfo): boolean;
  step(bodies: { x: number; y: number; z: number }[], rested?: (d: DoorInfo) => void): void;
  glass(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): [PaneInfo, number][];
  ray(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    max: number,
    skip?: (d: DoorInfo) => boolean,
  ): number;
  reset(): void;
}

export interface SimWorld {
  map: string;
  bounds: { x0: number; x1: number; z0: number; z1: number; low?: number };
  fix?: FixturesObj;
  base?: SimWorld;
  count: number;
  ray(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    max: number,
    skip?: (d: DoorInfo) => boolean,
  ): number;
  n: number[] | null;
  hit: number;
  door?: DoorInfo | null;
  query(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number;
  gather(x: number, y: number, z: number, reach: number, down: number, up: number): void;
  [k: string]: unknown;
}

export interface ProtoSnap {
  tick: number;
  ack: number;
  me: { s: MoveState; g: GunState; hp: number; alive: boolean; life: number; cls: number };
  players: Record<string, unknown>[];
  events: Record<string, unknown>[];
}

export interface DecodedInput {
  first: number;
  view: number;
  ack: number;
  cmds: V3Cmd[];
}

export interface WireState {
  me: Float32Array | null;
  players: Map<number, unknown>;
  ids: number[];
  recs: unknown[];
}

export interface TickOut {
  fired: boolean;
  melee: boolean;
  boom: number[] | null;
  spray: number;
  top: number;
  gun: WeaponInfo | null;
}

export interface SimApi {
  proto: {
    VERSION: number;
    EV: Record<string, number>;
    encodeSnap(snap: ProtoSnap, w: WireState): ArrayBuffer;
    encodeInput(first: number, view: number, cmds: V3Cmd[], ack?: number): ArrayBuffer;
    decodeInput(buf: ArrayBuffer | Uint8Array): DecodedInput | null;
    wire(): WireState;
  };
  rules: {
    WEAPONS: Record<string, WeaponInfo>;
    KNIFE: WeaponInfo;
    FIST: { reach: number; dmg: number; every: number };
    SHELL: { fuse: number; radius: number; dmg: number; self: number; push: number };
    FRAG: { radius: number; dmg: number };
    WLIST: string[];
    CLASSES: Record<string, ClassInfo>;
    CLIST: string[];
    RULES: { respawn: number; shield: number; calm: number; regen: number; limit: number; time: number };
    classAt(i: number): ClassInfo | undefined;
    newGun(cls: ClassInfo): GunState;
    gunOf(cls: ClassInfo, g: GunState): WeaponInfo;
    heldId(cls: ClassInfo, g: GunState): string;
    playTick(
      s: MoveState,
      g: GunState,
      cmd: V3Cmd,
      cls: ClassInfo,
      world: SimWorld,
      ev: unknown[],
      touch: ((from: number[], dir: number[], length: number) => boolean) | null,
      who?: number,
      snow?: number,
      k?: number,
    ): TickOut;
    shotOf(
      w: WeaponInfo,
      s: MoveState,
      g: GunState,
      yaw: number,
      pitch: number,
      spray: number,
      top: number,
      by: number,
      eye: number[],
    ): ShotSpec;
    eyePos(out: number[], s: MoveState): number[];
    damage(w: WeaponInfo, part: string, d: number): number;
    gaitIndex(s: MoveState): number;
    hitPlayer(o: number[], d: number[], p: Record<string, unknown>, max: number): BodyHit | null;
  };
  modes: { MODES: Record<string, ModeInfo> };
  move: {
    BTN: Record<string, number>;
    spawnState(x: number, y: number, z: number): MoveState;
    eyeOf(s: MoveState): number;
  };
  world: {
    World: new (meshes: unknown[]) => SimWorld;
    blockMesh(list: number[][]): unknown;
    clear(world: unknown, x: number, y: number, z: number, r: number, h: number): boolean;
  };
  fixtures: {
    fit(base: SimWorld, list: unknown): SimWorld;
    freeBlocks(blocks: number[][], rooms: { box: number[] }[]): number[][];
  };
  autodoor: {
    AUTO: { rate: Record<string, number> };
    calls(F: FixturesObj, s: MoveState, b: number, yaw: number, base: SimWorld, out?: DoorInfo[]): DoorInfo[];
    manner(d: DoorInfo, s: MoveState): string;
  };
  ballistics: {
    launch(w: WeaponInfo, shot: ShotSpec): Bullet[];
    fly(
      b: Bullet,
      W: SimWorld,
      meet: ((o: number[], d: number[], far: number, b: Bullet) => { t: number; pass: () => boolean } | null) | null,
      tell: ((what: string, b: Bullet, info: Record<string, unknown>) => void) | null,
    ): boolean;
    energyOf(b: Bullet): number;
    harm(w: WeaponInfo, part: string, energy: number): number;
  };
  bodies: {
    hitDepth(o: number[], d: number[], q: Record<string, unknown>, t: number): number;
    through(b: Bullet, world: SimWorld, d: number[], part: string, deep: number): boolean;
  };
  maps: {
    MAPS: Record<
      string,
      {
        name: string;
        bounds: SimWorld["bounds"];
        blocks: number[][];
        start: number[];
        water?: { x0?: number; x1?: number; below?: number } | null;
        top?: ((z: number) => number) | null;
        deep?: { x?: number; y?: number } | null;
      }
    >;
  };
  tkm: { parseTKM(buf: ArrayBuffer): unknown[] };
  roomfiles: {
    roomFiles(
      get: (rel: string) => Promise<Response | null>,
      map: string,
    ): Promise<{ list: { box: number[]; shop?: unknown }[]; solids: unknown[] }>;
  };
  gore: {
    place(
      p: { x: number; y: number; z: number; yaw: number },
      o: number[],
      d: number[],
      t: number,
    ): { h: number; lat: number; dir: number };
    decide(opts: {
      w: string;
      part?: string;
      dmg?: number;
      left?: number;
      h?: number;
      lat?: number;
      blast?: number;
      dir?: number;
      seed?: number;
      duck?: boolean;
      cut?: boolean;
    }): Record<string, unknown> | null;
  };
}

let simPromise: Promise<SimApi> | null = null;

/** 加载并组装全部原版模拟模块（带缓存，只拉一次）。 */
export function loadSim(): Promise<SimApi> {
  if (simPromise) return simPromise;
  simPromise = (async () => {
    const [proto, rules, modes, move, world, fixtures, autodoor, ballistics, bodies, maps, tkm, roomfiles, gore] =
      await Promise.all([
        importCachedModule("src/net/proto.js"),
        importCachedModule("src/sim/rules.js"),
        importCachedModule("src/sim/modes.js"),
        importCachedModule("src/sim/move.js"),
        importCachedModule("src/sim/world.js"),
        importCachedModule("src/sim/fixtures.js"),
        importCachedModule("src/sim/autodoor.js"),
        importCachedModule("src/sim/ballistics.js"),
        importCachedModule("src/sim/bodies.js"),
        importCachedModule("src/sim/maps.js"),
        importCachedModule("src/tkm.js"),
        importCachedModule("src/roomfiles.js"),
        importCachedModule("src/gore/rules.js"),
      ]);
    return {
      proto: proto as unknown as SimApi["proto"],
      rules: rules as unknown as SimApi["rules"],
      modes: modes as unknown as SimApi["modes"],
      move: move as unknown as SimApi["move"],
      world: world as unknown as SimApi["world"],
      fixtures: fixtures as unknown as SimApi["fixtures"],
      autodoor: autodoor as unknown as SimApi["autodoor"],
      ballistics: ballistics as unknown as SimApi["ballistics"],
      bodies: bodies as unknown as SimApi["bodies"],
      maps: maps as unknown as SimApi["maps"],
      tkm: tkm as unknown as SimApi["tkm"],
      roomfiles: roomfiles as unknown as SimApi["roomfiles"],
      gore: gore as unknown as SimApi["gore"],
    };
  })().catch((err) => {
    simPromise = null;
    throw err;
  });
  return simPromise;
}
