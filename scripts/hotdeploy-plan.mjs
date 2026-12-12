/**
 * 热部署的「要不要编、编哪几个包」——纯决策，不碰 git、不读文件系统。
 *
 * 分开的理由：worker 里那段是顺序副作用（暂存 → 拉取 → 切换 → 编译 → 恢复 → 换脑），
 * 混在里面的判断只能靠读源码来验；拎出来就能在 `bridge/tests/hotdeploy-unit.mjs` 里直接喂输入。
 */

/** 三个能独立构建的包（`scripts/build.mjs --only` 认的就是这三个名字）。 */
export const PACKAGES = ["bridge", "peer", "web"];

/** 根目录这两个一起变：装出来的依赖是三个包共用的。 */
const ROOT_FULL = new Set(["package.json", "package-lock.json"]);

// 只排除明确不参与打包的文档；不能一概忽略 .md，包内可能把它作为资源导入。
const DOC = /^(?:(?:README|CHANGELOG|GLOSSARY)|docs\/.+|\.pi\/skills\/[^/]+\/SKILL)\.md$/;

/**
 * build id 是 `<sha7>-<时间戳36>`（`scripts/build.mjs` 写的），port 与 REST 都拿它比对。
 * `dev` / 手工 set 的值没有 sha，返回空串 —— 调用方据此判定「不算任何提交」。
 */
export function buildSha(buildId) {
  const m = /^([0-9a-f]{4,40})-/i.exec(String(buildId ?? "").trim());
  return m ? m[1].toLowerCase() : "";
}

/**
 * 目标提交就是正在跑的那份时，返回一句给人看的原因（worker 记进 result，面板显示「已是最新」）；
 * 该编就返回 null。
 *
 * 三条都不能省：
 * - `distExists`：dist 被删/没构建过时，build-id 可能还留着旧值，跳过就等于部署了个空壳。
 * - `stashPending`：上一轮失败留下的 stash 还没恢复，先让流程走完（它会报恢复失败），别悄悄跳过。
 * - 只比前缀：build id 里存的是 `rev-parse --short`，目标 sha 是全长，`startsWith` 才是对的比较。
 * - `runningId`：**正在跑的脑**的 build id（bridge 起 worker 时用 `--running` 传下来）。
 *   磁盘上的 `build-id.json` 只说明「编好了什么」，不说明「换上去了没有」：上一轮编译成功、
 *   换脑失败时磁盘已是新 sha、跑的还是旧脑，只看磁盘会把这种情况永远判成「已是最新」。
 *   所以给了 `runningId` 就要求它和磁盘**都**是目标；没给（旧调用方）才只看磁盘。
 */
export function noChangeHit({ targetSha, buildSha: running, runningId, distExists, stashPending }) {
  if (!distExists || stashPending) return null;
  const want = String(targetSha ?? "")
    .trim()
    .toLowerCase();
  const have = buildSha(running);
  if (!want || !have) return null;
  if (!want.startsWith(have)) return null;
  if (runningId !== undefined) {
    const live = buildSha(runningId);
    if (!live || !want.startsWith(live)) return null;
  }
  return `${have} 已经在跑，跳过构建`;
}

/**
 * 从改动清单（`git diff --name-only from..to`）判断要编哪几个包。
 *
 * 判不准就全量：热部署的失败代价是「旧脑继续跑」，而漏编的代价是「新脑带着旧包上桌」——
 * 后者没人看得见，所以凡是不认识的文件、跟依赖有关的变化，一律退回三个包。
 */
export function changedPackages(changed) {
  const files = (Array.isArray(changed) ? changed : [])
    .map((p) =>
      String(p ?? "")
        .replace(/\\/g, "/")
        .replace(/^\.\//, "")
        .trim(),
    )
    .filter(Boolean);
  const full = (why) => ({ full: true, packages: [...PACKAGES], why });
  if (!files.length) return full("没有拿到改动清单");
  for (const file of files) {
    if (DOC.test(file)) continue;
    if (ROOT_FULL.has(file)) return full(`${file} 变了：三个包的依赖是同一份`);
    if (!PACKAGES.some((pkg) => file.startsWith(`${pkg}/`))) return full(`${file} 不在任何包的目录下`);
  }
  const hit = PACKAGES.filter((pkg) => files.some((file) => file.startsWith(`${pkg}/`)));
  return { full: false, packages: hit, why: hit.join(", ") || "仅文档变化" };
}
