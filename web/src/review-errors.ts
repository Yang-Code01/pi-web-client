/**
 * 评审失败码 → 人话。
 *
 * 代码评审面板（`review.ts`）与自动评审轮次（`reviewauto.ts`）都会拿到桥写的 `errorCode`；
 * 同一个码在两块界面上必须说同一句话。这个叶子只依赖 i18n，不碰 DOM，也不会把 `review.ts`
 * 的浏览器依赖带进 `reviewauto.ts` 的单测。
 */
import { tr } from "./i18n/index.ts";

const KNOWN: Record<string, string> = {
  stopped: "已停止",
  "bridge-restart": "桥重启了，这次评审没跑完。重跑一次就行。",
  "worker-lost": "评审进程意外退出，这次评审没跑完",
  worker_spawn: "评审进程没起来",
  busy: "这个会话的评审额度满了，先停一个再开",
  dup_pr: "这个会话已经在评这个 PR 了",
  worktree_missing: "本地检出找不到了，重选一份再评。",
  not_git: "这个目录不是 git 仓库，没有东西可评。",
  ocr_missing: "没装 ocr（代码评审要用）",
  ocr_too_old: "ocr 版本太老，需要 1.9.0 以上",
  ocr_failed: "ocr 出错，没能说清这次要评哪些文件",
  child_failed: "评审进程挂了",
  child_no_output: "评审进程长时间没有任何输出，被当成卡住中止",
  timeout: "评审超时了",
  cancelled: "已停止",
  not_reported: "模型没交代这个文件",
  "start-failed": "评审没能启动",
};

/** 已知码翻成人话；带上桥给的原文（如果与译文不同）。认不出的码退回原文。 */
export function reviewErrorText(code: string, detail = ""): string {
  const key = (code || "").trim();
  const known = key ? KNOWN[key] : "";
  const extra = (detail || "").trim();
  if (!known) return extra;
  const text = tr(known);
  // 原文只是译文的一部分（常见于 child_no_output）时不再重复一遍。
  if (!extra || extra === text || text.includes(extra)) return text;
  return text + tr("：{p1}", { p1: extra });
}
