// 子代理必带扩展的登记（D647）：id 和会话文件两个键都要登记；没装 pi-subagents 时静默跳过。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireInSubagents } from "../ext/require-in-subagents.mjs";

const dir = await mkdtemp(join(tmpdir(), "require-sub-"));
process.env.PI_CODING_AGENT_DIR = dir;
const session = { getSessionId: () => "id-1", getSessionFile: () => "file-1.jsonl" };
try {
  (await requireInSubagents(session, "x", "p.ts"))();

  const api = join(dir, "npm", "node_modules", "pi-subagents", "bundle");
  await mkdir(api, { recursive: true });
  await writeFile(join(api, "package.json"), '{"type":"module"}');
  await writeFile(
    join(api, "required-child-extensions.js"),
    `export function registerRequiredChildExtensions(input) {
       (globalThis.seen ??= new Set()).add(input.sessionId);
       return { dispose: () => globalThis.seen.delete(input.sessionId) };
     }`,
  );
  const dispose = await requireInSubagents(session, "x", "p.ts");
  assert.deepEqual([...globalThis.seen], ["id-1", "file-1.jsonl"]);
  dispose();
  assert.equal(globalThis.seen.size, 0);
  console.log("require-in-subagents ok");
} finally {
  await rm(dir, { recursive: true, force: true });
}
