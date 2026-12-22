/**
 * `git` HTTPS 凭证 helper（由 `github-accounts.ts` 的 `gitCredEnv()` 通过 `GIT_CONFIG_*` 挂载）。
 *
 * 只管 `protocol=https` 且 `host=github.com` 的 `get` 请求：问桥回环口取当前会话账号的令牌，
 * 吐出 `username=x-access-token` / `password=<token>` 后退出 0。其余操作（`store` / `erase` /
 * 非 github.com / 没令牌 / 回环不通）一律静默退出 0，不把明文令牌放进环境变量，也不干扰其它远端。
 */
const action = process.argv[2] ?? "";
const base = process.env.PI_WEB_LOOPBACK ?? "";
const loopbackToken = process.env.PI_WEB_LOOPBACK_TOKEN ?? "";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function parseFields(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    out[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return out;
}

async function main(): Promise<void> {
  if (action !== "get" || !base || !loopbackToken) return;
  const fields = parseFields(await readStdin());
  if (fields.protocol !== "https" || fields.host !== "github.com") return;
  try {
    const res = await fetch(`${base}/api/github/shim/git-credential`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pi-loopback": loopbackToken },
      body: JSON.stringify({ host: fields.host, path: fields.path ?? "" }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return;
    const data = (await res.json()) as { ok?: boolean; token?: string | null };
    if (!data?.ok || !data.token) return;
    process.stdout.write(`username=x-access-token\npassword=${data.token}\n`);
  } catch {
    /* 回环失败不抛栈：交回 git 自身报错或其它交互提示 */
  }
}

await main();
