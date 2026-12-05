/**
 * 入口页映射：`/peer`、`/learning` 这些「第二张页面」的路径 → 它在 `web/dist` 里的文件名。
 *
 * 为什么单独一个文件：`bridge/src/index.ts` 在体积名单上（D498），静态服务那段每加一张页面就要长
 * 六行。搬出来之后那边只剩一行转调，以后再加入口页也只动这张表。
 *
 * 为什么必须有这张表：`serveStatic` 找不到文件时会回落 `index.html`，没有映射的话
 * `/learning` 打开的是聊天界面 —— 不报错、只是「打开错的那一页」，最难查。
 */
const ENTRY: Record<string, string> = {
  "/peer": "/peer.html",
  "/peer/": "/peer.html",
  "/learning": "/learning.html",
  "/learning/": "/learning.html",
};

/** 静态服务用：把入口路径换成真实文件；不在表里就原样返回。 */
export function entryPage(clean: string): string {
  // 必须 hasOwn：`/constructor`、`/__proto__`、`/toString` 会命中原型链上的成员，
  // 拿到一个非字符串往 path.normalize 里送，整个请求就悬住了（只有 500 没有响应）。
  const hit = ENTRY[clean];
  return typeof hit === "string" ? hit : clean;
}
