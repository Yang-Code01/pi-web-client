/**
 * 游戏入口总开关：`false` = 内网通里不出现「游戏」入口。
 *
 * 前端：导航的「游戏」页、「我 → 更新公告」的口令解锁、聊天邀请卡的「加入牌桌」
 * 按钮都看这一个常量；四个游戏面板、桥与 peer 的游戏 HTTP 接口不动。
 * 恢复要把 `false` 改成 `true`，并一并撤掉铁幕黄昏的停构建与 404 拦截：
 * `web/package.json` 的 `dev` 与 `web/scripts/build.mjs` 接回 `fps-build`，删掉
 * `bridge/src/index.ts` `serveStatic()` 里 `/fps` `/fps/*` 的 404（D641）。
 */
export const GAME_ENTRY_OPEN = false;
