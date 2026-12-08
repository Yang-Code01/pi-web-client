import { tr } from "../i18n/index.ts";
import type { BilliardsEndReason, BilliardsResultPayload } from "./billiards-types.ts";

/**
 * 中八「这一局为什么结束」的文案：台面浮层、聊天成绩卡、战绩列表共用一套（#946）。
 * 单独成文件是因为三处都要用，放任何一个组件里都成了跨组件的隐式依赖。
 */
export const BILLIARDS_REASON_TEXT: Record<BilliardsEndReason, () => string> = {
  "eight-break": () => tr("开球就打进 8 号"),
  "eight-break-cue": () => tr("开球打进 8 号，白球也落袋"),
  "eight-called": () => tr("8 号进了指下的袋口"),
  "eight-early": () => tr("8 号提前落袋"),
  "eight-no-call": () => tr("8 号没有指袋"),
  "eight-wrong-pocket": () => tr("8 号进了非指袋"),
  "eight-cue-same": () => tr("8 号与白球同落"),
  "eight-with-foul": () => tr("犯规同时打进 8 号"),
  "eight-off-table": () => tr("8 号出台"),
};

/** 成绩卡 / 战绩列表里的原因：`left` / `abandon` 要看「谁离开了」。 */
export function billiardsResultReason(reason: BilliardsResultPayload["reason"], seat: number): string {
  if (reason === "left") return tr("对手离开");
  if (reason === "abandon") return seat === 0 ? tr("你离开了") : tr("对手离开");
  return BILLIARDS_REASON_TEXT[reason]();
}
