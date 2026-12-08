import type { BilliardsState } from "./billiards-types.ts";
import { Sfx } from "./game-sfx.ts";

/**
 * 中八的声音（#947）：出杆 / 落袋 / 犯规 / 一场的胜负各一声。
 *
 * 开关跟斗地主共用 `peer.gameSfx`（默认关，D514）：进面板时 `reload()` 重读一次，
 * 免得在斗地主那边开了声音、切过来还按旧状态静音。逐颗球的碰撞声不做 ——
 * 快照只给结果、帧流只给位置，猜出来的「碰」会是一串假响（#950 再谈）。
 */
export class BilliardsSound {
  private readonly sfx = new Sfx();
  private shotKey = "";
  private resultKey = "";
  private matchKey = "";

  get enabled(): boolean {
    return this.sfx.enabled;
  }

  toggle(): boolean {
    return this.sfx.toggle();
  }

  reload(): void {
    this.sfx.reload();
  }

  /** 换桌 / 关桌：忘掉上一桌听到哪一杆，下一桌的第一杆照样出声。 */
  forget(): void {
    this.shotKey = "";
    this.resultKey = "";
    this.matchKey = "";
  }

  /** 每份快照来一次；同一杆 / 同一局只响一次，轮询重放不会变成连响。 */
  observe(state: BilliardsState): void {
    const snap = state.snapshot;
    // 杆数每局归零，所以键里带局数：不然下一局的第 1～N 杆都会被当成「已经听过」。
    const shotKey = `${snap.rack}:${snap.shot}`;
    if (shotKey !== this.shotKey) {
      this.shotKey = shotKey;
      if (snap.phase === "rolling") this.sfx.billiardsCue(snap.aim.power);
    }
    if (snap.result && shotKey !== this.resultKey) {
      this.resultKey = shotKey;
      if (snap.result.potted.length) this.sfx.billiardsPocket(snap.result.potted.length);
      if (snap.result.foul) this.sfx.billiardsFoul();
    }
    const over = state.result;
    if (!over) return;
    const matchKey = `${state.tableId}:${snap.rack}:${over.winner}:${over.reason}`;
    if (matchKey === this.matchKey) return;
    this.matchKey = matchKey;
    if (over.winner === state.seat) this.sfx.win();
    else this.sfx.lose();
  }
}
