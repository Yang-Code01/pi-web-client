/**
 * 给直接调 `gh.exe` 的脚本补上工作区默认账号（D650）。
 *
 * 那些脚本绕过了桥的 gh 壳（壳要求桥认得这个会话），结果永远用 gh 的全局 active 账号 —— 它可能没有
 * 本仓库写权限（合并回 404）。在网页会话里就向桥问一次「该用谁」，拿到 token 放进 `GH_TOKEN`；
 * 问不到（终端里、桥没跑、不认这个会话）照旧用全局账号，并说一声。
 */
export async function ghEnv(env = process.env, log = console.error) {
  if (env.GH_TOKEN || env.GITHUB_TOKEN) return env;
  const { PI_WEB_LOOPBACK: base, PI_WEB_LOOPBACK_TOKEN: token } = env;
  if (!base || !token) return env;
  let why;
  try {
    const res = await fetch(`${base}/api/github/shim/identity`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pi-loopback": token },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json();
    if (data.ok && data.token) return { ...env, GH_TOKEN: data.token };
    why = data.error ?? "桥没给 token";
  } catch (err) {
    why = err.message;
  }
  log(`⚠ 拿不到工作区默认账号（${why}），改用 gh 的全局账号`);
  return env;
}
