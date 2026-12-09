/** 通话会话的事件/会话/来电限流常量。拆出来只为让 call.ts 不继续长。 */
export const EVENT_KEEP = 500;
export const SESSION_KEEP_MS = 60_000;
export const MAX_SESSIONS = 64;
export const INVITE_WINDOW_MS = 10_000;
export const INVITE_MAX = 6;
