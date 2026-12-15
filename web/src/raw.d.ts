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

/**
 * `.css` 的类型：Vite 把样式表当副作用导入（构建时抽成独立文件 / 按需注入）。
 * 只有 `formula` 的 katex 样式是**动态** import 的（没有公式的页面不下载它），
 * 其余样式都在入口静态导入、走同一份声明。
 */
declare module "*.css" {
  const css: string;
  export default css;
}

/** Three.js 贴图（台呢 / 球桌木纹）：Vite 把静态资源导成 URL。 */
declare module "*.jpg" {
  const url: string;
  export default url;
}

/** 音效文件（撞击 / 落袋 / 杆击）：Vite 把静态资源导成 URL。 */
declare module "*.mp3" {
  const url: string;
  export default url;
}
