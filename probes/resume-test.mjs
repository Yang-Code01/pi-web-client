import { spawn } from "node:child_process";
import { piCli } from "../tools/pi.mjs";
const CLI = process.env.PI_CLI ?? (await piCli());
const sess = process.argv[2];
const child = spawn(
  process.execPath,
  [CLI, "--mode", "rpc", "--no-extensions", "--session", sess, "--no-skills", "--no-prompt-templates", "--no-mcp"],
  { stdio: ["pipe", "pipe", "pipe"] },
);
const pending = new Map();
let buf = "",
  n = 0;
child.stdout.on("data", (c) => {
  buf += c.toString();
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    let l = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (l.endsWith("\r")) l = l.slice(0, -1);
    if (!l) continue;
    let r;
    try {
      r = JSON.parse(l);
    } catch {
      continue;
    }
    if (r.type === "response") {
      const p = pending.get(r.id);
      if (p) {
        pending.delete(r.id);
        p(r);
      }
    }
  }
});
const call = (cmd, ms = 20000) => {
  const id = "t_" + ++n;
  return new Promise((res) => {
    const t = setTimeout(() => res({ timeout: true }), ms);
    pending.set(id, (r) => {
      clearTimeout(t);
      res(r);
    });
    child.stdin.write(JSON.stringify({ ...cmd, id }) + "\n");
  });
};
await new Promise((r) => child.once("spawn", r));
const st = await call({ type: "get_state" });
console.error("state.sessionFile=", st.data?.sessionFile, "msgCount=", st.data?.messageCount);
const e = await call({ type: "get_entries" });
const types = {};
for (const x of e.data?.entries ?? []) types[x.type] = (types[x.type] ?? 0) + 1;
console.error("entries=", e.data?.entries?.length, "types=", JSON.stringify(types), "leaf=", e.data?.leafId);
const m = await call({ type: "get_messages" });
console.error("messages=", m.data?.messages?.length);
const roles = {};
for (const x of m.data?.messages ?? []) roles[x.role] = (roles[x.role] ?? 0) + 1;
console.error("roles=", JSON.stringify(roles));
child.stdin.end();
setTimeout(() => {
  try {
    child.kill();
  } catch {}
  process.exit(0);
}, 800);
