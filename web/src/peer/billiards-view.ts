/**
 * 中八 3D 的 DOM 视图层：大厅 / 牌桌模板、HUD 文字与浮层。
 * 只管「拿到状态怎么画」，不发起请求、不持游戏规则。
 */
import { tr } from "../i18n/index.ts";
import {
  ballGroup,
  type BilliardsGroup,
  type BilliardsSeat,
  type BilliardsSnapshot,
} from "../../../peer/src/billiards/table.ts";
import { h } from "./billiards-api.ts";
import type { BilliardsCameraMode } from "./billiards-scene.ts";
import { difficultyLabel, emoteTexts, type BilliardsScoresView, type BilliardsWireState } from "./billiards-shared.ts";

export interface HudInfo {
  single: boolean;
  players: { name: string; tag: string; meta: string; active: boolean; online: boolean }[];
  score: [number, number];
  turn: string;
  note: string;
  status: "" | "go" | "warn";
  hint: string;
  potted: number[];
  banner: string;
}

export interface OverlayBtn {
  label: string;
  cls: string;
  run: () => void;
}

export interface OverlaySpec {
  key: string;
  title: string;
  text: string;
  btn: OverlayBtn[];
}

export interface OverlayActions {
  invite(): void;
  leave(): void;
  toggleReady(): void;
  restartAi(): void;
  exit(): void;
  rack(): void;
}

export interface HudRefs {
  players: HTMLElement[];
  pNames: HTMLElement[];
  pTags: HTMLElement[];
  pMetas: HTMLElement[];
  pDots: HTMLElement[];
  vs: HTMLElement;
  scores: HTMLElement[];
  status: HTMLElement;
  turn: HTMLElement;
  note: HTMLElement;
  hint: HTMLElement;
  overlay: HTMLElement;
  overlayTitle: HTMLElement;
  overlayText: HTMLElement;
  overlayBtns: HTMLElement;
  emotePop: HTMLElement;
  emotes: HTMLElement;
  banner: HTMLElement;
  potted: HTMLElement;
  pottedList: HTMLElement;
  powerBars: HTMLElement[];
  powerVals: HTMLElement[];
  spinDot: HTMLElement;
  spinLabel: HTMLElement;
  spinBtns: HTMLButtonElement[];
  elevInput: HTMLInputElement;
  elevVal: HTMLElement;
  btns: Record<string, HTMLButtonElement>;
}

export interface HudRenderInput {
  info: HudInfo;
  online: boolean;
  phase: string;
  me: number;
  meReady: boolean;
  paused: boolean;
  replayBusy: boolean;
  practice: boolean;
  practicePlace: boolean;
  resignArmed: boolean;
  cameraMode: BilliardsCameraMode;
  guide: boolean;
  sound: boolean;
  spinX: number;
  spinY: number;
  elevation: number;
  power: number;
  overlay: OverlaySpec | null;
}

export function ballInGroup(b: { num: number }, g: BilliardsGroup): boolean {
  return ballGroup(b.num) === g;
}

export function groupText(g: BilliardsGroup | null): string {
  if (g === "solid") return tr("全色");
  if (g === "stripe") return tr("花色");
  return tr("未定");
}

export function reasonText(reason: string | null | undefined): string {
  if (reason === "black8") return tr("打进黑八");
  if (reason === "resign") return tr("认输");
  if (reason === "timeout") return tr("超时");
  if (reason === "disconnect") return tr("掉线判负");
  return tr("对局结束");
}

export function spinText(x: number, y: number): string {
  const v = y > 0 ? tr("高杆") : y < 0 ? tr("低杆") : tr("中杆");
  const s = x > 0 ? tr("右塞") : x < 0 ? tr("左塞") : tr("中塞");
  return `${v} · ${s}`;
}

const spinButtons = (): string => {
  const cells: string[] = [];
  for (const y of [1, 0, -1]) {
    for (const x of [-1, 0, 1]) {
      cells.push(
        `<button type="button" data-spin-x="${x}" data-spin-y="${y}" aria-label="${spinText(x, y)}"><i></i></button>`,
      );
    }
  }
  return cells.join("");
};

