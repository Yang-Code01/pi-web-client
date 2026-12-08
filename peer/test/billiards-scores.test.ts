import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { BilliardsService } = await import("../src/game/billiards/service.ts");
const { BilliardsMatch } = await import("../src/game/billiards/match.ts");
const { BilliardsScoreStore } = await import("../src/game/billiards/scores.ts");

type Service = InstanceType<typeof BilliardsService>;

const dir = mkdtempSync(join(tmpdir(), "pi-peer-billiards-scores-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));

let files = 0;
function scoreFile(): string {
  files += 1;
  return join(dir, `scores-${files}.json`);
}

interface Sent {
  to: string;
  text: string;
  game?: Record<string, unknown>;
}

function makeHost(scorePath = scoreFile()) {
  const clock = { now: 1_000_000 };
  const sent: Sent[] = [];
  const logs: string[] = [];
  const service = new BilliardsService({
    nodeId: "node-host",
    nickname: () => "甲",
    now: () => clock.now,
    scorePath,
    log: (msg) => logs.push(msg),
    messages: {
      send: (to: string, text: string, _via?: unknown, _replyTo?: unknown, opts?: { gameResult?: unknown }) => {
        sent.push({ to, text, game: (opts?.gameResult ?? undefined) as Record<string, unknown> | undefined });
      },
    } as never,
  });
  return { service, clock, sent, logs };
}

/** 房主桌 + 客人坐下（本机 LAN 面，不走网络）。 */
function seatGuest(service: Service, tableId: string, token: string) {
  return service.lanJoin({ tableId, token, nodeId: "node-b", nickname: "乙" });
}

function lanLeave(service: Service, tableId: string, token: string, key: string): void {
  service.lanAct({ tableId, token, nodeId: "node-b", key, act: { kind: "leave" } });
}

test("成绩册：胜 / 负 / 最近 20 场，同一场（host:tableId:roundId）只算一次", () => {
  const store = new BilliardsScoreStore("node-me", () => {}, scoreFile());
  const rec = (roundId: string, winner: number) => ({
    host: "node-host",
    tableId: "1234",
    roundId,
    at: 1_000 + Number(roundId.slice(0, 2)),
    seat: 1,
    winner,
    seatNames: ["甲", "乙"] as [string, string],
    score: [2, winner === 1 ? 1 : 0] as [number, number],
    reason: "eight-called" as const,
  });
  assert.equal(store.record(rec("10aa", 0)), true);
  assert.equal(store.record(rec("10aa", 0)), false, "同一场重投不能再记一次");
  assert.equal(store.record(rec("11bb", 1)), true);
  const book = store.read();
  assert.equal(book.nodeId, "node-me");
  assert.equal(book.wins, 1);
  assert.equal(book.losses, 1);
  assert.deepEqual(
    book.recent.map((r) => r.roundId),
    ["11bb", "10aa"],
    "最近对局新的在前",
  );
});

test("成绩册：落盘后重读还在；保留最近 20 场", () => {
  const file = scoreFile();
  const first = new BilliardsScoreStore("node-me", () => {}, file);
  for (let i = 0; i < 25; i++) {
    first.record({
      host: "node-host",
      tableId: "1234",
      roundId: `r${i}`,
      at: i,
      seat: 0,
      winner: 0,
      seatNames: ["甲", "乙"],
      score: [2, 0],
      reason: "eight-called",
    });
  }
  const reread = new BilliardsScoreStore("node-me", () => {}, file).read();
  assert.equal(reread.wins, 25);
  assert.equal(reread.recent.length, 20);
  assert.equal(reread.recent[0].roundId, "r24");
});

test("成绩册：写盘失败时内存里也不留这一场，并记一条日志", () => {
  const blocked = join(dir, "blocked");
  mkdirSync(blocked);
  const logs: string[] = [];
  const store = new BilliardsScoreStore("node-me", (msg) => logs.push(msg), blocked);
  assert.equal(
    store.record({
      host: "node-host",
      tableId: "1234",
      roundId: "r1",
      at: 1,
      seat: 0,
      winner: 0,
      seatNames: ["甲", "乙"],
      score: [2, 0],
      reason: "eight-called",
    }),
    false,
  );
  assert.equal(store.read().wins, 0);
  assert.match(logs.join("\n"), /中八战绩落盘失败/);
});

test("结算：客人离开判房主胜，房主的战绩加一场，成绩条投给客人（kind:billiards）", () => {
  const { service, sent, clock } = makeHost();
  const opened = service.open();
  const { key } = seatGuest(service, opened.tableId, opened.token);
  clock.now += 500;
  lanLeave(service, opened.tableId, opened.token, key);

  const book = service.scoresView();
  assert.equal(book.me, "node-host");
  assert.equal(book.wins, 1);
  assert.equal(book.losses, 0);
  assert.equal(book.recent.length, 1);
  assert.equal(book.recent[0].reason, "left");
  assert.deepEqual(book.recent[0].seatNames, ["甲", "乙"]);
  assert.equal(book.recent[0].tableId, opened.tableId);

  const card = sent.at(-1);
  assert.ok(card);
  assert.equal(card.to, "node-b");
  assert.match(card.text, /^中八成绩：你输给 甲（对手离开）$/);
  assert.equal(card.game?.kind, "billiards");
  assert.equal(card.game?.winner, 0);
  assert.equal(card.game?.seat, 1);
  assert.equal(card.game?.reason, "left");
  assert.deepEqual(card.game?.score, [0, 0], "离开时比分就停在当时那局");
  assert.equal(card.game?.delta, undefined, "中八成绩故意不带 delta，旧客户端整帧忽略只看正文");
});

test("结算只写一次：之后每次拉状态 / 再走一次离开都不会再加一场", () => {
  const { service, clock } = makeHost();
  const opened = service.open();
  const { key } = seatGuest(service, opened.tableId, opened.token);
  lanLeave(service, opened.tableId, opened.token, key);
  for (let i = 0; i < 3; i++) {
    clock.now += 16;
    service.lanState({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", key });
    lanLeave(service, opened.tableId, opened.token, key);
  }
  service.close();
  const book = service.scoresView();
  assert.equal(book.wins, 1);
  assert.equal(book.losses, 0);
  assert.equal(book.recent.length, 1);
});

test("结算：房主关桌 = 这一场判负（abandon），成绩条说「对手离开」", () => {
  const { service, sent } = makeHost();
  const opened = service.open();
  seatGuest(service, opened.tableId, opened.token);
  service.close();
  const book = service.scoresView();
  assert.equal(book.wins, 0);
  assert.equal(book.losses, 1);
  assert.equal(book.recent[0].reason, "abandon");
  assert.equal(book.recent[0].winner, 1);
  const card = sent.at(-1);
  assert.ok(card);
  assert.equal(card.game?.reason, "abandon");
  assert.equal(card.game?.winner, 1);
  assert.match(card.text, /你赢了 甲/);
});

test("练习台（单人）不计战绩：推几帧也不结算、不发成绩条", () => {
  const { service, clock, sent } = makeHost();
  service.open();
  for (let i = 0; i < 5; i++) {
    clock.now += 16;
    service.state();
  }
  service.close();
  const book = service.scoresView();
  assert.equal(book.wins + book.losses, 0);
  assert.equal(book.recent.length, 0);
  assert.equal(sent.length, 0);
});

test("人机桌计入战绩：电脑那一座不占成绩、也没有机器可以投递", () => {
  const { service, sent } = makeHost();
  service.open({ ai: true });
  service.close();
  const book = service.scoresView();
  assert.equal(book.wins + book.losses, 1, "人机桌也是一整场");
  assert.equal(book.recent[0].ai, true);
  assert.equal(sent.length, 0, "电脑不是联系人，不发成绩条");
});

test("来路不明的成绩：没坐过那张桌 / 发件人不是房主，都不写进战绩", () => {
  const { service, logs } = makeHost();
  const payload = {
    kind: "billiards",
    host: "node-host",
    tableId: "1234",
    roundId: "abcd",
    winner: 0,
    seat: 1,
    seatNames: ["甲", "乙"],
    score: [2, 0],
    reason: "eight-called",
  };
  assert.equal(service.recordResult(payload, "node-host"), false);
  assert.equal(service.scoresView().wins + service.scoresView().losses, 0);
  assert.match(logs.join("\n"), /来路不明/);
});

test("桌级幂等：一场只交一次；单人桌压根不交", () => {
  const match = new BilliardsMatch({
    tableId: "1234",
    token: "0123456789abcdef",
    host: "node-host",
    hostName: "甲",
    now: 1_000,
  });
  assert.equal(match.takeResult(), null, "还没分胜负");
  match.join("node-b", "乙");
  match.leave("node-b");
  const first = match.takeResult();
  assert.ok(first);
  assert.equal(first.reason, "left");
  assert.deepEqual(first.score, [0, 0]);
  assert.equal(match.takeResult(), null, "第二次不再交");
  assert.equal(match.takeAbandon(), null, "已经结算过的场，关桌也不该再记一次");

  const solo = new BilliardsMatch({
    tableId: "5678",
    token: "fedcba9876543210",
    host: "node-host",
    hostName: "甲",
    now: 1_000,
  });
  assert.equal(solo.takeAbandon(), null, "练习台不计战绩（SPEC §3.1）");
});
