/**
 * 判定表里的每一种结局 → 提示条上的一句中文（#950）。
 *
 * 提示条只解释「这一杆发生了什么」，不含座位 / 比分（那些在顶栏）。每一句都是**一整条** `tr`
 * 键（昵称、犯规原因、花色作为参数塞进去），不靠字符串拼接 —— 拼出来的半句话在 en / ja 下
 * 会漏成中文。`pool-hud-unit.mjs` 会核对这里用到的每一个键在三份词典里都在。
 */

import { tr } from "../../i18n/index.ts";
import type { PoolFoul, PoolGroup, PoolRoundReason, ShotVerdict } from "./pool-types.ts";

export type NoticeTone = "good" | "bad" | "info";

export interface Notice {
  tone: NoticeTone;
  text: string;
}

/** 三种犯规各一句话（规格 §3.3）。 */
export function foulText(foul: PoolFoul): string {
  if (foul === "scratch") return tr("犯规：母球落袋或出台");
  if (foul === "noHit") return tr("犯规：母球没碰到任何球");
  return tr("犯规：第一下碰到了不该碰的球");
}

/** 一局为什么结束（结算层用）。 */
export function reasonText(reason: PoolRoundReason): string {
  if (reason === "black8") return tr("清完自己的球后打进黑八");
  if (reason === "foul8") return tr("犯规的那一杆打进黑八");
  if (reason === "early8") return tr("自己的球还没清完就打进了黑八");
  if (reason === "scratch8") return tr("黑八和母球同一杆落袋");
  if (reason === "forfeit") return tr("对手认输");
  return tr("对手掉线超时");
}

/** 花色 → 顶栏上的两个字。 */
export function groupText(group: PoolGroup | null): string {
  if (group === "solid") return tr("全色");
  if (group === "stripe") return tr("花色");
  return tr("未定");
}

/**
 * 这一杆的判定 → 提示条。`ownName` 是击球方的昵称。
 * 优先级与 `judgeShot` 一致：重摆 → 分出胜负 → 犯规 → 定花色 → 进自己的球 → 没进换手。
 */
export function shotNotice(verdict: ShotVerdict, ownName: string): Notice {
  if (verdict.next === "rerack") {
    return { tone: "info", text: tr("开球打进黑八，重摆重开") };
  }
  if (verdict.next === "over" && verdict.reason !== null) {
    const won = verdict.reason === "black8";
    return {
      tone: won ? "good" : "bad",
      text: tr("{p1}：{p2}", { p1: ownName, p2: reasonText(verdict.reason) }),
    };
  }
  if (verdict.foul !== null) {
    return {
      tone: "bad",
      text: tr("{p1}：{p2}，对手得自由球", { p1: ownName, p2: foulText(verdict.foul) }),
    };
  }
  if (verdict.group !== null) {
    return {
      tone: "good",
      text: tr("{p1}：定了{p2}，继续打", { p1: ownName, p2: groupText(verdict.group) }),
    };
  }
  if (verdict.next === "same") {
    return { tone: "good", text: tr("{p1}：进了自己的球，继续打", { p1: ownName }) };
  }
  return { tone: "info", text: tr("{p1}：这一杆没进球，换手", { p1: ownName }) };
}