export function tableTemplate(): string {
  const emotes = emoteTexts()
    .map((t) => `<button class="bl-btn sm" type="button" data-emote="${t}">${t}</button>`)
    .join("");
  return `
    <div class="bl-stage-wrap">
      <div class="bl-stage"></div>
      <div class="bl-narrow"><p>${tr("请用电脑：中八 3D 需要桌面鼠标和更宽的窗口。")}</p></div>
      <div class="bl-vignette"></div>
      <div class="bl-hud-tl">
        <button class="bl-back" data-b="back" type="button">${tr("← 大厅")}</button>
        <div class="bl-players">
          <div class="bl-p" data-p="0"><span class="bl-p-n"><i class="bl-dot on"></i><b></b><span class="bl-tag"></span></span><span class="bl-p-m"></span></div>
          <span class="bl-vs"><b>0</b> : <b>0</b></span>
          <div class="bl-p" data-p="1"><span class="bl-p-n"><i class="bl-dot on"></i><b></b><span class="bl-tag"></span></span><span class="bl-p-m"></span></div>
        </div>
        <div class="bl-banner" hidden></div>
        <div class="bl-potted" hidden><span class="bl-potted-k">${tr("进袋")}</span><span class="bl-potted-list"></span></div>
      </div>
      <div class="bl-hud-tr">
        <button class="bl-btn sm" data-b="ready" type="button">${tr("准备")}</button>
        <button class="bl-btn sm" data-b="invite" type="button">${tr("邀请好友")}</button>
        <button class="bl-btn sm" data-b="place" type="button">${tr("摆球")}</button>
        <button class="bl-btn sm" data-b="rack" type="button">${tr("重摆")}</button>
        <button class="bl-btn sm" data-b="clear" type="button">${tr("清台")}</button>
        <button class="bl-btn sm" data-b="cam" type="button">${tr("视角：第三人称")}</button>
        <button class="bl-btn sm" data-b="top" type="button">${tr("俯视")}</button>
        <button class="bl-btn sm" data-b="reset" type="button">${tr("复位")}</button>
        <button class="bl-btn sm on" data-b="guide" type="button">${tr("辅助线")}</button>
        <button class="bl-btn sm on" data-b="sound" type="button">${tr("音效")}</button>
        <button class="bl-btn sm danger" data-b="resign" type="button">${tr("认输")}</button>
      </div>
      <div class="bl-status"><span class="bl-turn"></span><span class="bl-note"></span></div>
      <div class="bl-emote-pop" hidden></div>
      <div class="bl-overlay" hidden>
        <div class="bl-overlay-card">
          <h3 class="bl-overlay-title"></h3>
          <p class="bl-overlay-text"></p>
          <div class="bl-overlay-btns"></div>
        </div>
      </div>
      <div class="bl-emotes">
        <div class="bl-panel-h"><span>${tr("快捷短语")}</span></div>
        <div class="bl-emote-btns">${emotes}</div>
      </div>
      <div class="bl-bottom">
        <div class="bl-panel bl-spinbox">
          <div class="bl-panel-h"><span>${tr("击球点")}</span><b class="bl-spin-label">${tr("中杆")}</b></div>
          <div class="bl-spin"><span class="bl-spin-dot"></span>${spinButtons()}</div>
          <small class="bl-spin-note">${tr("3×3 击球点")}</small>
        </div>
        <div class="bl-centerbox">
          <div class="bl-hint">${tr("按住台面蓄力，松手出杆")}</div>
          <div class="bl-powerwrap"><div class="bl-powerbar"></div></div>
        </div>
        <div class="bl-panel bl-shotbox">
          <label class="bl-range"><span>${tr("杆角")}<b class="bl-elev-val">0°</b></span><input type="range" min="0" max="60" step="1" value="0" /></label>
          <div class="bl-power-line"><span>${tr("力量")}</span><div class="bl-powerbar"></div><b class="bl-power-val">0%</b></div>
        </div>
      </div>
    </div>`;
}

