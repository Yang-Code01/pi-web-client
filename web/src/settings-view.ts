/** 设置文件（pi 的 settings.json）一份作用域的视图：桥读出来交给设置页，拆出去的设置分页也按这个类型读。 */
export interface SettingsView {
  scope: "global" | "project";
  cwd: string | null;
  path: string;
  exists: boolean;
  raw: string;
  json: Record<string, unknown> | null;
  error: string | null;
  writable: boolean;
  /** pi's own defaults, dotted keys — the bridge reads them from the installed pi package. */
  defaults?: Record<string, unknown>;
}

export const SETTINGS_TABS = [
  "global",
  "project",
  "trust",
  "login",
  "passphrase",
  "ext",
  "subagents",
  "notify",
  "preview",
  "runtime",
  "changelog",
  "whatsnew",
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];
