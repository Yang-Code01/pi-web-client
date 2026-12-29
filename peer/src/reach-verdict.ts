/**
 * 「别人连不连得进我」的判定（纯函数）。回连结果优先于本机规则：规则放行也可能被安全软件
 * 拦掉，规则看着没放行也可能有组策略另开了口子。
 */

/** 本机防火墙规则读出来的样子（见 `firewall-read.ts`）。 */
export interface FirewallInfo {
  /** 当前网络类型下有放行内网通端口的规则、且没有阻止规则（或防火墙没开）。 */
  allowed: boolean;
  /** 组策略接管 / 「阻止所有入站」：本地加规则不起作用。 */
  locked: boolean;
  /** 当前连着「公用」网络：一键放行只开域 / 专用，点了也没用。 */
  publicNet: boolean;
}

export type ReachState = "ok" | "blocked" | "unknown";

export interface Verdict {
  state: ReachState;
  /** 结论从哪来：同事回连过，还是只看了本机规则。 */
  evidence: "probe" | "rules" | "none";
  fixable: boolean;
  /** fixable=false 时为什么点了也没用。 */
  reason?: "allowed" | "policy" | "public" | "unsupported";
}

/** `probes`：每个答了话的同事能否连回来（没答话的不算）。 */
export function reachVerdict(probes: boolean[], rules: FirewallInfo | null): Verdict {
  if (probes.some(Boolean)) return { state: "ok", evidence: "probe", fixable: false };
  const evidence = probes.length ? "probe" : rules ? "rules" : "none";
  if (evidence === "none") return { state: "unknown", evidence, fixable: false };
  if (evidence === "rules" && rules?.allowed) return { state: "ok", evidence, fixable: false };
  const reason = !rules
    ? "unsupported"
    : rules.locked
      ? "policy"
      : rules.publicNet
        ? "public"
        : rules.allowed
          ? "allowed"
          : undefined;
  return { state: "blocked", evidence, fixable: !reason, ...(reason ? { reason } : {}) };
}