export function hallTemplate(): string {
  return `
    <header class="bl-hero">
      <div>
        <span class="bl-kicker">CHINESE 8-BALL · 3D</span>
        <h2>${tr("中八 3D")}</h2>
        <p class="bl-sub">${tr("单机人机 · 练习台 · 内网通好友对战")}</p>
      </div>
      <div class="bl-emblem" aria-hidden="true"><i>8</i></div>
    </header>
    <div class="bl-hall-grid">
      <div class="bl-modes">
        <button class="bl-card bl-card-ai" data-act="ai" type="button">
          <span class="bl-card-k">${tr("单机 · 人机对战")}</span>
          <span class="bl-card-d">${tr("当前强度")} <b data-ref="ai-diff">${tr("中级")}</b> · ${tr("按最近战绩自动调整")}</span>
          <span class="bl-card-go">${tr("开球 →")}</span>
        </button>
        <div class="bl-mode-row">
          <button class="bl-card" data-act="practice" type="button">
            <span class="bl-card-k">${tr("单机 · 练习台")}</span>
            <span class="bl-card-d">${tr("自由练球，可摆球、重摆、清台")}</span>
            <span class="bl-card-go">${tr("进练习台 →")}</span>
          </button>
          <button class="bl-card" data-act="open" type="button">
            <span class="bl-card-k">${tr("内网通 · 好友对战")}</span>
            <span class="bl-card-d">${tr("开桌后邀请好友，对方点邀请卡即可加入")}</span>
            <span class="bl-card-go">${tr("开一张桌 →")}</span>
          </button>
        </div>
        <div class="bl-online">
          <div class="bl-online-line">${tr("也可以直接点好友发来的中八邀请卡加入牌桌；对局结束双方都准备后自动开下一局。")}</div>
          <div class="bl-online-btns">
            <button class="bl-btn pri" data-act="open" type="button">${tr("开一张桌")}</button>
            <button class="bl-btn" data-act="open-invite" type="button">${tr("开桌并邀请好友")}</button>
          </div>
        </div>
      </div>
      <aside class="bl-side" data-ref="side"></aside>
    </div>`;
}

function recentRows(recent: BilliardsScoresView["recent"]): HTMLElement {
  if (!recent.length) return h("div", "bl-recent-empty", tr("最近对局会显示在这里（练习台不计成绩）"));
  const list = h("ul", "bl-recent");
  for (const r of recent.slice(-6).reverse()) {
    const li = h("li");
    const who = r.mode === "ai" ? `${tr("电脑")} · ${difficultyLabel(r.difficulty ?? 1)}` : (r.opponent ?? tr("好友"));
    const mid = h("span", "", `${r.mode === "ai" ? tr("人机") : tr("联机")} · ${who}`);
    li.append(mid, h("b", r.won ? "win" : "loss", r.won ? tr("胜") : tr("负")));
    list.append(li);
  }
  return list;
}

function scoreRateText(wins: number, losses: number): string {
  const played = wins + losses;
  if (!played) return tr("还没有战绩，先来一局吧");
  const rate = Math.round((wins / played) * 100);
  return tr("胜率 {p1}% · 共 {p2} 局", { p1: String(rate), p2: String(played) });
}

export function buildScoresSide(scores: BilliardsScoresView | null): HTMLElement {
  const box = h("div", "bl-scores");
  const wins = scores?.wins ?? 0;
  const losses = scores?.losses ?? 0;
  box.append(
    h("div", "bl-scores-h", `${tr("我的战绩")} · ${tr("人机强度")} ${difficultyLabel(scores?.aiDifficulty ?? 1)}`),
  );
  const total = h("div", "bl-score-total");
  total.append(
    h("strong", "", `${wins}`),
    h("span", "", tr("胜")),
    h("span", "", "/"),
    h("strong", "", `${losses}`),
    h("span", "", tr("负")),
  );
  box.append(total, h("div", "bl-score-rate", scoreRateText(wins, losses)));
  box.append(recentRows(scores?.recent ?? []));
  return box;
}

export function buildHelp(): HTMLElement {
  const help = document.createElement("details");
  help.className = "bl-help";
  help.innerHTML = `<summary>${tr("怎么打")}</summary><ul>
    <li>${tr("按住台面蓄力，松手出杆；拖动调整方向，右键转动视角，滚轮缩放。")}</li>
    <li>${tr("左侧 3×3 点选击球点（高/低杆与左右塞）；右下调整杆角 0–60°。")}</li>
    <li>${tr("开球后先进袋的彩球决定花色；清完自己的花色再打进黑八获胜。")}</li>
    <li>${tr("白球落袋、空杆或先碰到对方花色都会犯规，对手获得自由球。")}</li>
    <li>${tr("联机时对手的操作由房主统一裁决并回放，两边看到同一杆结果。")}</li>
  </ul>`;
  return help;
}

