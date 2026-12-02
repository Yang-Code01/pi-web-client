/**
 * 内网通新消息的系统通知：认领点只让一条弹出去（D499）。
 *
 * 用户截图里同一批消息在 `127.0.0.1` 与 `localhost` 两个 origin 下各弹了一遍，根因是三个
 * 通知路径（主页面 / `/peer` 单开页 / 桥的 Web Push）互相不知道对方弹过。桥现在当唯一
 * 认领点：`PeerNotifyClaims` 按会话记 30 秒窗口，先到的弹、其余静默。
 *
 * 用法：node --experimental-strip-types bridge/tests/peer-notify-unit.mjs
 */
import assert from "node:assert/strict";
import { PeerNotifyClaims, peerNotifyText } from "../src/peernotify.ts";

/** ① 同一条会话窗口内只认领一次；不同会话互不影响。 */
const t = 1_000_000;
const claims = new PeerNotifyClaims(() => t);
assert.equal(claims.claim("peer-a"), true, "第一次该认领成功");
assert.equal(claims.claim("peer-a"), false, "窗口内第二次必须失败");
assert.equal(claims.claim("peer-b"), true, "另一个会话不受影响");

/** ② 窗口过去之后又能认领（同会话的后续消息还能弹一条新的）。 */
let now = t;
const timed = new PeerNotifyClaims(() => now);
assert.equal(timed.claim("peer-a"), true);
now += 29_999;
assert.equal(timed.claim("peer-a"), false, "29.999 秒还在窗口里");
now += 1;
assert.equal(timed.claim("peer-a"), true, "满 30 秒放行");

/** ③ 过期记录会被清掉（不会随聊天对象数量无限长）。 */
now = t;
const pruned = new PeerNotifyClaims(() => now);
assert.equal(pruned.claim("old"), true);
now += 11 * 60_000;
assert.equal(pruned.claim("fresh"), true);
assert.equal(pruned.claim("old"), true, "10 分钟没动静的会话记录已被清掉，重新算一次");

/** ④ 标题：未读 > 1 才带条数；正文取最新那条（富文本压成一行、截 140 字）。 */
const thread = (over = {}) => ({
  nodeId: "peer-a",
  nickname: "小张",
  last: { id: "m1", at: t, kind: "text", text: "  在吗  ", from: { nodeId: "peer-a" } },
  ...over,
});
assert.deepEqual(peerNotifyText(thread({ unread: 1 })), { title: "内网通 · 小张", body: "在吗" });
assert.deepEqual(peerNotifyText(thread({ unread: 3 })), { title: "内网通 · 小张（3 条未读）", body: "在吗" });
assert.equal(
  peerNotifyText(
    thread({ last: { id: "m2", at: t, kind: "file", file: { name: "a.md" }, from: { nodeId: "peer-a" } } }),
  ).body,
  "[文件] a.md",
);
assert.equal(peerNotifyText(thread({ last: null })).body, "发来一条新消息");

console.log("peer-notify-unit: ok");
