/** 把面板当前状态拼成 HUD 渲染输入，避免面板本身堆满展示逻辑。 */
import type { BilliardsSeat, BilliardsSnapshot } from "../../../peer/src/billiards/table.ts";
import type { BilliardsCameraMode } from "./billiards-scene.ts";
import type { BilliardsWireState } from "./billiards-shared.ts";
import { BilliardsHud, buildLocalInfo, buildOnlineInfo, buildOverlay, type OverlayActions } from "./billiards-view.ts";

export interface PanelHudState {
  online: boolean;
  wire: BilliardsWireState | null;
  snap: BilliardsSnapshot | null;
  localMode: "ai" | "practice" | null;
  replayBusy: boolean;
  me: BilliardsSeat;
  hostName: string;
  aiThinking: boolean;
  aiTimer: number;
  difficulty: number;
  practicePlace: boolean;
  resignArmed: boolean;
  cameraMode: BilliardsCameraMode;
  guide: boolean;
  sound: boolean;
  spinX: number;
  spinY: number;
  elevation: number;
  power: number;
  actions: OverlayActions;
}

export function renderPanelHud(hud: BilliardsHud, st: PanelHudState): void {
  const info = st.online
    ? st.wire
      ? buildOnlineInfo({ wire: st.wire, me: st.me, replayBusy: st.replayBusy, hostName: st.hostName, now: Date.now() })
      : null
    : st.snap
      ? buildLocalInfo({
          snap: st.snap,
          mode: st.localMode,
          aiThinking: st.aiThinking,
          aiTimer: st.aiTimer,
          difficulty: st.difficulty,
          replayBusy: st.replayBusy,
          practicePlace: st.practicePlace,
        })
      : null;
  if (!info) return;
  const w = st.wire;
  hud.render({
    info,
    online: st.online && w !== null,
    phase: w?.phase ?? "",
    me: st.me,
    meReady: Boolean(w?.seats[st.me]?.ready),
    paused: Boolean(w?.paused),
    replayBusy: st.replayBusy,
    practice: !st.online && st.localMode === "practice",
    practicePlace: st.practicePlace,
    resignArmed: st.resignArmed,
    cameraMode: st.cameraMode,
    guide: st.guide,
    sound: st.sound,
    spinX: st.spinX,
    spinY: st.spinY,
    elevation: st.elevation,
    power: st.power,
    overlay: buildOverlay({
      online: st.online,
      wire: w,
      snap: st.snap,
      localMode: st.localMode,
      replayBusy: st.replayBusy,
      me: st.me,
      difficulty: st.difficulty,
      now: Date.now(),
      actions: st.actions,
    }),
  });
}
