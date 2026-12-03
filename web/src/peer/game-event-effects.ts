import { tr } from "../i18n/index.ts";
import { EMOTES, QUICKS } from "./game-events.ts";
import type { Sfx } from "./game-sfx.ts";
import type { SeatNo, TableEvent } from "./game-types.ts";

/**
 * 一条牌桌事件在页面上产生的**动静**（D509）：印章、报牌、音效、气泡、道具、震屏。
 *
 * 从 `game-table.ts` 的 `onEvent` 里搬出来的（那个 switch 圈复杂度 28，D498 的上限 15）：
 * 这里按 `type` 查表，一个事件一支小函数，加新事件不用再动一支长 switch。
 * 谁来画（座位卡、气泡层、音效）由 `EventStage` 提供，所以这里不认识 `TableView`。
 */

export interface EventStage {
  sfx: Sfx;
  /** 我手里还剩几张（发牌音效按它定长）。 */
  myHandCount(): number;
  /** 座位的左右声像。 */
  pan(seat: SeatNo): number;
  stamp(seat: SeatNo, text: string, kind?: string): void;
  bubble(seat: SeatNo, text: string): void;
  flyProp(from: SeatNo, to: SeatNo, face: string, kind: string): void;
  shake(strong?: boolean): void;
  burst(rocket?: boolean): void;
}

type Handler<K extends TableEvent["type"]> = (ev: Extract<TableEvent, { type: K }>, stage: EventStage) => void;

const HANDLERS: { [K in TableEvent["type"]]: Handler<K> } = {
  deal: (_ev, stage) => stage.sfx.deal(stage.myHandCount() || 17),
  call: (ev, stage) => {
    const text = ev.yes ? (ev.stage === "rob" ? tr("抢地主") : tr("叫地主")) : tr("不叫");
    stage.sfx.call(ev.yes);
    stage.sfx.speak(text);
    stage.stamp(ev.seat, text, ev.yes ? "pri" : "");
  },
  double: (ev, stage) => {
    stage.sfx.double(ev.yes);
    stage.stamp(ev.seat, ev.yes ? tr("加倍") : tr("不加倍"), ev.yes ? "pri" : "");
  },
  reveal: (ev, stage) => {
    stage.sfx.reveal();
    stage.stamp(ev.seat, tr("明牌"), "hi");
  },
  play: (ev, stage) => stage.sfx.play(ev.cards.length, stage.pan(ev.seat)),
  pass: (ev, stage) => {
    stage.sfx.pass(stage.pan(ev.seat));
    stage.sfx.speak(tr("不要"));
    stage.stamp(ev.seat, tr("不要"), "soft");
  },
  bomb: (ev, stage) => {
    stage.sfx.bomb(ev.rocket);
    stage.sfx.speak(ev.rocket ? tr("王炸") : tr("炸弹"));
    stage.shake(ev.rocket);
    stage.burst(ev.rocket);
  },
  landlord: (ev, stage) => {
    stage.sfx.landlord();
    stage.stamp(ev.seat, tr("地主"), "lord");
  },
  emote: (ev, stage) => {
    const em = EMOTES.find((x) => x.id === ev.id);
    if (em?.prop) {
      stage.flyProp(ev.from, ev.to, em.face, em.prop);
      return;
    }
    stage.bubble(ev.from, em?.face ?? "🙂");
    stage.sfx.chat(stage.pan(ev.from));
  },
  quick: (ev, stage) => {
    const q = QUICKS.find((x) => x.id === ev.id);
    stage.bubble(ev.from, tr(q?.text ?? ""));
    stage.sfx.chat(stage.pan(ev.from));
  },
  join: (ev, stage) => stage.bubble(ev.seat, tr("{p1} 来了", { p1: ev.nickname })),
  // 离开只影响座位卡（每帧都按快照重画），没有一次性演出。
  leave: () => undefined,
};

export function applyEvent(ev: TableEvent, stage: EventStage): void {
  const handler = HANDLERS[ev.type] as (ev: TableEvent, stage: EventStage) => void;
  handler(ev, stage);
}
