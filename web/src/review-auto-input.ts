/**
 * 评审面板里「自动评审」那一块的输入：面板状态 + 宿主回调 → `AutoPanelInput/AutoActions`。
 *
 * 拆出来只为体积（`review-panel.ts` 压着预算）：这里不碰 DOM，拼出来的东西就是两个普通对象。
 */
import { convClean } from "./reviewauto.ts";
import type { AutoActions, AutoPanelInput, AutoSettingsValues, AutoStateView } from "./reviewauto.ts";

export function autoPanelInput(
  state: AutoStateView | null,
  gate: { canStart: boolean; why: string },
  canEdit: boolean,
  modeName: string,
  sessionId: string | null | undefined,
  send: (msg: unknown) => void,
  onSettings: () => void,
  onRound: (round: number) => void,
): { panel: AutoPanelInput; actions: AutoActions } {
  return {
    panel: { state, ...gate, canEdit, modeName },
    actions: {
      onSettings,
      onStop: () => send({ type: "review.auto.stop", sessionId }),
      onContinue: () => send({ type: "review.auto.continue", sessionId }),
      onSkip: () => send({ type: "review.auto.skip", sessionId }),
      onOpenRound: onRound,
    },
  };
}

/** 「自动评审…」保存后发给桥的起步帧：把面板状态一次性摊平成线上要的形状。 */
export function autoStartFrame(
  d: { sessionId: string; dir: string; base: string; target: string; commit: string; pr: number },
  mode: string,
  worktree: string,
  values: AutoSettingsValues,
  lang: string,
): Record<string, unknown> {
  return {
    type: "review.auto.start",
    sessionId: d.sessionId,
    dir: d.dir,
    mode,
    base: d.base,
    target: d.target,
    commit: d.commit.trim(),
    pr: d.pr,
    worktree,
    models: values.models,
    maxRounds: values.maxRounds,
    autoMerge: values.autoMerge,
    conv: convClean(values.conv),
    lang,
  };
}
