/**
 * #976 50 人纯音频压测（本机 werift，不是浏览器；手动跑，不进 CI）：
 * host 1 人 + 49 个 guest，每个 guest 挂 6 路转发；用合成入站轨连续写 RTP 10 秒，
 * 断言 49 个接收端都收到 6 路音频（294 路）。不覆盖浏览器采集/编码，只验 SFU 连接与转发。
 * 跑法：node --experimental-transform-types probes/peer-call-audio-50.mjs
 */
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MediaStreamTrack, RTCPeerConnection, RtpPacket } from "../peer/node_modules/werift/lib/webrtc/src/index.js";

process.env.PI_PEER_STATE = mkdtempSync(path.join(os.tmpdir(), "audio-50-"));
const { GroupCallService } = await import("../peer/src/group-call.ts");

const N = 49;
const callId = "audio50";
const svc = new GroupCallService({
  nodeId: "host",
  cfg: { media: { explicit: false, portMin: 0, portMax: 0 } },
  nickname: "host",
  port: 28000,
  discovery: {},
  history: { append() {} },
  log: (msg) => console.log("[svc]", msg),
});

const members = new Map();
members.set("host", {
  nodeId: "host",
  nickname: "host",
  addr: "127.0.0.1",
  port: 28000,
  token: "host-token",
  state: "joined",
  level: 0,
  spokeAt: 0,
  events: [],
  seq: 0,
  waiters: new Set(),
  slots: [],
  away: false,
});
const clients = [];
for (let i = 0; i < N; i++) {
  const token = `t${i}`;
  members.set(`g${i}`, {
    nodeId: `g${i}`,
    nickname: `g${i}`,
    addr: "127.0.0.1",
    port: 28001 + i,
    token,
    state: "ringing",
    level: 0,
    spokeAt: 0,
    events: [],
    seq: 0,
    waiters: new Set(),
    slots: [],
    away: false,
  });
  const pc = new RTCPeerConnection({ iceServers: [] });
  pc.addTransceiver("audio", { direction: "sendonly" });
  for (let j = 0; j < 6; j++) pc.addTransceiver("audio", { direction: "recvonly" });
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  clients.push({ pc, token, idx: i });
}
const session = {
  callId,
  groupId: "g",
  title: "audio50",
  hostNodeId: "host",
  hostAddr: "127.0.0.1",
  hostPort: 28000,
  members,
  state: "active",
  createdAt: Date.now(),
  startedAt: Date.now(),
};
svc.sessions.set(callId, session);

for (const c of clients) {
  const answer = await svc.offer({ callId, token: c.token, nodeId: `g${c.idx}`, sdp: c.pc.localDescription.sdp });
  await c.pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
}
const waitIce = (pc) =>
  new Promise((resolve) => {
    if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") return resolve("ok");
    const t = setTimeout(() => resolve("timeout"), 15000);
    pc.iceConnectionStateChange.subscribe((s) => {
      if (s === "connected" || s === "completed") {
        clearTimeout(t);
        resolve("ok");
      }
    });
  });
const ice = await Promise.all(clients.map((c) => waitIce(c.pc)));
const iceOk = ice.filter((x) => x === "ok").length;
console.log("ICE connected:", iceOk + "/" + N);

// 用合成入站轨模拟 49 个正在说话的人：只测 SFU 的 50 连接与 6 路转发，
// 不让 werift 客户端再做一次发送编码（那一段前面的 fanout-rtp 已验证过）。
const inbound = [];
for (const c of clients) {
  const m = svc.sessions.get(callId).members.get(`g${c.idx}`);
  const track = new MediaStreamTrack({ kind: "audio" });
  m.track = track;
  m.level = 128;
  m.spokeAt = Date.now();
  inbound.push(track);
}
svc.assign(session);
await new Promise((r) => setTimeout(r, 1000));

let seq = 0;
const timer = setInterval(() => {
  for (const track of inbound) {
    track.writeRtp(
      new RtpPacket(
        {
          version: 2,
          padding: false,
          extension: false,
          marker: false,
          payloadType: 111,
          sequenceNumber: ++seq,
          timestamp: seq * 960,
          ssrc: 5000,
        },
        Buffer.alloc(160, 1),
      ),
    );
  }
}, 20);

await new Promise((r) => setTimeout(r, 10000));
clearInterval(timer);
await new Promise((r) => setTimeout(r, 500));

let withAudio = 0;
let totalStreams = 0;
const counts = [];
for (const c of clients) {
  const stats = await c.pc.getStats();
  const audio = [...stats.values()].filter(
    (s) => s.type === "inbound-rtp" && s.kind === "audio" && (s.packetsReceived ?? 0) > 0,
  );
  counts.push(audio.length);
  if (audio.length) withAudio++;
  totalStreams += audio.length;
}
console.log("收到音频的接收端:", withAudio + "/" + N);
console.log("每个接收端的入站音频流数量:", counts.join(","));
console.log("入站音频流总数:", totalStreams, "（理论 49×6=294）");
const senders = clients.map((c) =>
  svc.sessions
    .get(callId)
    .members.get(`g${c.idx}`)
    .pc.getTransceivers()
    .slice(1)
    .map((tx) => tx.sender.track?.id),
);
const nonEmpty = senders.filter((s) => s.filter(Boolean).length >= 1).length;
console.log("至少挂上一路转发的接收端:", nonEmpty + "/" + N);
console.log("每个接收端挂上的转发槽:", senders.map((s) => s.filter(Boolean).length).join(","));
const ok = iceOk === N && withAudio === N && totalStreams === N * 6 && nonEmpty === N;
console.log(ok ? "PASS：50 人纯音频转发门禁通过" : "FAIL：连接或转发数量不达标");
process.exit(ok ? 0 : 1);
