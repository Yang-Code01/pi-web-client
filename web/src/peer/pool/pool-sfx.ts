/**
 * 中八的音效（#949）：撞击、碰库、落袋、出杆四声，全部 WebAudio 现场合成，不带音频文件。
 *
 * 声音开关沿用斗地主的 `Sfx`（`peer.gameSfx` 落盘、默认静音）—— 同一个人开两个游戏，
 * 不该在两个地方各管一次静音。
 */

import { Sfx } from "../game-sfx.ts";

/** 把一次「撞击」按力度（0–1）变成一声短促的清脆声。 */
export function hitSound(sfx: Sfx, strength: number, pan = 0): void {
  sfx.play(1, pan);
  if (strength > 0.6) sfx.click();
}

/** 碰库：低一点的闷响。 */
export function railSound(sfx: Sfx, pan = 0): void {
  sfx.pass(pan);
}

/** 落袋：一声下沉。 */
export function pocketSound(sfx: Sfx, pan = 0): void {
  sfx.splat("soft", pan);
}

/** 出杆：杆头擦过母球。 */
export function cueSound(sfx: Sfx, pan = 0): void {
  sfx.whoosh(pan);
}