export function collectHud(root: HTMLElement): HudRefs {
  const btns: Record<string, HTMLButtonElement> = {};
  root.querySelectorAll<HTMLButtonElement>("[data-b]").forEach((b) => {
    btns[b.getAttribute("data-b") ?? ""] = b;
  });
  const q = <T extends Element = HTMLElement>(sel: string): T => {
    const el = root.querySelector<T>(sel);
    if (!el) throw new Error(`billiards: missing ${sel}`);
    return el;
  };
  const qa = <T extends Element = HTMLElement>(sel: string): T[] => Array.from(root.querySelectorAll<T>(sel));
  const vs = q(".bl-vs");
  return {
    players: [0, 1].map((i) => q(`.bl-p[data-p="${i}"]`)),
    pNames: qa(".bl-p-n > b"),
    pTags: qa(".bl-p-n > .bl-tag"),
    pMetas: qa(".bl-p-m"),
    pDots: qa(".bl-p-n > .bl-dot"),
    vs,
    scores: Array.from(vs.querySelectorAll("b")),
    status: q(".bl-status"),
    turn: q(".bl-turn"),
    note: q(".bl-note"),
    hint: q(".bl-hint"),
    overlay: q(".bl-overlay"),
    overlayTitle: q(".bl-overlay-title"),
    overlayText: q(".bl-overlay-text"),
    overlayBtns: q(".bl-overlay-btns"),
    emotePop: q(".bl-emote-pop"),
    emotes: q(".bl-emotes"),
    banner: q(".bl-banner"),
    potted: q(".bl-potted"),
    pottedList: q(".bl-potted-list"),
    powerBars: qa(".bl-powerbar"),
    powerVals: qa(".bl-power-val"),
    spinDot: q(".bl-spin-dot"),
    spinLabel: q(".bl-spin-label"),
    spinBtns: qa<HTMLButtonElement>("[data-spin-x]"),
    elevInput: q<HTMLInputElement>(".bl-shotbox input[type=range]"),
    elevVal: q(".bl-elev-val"),
    btns,
  };
}

// ---------------------------------------------------------------- HUD 文案

export interface LocalInfoInput {
  snap: BilliardsSnapshot;
  mode: "ai" | "practice" | null;
  aiThinking: boolean;
  aiTimer: number;
  difficulty: number;
  replayBusy: boolean;
  practicePlace: boolean;
}

function playerMetaLocal(snap: BilliardsSnapshot, seat: BilliardsSeat, practice: boolean): string {
  if (practice && seat === 1) return "";
  const g = snap.groups[seat];
  if (g) {
    const left = snap.balls.filter((b) => !b.pocketed && ballInGroup(b, g)).length;
    return left > 0 ? `${groupText(g)} · ${tr("剩 {p1}", { p1: String(left) })}` : tr("打黑八");
  }
  if (practice) {
    return snap.potted.length ? tr("已进 {p1} 个球", { p1: String(snap.potted.length) }) : tr("自由练球");
  }
  return groupText(g);
}

export function buildLocalInfo(input: LocalInfoInput): HudInfo {
  const { snap: s, mode, aiThinking, aiTimer, difficulty, replayBusy } = input;
  const practice = mode === "practice";
  const aiTurn = s.turn === 1 && s.phase === "aiming";
  const meta1 = aiTurn && aiThinking ? tr("思考中…") : playerMetaLocal(s, 1, practice);
  const players: HudInfo["players"] = [
    {
      name: tr("你"),
      tag: tr("你"),
      meta: playerMetaLocal(s, 0, practice),
      active: s.phase !== "ended" && s.turn === 0,
      online: true,
    },
    {
      name: `${tr("电脑")} · ${difficultyLabel(difficulty)}`,
      tag: tr("电脑"),
      meta: meta1,
      active: aiTurn,
      online: true,
    },
  ];
  const base = { single: practice, players, score: s.score, potted: s.potted, banner: "" };
  if (s.phase === "ended") {
    const turn = s.winner === 0 ? tr("你赢了") : tr("惜败");
    return { ...base, turn, note: reasonText(s.winReason), status: "", hint: tr("本局已结束") };
  }
  if (replayBusy) return { ...base, turn: tr("击球中…"), note: "", status: "", hint: tr("回放这一杆…") };
  if (practice) return buildPracticeInfo(base, s, aiTimer, aiThinking, input.practicePlace);
  return buildAiInfo(base, s, aiThinking);
}

