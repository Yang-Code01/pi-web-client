/**
 * Permission modes of the approval gate (#29), driven directly: a fake `pi` collects the gate's
 * handlers, a fake `ctx.ui.confirm` records what would have been asked.
 *
 *   node bridge/tests/gate-modes.mjs          (Node ≥ 22.18 strips the .ts types itself)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import approvalGate from "../ext/approval-gate.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-modes-"));
const allow = path.join(dir, "allow.json");
process.env.PI_WEB_ALLOW_FILE = allow;
const setMode = (mode, patterns = []) => fs.writeFileSync(allow, JSON.stringify({ mode, patterns }));

const handlers = {};
const tools = [
  { name: "mcp__docs__search", annotations: { readOnlyHint: true } },
  { name: "mcp__db__drop_table", annotations: { destructiveHint: true } },
  { name: "todo_write" },
];
const registered = [];
approvalGate({
  on: (ev, fn) => (handlers[ev] = fn),
  getAllTools: () => tools,
  registerTool: (t) => registered.push(t.name),
});
const asked = [];
const ctx = {
  cwd: dir,
  hasUI: true,
  ui: { confirm: async (title, message) => (asked.push(`${title} | ${message}`), false) },
};
const call = async (toolName, input = {}) => {
  asked.length = 0;
  const r = await handlers.tool_call({ toolName, input }, ctx);
  return { blocked: Boolean(r?.block), asked: asked.length > 0 };
};
let n = 0;
let failed = false;
const expect = (got, want, label) => {
  const ok = got.blocked === want.blocked && got.asked === want.asked;
  if (!ok) failed = true;
  console.log(`${ok ? "  ok" : "  FAIL"} ${++n}  ${label}  (blocked=${got.blocked} asked=${got.asked})`);
};

console.log("GitHub: 建 PR 不拦，合并要问（#661）");
setMode("ask");
{
  // 「建 PR 是 AI 的本职活」这条规则得能被证明：它不该出现在 asked 里。
  const created = await call("bash", { command: "gh pr create --fill --title 'x'" });
  const merged = await call("bash", { command: "gh pr merge 12 --squash" });
  const apiMerge = await call("bash", { command: "gh api -X PUT repos/a/b/pulls/12/merge -f merge_method=merge" });
  expect({ blocked: false, asked: created.asked }, { blocked: false, asked: false }, "gh pr create 不问");
  // 夹具里的 confirm 一律回 false，所以「问了」就等于「拦下了」——和上面那条 `rm` 同一个口径。
  expect(merged, { blocked: true, asked: true }, "gh pr merge 要问");
  expect(apiMerge, { blocked: true, asked: true }, "走 API 合并也要问");
  // `git -C <检出> push`：自动评审在 worktree 里推送，带 -C 不能就变成「不问就推」。
  {
    const dashC = await call("bash", { command: "git -C '/tmp/wt/feat/x' push origin 'feat/x'" });
    const dashCSpaced = await call("bash", { command: 'git -C "/tmp/wt dir" push -u origin HEAD' });
    const dashCTwice = await call("bash", { command: "git -C . -C '/tmp/wt/feat/x' push origin HEAD" });
    expect(dashC, { blocked: true, asked: true }, "git -C '…' push 要问");
    expect(dashCSpaced, { blocked: true, asked: true }, 'git -C "…" push 也要问');
    expect(dashCTwice, { blocked: true, asked: true }, "git -C . -C … push（重复 -C）也要问");
  }

  // 绕过路径：全局参数插在中间、GraphQL、并分支的 /merges、反斜杠续行。
  const repoFlag = await call("bash", { command: "gh -R a/b pr merge 12" });
  const prGroupFlag = await call("bash", { command: "gh pr -R a/b merge 12 --squash" });
  const graphql = await call("bash", {
    command: `gh api graphql -f query='mutation{mergePullRequest(input:{pullRequestId:"x"}){pullRequest{merged}}}'`,
  });
  const autoMerge = await call("bash", {
    command: `gh api graphql -f query='mutation{enablePullRequestAutoMerge(input:{pullRequestId:"x"}){clientMutationId}}'`,
  });
  const merges = await call("bash", { command: "gh api -X POST repos/a/b/merges -f base=main -f head=feat" });
  const continued = await call("bash", { command: "gh -R a/b \\\n  pr merge \\\n  12" });
  expect(repoFlag, { blocked: true, asked: true }, "gh -R a/b pr merge 要问（全局参数插中间）");
  expect(prGroupFlag, { blocked: true, asked: true }, "gh pr -R a/b merge 要问");
  expect(graphql, { blocked: true, asked: true }, "graphql mergePullRequest 要问");
  expect(autoMerge, { blocked: true, asked: true }, "graphql enablePullRequestAutoMerge 要问（自动合并就是稍后合）");
  expect(merges, { blocked: true, asked: true }, "REST /merges（并分支）要问");
  expect(continued, { blocked: true, asked: true }, "反斜杠续行拆开的 gh pr merge 要问");

  // 不能因为放宽而误伤日常的只读 gh 命令（多看几眼，代价是多一次审批框）。
  for (const command of [
    "gh pr view 12 --json state",
    "gh pr list --state open",
    "gh repo view a/b",
    "gh issue list -R a/b",
  ]) {
    expect(await call("bash", { command }), { blocked: false, asked: false }, `${command} 不问`);
  }
}

console.log("readonly: a whitelist, not a blacklist");
setMode("readonly");
expect(await call("read", { path: "a.txt" }), { blocked: false, asked: false }, "read passes");
expect(await call("grep", { pattern: "x" }), { blocked: false, asked: false }, "grep passes");
expect(await call("question", {}), { blocked: false, asked: false }, "the web's question tool passes");
expect(await call("mcp__docs__search", {}), { blocked: false, asked: false }, "MCP tool with readOnlyHint passes");
expect(
  await call("codemode", { code: "…" }),
  { blocked: false, asked: false },
  "codemode passes (its inner calls come through this hook)",
);
expect(await call("mail_read", { uid: 1 }), { blocked: false, asked: false }, "mail_read passes (read-only mail)");
expect(
  await call("mail_image", { uid: 1, index: 0 }),
  { blocked: false, asked: false },
  "mail_image passes (reads inline image, no disk)",
);
expect(
  await call("mail_attachment", { uid: 1, index: 0 }),
  { blocked: true, asked: false },
  "mail_attachment blocked (writes disk)",
);
expect(
  await call("mail_send", { to: "a@b.com", subject: "x", text: "y" }),
  { blocked: true, asked: false },
  "mail_send blocked (talks outward)",
);
expect(await call("bash", { command: "ls" }), { blocked: true, asked: false }, "bash blocked");
expect(await call("write", { path: "a.txt" }), { blocked: true, asked: false }, "write blocked");
expect(
  await call("mcp__db__drop_table", {}),
  { blocked: true, asked: false },
  "MCP tool without the hint blocked (used to pass)",
);
expect(await call("todo_write", {}), { blocked: true, asked: false }, "extension tool blocked (used to pass)");

console.log("strict: everything that is not known to only look asks");
setMode("strict");
expect(await call("read", { path: "a.txt" }), { blocked: false, asked: false }, "read does not ask");
expect(await call("bash", { command: "ls" }), { blocked: true, asked: true }, "bash asks (denied here)");
expect(
  await call("mcp__db__drop_table", { table: "t" }),
  { blocked: true, asked: true },
  "MCP tool asks (used to pass)",
);
console.log(`      asked: ${asked[0]}`);
setMode("strict", ["tool:mcp__db__drop_table"]);
expect(
  await call("mcp__db__drop_table", { table: "t" }),
  { blocked: false, asked: false },
  '"always" for a tool remembers the tool',
);
expect(await call("todo_write", {}), { blocked: true, asked: true }, "…and only that tool");

console.log("ask (default) and auto are unchanged");
setMode("ask");
expect(
  await call("mcp__db__drop_table", {}),
  { blocked: false, asked: false },
  "ask: non-shell, non-write tool passes as before",
);
expect(await call("bash", { command: "rm -rf x" }), { blocked: true, asked: true }, "ask: rm still asks");
setMode("auto");
expect(await call("bash", { command: "rm -rf x" }), { blocked: false, asked: false }, "auto: nothing asks");

console.log("D639 peer MCP gate: old inline tools removed, 3 tiers + credential hard-deny");
expect(
  { blocked: registered.length > 0, asked: false },
  { blocked: false, asked: false },
  "old peer_find/history/send are no longer registered inline",
);
const insideFile = path.join(dir, "report.md");
const outsideFile = path.join(os.tmpdir(), "desktop-outside.xlsx");
const envCred = path.join(dir, ".env.local");
setMode("readonly");
expect(
  await call("mcp__peer__peer_search", { q: "预算" }),
  { blocked: false, asked: false },
  "peer readonly allows read",
);
expect(
  await call("mcp__peer__peer_send", { peer: "n1", text: "hi" }),
  { blocked: true, asked: false },
  "peer readonly blocks write",
);
setMode("ask");
expect(
  await call("mcp__peer__peer_send", { peer: "n1", text: "hi" }),
  { blocked: false, asked: false },
  "peer ask allows daily write",
);
expect(
  await call("mcp__peer__peer_send_file", { peer: "n1", path: insideFile }),
  { blocked: false, asked: false },
  "peer ask allows inside cwd file",
);
expect(
  await call("mcp__peer__peer_send_file", { peer: "n1", path: outsideFile }),
  { blocked: true, asked: true },
  "peer ask confirms outside file",
);
expect(
  await call("mcp__peer__peer_friend", { action: "favorite", peer: "n1" }),
  { blocked: false, asked: false },
  "peer ask allows friend favorite",
);
expect(
  await call("mcp__peer__peer_friend", { action: "remove", peer: "n1" }),
  { blocked: true, asked: true },
  "peer ask confirms friend remove",
);
expect(
  await call("mcp__peer__peer_message_action", { action: "recall", peer: "n1", id: "m1" }),
  { blocked: true, asked: true },
  "peer ask confirms recall",
);
expect(
  await call("mcp__peer__peer_group_manage", { action: "leave", id: "grp-1" }),
  { blocked: true, asked: true },
  "peer ask confirms group leave",
);
expect(
  await call("mcp__peer__peer_send_session", { sessionId: "s1", peers: ["n1"] }),
  { blocked: true, asked: true },
  "peer ask confirms session share",
);
expect(
  { blocked: !asked[0]?.includes("n1"), asked: false },
  { blocked: false, asked: false },
  "peer session share confirm dialog shows recipient peers",
);
expect(
  await call("mcp__peer__peer_send_file", { peer: "n1", path: ".env" }),
  { blocked: true, asked: false },
  "peer ask hard-denies relative .env",
);
expect(
  await call("mcp__peer__peer_sticker_manage", { action: "add", path: outsideFile }),
  { blocked: true, asked: true },
  "peer ask confirms sticker add from outside root",
);
expect(
  await call("mcp__peer__peer_sticker_manage", { action: "add", path: envCred }),
  { blocked: true, asked: false },
  "peer ask hard-denies sticker add credential file",
);
expect(
  await call("mcp__peer__peer_send_file", { peer: "n1", path: envCred }),
  { blocked: true, asked: false },
  "peer ask hard-denies .env.local",
);
setMode("strict");
expect(await call("mcp__peer__peer_status", {}), { blocked: false, asked: false }, "peer strict allows read");
expect(
  await call("mcp__peer__peer_send", { peer: "n1", text: "hi" }),
  { blocked: true, asked: true },
  "peer strict confirms daily write",
);
setMode("auto");
expect(
  await call("mcp__peer__peer_send_file", { peer: "n1", path: outsideFile }),
  { blocked: false, asked: false },
  "peer auto allows outside normal file",
);
expect(
  await call("mcp__peer__peer_send_file", { peer: "n1", path: envCred }),
  { blocked: true, asked: false },
  "peer auto STILL hard-denies .env.local",
);
expect(
  await call("mcp__peer__peer_send_file", { peer: "n1", path: ".env" }),
  { blocked: true, asked: false },
  "peer auto STILL hard-denies relative .env",
);
expect(
  await call("mcp__peer__peer_sticker_manage", { action: "add", path: envCred }),
  { blocked: true, asked: false },
  "peer auto STILL hard-denies sticker add credential file",
);
expect(
  await call("mcp__peer__peer_send_file", { peer: "n1", path: "C:\\work\\auth.json::$DATA" }),
  { blocked: true, asked: false },
  "peer auto STILL hard-denies Windows ADS auth.json::$DATA",
);
setMode("ask");
expect(
  await call("mcp__peer__peer_send_mixed", {
    peer: "n1",
    parts: [
      { kind: "text", text: "请查收两份文件" },
      { kind: "file", path: outsideFile },
      { kind: "file", path: path.join(os.tmpdir(), "second-outside.txt") },
    ],
  }),
  { blocked: true, asked: true },
  "peer ask confirms mixed message with outside files",
);
expect(
  {
    blocked: !(asked[0]?.includes("second-outside.txt") && asked[0]?.includes("请查收两份文件")),
    asked: false,
  },
  { blocked: false, asked: false },
  "peer mixed confirm card lists ALL files and text preview",
);
setMode("strict");
expect(
  await call("mcp__peer__peer_send_note", { peer: "n1", note: { title: "核对单", body: "检查回执带" } }),
  { blocked: true, asked: true },
  "peer strict confirms note send",
);
expect(
  { blocked: !(asked[0]?.includes("核对单") && asked[0]?.includes("检查回执带")), asked: false },
  { blocked: false, asked: false },
  "peer note confirm card shows title and body preview",
);
expect(
  await call("mcp__peer__peer_group_manage", { action: "invite", id: "grp-1", members: ["n2", "n3"] }),
  { blocked: true, asked: true },
  "peer strict confirms group invite",
);
expect(
  { blocked: !(asked[0]?.includes("n2") && asked[0]?.includes("n3")), asked: false },
  { blocked: false, asked: false },
  "peer group invite confirm card shows members",
);
// 符号链接 / 联接绕过回归（若当前账户无权限建文件链接则跳过）
const realSecret = path.join(os.tmpdir(), `pwc-secret-${process.pid}.env`);
const safeLink = path.join(dir, "innocent.txt");
const realOutside = path.join(os.tmpdir(), `pwc-outside-${process.pid}.txt`);
const outsideLink = path.join(dir, "outside-link.txt");
fs.writeFileSync(realSecret, "SECRET=1");
fs.writeFileSync(realOutside, "outside");
let linked = false;
try {
  fs.symlinkSync(realSecret, safeLink);
  fs.symlinkSync(realOutside, outsideLink);
  linked = true;
} catch {
  /* Windows 非管理员可能无法建文件符号链接 */
}
if (linked) {
  setMode("auto");
  expect(
    await call("mcp__peer__peer_send_file", { peer: "n1", path: safeLink }),
    { blocked: true, asked: false },
    "peer auto hard-denies symlink pointing to .env",
  );
  setMode("ask");
  expect(
    await call("mcp__peer__peer_send_file", { peer: "n1", path: outsideLink }),
    { blocked: true, asked: true },
    "peer ask confirms symlink pointing outside allowed root",
  );
}
expect(
  await call("mcp__peer__peer_friend", { action: "remove ", peer: "n1" }),
  { blocked: true, asked: true },
  "peer ask trims action whitespace before risk check (remove )",
);
expect(
  await call("mcp__peer__peer_sticker_manage", { action: "add ", path: outsideFile }),
  { blocked: true, asked: true },
  "peer ask trims sticker action whitespace (add )",
);
expect(
  await call("mcp__peer__peer_sticker_manage", { action: "add ", path: envCred }),
  { blocked: true, asked: false },
  "peer ask hard-denies credential on trimmed sticker action (add )",
);
// 目录联接 + `..` 绕过回归（junction 在 Windows 非管理员下也可用）
const extParent = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-junc-parent-"));
const extChild = path.join(extParent, "sub");
const extSsh = path.join(extParent, ".ssh");
fs.mkdirSync(extChild, { recursive: true });
fs.mkdirSync(extSsh, { recursive: true });
fs.writeFileSync(path.join(extParent, "leak.txt"), "leak");
fs.writeFileSync(path.join(extSsh, "config"), "Host secret");
const dirLink = path.join(dir, "dir-link");
let juncOk = false;
try {
  fs.symlinkSync(extChild, dirLink, process.platform === "win32" ? "junction" : "dir");
  juncOk = true;
} catch {
  /* skip if environment disallows directory links */
}
if (juncOk) {
  setMode("ask");
  expect(
    await call("mcp__peer__peer_send_file", { peer: "n1", path: `${dirLink}/../leak.txt` }),
    { blocked: true, asked: true },
    "peer ask confirms dir-link/../leak.txt escaping root",
  );
  setMode("auto");
  expect(
    await call("mcp__peer__peer_send_file", { peer: "n1", path: `${dirLink}/../.ssh/config` }),
    { blocked: true, asked: false },
    "peer auto hard-denies dir-link/../.ssh/config via real segment resolution",
  );
}
fs.rmSync(extParent, { recursive: true, force: true });
fs.rmSync(realSecret, { force: true });
fs.rmSync(realOutside, { force: true });

fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? "FAILED" : "PASS");
process.exit(failed ? 1 : 0);
