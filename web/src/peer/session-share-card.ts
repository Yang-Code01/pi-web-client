/**
 * #994 内网通里的会话分享卡与只读预览。
 *
 * 从 `peer/main.ts` 拆出（那个文件在 size-budget 里贴着上限）：卡片 / 预览只画桥给的条目，
 * 不碰线程状态；需要宿主提供的只有「怎么打开浮层、怎么取 JSON、怎么报 toast、怎么查昵称」。
 */
import { fmtNum, fmtTime, tr } from "../i18n/index.ts";
import { renderMarkdown } from "../md.ts";
import { sizeOf } from "../ui-util.ts";
import { openPeerDialog } from "./dialog-shell.ts";
import { h } from "./dom.ts";
import { peerFileUrl } from "./file-url.ts";
import { ic } from "./icons.ts";
import {
  groupShareItems,
  isToolFailed,
  shareGroupStats,
  shareRowOf,
  type SharePreviewItem,
} from "./session-share-group.ts";

export interface SessionShareInfo {
  v: 1;
  title: string;
  source: { cwd: string };
  stats: { messages: number; tools: number; bytes: number };
  file: { entryId: string; name: string; size: number; sha256: string };
  createdAt: number;
}

export interface ShareEntry {
  id: string;
  at: number;
  kind?: string;
  from: { nodeId: string; nickname?: string; hostname?: string };
  file?: { name: string; size: number; sha256?: string };
  state?: "sending" | "delivered" | "failed";
  sessionShare?: SessionShareInfo;
}

export interface ShareThread {
  nodeId: string;
  hostname?: string;
}

export interface SessionShareCardHost {
  layer: HTMLElement;
  closeLayer(): void;
  getJson<T>(url: string): Promise<T>;
  fileEntry?(id: string): ShareEntry | undefined;
  toast(text: string): void;
  nameOf(id: string, fallback?: string): string;
}

const MD_OPTS = { tables: false, imageSrc: () => null, openPath: () => undefined };

type ShareCardState = "ok" | "waiting" | "bad" | "failed";

/** 文件没到、大小 / sha 对不上、消息发送失败：卡片必须先把状态说清楚，再决定能不能点。 */
function shareCardState(e: ShareEntry, sh: SessionShareInfo, file?: ShareEntry): ShareCardState {
  if (e.state === "failed" || file?.state === "failed") return "failed";
  const meta = file?.file;
  if (!meta) return "waiting";
  if (meta.size !== sh.file.size) return "bad";
  if (sh.file.sha256 && meta.sha256 && meta.sha256 !== sh.file.sha256) return "bad";
  return "ok";
}

function shareCardNote(state: ShareCardState): string {
  if (state === "bad") return tr("校验失败，请让对方重发");
  if (state === "failed") return tr("发送失败");
  if (state === "waiting") return tr("文件还在传，稍等");
  return "";
}

/** 卡片上的载荷必须是 v1，而且有文件入口；缺一块就退回普通文字（文件气泡照常显示）。 */
export function sessionShareOf(e: ShareEntry): SessionShareInfo | null {
  const s = e.sessionShare;
  if (s?.v !== 1 || !s.file?.entryId || !s.title) return null;
  return s;
}

/** 文件消息已经被某张分享卡认领：不再单独画一个文件气泡。 */
export function claimedByShare(fileId: string, msgs: ShareEntry[]): boolean {
  return msgs.some((m) => sessionShareOf(m)?.file.entryId === fileId);
}

