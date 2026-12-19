/**
 * 被壳接管的会话「身份」解析（#1068）。
 *
 * 纯函数级：不启动桥、不 spawn pi。钉的是身份优先级与「认不出就不认」这条底线：
 *   1. 壳快照带了身份 → 照它来；
 *   2. 旧壳（快照没带身份）→ 普通会话退回磁盘元数据；随手问按状态记录 / 临时目录里的会话文件认；
 *   3. 都认不出 → null（调用方据此把会话标成未知身份，不让它长成「新会话」）。
 *
 *   node bridge/tests/session-identity-unit.mjs
 */
import assert from "node:assert/strict";
import { SCRATCH_NAME, parseSessionIdentity, resolveAdoptIdentity } from "../src/session-identity.ts";
import { scratchCwd } from "../src/paths.ts";

let n = 0;
const ok = (msg) => console.log(`  ok ${++n}  ${msg}`);
const none = { shell: null, disk: null, scratchId: null, scratchFile: null };

// 1. 壳快照带了身份：原样采用（含随手问）。
{
  const shell = { cwd: "C:/repo", file: "C:/repo/s1.jsonl", name: "随手问", scratch: true };
  const got = resolveAdoptIdentity("s1", { ...none, shell });
  assert.deepEqual(got, shell);
  ok("壳快照带了身份就用它");

  const plain = { cwd: "C:/api", file: null, name: "修 bug" };
  assert.deepEqual(resolveAdoptIdentity("s2", { ...none, shell: plain }), plain);
  ok("普通会话的身份也照快照来（file 可以是 null）");
}

// 2. 壳快照说「这是随手问」但缺了会话文件：拿临时目录里对到的文件补上。
{
  const got = resolveAdoptIdentity("s3", {
    ...none,
    shell: { cwd: "C:/repo", file: null, name: "", scratch: true },
    scratchFile: "C:/state/scratch/sessions/1_s3.jsonl",
  });
  assert.equal(got?.scratch, true);
  assert.equal(got?.name, SCRATCH_NAME);
  assert.equal(got?.file, "C:/state/scratch/sessions/1_s3.jsonl");
  ok("随手问身份缺文件 / 名字时由临时目录与固定名补齐");
}

// 3. 旧壳（快照没带身份）：普通会话退回磁盘元数据。
{
  const got = resolveAdoptIdentity("s4", {
    ...none,
    disk: { cwd: "C:/api", file: "C:/agent/sessions/s4.jsonl", name: "会话名" },
  });
  assert.deepEqual(got, {
    cwd: "C:/api",
    file: "C:/agent/sessions/s4.jsonl",
    name: "会话名",
    scratch: false,
  });
  ok("旧壳下普通会话仍认磁盘元数据");
}

// 4. 旧壳下的随手问：会话文件不在扫描根里，靠状态记录 / 临时目录里的文件认。
{
  const byRecord = resolveAdoptIdentity("s5", { ...none, scratchId: "s5", scratchFile: null });
  assert.equal(byRecord?.scratch, true);
  assert.equal(byRecord?.cwd, scratchCwd());
  assert.equal(byRecord?.name, SCRATCH_NAME);
  ok("旧壳下按「当前随手问」记录认出随手问");

  const byFile = resolveAdoptIdentity("s6", {
    ...none,
    scratchFile: "C:/state/scratch/sessions/2_s6.jsonl",
  });
  assert.equal(byFile?.scratch, true);
  assert.equal(byFile?.file, "C:/state/scratch/sessions/2_s6.jsonl");
  ok("记录丢了时，临时目录里按 id 对到文件也能认回随手问");

  const other = resolveAdoptIdentity("s7", { ...none, scratchId: "s5", scratchFile: null });
  assert.equal(other, null);
  ok("记录指向的是别的 id 时不算随手问（不会把别的会话当成它）");
}

// 5. 都认不出：null —— 不能让调用方拿默认名「新会话」把它塞进列表。
{
  assert.equal(resolveAdoptIdentity("s8", none), null);
  ok("身份线索全无时返回 null（未知身份）");
}

// 6. 壳给的身份只信形状对的字段。
{
  assert.equal(parseSessionIdentity(undefined), null);
  assert.equal(parseSessionIdentity({ name: "x" }), null);
  assert.equal(parseSessionIdentity({ cwd: "" }), null);
  const okShape = parseSessionIdentity({ cwd: "C:/x", file: "", name: 123, scratch: "yes" });
  assert.deepEqual(okShape, { cwd: "C:/x", file: null, name: null, scratch: false });
  ok("壳给的畸形身份不会被当成有效身份");
}

// 7. 状态记录里的 scratchId 与 id 完全相等才算（不是前缀 / 子串）。
{
  assert.equal(resolveAdoptIdentity("s10", { ...none, scratchId: "s1" }), null);
  ok("随手问 id 必须精确相等");
}

console.log(`\n${n} 项通过`);
