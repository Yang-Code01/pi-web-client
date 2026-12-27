/**
 * 内网通 MCP（D639）的「AI 代发 / AI 代办」徽章、鹅卵石小精灵动效与方案 C 连续操作折叠回执带。
 * 参考 Arc UI AiMascot（柔和鹅卵石 + 药丸眼 + 伴随光点）与 Notion AI 轻量状态表现。
 */
import { tr } from "../i18n/index.ts";
import { h } from "./dom.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** 绘制柔和鹅卵石 AI 小精灵（≤20px 自动简构图，无地面影，小尺寸下药丸眼依然清晰）。 */
export function aiMascotIcon(size = 14): SVGSVGElement {
  const svg = svgEl("svg", {
    class: "ai-pebble",
    width: String(size),
    height: String(size),
    viewBox: "0 0 32 32",
    "aria-hidden": "true",
  });
  const body = svgEl("g", { class: "ai-pebble-core" });
  body.append(
    svgEl("path", {
      d: "M16 5.5 C23.5 5.5 27 10.6 26.5 17 C26 22.8 22.2 26 16 26 C9.8 26 6 22.8 5.5 17 C5 10.6 8.5 5.5 16 5.5 Z",
      fill: "currentColor",
    }),
    svgEl("rect", { class: "ai-pebble-eye", x: "10.6", y: "13", width: "3", height: "5.2", rx: "1.5" }),
    svgEl("rect", { class: "ai-pebble-eye", x: "18.4", y: "13", width: "3", height: "5.2", rx: "1.5" }),
  );
  const dot = svgEl("circle", { class: "ai-pebble-dot", cx: "27.2", cy: "7.2", r: "2.8", fill: "currentColor" });
  svg.append(body, dot);
  return svg;
}

function sysTipText(
  info: { op: string; actor: string; names?: string[]; name?: string } | undefined,
  actorName: string,
): string {
  if (!info) return "";
  const names = (info.names ?? []).join(tr("、"));
  const p = { p1: actorName, p2: info.name ?? "" };
  switch (info.op) {
    case "create":
      return tr("{p1} 创建了群聊「{p2}」", p);
    case "rename":
      return tr("{p1} 把群名改成「{p2}」", p);
    case "invite":
      return tr("{p1} 邀请 {p2} 加入了群聊", { p1: actorName, p2: names });
    case "leave":
      return tr("{p1} 退出了群聊", { p1: names || actorName });
    case "publisher":
      return tr("{p1} 成了新的发布者，之后的更新公告由它发", { p1: names || actorName });
    default:
      return "";
  }
}

/** 把群 `sys` 灰条渲染成 DOM 节点（从 `main.ts` 拆出，守住行数预算并统一带 AI 代办徽章）。 */
export function renderSysTip(
  info: { op: string; actor: string; names?: string[]; name?: string } | undefined,
  fallbackText: string | undefined,
  actorName: string,
  via?: "pi",
): HTMLElement {
  const tip = h("div", `graytip${via === "pi" ? " with-ai" : ""}`, sysTipText(info, actorName) || (fallbackText ?? ""));
  if (via === "pi") tip.append(aiBadge("act"));
  return tip;
}

/** 渲染已撤回消息灰条（AI 代办撤回时追加徽章）。 */
export function renderRecallTip(mine: boolean, who: string, via?: "pi"): HTMLElement {
  const tip = h(
    "div",
    `graytip${via === "pi" ? " with-ai" : ""}`,
    mine ? tr("你撤回了一条消息") : tr("{p1} 撤回了一条消息", { p1: who }),
  );
  if (via === "pi") tip.append(aiBadge("act"));
  return tip;
}

/** 「AI 代发」（发送类）或「AI 代办」（群操作 / 撤回 / 编辑等变更类）胶囊。 */
export function aiBadge(kind: "send" | "act"): HTMLElement {
  const pill = h("span", "pill pi ai-pill");
  pill.append(aiMascotIcon(13), h("span", "", kind === "send" ? tr("AI 代发") : tr("AI 代办")));
  return pill;
}

/** 对话列表行里的紧凑 `AI` 胶囊。 */
export function aiThreadBadge(): HTMLElement {
  const pill = h("span", "pill pi ai-pill");
  pill.append(aiMascotIcon(12), h("span", "", "AI"));
  return pill;
}

export interface BandEntryLike {
  id: string;
  at: number;
  kind: string;
  via?: "pi";
  recalled?: boolean;
  state?: "sending" | "delivered" | "failed";
}

/**
 * 方案 C 折叠回执带：连续 ≥2 条 `via === "pi"` 的条目折叠成一条「AI 代办 · N 步」，
 * 点击就地展开明细（展开状态由 `expanded` Set 跨轮询记住）。
 */
export function appendStreamEntries<T extends BandEntryLike>(
  stream: HTMLElement,
  entries: T[],
  opts: {
    groupable: boolean;
    isFoldable?: (e: T) => boolean;
    expanded: Set<string>;
    dayOf: (at: number) => string;
    renderOne: (e: T) => HTMLElement;
    onMatch?: (e: T, node: HTMLElement) => void;
  },
): void {
  const canFold = opts.isFoldable ?? ((e: T) => e.via === "pi");
  let lastDay = "";
  let i = 0;
  while (i < entries.length) {
    const e = entries[i];
    const day = opts.dayOf(e.at);
    if (day !== lastDay) {
      stream.append(h("div", "day", day));
      lastDay = day;
    }
    if (opts.groupable && canFold(e)) {
      const run: T[] = [e];
      while (i + run.length < entries.length) {
        const next = entries[i + run.length];
        if (!canFold(next) || opts.dayOf(next.at) !== day) break;
        run.push(next);
      }
      const hasUnsettled = run.some((x) => x.state === "failed" || x.state === "sending");
      if (run.length >= 2 && !hasUnsettled) {
        stream.append(renderReceiptBand(run, opts.expanded, opts.renderOne, opts.onMatch));
        i += run.length;
        continue;
      }
    }
    const node = opts.renderOne(e);
    opts.onMatch?.(e, node);
    stream.append(node);
    i += 1;
  }
}

function renderReceiptBand<T extends BandEntryLike>(
  run: T[],
  expanded: Set<string>,
  renderOne: (e: T) => HTMLElement,
  onMatch?: (e: T, node: HTMLElement) => void,
): HTMLElement {
  const key = run[0].id;
  const band = h("div", "ai-receipt-band");
  const head = h("button", "ai-receipt-head");
  head.setAttribute("type", "button");
  const left = h("span", "ai-receipt-left");
  left.append(
    aiMascotIcon(20),
    h("span", "pill pi ai-pill-solid", tr("AI 代办 · {p1} 步", { p1: run.length })),
    h("span", "ai-receipt-sum", tr("包含 {p1} 条操作，点击展开明细", { p1: run.length })),
  );
  const toggleLabel = h("span", "ai-receipt-toggle", expanded.has(key) ? tr("收起明细") : tr("展开明细"));
  head.append(left, toggleLabel);
  const body = h("div", "ai-receipt-body");
  body.hidden = !expanded.has(key);
  for (const item of run) {
    const node = renderOne(item);
    onMatch?.(item, node);
    body.append(node);
  }
  head.addEventListener("click", () => {
    const open = body.hidden;
    body.hidden = !open;
    if (open) expanded.add(key);
    else expanded.delete(key);
    toggleLabel.textContent = open ? tr("收起明细") : tr("展开明细");
  });
  band.append(head, body);
  return band;
}
