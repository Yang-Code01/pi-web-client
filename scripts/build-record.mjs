/**
 * `bridge/dist/build-id.json` 的 `id` / `sha` 是什么意思 —— 这次构建要不要换掉它们。
 *
 * 事故（#917）：一次只编 web 的构建也把 `id` / `sha` 换成了当时 HEAD，而 `bridge/dist` 里的 JS
 * 还是几周前那份。脑启动时把这份文件当自己的身份（`bridge/src/build-id.ts` 读同目录的
 * `build-id.json`，壳也照它给 `PI_BUILD_ID`），于是「跑着的代码」和「自报的身份」对不上；
 * 热部署的 `noChangeHit` 拿这个身份比目标提交，判定「已经在跑」，从此再也不重编 bridge ——
 * 自己把自己锁死，面板、healthz、`--check` 全都说“已是最新”。
 *
 * 所以 `id` / `sha` 只描述 **bridge 的产物**，只在下面这种时候前进：
 *
 * - 这次编了 bridge / peer（产物就是新的）；或者
 * - `<上一份 sha>..HEAD` 的改动里，没有任何一个需要重编 bridge / peer 的文件。
 *   只编 web 的构建因此照旧能前进（热部署「目标提交已经在跑」的快路径要靠它），
 *   但改动里带了 `bridge/` 就原地不动 —— 那一份必须真的重编。
 *
 * `webId` 不归这里管：它是 vite 嵌进 bundle 的 id，跟 bridge 编没编无关（D497）。
 */

/** 改了就得重编的那两个包。 */
const PACKAGE_DIRS = ["bridge", "peer"];

/** 根目录这两个一起变：依赖是三个包共用的，动过就按「bridge 也得重来」算（保守）。 */
const ROOT_INPUTS = new Set(["package.json", "package-lock.json"]);

function normalize(file) {
  return String(file ?? "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .trim();
}

/** 这个文件变了，哪个包必须重编？返回包名（`""` = 不影响任何包）。 */
export function packageFor(file) {
  const p = normalize(file);
  if (!p) return "";
  if (ROOT_INPUTS.has(p)) return "bridge";
  const hit = PACKAGE_DIRS.find((pkg) => p.startsWith(`${pkg}/`));
  return hit ?? "";
}

/**
 * @param {object} a
 * @param {string[]} a.built 这次编了哪几个包（`scripts/build.mjs` 的 targets）。
 * @param {string} a.previousSha 上一份 `build-id.json` 的 `sha`。
 * @param {string[] | null} a.changed `<previousSha>..HEAD` 的改动清单；
 *   `null` = 查不到（没有基线、git 出错、不是祖先），一律按「可能改过」算 ——
 *   判错的代价是「新脑带着旧包上桌」，没人看得见。
 * @returns {{ advance: boolean, why: string }}
 */
export function shouldAdvanceBridgeId({ built, previousSha, changed }) {
  const have = String(previousSha ?? "").trim();
  const builtSet = new Set(Array.isArray(built) ? built : []);
  if (!have) {
    // 没有基线：产物到底是从哪份源码编出来的没人知道，只有 bridge 与 peer 都重编过才敢记。
    // 只编了 peer 也记新 sha 的话，bridge/dist 里还是旧 JS，就是 #917 那个谎。
    const ok = PACKAGE_DIRS.every((pkg) => builtSet.has(pkg));
    return ok ? { advance: true, why: "第一次记这个产物" } : { advance: false, why: "没有上一份 build-id 可参照" };
  }
  if (!Array.isArray(changed)) {
    const ok = PACKAGE_DIRS.every((pkg) => builtSet.has(pkg));
    return ok
      ? { advance: true, why: `查不到 ${have} 之后改了什么，但 bridge / peer 都重编了` }
      : { advance: false, why: `查不到 ${have} 之后改了什么` };
  }
  const missing = changed.find((file) => {
    const pkg = packageFor(file);
    return pkg && !builtSet.has(pkg);
  });
  if (missing) {
    return {
      advance: false,
      why: `${normalize(missing)} 在 ${have} 之后改过，这次没编 ${packageFor(missing)}`,
    };
  }
  return { advance: true, why: `bridge / peer 的源码在 ${have} 之后没动过` };
}
