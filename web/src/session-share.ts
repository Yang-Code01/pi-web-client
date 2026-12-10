/**
 * `/sent-chat-to-someone`：把当前会话（当前分支）发给内网通好友（#994）。
 *
 * 弹层只做两件事：选人、触发桥端的「一次快照、逐人文件 + 卡片」。发送中关掉弹层不会取消
 * 已经在桥里跑的传输；逐人结果显示在这里，失败项可以只重试失败的那几个人。
 */
import { createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { errText, tr } from "./i18n/index.ts";
import type { SheetHost } from "./sheet-host.ts";
import type { SessionState } from "./types.ts";
import { sizeOf } from "./ui-util.ts";

interface PeerOnline {
  nodeId: string;
  nickname: string;
  hostname: string;
  online?: boolean;
}

interface PeerView {
  enabled: boolean;
  running: boolean;
  reason?: string;
  status?: { nodeId?: string; online?: PeerOnline[] } | null;
}

interface PeerContact {
  nodeId: string;
  nickname: string;
  hostname: string;
  online?: boolean;
}

interface PeerPerson {
  nodeId: string;
  nickname: string;
  hostname: string;
  online: boolean;
}

interface ShareRecipient {
  peer: string;
  status: "sent" | "queued" | "failed";
  cardEntryId?: string;
  fileEntryId?: string;
  error?: string;
}

interface ShareResult {
  shareId?: string;
  recipients?: ShareRecipient[];
  error?: string;
}

export interface SessionShareHost {
  sheet: SheetHost;
  act(run: () => void): void;
  flashToast(text: string, bad: boolean, ms: number): void;
  readonly session: SessionState | null;
}

async function json<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { headers: { "content-type": "application/json" }, ...init });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

const LAST_KEY = "pi.sessionShareLast";

function disabledReason(view: PeerView): string {
  if (view.reason) return view.reason;
  return view.running ? tr("内网通正在重启，等它起来再试") : tr("内网通没启用");
}

function addContact(
  people: Map<string, PeerPerson>,
  c: PeerContact,
  me: string | undefined,
  online: Map<string, PeerOnline>,
): void {
  if (!c.nodeId || c.nodeId === me) return;
  people.set(c.nodeId, {
    nodeId: c.nodeId,
    nickname: c.nickname ? c.nickname : c.hostname,
    hostname: c.hostname,
    online: c.online === true || online.has(c.nodeId),
  });
}

/** 与记录包选人同一套合并口径：通讯录 + 在线表，排除自己，在线优先。 */
async function peerPeople(): Promise<PeerPerson[]> {
  const view = await json<PeerView>("/api/peer");
  if (!view.enabled) throw new Error(disabledReason(view));
  const contacts = await json<{ contacts: PeerContact[] }>("/api/peer/contacts").catch(() => ({ contacts: [] }));
  const me = view.status?.nodeId;
  const online = new Map((view.status?.online ?? []).map((p) => [p.nodeId, p]));
  const people = new Map<string, PeerPerson>();
  for (const c of contacts.contacts ?? []) addContact(people, c, me, online);
  for (const [id, p] of online) {
    if (id === me) continue;
    people.set(id, { nodeId: id, nickname: p.nickname ? p.nickname : p.hostname, hostname: p.hostname, online: true });
  }
  return [...people.values()].sort(
    (a, b) => Number(b.online) - Number(a.online) || a.nickname.localeCompare(b.nickname, "zh"),
  );
}

export class SessionShareSheet {
  private readonly host: SessionShareHost;

  constructor(host: SessionShareHost) {
    this.host = host;
  }