/** 会话分享卡（#994）：标题 / 会话标签 / 消息·工具·大小 / 预览与下载。 */
export function sessionShareCard(
  e: ShareEntry,
  t: ShareThread,
  mine: boolean,
  host: SessionShareCardHost,
): HTMLElement {
  const sh = sessionShareOf(e);
  if (!sh) return h("div", "scard");
  const state = shareCardState(e, sh, host.fileEntry?.(sh.file.entryId));
  const blocked = state !== "ok";
  const who = host.nameOf(e.from.nodeId, e.from.nickname);
  const bad = state === "bad" || state === "failed";
  const card = h("div", `scard${bad ? " failed" : state === "waiting" ? " waiting" : ""}`);
  const top = h("div", "scard-top");
  const ico = h("div", "scard-ico");
  ico.append(ic("file"));
  const main = h("div", "scard-main");
  main.append(h("div", "scard-title", sh.title ? sh.title : tr("会话")));
  const tags = h("div", "scard-tags");
  tags.append(h("span", "nchip", tr("会话")), h("span", "nchip st", tr("只读")));
  main.append(tags);
  top.append(ico, main);
  card.append(top);
  const meta = h("div", "scard-meta");
  meta.append(
    h("span", "", tr("{p1} 条消息", { p1: fmtNum(sh.stats.messages) })),
    h("span", "", tr("{p1} 次工具", { p1: fmtNum(sh.stats.tools) })),
    h("span", "", sizeOf(sh.stats.bytes)),
  );
  card.append(meta);
  const note = shareCardNote(state);
  if (note) card.append(h("div", `scard-note${bad ? " bad" : ""}`, note));
  const foot = h("div", "scard-foot");
  foot.append(h("span", "nfrom", [who, e.from.hostname ?? t.hostname, fmtTime(e.at)].filter(Boolean).join(" · ")));
  const acts = h("div", "nacts");
  const open = h("button", "link", tr("点开预览"));
  open.type = "button";
  open.disabled = blocked;
  open.addEventListener("click", () => showSessionSharePeek(e, t, host));
  const dl = h("a", "link", tr("下载 JSONL"));
  if (blocked) {
    dl.setAttribute("aria-disabled", "true");
    dl.addEventListener("click", (ev) => ev.preventDefault());
  } else {
    dl.href = peerFileUrl(sh.file.entryId);
    dl.download = sh.file.name;
  }
  acts.append(open, dl);
  if (!mine) {
    const take = h("button", "link", tr("基于它新建"));
    take.type = "button";
    take.disabled = blocked;
    take.addEventListener("click", () => askForShareAccept(e, t, sh, host));
    acts.append(take);
  }
  foot.append(acts);
  card.append(foot);
  return card;
}

/** 把「接受」交给主界面：那边复用新建会话弹层挑目录，这里只发一张带 peer/id 的请求。 */
function askForShareAccept(e: ShareEntry, t: ShareThread, sh: SessionShareInfo, host: SessionShareCardHost): void {
  if (window.parent === window) {
    host.toast(tr("要从主界面的「内网通」弹框里打开，才能基于它新建会话"));
    return;
  }
  window.parent.postMessage(
    { t: "pi-session-share-open", peer: t.nodeId, id: e.id, title: sh.title, cwd: sh.source.cwd },
    window.location.origin,
  );
}

interface SharePreview {
  title: string;
  source: { cwd: string };
  stats: SessionShareInfo["stats"];
  items: SharePreviewItem[];
  truncated: boolean;
  file: { name: string; size: number };
}

