/**
 * 远端只读核对：`git ls-remote --heads <remote> <branch>` 与它的两种话术（抹凭据、说人话）。
 *
 * 单独成模块而不是塞进 `reviewauto.ts`：那边是自动评审的状态机、已经顶到体积预算；这里只依赖
 * node 的 `execFile`，谁要核对远端都能用（自动评审核「推没推」、PR 卡片核「过没过时」）。
 *
 * 三种结果必须分得开（#783 那次误报的根源）：
 *   sha 有值      → 读到了
 *   sha 空 + 无错 → 远端确实没有这条分支
 *   error 有值    → **没读到**（DNS / 代理 / 鉴权 / 超时），不能当成「没推上去」
 */
import { execFile } from "node:child_process";

/**
 * 把 git 的错误输出变成能给用户看的一句话。
 *
 * ①只取第一行：`fatal:` 那一句就够定位，堆一整个堆栈进面板没人看。
 * ②**必须把 URL 里的凭据抹掉**：git 报连接失败时会把 origin 的 URL 原样打印
 *  （`fatal: unable to access 'https://<user>:<token>@host/repo/'`），而这句话会落进自动评审的
 *  状态文件、桥日志与面板提示 —— HTTPS 令牌挂在 origin 里是常见做法，漏出去就是凭据外泄。
 */
export function redactGitError(raw: string): string {
  const first = String(raw ?? "")
    .trim()
    .split("\n")[0]
    .trim();
  if (!first) return "";
  return (
    first
      // scheme://userinfo@host → scheme://<REDACTED>@host
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1<REDACTED>@")
      // ?access_token=… / &token=… 这类查询参数
      .replace(/([?&](?:access_token|private_token|token|auth|key)=)[^\s&'"]+/gi, "$1<REDACTED>")
  );
}

/**
 * 把一次 `git ls-remote` 的失败翻译成能给人看的一句话（D531）。
 *
 * 被超时杀掉的那一次 `stderr` 是空的（git 只在失败时吐 `fatal:`，而它还没来得及失败），Node 的
 * `err.message` 也只剩 `Command failed: git ls-remote …` —— 面板上这句既不说超时也不说网络，
 * 人只能猜。所以先认这个形状，把它说成它本来的样子；其余才退回 git 的原话。
 */
export function remoteFailure(err: unknown, stderr: string, timeoutMs: number): string {
  const e = (err ?? {}) as { killed?: boolean; code?: string; message?: string };
  // maxBuffer 溢出也会 `killed: true`，那不是超时（那句话会把人往网络上引）。
  const timedOut = e.killed === true && e.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && !String(stderr ?? "").trim();
  if (timedOut) return `git ls-remote ${Math.round(timeoutMs / 1000)}s 内没有输出，已超时终止`;
  return redactGitError(String(stderr ?? "")) || redactGitError(String(e.message ?? ""));
}

/**
 * 读远端那条分支现在指着哪个提交。`timeoutMs` 由调用方给（自动评审拿 `pushAttemptTimeoutMs`）：
 * 超时要能跟重试次数一起算预算，写死在调用方会让「重试三次」在超时那一路变成只试一次（D531）。
 */
export function lsRemoteHead(
  cwd: string,
  branch: string,
  remote: string,
  timeoutMs: number,
): Promise<{ sha: string; error: string }> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["ls-remote", "--heads", remote, branch],
      { cwd, encoding: "utf8", timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 },
      (err, stdout, stderr) => {
        if (err) {
          // 只留一句，并抹掉 URL 里的凭据 —— 这段字会进面板、状态文件与桥日志。
          resolve({ sha: "", error: remoteFailure(err, String(stderr ?? ""), timeoutMs) });
          return;
        }
        const want = `refs/heads/${branch}`;
        for (const line of String(stdout ?? "").split("\n")) {
          const [sha, ref] = line.trim().split(/\s+/);
          if (ref === want) {
            resolve({ sha: sha ?? "", error: "" });
            return;
          }
        }
        resolve({ sha: "", error: "" });
      },
    );
  });
}