function buildPracticeInfo(
  base: Omit<HudInfo, "turn" | "note" | "status" | "hint">,
  s: BilliardsSnapshot,
  aiTimer: number,
  aiThinking: boolean,
  practicePlace: boolean,
): HudInfo {
  if (aiThinking || aiTimer) return { ...base, turn: tr("练习台"), note: "", status: "", hint: "" };
  if (practicePlace) {
    return {
      ...base,
      turn: tr("摆球模式"),
      note: tr("拖动任意彩球调整位置，摆好后点「摆球中」返回瞄准"),
      status: "warn",
      hint: tr("拖动任意球调整位置；摆好后切回瞄准"),
    };
  }
  if (s.ballInHand) {
    return { ...base, turn: tr("自由球"), note: tr("点击台面摆放白球"), status: "warn", hint: tr("点击台面摆放白球") };
  }
  const note = s.potted.length ? tr("已进 {p1} 个球", { p1: String(s.potted.length) }) : tr("按住台面蓄力，松手出杆");
  return { ...base, turn: tr("练习台"), note, status: "go", hint: tr("按住台面蓄力，松手出杆 · 拖动调整方向") };
}

function buildAiInfo(
  base: Omit<HudInfo, "turn" | "note" | "status" | "hint">,
  s: BilliardsSnapshot,
  aiThinking: boolean,
): HudInfo {
  if (s.turn === 0) {
    if (s.ballInHand) {
      return {
        ...base,
        turn: tr("自由球 · 你来摆放白球"),
        note: tr("点击台面把白球放到合法位置"),
        status: "warn",
        hint: tr("点击台面摆放白球"),
      };
    }
    const note = s.groups[0] ? tr("你的球：{p1}", { p1: groupText(s.groups[0]) }) : tr("开球");
    return { ...base, turn: tr("轮到你出杆"), note, status: "go", hint: tr("按住台面蓄力，松手出杆 · 拖动调整方向") };
  }
  return {
    ...base,
    turn: aiThinking ? tr("对手思考中…") : tr("对手回合"),
    note: tr("等待电脑出杆"),
    status: "",
    hint: tr("按住台面蓄力，松手出杆 · 拖动调整方向"),
  };
}

export interface OnlineInfoInput {
  wire: BilliardsWireState;
  me: BilliardsSeat;
  replayBusy: boolean;
  hostName: string;
  now: number;
}

function onlineSeatMeta(w: BilliardsWireState, seat: BilliardsSeat): string {
  const sv = w.seats[seat];
  if (!sv.nodeId) return tr("等待加入");
  if (!sv.online) return tr("离线");
  if (w.phase === "room" || w.phase === "ended") return sv.ready ? tr("已准备") : tr("未准备");
  if (sv.group === null) return tr("未定");
  return sv.remaining > 0 ? `${groupText(sv.group)} · ${tr("剩 {p1}", { p1: String(sv.remaining) })}` : tr("打黑八");
}