/** 只读预览（#994）：桥把当前分支转成 items，页面只画，不给输入框、不写回。 */
function showSessionSharePeek(e: ShareEntry, t: ShareThread, host: SessionShareCardHost): void {
  const sh = sessionShareOf(e);
  if (!sh) return;
  host.closeLayer();
  function close(): void {
    document.removeEventListener("keydown", onKey, true);
    host.closeLayer();
  }
  function onKey(ev: KeyboardEvent): void {
    if (ev.key !== "Escape") return;
    ev.stopPropagation();
    close();
  }
  const meta = h("div", "meta");
  meta.append(
    h("span", "nchip", tr("会话")),
    h("span", "nchip st", tr("只读")),
    h("span", "nchip", tr("{p1} 条消息", { p1: fmtNum(sh.stats.messages) })),
  );
  const dialog = openPeerDialog({
    layer: host.layer,
    close,
    title: sh.title || tr("会话"),
    cls: "sessionpeek",
    meta,
    min: [560, 420],
    onDispose: () => document.removeEventListener("keydown", onKey, true),
  });
  const { body, foot } = dialog;
  const loading = h("div", "sp-loading", tr("正在取会话…"));
  body.append(loading);
  dialog.mount();
  document.addEventListener("keydown", onKey, true);

  const download = h("a", "btn", tr("下载 JSONL"));
  download.href = peerFileUrl(sh.file.entryId);
  download.download = sh.file.name;
  const accept = h("button", "btn pri", tr("基于它新建会话"));
  accept.type = "button";
  accept.addEventListener("click", () => {
    askForShareAccept(e, t, sh, host);
    close();
  });
  foot.append(download, h("span", "grow"), accept);

  void host
    .getJson<SharePreview>(
      `/api/peer/session-share/preview?peer=${encodeURIComponent(t.nodeId)}&id=${encodeURIComponent(e.id)}`,
    )
    .then((data) => {
      if (!body.isConnected) return;
      body.replaceChildren();
      const src = h("div", "sp-source");
      src.append(
        h("span", "sp-k", tr("来源")),
        h("span", "sp-v", data.source.cwd || tr("（没有记录）")),
        h("span", "sp-k", tr("大小")),
        h("span", "sp-v", sizeOf(data.file.size)),
      );
      body.append(src);
      if (data.truncated) {
        body.append(h("div", "sp-callout", tr("只显示最近内容；下载完整 JSONL 看全部。")));
      }
      const stream = h("div", "sp-stream");
      // #998：连续的 tool / bash 收进一个默认折叠的组（纯函数在 session-share-group.ts，单测在那边）。
      for (const seg of groupShareItems(data.items)) {
        if (seg.kind === "group") stream.append(shareGroup(seg.items));
        else stream.append(...shareItemNodes(seg.item));
      }
      if (!stream.childElementCount) stream.append(h("div", "empty", tr("这段会话没有可显示的内容")));
      body.append(stream);
    })
    .catch((err: Error) => {
      if (!body.isConnected) return;
      body.replaceChildren(h("div", "sp-error", tr("取不到预览：{p1}", { p1: err.message })));
      const closeBtn = h("button", "btn", tr("关闭"));
      closeBtn.type = "button";
      closeBtn.addEventListener("click", close);
      foot.replaceChildren(h("span", "grow"), closeBtn);
    });
}

function shareBubble(kind: "user" | "assistant", who: string, text: string): HTMLElement {
  const row = h("div", `sp-item ${kind}`);
  row.append(h("div", "sp-who", who));
  // 只有 thinking / 工具调用的一轮没有正文可展示：空气泡在那里只是噪声（与主界面转录同口径）。
  if (text.trim()) {
    const bub = h("div", "sp-bub");
    bub.append(renderMarkdown(text, MD_OPTS));
    row.append(bub);
  }
  return row;
}

/** 报错行：正文可以是空的（模型没打字），但这一轮报过错不能让读者看不见。
 *  借用提示行的行式，只加红字（`--danger` 是仓库现成的危险色 token）。 */
function shareError(item: SharePreviewItem): HTMLElement {
  const row = h("div", "sp-item notice bad");
  const reason = item.errorMessage?.trim() ?? "";
  // 空白串也要退回兜底文案，所以看长度而不是用 `??`（`??` 只认 null / undefined）。
  row.textContent = tr("模型调用出错：{p1}", { p1: reason.length > 0 ? reason : tr("pi 没有给出原因") });
  return row;
}

