/**
 * `?raw` 的类型：Vite 会把这个后缀的文件当成「整份文本」直接交给 JS。
 *
 * 现在只有一个用处：`web/src/learning/spec.md`（回答格式的提示词）。它必须与渲染管线同版本，
 * 所以放在源码里、由页面 import —— 桥不读这份文件（`docs/PLAN-learning.md` §11）。
 */
declare module "*?raw" {
  const content: string;
  export default content;
}
