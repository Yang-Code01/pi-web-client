/** `node dist/index.js --…` 的一次性开关：做完就退，不起服务。从 index.ts 搬出来的（D498 行数预算）。 */
import { setPassphrase } from "./auth.ts";
import { ensureStateDirs, stateDir } from "./paths.ts";
import { abandonStorage } from "./storage/mover.ts";

/**
 * `--passphrase <value>` rewrites the login passphrase and exits.
 * Cookies are signed with an unrelated secret, so devices already logged in stay in.
 */
function changePassphrase(argv: string[], at: number): void {
  const value = (argv[at + 1] ?? "").trim();
  if (value.length < 4) {
    console.log("口令至少 4 个字符");
    process.exit(1);
  }
  ensureStateDirs();
  setPassphrase(value);
  console.log(`口令已改为：${value}`);
  console.log(`状态目录：${stateDir()}`);
}

/** 认出一个开关并做完返回 `true`；没有就 `false`，照常启动。 */
export async function handleCliFlags(argv: string[]): Promise<boolean> {
  const at = argv.indexOf("--passphrase");
  if (at >= 0) changePassphrase(argv, at);
  else if (argv.includes("--storage-default")) console.log(await abandonStorage());
  else return false;
  return true;
}