function shareTool(item: SharePreviewItem): HTMLElement {
  const box = h("details", "sp-tool");
  const sum = h("summary");
  sum.append(
    h("span", "sp-tool-name", item.name ?? tr("工具")),
    h("span", `sp-tool-st${item.isError ? " bad" : ""}`, item.isError ? tr("失败") : tr("完成")),
  );
  if (item.durationMs) sum.append(h("span", "sp-tool-time", `${(item.durationMs / 1000).toFixed(1)}s`));
  box.append(sum);
  if (item.args !== undefined) box.append(h("pre", "sp-pre", JSON.stringify(item.args, null, 2)));
  if (item.result) box.append(h("pre", "sp-pre", item.result));
  return box;
}

function shareBash(item: SharePreviewItem): HTMLElement {
  const failed = isToolFailed(item);
  const box = h("details", "sp-tool");
  const sum = h("summary");
  sum.append(
    h("span", "sp-tool-name", tr("命令")),
    h("span", "sp-tool-st", item.command ?? ""),
    // 失败按 exitCode 判定（与组头「· n 失败」同一口径），否则展开后指不出是哪一条。
    h("span", `sp-tool-st${failed ? " bad" : ""}`, failed ? tr("失败") : tr("完成")),
  );
  box.append(sum);
  if (item.output) box.append(h("pre", "sp-pre", item.output));
  return box;
}

/**
 * 一组连续的工具调用（#998，形态 A「汇总折叠条」，样张在 proto/session-share-peek-group 分支）：
 * 默认折叠，组头一行「N 个操作 · bash ×5 · read ×2」+「· n 失败」；展开后是逐张可单独折叠的卡
 * （与未聚合时同一种 shareTool / shareBash，失败卡红态）。分布文案用 tr 既有键拼，不新造句式。
 */
function shareGroup(items: SharePreviewItem[]): HTMLElement {
  const stats = shareGroupStats(items);
  const box = h("details", "sp-group");
  const sum = h("summary");
  sum.append(h("span", "sp-group-chev", "▸"));
  const title = h("span", "sp-group-title");
  title.append(
    h("b", "", tr("{p1} 个操作", { p1: fmtNum(stats.count) })),
    h("span", "sp-group-dist", ` · ${stats.dist.map(([name, n]) => `${name || tr("工具")} ×${n}`).join(" · ")}`),
  );
  sum.append(title);
  if (stats.fails) sum.append(h("span", "sp-group-fails", tr(" · {p1} 失败", { p1: fmtNum(stats.fails) })));
  box.append(sum);
  const body = h("div", "sp-group-body");
  // 组里只有 tool / bash（由 groupShareItems 保证），单卡映射复用 shareItemNodes，不再另写一份。
  for (const item of items) body.append(...shareItemNodes(item));
  box.append(body);
  return box;
}

function shareSummary(item: SharePreviewItem, text: string): HTMLElement {
  const row = h("div", "sp-item summary");
  row.append(h("div", "sp-sum-title", item.title ?? tr("摘要")), h("div", "sp-sum", text));
  return row;
}

function shareItemNodes(item: SharePreviewItem): HTMLElement[] {
  const text = typeof item.text === "string" ? item.text : "";
  switch (shareRowOf(item)) {
    case "skip":
      // 正文为空的助手轮：分组阶段已经丢掉，这里只是兜底（不走渲染）。
      return [];
    case "bubble": {
      const who = item.kind === "user" ? tr("用户") : tr("助手");
      const nodes = [shareBubble(item.kind === "user" ? "user" : "assistant", who, text)];
      if (item.errorMessage) nodes.push(shareError(item));
      return nodes;
    }
    case "error":
      return [shareError(item)];
    case "tool":
      return [shareTool(item)];
    case "bash":
      return [shareBash(item)];
    case "summary":
      return [shareSummary(item, text)];
    case "skill":
      return [h("div", "sp-item summary", `${item.name ?? tr("技能")} · ${item.description ?? ""}`)];
    case "notice": {
      const row = h("div", "sp-item notice");
      row.textContent = text;
      return [row];
    }
  }
}
