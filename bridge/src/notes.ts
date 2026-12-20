/**
 * 笔记系统 v2 的对外兼容入口：所有实现已拆到 `./notes/` 目录。
 * 保留这个文件名以兼容 `index.ts`、`state-read-guard.mjs` 和现有探针的 import。
 */
export * from "./notes/index.ts";
