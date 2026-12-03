import type { TableEvent } from "./game-types.ts";

/**
 * 牌桌的「气氛」常量与事件去重键（D510）。从 `game-table.ts` 搬出来：那边顶着
 * `max-lines` 800 的线（D498），这些是纯数据 + 纯函数，跟绘制无关。
 *
 * 文案（`label` / `text`）在用它们的地方过 `tr()`（见 TableView 构造里那两处），
 * 这里只放中文原文当键。
 */

/**
 * 表情分两种：贴脸的气泡（说自己），和扔过去砸人的道具（对别人）。
 * 道具那几条会从自己的座位飞向对家，落点溅一下 —— 欢乐斗地主的「扔番茄 / 送咖啡」
 * 那一套的落点是同样的意思，实现见 flyProp()。
 */
export const EMOTES = [
  { id: "smile", face: "😄", label: "笑一个", prop: "" },
  { id: "cry", face: "😭", label: "哭给你看", prop: "" },
  { id: "angry", face: "😠", label: "生气了", prop: "" },
  { id: "thanks", face: "🤝", label: "谢啦", prop: "" },
  { id: "tomato", face: "🍅", label: "扔番茄", prop: "tomato" },
  { id: "coffee", face: "☕", label: "请喝咖啡", prop: "coffee" },
  { id: "egg", face: "🥚", label: "砸鸡蛋", prop: "egg" },
  { id: "rose", face: "🌹", label: "送花", prop: "rose" },
];

export const QUICKS = [
  { id: "q0", text: "快点啊，等到花儿都谢了" },
  { id: "q1", text: "你的牌打得也太好了吧" },
  { id: "q2", text: "不要走，决战到天亮" },
  { id: "q3", text: "大家好，很高兴见到各位" },
  { id: "q4", text: "和你合作真是太愉快了" },
  { id: "q5", text: "再见了，我会想你们的" },
];

export function eventKey(ev: TableEvent): string {
  switch (ev.type) {
    case "emote":
      return `emote:${ev.at}:${ev.from}:${ev.id}`;
    case "quick":
      return `quick:${ev.at}:${ev.from}:${ev.id}`;
    case "join":
      return `join:${ev.at}:${ev.seat}`;
    case "leave":
      return `leave:${ev.at}:${ev.seat}`;
    case "deal":
      return `deal:${ev.roundId}`;
    case "landlord":
      return `lord:${ev.at}:${ev.seat}`;
    case "bomb":
      return `bomb:${ev.at}:${ev.seat}`;
    case "call":
      return `call:${ev.at}:${ev.seat}:${ev.stage}`;
    case "double":
      return `double:${ev.at}:${ev.seat}`;
    case "reveal":
      return `reveal:${ev.at}:${ev.seat}`;
    case "play":
      return `play:${ev.at}:${ev.seat}`;
    case "pass":
      return `pass:${ev.at}:${ev.seat}`;
    default:
      return `event:${JSON.stringify(ev)}`;
  }
}

/** 头像底色：按 nodeId 散列到 0..360，同一个人每次进来都一样。 */
export function hueOf(key: string): number {
  let sum = 0;
  for (let i = 0; i < key.length; i++) sum = (sum * 31 + key.charCodeAt(i)) % 360;
  return sum;
}
