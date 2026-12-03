import { tr } from "../i18n/index.ts";
import { comboText, type Combo } from "../../../peer/src/game/rules.ts";
import type { TableSnapshot } from "./game-types.ts";

/**
 * 「这一屏该显示哪几颗按钮、写什么字」（D510）。
 *
 * 从 `game-table.ts` 的 `paintControls` 里搬出来的（那支方法圈复杂度 38，D498 的上限是 15）：
 * 这里只**算出**一份计划，DOM 由 `applyControls` 一次性套上去 —— 纯函数好测，也不会因为
 * 分支太多把牌桌的重画逻辑搅在一起。
 */

export type ControlName = "ready" | "invite" | "call" | "nobid" | "double" | "nodouble" | "hint" | "pass" | "play";

export interface ControlPlan {
  /** 要显示的按钮；不在里面的都藏起来。 */
  show: ControlName[];
  /** 要改文案的按钮（没写的保持上一次的）。 */
  labels: Partial<Record<ControlName, string>>;
  /** 「准备」按钮是否加 `go`（还没准备时闪一下）。 */
  readyGo?: boolean;
  playEnabled?: boolean;
  passEnabled?: boolean;
  hintEnabled?: boolean;
  emoteRow: boolean;
  /** 选牌提示：空串 = 不显示。 */
  tip: string;
  tipBad: boolean;
}

const EMPTY: ControlPlan = { show: [], labels: {}, emoteRow: false, tip: "", tipBad: false };

/** 房间 / 结算阶段：准备 + 邀请（邀请只有房主有）。 */
function roomPlan(mine: { ready: boolean; isHost: boolean } | undefined): ControlPlan {
  return {
    show: mine?.isHost ? ["ready", "invite"] : ["ready"],
    labels: { ready: mine?.ready ? tr("取消准备") : tr("准备") },
    readyGo: !mine?.ready,
    emoteRow: false,
    tip: "",
    tipBad: false,
  };
}

/** 叫 / 抢：只有轮到自己时才有按钮。 */
function bidPlan(stage: "call" | "rob"): ControlPlan {
  const rob = stage === "rob";
  return {
    show: ["call", "nobid"],
    labels: { call: rob ? tr("抢地主") : tr("叫地主"), nobid: rob ? tr("不抢") : tr("不叫") },
    emoteRow: false,
    tip: "",
    tipBad: false,
  };
}

/** 出牌阶段：提示 / 出牌 / 不出。 */
function playPlan(hasPrev: boolean): ControlPlan {
  return {
    show: ["hint", "play", "pass"],
    labels: {},
    // QQ 的出牌按钮永远能点：牌不对时晃一下并说明，而不是直接灰掉。
    playEnabled: true,
    passEnabled: hasPrev,
    hintEnabled: true,
    emoteRow: false,
    tip: "",
    tipBad: false,
  };
}

export function controlPlan(
  snap: TableSnapshot,
  picked: readonly number[],
  combo: Combo | null,
  hasPrev: boolean,
): ControlPlan {
  const me = snap.seat;
  if (me === null) return EMPTY;
  const myTurn = snap.turn !== null && snap.turn === me;
  const plan = planFor(snap, snap.seats[me], myTurn, hasPrev);
  // 表情行与轮次无关：出牌阶段 / 加倍阶段谁都能发（原来的逻辑也是这样）。
  const showEmotes = snap.phase === "playing" || (snap.phase === "bidding" && snap.bidStage === "double");
  const picked_ = myTurn && picked.length > 0;
  const tip = picked_ ? (combo ? comboText(combo) : tr("这不是一手合法的牌")) : "";
  return { ...plan, emoteRow: showEmotes, tip, tipBad: picked_ && combo === null };
}

function planFor(
  snap: TableSnapshot,
  mine: { ready: boolean; isHost: boolean } | undefined,
  myTurn: boolean,
  hasPrev: boolean,
): ControlPlan {
  // 房间 / 结算阶段没有「轮到谁」：准备与邀请任何时候都在。
  if (snap.phase === "room" || snap.phase === "ended") return roomPlan(mine);
  if (!myTurn) return EMPTY;
  const bidding = snap.phase === "bidding";
  if (bidding && snap.bidStage === "double") return { ...EMPTY, show: ["double", "nodouble"] };
  if (bidding) return bidPlan(snap.bidStage === "rob" ? "rob" : "call");
  return playPlan(hasPrev);
}

/** 把计划套到已经建好的按钮上（只切 hidden / 文案 / disabled，绝不换节点）。 */
export function applyControls(
  buttons: Record<ControlName, HTMLButtonElement>,
  pickedTip: HTMLElement,
  emoteRow: HTMLElement,
  plan: ControlPlan,
): void {
  for (const name of Object.keys(buttons) as ControlName[]) buttons[name].hidden = !plan.show.includes(name);
  for (const [name, text] of Object.entries(plan.labels)) buttons[name as ControlName].textContent = text;
  buttons.ready.classList.toggle("go", plan.readyGo === true);
  buttons.ready.disabled = false;
  if (plan.playEnabled !== undefined) buttons.play.disabled = !plan.playEnabled;
  if (plan.passEnabled !== undefined) buttons.pass.disabled = !plan.passEnabled;
  if (plan.hintEnabled !== undefined) buttons.hint.disabled = !plan.hintEnabled;
  emoteRow.hidden = !plan.emoteRow;
  pickedTip.textContent = plan.tip;
  pickedTip.hidden = !plan.tip;
  pickedTip.classList.toggle("bad", plan.tipBad);
}