function secondsUntil(deadline: number | null, now: number): number | null {
  if (deadline === null) return null;
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

function onlinePlayers(w: BilliardsWireState, me: number, hostName: string): HudInfo["players"] {
  return [0, 1].map((i) => {
    const sv = w.seats[i];
    return {
      name: sv.nodeId ? sv.nickname : i === 0 ? hostName || tr("房主") : tr("等待加入"),
      tag: i === me ? tr("你") : i === 0 ? tr("房主") : "",
      meta: onlineSeatMeta(w, i as BilliardsSeat),
      active: w.phase === "aiming" && w.turn === i,
      online: Boolean(sv.nodeId) && sv.online,
    };
  });
}

function onlineRoomInfo(
  base: Omit<HudInfo, "turn" | "note" | "status" | "hint">,
  w: BilliardsWireState,
  me: number,
  guestHere: boolean,
): HudInfo {
  const meSv = w.seats[me];
  const oppSv = w.seats[1 - me];
  if (!guestHere) {
    return {
      ...base,
      turn: tr("等待好友加入"),
      note: tr("桌号 #{p1}", { p1: w.tableId }),
      status: "warn",
      hint: tr("点「邀请好友」把邀请卡发给好友；对方点卡片就能进桌"),
    };
  }
  const note = `${tr("你")}${meSv.ready ? tr("已准备") : tr("未准备")} · ${tr("对手")}${oppSv.ready ? tr("已准备") : tr("未准备")}`;
  return { ...base, turn: tr("准备阶段"), note, status: "", hint: tr("双方都准备后自动开球") };
}

function seatName(w: BilliardsWireState, seat: number, me: number): string {
  const name = w.seats[seat]?.nickname;
  if (name) return name;
  if (seat === me) return tr("你");
  return seat === 0 ? tr("房主") : tr("对手");
}

function foulLabel(foul: string): string {
  if (foul === "noHit") return tr("空杆没碰到球");
  if (foul === "wrongHit") return tr("先碰到对方花色");
  if (foul === "cuePotted") return tr("白球落袋");
  return tr("犯规");
}

function onlineBanner(w: BilliardsWireState, me: number): string {
  if (w.phase !== "aiming") return "";
  const shot = w.lastShot;
  if (shot?.foul) {
    return tr("犯规：{p1}（{p2}），{p3} 获得自由球", {
      p1: seatName(w, shot.shooter, me),
      p2: foulLabel(shot.foul),
      p3: seatName(w, 1 - shot.shooter, me),
    });
  }
  if (w.ballInHand) return tr("自由球：{p1} 可任意摆放白球", { p1: seatName(w, w.turn, me) });
  return "";
}

function onlineTurnInfo(
  base: Omit<HudInfo, "turn" | "note" | "status" | "hint">,
  w: BilliardsWireState,
  me: number,
  now: number,
): HudInfo {
  const left = secondsUntil(w.deadlineAt, now);
  const hint = tr("按住台面蓄力，松手出杆 · 拖动调整方向");
  if (w.turn === me) {
    if (w.ballInHand) {
      return {
        ...base,
        turn: tr("自由球 · 你来摆放白球"),
        note: tr("点击台面把白球放到合法位置"),
        status: "warn",
        hint: tr("点击台面摆放白球"),
      };
    }
    const note = left !== null ? tr("剩 {p1} 秒", { p1: String(left) }) : "";
    return { ...base, turn: tr("轮到你出杆"), note, status: "go", hint };
  }
  const oppName = w.seats[1 - me].nickname || tr("对手");
  const note = left !== null ? tr("剩 {p1} 秒", { p1: String(left) }) : "";
  const status: HudInfo["status"] = left !== null && left <= 10 ? "warn" : "";
  return { ...base, turn: tr("等待 {p1} 出杆", { p1: oppName }), note, status, hint: tr("等待对手回放…") };
}

export function buildOnlineInfo(input: OnlineInfoInput): HudInfo {
  const { wire: w, me, replayBusy, hostName, now } = input;
  const base = {
    single: false,
    players: onlinePlayers(w, me, hostName),
    score: w.score,
    potted: w.potted,
    banner: onlineBanner(w, me),
  };
  if (w.phase === "room") return onlineRoomInfo(base, w, me, Boolean(w.seats[1].nodeId) && w.seats[1].online);
  if (w.phase === "ended") {
    const won = w.winner === me;
    return {
      ...base,
      turn: won ? tr("你赢了") : tr("惜败"),
      note: reasonText(w.winReason),
      status: won ? "go" : "",
      hint: tr("双方都准备后自动开下一局"),
    };
  }
  if (w.paused) {
    const sec = secondsUntil(w.graceDeadlineAt, now) ?? 0;
    return {
      ...base,
      turn: tr("对手掉线"),
      note: tr("等待重连（{p1} 秒）", { p1: String(sec) }),
      status: "warn",
      hint: tr("对手掉线时计时暂停；超时未回按掉线判负"),
    };
  }
  const info = onlineTurnInfo(base, w, me, now);
  if (!replayBusy) return info;
  return { ...info, turn: tr("回放对手这一杆…"), note: "", status: "", hint: tr("回放这一杆…") };
}

// ---------------------------------------------------------------- 浮层

export interface OverlayInput {
  online: boolean;
  wire: BilliardsWireState | null;
  snap: BilliardsSnapshot | null;
  localMode: "ai" | "practice" | null;
  replayBusy: boolean;
  me: number;
  difficulty: number;
  now: number;
  actions: OverlayActions;
}

function localOverlay(input: OverlayInput): OverlaySpec | null {
  const s = input.snap;
  if (s?.phase !== "ended" || input.replayBusy || input.localMode === "practice") return null;
  const won = s.winner === 0;
  return {
    key: `ai-ended-${s.roundId}-${won}`,
    title: won ? tr("你赢了！") : tr("惜败"),
    text: `${tr("人机对战 · 难度")} ${difficultyLabel(input.difficulty)} · ${reasonText(s.winReason)} · ${tr("比分")} ${s.score[0]} : ${s.score[1]}`,
    btn: [
      { label: tr("再来一局"), cls: "bl-btn pri", run: () => input.actions.restartAi() },
      { label: tr("返回大厅"), cls: "bl-btn", run: () => input.actions.exit() },
    ],
  };
}

function endedOnlineOverlay(w: BilliardsWireState, me: number, actions: OverlayActions): OverlaySpec {
  const won = w.winner === me;
  const ready = w.seats[me].ready;
  return {
    key: `online-ended-${w.roundId}-${won}-${ready ? 1 : 0}`,
    title: won ? tr("你赢了！") : tr("惜败"),
    text: `${reasonText(w.winReason)} · ${tr("比分")} ${w.score[0]} : ${w.score[1]} · ${tr("双方准备后开下一局")}`,
    btn: [
      { label: ready ? tr("取消准备") : tr("再来一局"), cls: "bl-btn pri", run: () => actions.toggleReady() },
      { label: tr("离开牌桌"), cls: "bl-btn", run: () => actions.leave() },
    ],
  };
}

function onlineOverlay(input: OverlayInput): OverlaySpec | null {
  const w = input.wire;
  if (!w) return null;
  const guestHere = Boolean(w.seats[1].nodeId) && w.seats[1].online;
  if (w.phase === "room" && !guestHere) {
    return {
      key: "room-wait",
      title: tr("等待好友加入"),
      text: tr("桌号 #{p1} · 点「邀请好友」把邀请卡发给对方；对方点卡片就能进桌。", { p1: w.tableId }),
      btn: [
        { label: tr("邀请好友"), cls: "bl-btn pri", run: () => input.actions.invite() },
        { label: tr("离开牌桌"), cls: "bl-btn", run: () => input.actions.leave() },
      ],
    };
  }
  if (w.paused) {
    const sec = secondsUntil(w.graceDeadlineAt, input.now) ?? 0;
    return {
      key: "paused",
      title: tr("对手掉线，等待重连"),
      text: tr("等待 {p1} 秒；超时未回按掉线判负。", { p1: String(sec) }),
      btn: [{ label: tr("离开牌桌"), cls: "bl-btn", run: () => input.actions.leave() }],
    };
  }
  if (w.phase === "ended") return endedOnlineOverlay(w, input.me, input.actions);
  return null;
}

export function buildOverlay(input: OverlayInput): OverlaySpec | null {
  return input.online ? onlineOverlay(input) : localOverlay(input);
}

// ---------------------------------------------------------------- HUD 渲染

export class BilliardsHud {
  private readonly refs: HudRefs;
  private overlayKey = "";
  private emoteTimer = 0;
  private pottedKey = "";

  constructor(root: HTMLElement) {
    this.refs = collectHud(root);
  }

  render(input: HudRenderInput): void {
    this.paintPlayers(input.info);
    this.paintStatus(input.info);
    this.paintBanner(input.info);
    this.paintPotted(input.info);
    this.paintToolbar(input);
    this.paintControls(input);
    this.paintOverlay(input.overlay);
  }

  paintPower(power: number): void {
    const pct = `${Math.round(power * 100)}%`;
    for (const bar of this.refs.powerBars) bar.style.width = pct;
    for (const val of this.refs.powerVals) val.textContent = pct;
  }

  showEmote(text: string): void {
    const pop = this.refs.emotePop;
    pop.textContent = text;
    pop.hidden = false;
    if (this.emoteTimer) window.clearTimeout(this.emoteTimer);
    this.emoteTimer = window.setTimeout(() => {
      pop.hidden = true;
      this.emoteTimer = 0;
    }, 4200);
  }

  dispose(): void {
    if (this.emoteTimer) window.clearTimeout(this.emoteTimer);
    this.emoteTimer = 0;
  }

  private paintPlayers(info: HudInfo): void {
    const hd = this.refs;
    hd.players.forEach((el, i) => {
      const p = info.players[i];
      const hide = i === 1 && info.single;
      el.hidden = hide;
      if (hide) return;
      el.classList.toggle("aim", p.active);
      hd.pNames[i].textContent = p.name;
      hd.pTags[i].textContent = p.tag;
      hd.pTags[i].hidden = !p.tag;
      hd.pMetas[i].textContent = p.meta;
      hd.pDots[i].classList.toggle("on", p.online);
      hd.pDots[i].classList.toggle("off", !p.online);
    });
    hd.vs.hidden = info.single;
    hd.scores[0].textContent = String(info.score[0]);
    hd.scores[1].textContent = String(info.score[1]);
  }

  private paintBanner(info: HudInfo): void {
    const banner = this.refs.banner;
    banner.textContent = info.banner;
    banner.hidden = !info.banner;
  }

  private paintPotted(info: HudInfo): void {
    const key = info.potted.join(",");
    if (key === this.pottedKey) return;
    this.pottedKey = key;
    this.refs.potted.hidden = info.potted.length === 0;
    const chips = info.potted.map((num) => {
      const chip = h("span", "bl-pot", String(num));
      chip.classList.add(num === 8 ? "eight" : num > 8 ? "stripe" : "solid");
      return chip;
    });
    this.refs.pottedList.replaceChildren(...chips);
  }

  private paintStatus(info: HudInfo): void {
    const hd = this.refs;
    hd.turn.textContent = info.turn;
    hd.note.textContent = info.note;
    hd.status.classList.toggle("go", info.status === "go");
    hd.status.classList.toggle("warn", info.status === "warn");
    hd.hint.textContent = info.hint;
  }

  private hideToolbar(hd: HudRefs, input: HudRenderInput): void {
    const { online, phase, me, paused, replayBusy, practice } = input;
    const set = (id: string, hidden: boolean): void => {
      const b = hd.btns[id];
      if (b) b.hidden = hidden;
    };
    set("ready", !(online && phase !== "aiming" && phase !== "shooting" && phase !== "paused"));
    set("invite", !(online && me === 0 && phase === "room"));
    set("resign", !(online && (phase === "aiming" || phase === "shooting") && !paused && !replayBusy));
    for (const id of ["place", "rack", "clear"]) set(id, !practice);
  }

  private readyLabel(input: HudRenderInput): string {
    if (input.phase === "room") return input.meReady ? tr("取消准备") : tr("准备");
    return input.meReady ? tr("已准备 · 取消") : tr("再来一局");
  }

  private paintToolbar(input: HudRenderInput): void {
    const hd = this.refs;
    this.hideToolbar(hd, input);
    if (hd.btns.back) hd.btns.back.textContent = input.online ? tr("← 离开牌桌") : tr("← 大厅");
    if (hd.btns.ready) hd.btns.ready.textContent = this.readyLabel(input);
    if (hd.btns.resign) hd.btns.resign.textContent = input.resignArmed ? tr("再点一次确认认输") : tr("认输");
    if (hd.btns.cam)
      hd.btns.cam.textContent = input.cameraMode === "first" ? tr("视角：第一人称") : tr("视角：第三人称");
    if (hd.btns.place) {
      hd.btns.place.classList.toggle("on", input.practicePlace);
      hd.btns.place.textContent = input.practicePlace ? tr("摆球中") : tr("摆球");
    }
    hd.btns.guide?.classList.toggle("on", input.guide);
    hd.btns.sound?.classList.toggle("on", input.sound);
    hd.emotes.hidden = !input.online;
  }

  private paintControls(input: HudRenderInput): void {
    const hd = this.refs;
    hd.spinLabel.textContent = spinText(input.spinX, input.spinY);
    for (const b of hd.spinBtns) {
      const x = Number(b.getAttribute("data-spin-x"));
      const y = Number(b.getAttribute("data-spin-y"));
      b.classList.toggle("on", x === input.spinX && y === input.spinY);
    }
    hd.spinDot.style.left = `${50 + input.spinX * 32}%`;
    hd.spinDot.style.top = `${50 - input.spinY * 32}%`;
    if (document.activeElement !== hd.elevInput) hd.elevInput.value = String(input.elevation);
    hd.elevVal.textContent = `${input.elevation}°`;
    this.paintPower(input.power);
  }

  private paintOverlay(spec: OverlaySpec | null): void {
    const hd = this.refs;
    if (!spec) {
      hd.overlay.hidden = true;
      if (this.overlayKey) {
        this.overlayKey = "";
        hd.overlayBtns.replaceChildren();
      }
      return;
    }
    hd.overlay.hidden = false;
    if (spec.key === this.overlayKey) {
      hd.overlayText.textContent = spec.text;
      return;
    }
    this.overlayKey = spec.key;
    hd.overlayTitle.textContent = spec.title;
    hd.overlayText.textContent = spec.text;
    hd.overlayBtns.replaceChildren();
    for (const b of spec.btn) {
      const btn = h("button", b.cls, b.label);
      btn.type = "button";
      btn.addEventListener("click", b.run);
      hd.overlayBtns.append(btn);
    }
  }
}

export type { BilliardsGroup };