  // eslint-disable-next-line max-lines-per-function -- 分步弹层的选择 / 忙碌 / 结果共用一个闭包，拆开只会把状态抬到模块级
  open(): void {
    const session = this.host.session;
    if (!session) {
      this.host.flashToast(tr("先打开一个会话，再发给好友"), false, 3600);
      return;
    }
    this.host.sheet.begin("share");
    const back = el("div", "sheet-back center");
    const sheet = el("div", "sheet session-share-sheet");
    const head = el("div", "sheet-head");
    head.append(el("div", "sheet-title", tr("分享会话给好友")));
    const close = el("button", "btn ghost", tr("关闭"));
    close.type = "button";
    close.onclick = () => this.host.sheet.close();
    head.append(close);

    const summary = el("div", "ss-summary");
    summary.append(
      el("div", "ss-title", session.name || tr("未命名会话")),
      el("div", "ss-sub", tr("当前分支 · 完整记录（含工具调用）")),
      el("div", "ss-cwd mono", session.cwd || tr("（没有工作目录）")),
    );
    const statsLine = el("div", "ss-stats", tr("正在统计…"));
    summary.append(statsLine);
    if (session.running) {
      summary.append(el("div", "ss-hint", tr("会话正在运行：最后一轮可能只到上一个完整条目。")));
    }
    const privacy = el(
      "div",
      "ss-hint",
      tr(
        "对方会收到当前分支的原始 JSONL：你的提示词、模型输出、工具参数与命令输出、读过的文件内容都可能在里面。发之前先确认没有不该给对方看的东西。",
      ),
    );

    const peopleBox = el("div", "ss-people");
    const peopleHead = el("div", "ss-people-head");
    peopleHead.append(el("div", "ss-section", tr("发给谁")));
    const search = el("input", "ns-input ss-search");
    search.placeholder = tr("按昵称或主机名搜索");
    search.type = "search";
    const allBtn = el("button", "btn ghost ss-all", tr("全选在线"));
    allBtn.type = "button";
    const headRow = el("div", "ss-search-row");
    headRow.append(search, allBtn);
    const list = el("div", "ss-list");
    const loading = el("div", "ss-loading", tr("正在问内网通…"));
    list.append(loading);
    peopleBox.append(peopleHead, headRow, list);

    const err = el("div", "ns-error ss-error");
    const results = el("div", "ss-results");
    results.hidden = true;

    const foot = el("div", "sheet-foot ss-foot");
    const count = el("div", "ss-count", tr("还没选人"));
    const cancel = el("button", "btn ghost", tr("取消"));
    cancel.type = "button";
    cancel.onclick = () => this.host.sheet.close();
    const send = el("button", "btn primary", tr("发送"));
    send.type = "button";
    send.disabled = true;
    foot.append(count, el("div", "grow"), cancel, send);

    sheet.append(head, summary, privacy, peopleBox, err, results, foot);
    back.append(sheet);
    attachWindowGeom("session-share", { back, panel: sheet, min: [560, 460] });
    this.host.sheet.mount(back);
    search.focus();

    const chosen = new Set<string>();
    const byId = new Map<string, PeerPerson>();
    const last = localStorage.getItem(LAST_KEY) ?? "";
    let rows: { node: HTMLButtonElement; person: PeerPerson }[] = [];
    let busy = false;
    let failed: string[] = [];
    let statsBytes = 0;
    let statsBase = tr("正在统计…");

    const paintStats = (): void => {
      statsLine.textContent =
        statsBase +
        (statsBytes && chosen.size
          ? tr(" · 已选 {p1} 人共约 {p2}", { p1: String(chosen.size), p2: sizeOf(statsBytes * chosen.size) })
          : "");
    };

    const paintCount = (): void => {
      const online = [...chosen].filter((id) => byId.get(id)?.online).length;
      count.textContent = chosen.size
        ? tr("已选 {p1} 人{p2}", {
            p1: String(chosen.size),
            p2: online < chosen.size ? tr("（{p1} 个离线）", { p1: String(chosen.size - online) }) : "",
          })
        : tr("还没选人");
      send.disabled = busy || chosen.size === 0;
      send.textContent = busy ? tr("发送中…") : tr("发送");
      const onlinePeople = [...byId.values()].filter((p) => p.online);
      allBtn.textContent =
        onlinePeople.length > 0 && onlinePeople.every((p) => chosen.has(p.nodeId)) ? tr("取消全选") : tr("全选在线");
      allBtn.disabled = busy || onlinePeople.length === 0;
      paintStats();
    };

    const paint = (): void => {
      const q = search.value.trim().toLowerCase();
      list.replaceChildren();
      rows = [];
      const visible = [...byId.values()].filter((p) => !q || `${p.nickname} ${p.hostname}`.toLowerCase().includes(q));
      if (!visible.length) {
        list.append(el("div", "empty", q ? tr("没有匹配的人") : tr("内网通里还没有人")));
        paintCount();
        return;
      }
      for (const person of visible) {
        const row = el("button", "ss-person");
        row.type = "button";
        row.dataset.node = person.nodeId;
        row.setAttribute("role", "checkbox");
        const check = el("span", "ss-check");
        const main = el("span", "ss-person-main");
        main.append(el("span", "ss-name", person.nickname), el("span", "ss-host", person.hostname));
        const tags = el("span", "ss-tags");
        if (person.nodeId === last) tags.append(el("span", "ss-tag", tr("上次")));
        tags.append(el("span", `ss-dot${person.online ? " on" : ""}`));
        tags.append(el("span", "ss-state", person.online ? tr("在线") : tr("离线")));
        row.append(check, main, tags);
        row.onclick = () => {
          if (busy) return;
          if (chosen.has(person.nodeId)) chosen.delete(person.nodeId);
          else chosen.add(person.nodeId);
          sync();
        };
        list.append(row);
        rows.push({ node: row, person });
      }
      sync();
    };

    const sync = (): void => {
      for (const { node, person } of rows) {
        const on = chosen.has(person.nodeId);
        node.classList.toggle("on", on);
        node.setAttribute("aria-checked", String(on));
      }
      paintCount();
    };

    search.oninput = paint;
    allBtn.onclick = () => {
      if (busy) return;
      const online = [...byId.values()].filter((p) => p.online);
      const all = online.length > 0 && online.every((p) => chosen.has(p.nodeId));
      for (const p of online) {
        if (all) chosen.delete(p.nodeId);
        else chosen.add(p.nodeId);
      }
      sync();
    };

    const setBusy = (value: boolean): void => {
      busy = value;
      search.disabled = value;
      for (const { node } of rows) node.disabled = value;
      send.disabled = value || chosen.size === 0;
      send.textContent = value ? tr("发送中…") : tr("发送");
      allBtn.disabled = value;
    };

    const paintResults = (data: ShareResult, targets: PeerPerson[]): void => {
      results.hidden = false;
      peopleBox.hidden = true;
      results.replaceChildren(el("div", "ss-section", tr("发送结果")));
      const byPeer = new Map((data.recipients ?? []).map((r) => [r.peer, r]));
      failed = [];
      let ok = 0;
      for (const person of targets) {
        const r = byPeer.get(person.nodeId);
        const line = el("div", "ss-result");
        const name = el("span", "ss-rname", person.nickname);
        if (r?.status === "sent") {
          ok++;
          line.append(name, el("span", "ss-rok", tr("已交给内网通")));
        } else if (r?.status === "queued") {
          ok++;
          line.append(name, el("span", "ss-rok", tr("已排队（离线）")));
        } else {
          failed.push(person.nodeId);
          line.append(name, el("span", "ss-rbad", tr("失败：{p1}", { p1: r?.error ?? tr("没有结果") })));
        }
        results.append(line);
      }
      const summaryLine = el(
        "div",
        "ss-rsum",
        ok === targets.length
          ? tr("已发给 {p1} 位好友；最终送达以内网通的回执为准。", { p1: String(ok) })
          : tr("{p1} 位成功，{p2} 位失败。", { p1: String(ok), p2: String(targets.length - ok) }),
      );
      results.append(summaryLine);
      if (failed.length && failed.length < targets.length) {
        const retry = el("button", "btn ghost", tr("只重试失败项"));
        retry.type = "button";
        retry.onclick = () => void run(failed.map((id) => byId.get(id)).filter((p): p is PeerPerson => Boolean(p)));
        results.append(retry);
      }
      send.textContent = tr("完成");
      send.disabled = false;
      send.onclick = () => this.host.sheet.close();
      cancel.hidden = true;
    };

    const run = async (targets: PeerPerson[]): Promise<void> => {
      if (busy || !targets.length) return;
      setBusy(true);
      err.textContent = "";
      results.hidden = true;
      peopleBox.hidden = false;
      try {
        const data = await json<ShareResult>("/api/peer/session-share/send", {
          method: "POST",
          body: JSON.stringify({ sessionId: session.id, peers: targets.map((p) => p.nodeId) }),
        });
        if (data.error) throw new Error(data.error);
        setBusy(false);
        const recipients = data.recipients ?? [];
        const ok = recipients.filter((r) => r.status !== "failed");
        const bad = recipients.filter((r) => r.status === "failed");
        if (bad.length === 0) localStorage.setItem(LAST_KEY, targets.at(-1)?.nodeId ?? "");
        if (bad.length === 0) {
          this.host.flashToast(tr("已发给 {p1} 位好友", { p1: String(ok.length) }), false, 3200);
          this.host.sheet.close();
          return;
        }
        paintResults(data, targets);
        this.host.flashToast(
          bad.length
            ? tr("已发给 {p1} 位，{p2} 位失败", { p1: String(ok.length), p2: String(bad.length) })
            : tr("已发给 {p1} 位好友", { p1: String(ok.length) }),
          bad.length > 0,
          4200,
        );
      } catch (e) {
        setBusy(false);
        err.textContent = tr("没有发出去：{p1}", { p1: errText(e) });
        this.host.flashToast(errText(e), true, 5000);
      }
    };

    send.onclick = () => {
      const targets = [...chosen].map((id) => byId.get(id)).filter((p): p is PeerPerson => Boolean(p));
      if (targets.length) this.host.act(() => void run(targets));
    };

    void peerPeople()
      .then((people) => {
        if (!this.host.sheet.isCurrent(back)) return;
        for (const p of people) byId.set(p.nodeId, p);
        paint();
      })
      .catch((e: Error) => {
        if (!this.host.sheet.isCurrent(back)) return;
        loading.textContent = tr("连不上内网通：{p1}", { p1: e.message });
        loading.classList.add("bad");
      });

    void json<{ stats: { messages: number; tools: number; bytes: number } }>(
      `/api/peer/session-share/stats?id=${encodeURIComponent(session.id)}`,
    )
      .then((data) => {
        if (!this.host.sheet.isCurrent(back)) return;
        statsBytes = data.stats.bytes;
        statsBase = tr("{p1} 条消息 · {p2} 次工具 · {p3}", {
          p1: String(data.stats.messages),
          p2: String(data.stats.tools),
          p3: sizeOf(data.stats.bytes),
        });
        paintCount();
      })
      .catch(() => {
        if (!this.host.sheet.isCurrent(back)) return;
        statsBase = tr("统计不可用");
        paintCount();
      });
  }
}
