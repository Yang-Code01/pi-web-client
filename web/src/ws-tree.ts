/**
 * 左栏会话树的手势：拖动 / 键盘挪动会话卡（落点线、跨工作区落下、排序回写 manage），
 * 以及工作区改名（树里行内改名、工作区标签上的浮动改名框、等桥回执再确认）。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `WsTreeHost` 里；
 * `dragId` / `dragPool` / `dropLine` / `dragScope` 也被会话列表和标签拖动读写，所以留在 App、经 Host 读写。
 */
import { buildTree, type TreeGroup } from "./tree.ts";
import { tr } from "./i18n/index.ts";
import { renameIntent, WS_NAME_MAX } from "./wsmanage.ts";
import { tabRenameBox } from "./wstabs.ts";
import { type ManageState, type SessionState, type WorkspaceState } from "./types.ts";
import { appZoom, markSurface, mountOverlay } from "./modal.ts";
import { createEl as el } from "./chat.ts";
import { type DropHit, hitTest, keyMovePlan, keyShiftIndex, moveTo, planDrop } from "./drag.ts";
import { armFocus, type PendingFocusState } from "./focusfollow.ts";

export interface WsTreeHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  dragId: string | null;
  dragPool: HTMLElement | null;
  readonly dragScope: { el: HTMLElement; group: string; head: string; item: string } | null;
  dropLine: HTMLElement | null;
  readonly els: Record<string, HTMLElement>;
  expandWs: (id: string) => void;
  readonly filter: string;
  flashToast: (text: string, bad: boolean, ms: number, token?: string, onUndo?: () => void) => void;
  manage: ManageState;
  matchesFilter: (s: SessionState) => boolean;
  pendingFocus: PendingFocusState;
  projectNameOf: (session: SessionState) => string;
  renderSessions: () => void;
  readonly sessions: SessionState[];
  readonly workspaces: WorkspaceState;
  readonly wsPopBody: HTMLElement | null;
  wsRenameDraft: string;
  wsRenameFocus: boolean;
  wsRenameId: string | null;
  /** WS 连接状态（"open" 才能发）。 */
  socketStatus(): string;
}

export class WsTree {
  private readonly host: WsTreeHost;

  constructor(host: WsTreeHost) {
    this.host = host;
  }

  /**
   * #277 横条标签改名：浮层挂在 body 上（不进标签槽，不撑高整行），这里只留组 id 与输入框。
   * `away` 是捕获阶段的 pointerdown：点浮层外面就等于提交。
   */
  private wsTabRename: { id: string; input: HTMLInputElement; away: (ev: PointerEvent) => void } | null = null;

  /** #277 桥不回声：发出改名后等下一份快照确认；名字没变回来就说一声（原值本来就没被改过）。 */
  private wsRenameAck: { id: string; name: string; timer: number } | null = null;

  private dragCleanup: (() => void) | null = null;

  startWsRename(id: string): void {
    this.host.wsRenameId = id;
    this.host.wsRenameDraft = this.host.workspaces.groups.find((g) => g.id === id)?.name ?? "";
    this.host.wsRenameFocus = true;
    // 收起的组里改不了名：先展开再画输入框。
    this.host.expandWs(id);
    this.host.renderSessions();
  }

  cancelWsRename(): void {
    this.host.wsRenameId = null;
    this.host.wsRenameDraft = "";
    this.host.renderSessions();
  }

  /** 提交组名：空串 = 恢复成目录名（桥那边存空，显示时由 buildTree 回落）。名字没变就一个字都不发。 */
  commitWsRename(): void {
    const id = this.host.wsRenameId;
    if (!id) return;
    const draft = this.host.wsRenameDraft;
    this.host.wsRenameId = null;
    this.host.wsRenameDraft = "";
    this.host.renderSessions();
    this.sendWsRename(id, draft);
  }

  /**
   * #277 左栏组头与横条浮层共用这一条改名提交：空串回落目录名、同名不发。
   *
   * 桥的 `ws.rename` 没有失败回执 —— 组不在了它只是不写、照样广播。页面这边能看见的拒绝有两种：
   * 发之前组已经没了，和发之后下一份快照里名字还是旧的。两种都提示并保留原值（页面从不先改名字，
   * 快照才是唯一来源）。等确认的那段时间里名字要是先被别的客户端改了，也算没存下。
   */
  private sendWsRename(id: string, draft: string): void {
    const group = this.host.workspaces.groups.find((g) => g.id === id);
    if (!group) {
      this.host.flashToast(tr("这个工作区不在了，名字没改"), true, 4000);
      return;
    }
    const next = renameIntent(group.name, draft);
    if (next == null) return;
    this.host.act(() => {
      if (this.host.socketStatus() !== "open") {
        this.host.flashToast(tr("改名没存下 · 还是原来的名字"), true, 4000);
        return;
      }
      this.expectWsRename(id, next);
      this.host.send({ type: "manage", action: "ws.rename", id, name: next });
    });
  }

  /** 发出改名后盯着下一份快照；1.5 秒还没见到新名字就按「桥没收下」处理。 */
  private expectWsRename(id: string, name: string): void {
    if (this.wsRenameAck) window.clearTimeout(this.wsRenameAck.timer);
    const timer = window.setTimeout(() => {
      const ack = this.wsRenameAck;
      if (!ack || ack.id !== id || ack.name !== name) return;
      this.wsRenameAck = null;
      const group = this.host.workspaces.groups.find((g) => g.id === id);
      if (!group) this.host.flashToast(tr("这个工作区不在了，名字没改"), true, 4000);
      else if (group.name !== name) this.host.flashToast(tr("改名没存下 · 还是原来的名字"), true, 4000);
    }, 1500);
    this.wsRenameAck = { id, name, timer };
  }

  /** 每份工作区快照都过一眼：名字对上了就撤销确认计时；组没了就当场提示。 */
  settleWsRename(): void {
    const ack = this.wsRenameAck;
    if (!ack) return;
    const group = this.host.workspaces.groups.find((g) => g.id === ack.id);
    if (!group) {
      window.clearTimeout(ack.timer);
      this.wsRenameAck = null;
      this.host.flashToast(tr("这个工作区不在了，名字没改"), true, 4000);
    } else if (group.name === ack.name) {
      window.clearTimeout(ack.timer);
      this.wsRenameAck = null;
    }
  }

  /**
   * #277 横条标签双击改名：浮层是挂进 #app 的 fixed 输入框，锚在标签的视口矩形上（`tabRenameBox()`），
   * 不插进 `.ws-tabs`，所以不会把整行撑高或推走；窄窗口由几何函数夹回视口。
   *
   * 双击非当前组时第一下只切组（见 `tab.onclick` 的两下判断），第二下才进编辑 ——
   * 浮层出现时组已经切过去了。
   */
  startWsTabRename(group: TreeGroup<SessionState>): void {
    this.cancelWsTabRename();
    const raw = this.host.workspaces.groups.find((g) => g.id === group.id)?.name ?? "";
    const input = markSurface(el("input", "rename-input ws-tab-rename-input") as HTMLInputElement, "paper");
    input.value = raw;
    // 还没起名的组：输入框留空，占位显示目录名，和左栏改名的手感一致。
    input.placeholder = group.name;
    input.spellcheck = false;
    input.autocomplete = "off";
    input.maxLength = WS_NAME_MAX;
    input.setAttribute("aria-label", tr("工作区名（留空就恢复成目录名）"));
    input.onkeydown = (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.commitWsTabRename();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        this.cancelWsTabRename();
      }
    };
    input.onblur = () => {
      if (this.wsTabRename?.input === input) this.commitWsTabRename();
    };
    const away = (ev: PointerEvent) => {
      if (ev.target === input) return;
      this.commitWsTabRename();
    };
    this.wsTabRename = { id: group.id, input, away };
    mountOverlay(input);
    // 捕获阶段：点标签 / 左栏 / 空白都先提交，再让那一下自己的点击继续走。
    document.addEventListener("pointerdown", away, true);
    this.placeWsTabRename();
    queueMicrotask(() => {
      input.focus();
      input.select();
    });
  }

  /** 只拆浮层，不提交（Esc / 组没了 / 换一颗标签时用）。 */
  cancelWsTabRename(): void {
    const st = this.wsTabRename;
    if (!st) return;
    this.wsTabRename = null;
    document.removeEventListener("pointerdown", st.away, true);
    st.input.remove();
  }

  /** Enter / 点别处 / 失焦：先拆浮层，再走和左栏同一条提交。 */
  private commitWsTabRename(): void {
    const st = this.wsTabRename;
    if (!st) return;
    const draft = st.input.value;
    this.cancelWsTabRename();
    this.sendWsRename(st.id, draft);
  }

  /** 标签重画 / 窗口缩放之后重新贴一次；组或标签没了就收起浮层，不拿旧坐标硬撑。 */
  placeWsTabRename(): void {
    const st = this.wsTabRename;
    if (!st) return;
    const tabs = this.host.els.wsTabs;
    const tab = tabs ? [...tabs.querySelectorAll<HTMLElement>(".ws-tab")].find((n) => n.dataset.ws === st.id) : null;
    if (!tab || !this.host.workspaces.groups.some((g) => g.id === st.id)) {
      this.cancelWsTabRename();
      return;
    }
    const box = tabRenameBox(tab.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
    // 挂进 #app 后要按 zoom 换算：`tabRenameBox()` 给的是视觉 px。
    const z = appZoom();
    st.input.style.left = `${box.left / z}px`;
    st.input.style.top = `${box.top / z}px`;
    st.input.style.width = `${box.width / z}px`;
  }

  private dragNode(id: string): HTMLElement | null {
    return this.host.els.sessList.querySelector<HTMLElement>(`.session-card[data-id="${id}"]`);
  }

  /** #99：拖动开始 —— 挂上「放回工程」落点 + Esc / 窗口失焦的清理。 */
  beginDrag(id: string): void {
    this.host.dragId = id;
    this.showPool(id);
    this.dragCleanup?.();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      // 拖动中的 Esc 只结束拖动，不往下传给弹层栈。
      ev.preventDefault();
      this.endDrag();
    };
    const onBlur = () => this.endDrag();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    this.dragCleanup = () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
      this.dragCleanup = null;
    };
  }

  /** 拖完 / 取消 / 失焦：高亮、落点、监听全清掉；dragId 归零后松手不再动作。 */
  endDrag(): void {
    this.host.dragId = null;
    this.clearDropLine();
    this.host.dragPool?.remove();
    this.host.dragPool = null;
    this.dragCleanup?.();
    for (const node of (this.host.dragScope?.el ?? this.host.els.sessList).querySelectorAll(".dragging"))
      node.classList.remove("dragging");
  }

  /** 「放回工程」：只在拖动时出现 —— 拖到它上面 = 删掉 override，回到 cwd 推导。 */
  showPool(id: string): void {
    if (this.host.dragPool) return;
    const session = this.host.sessions.find((s) => s.id === id);
    if (!session) return;
    const pool = el("div", "ws-pool");
    pool.append(el("span", "label", tr("放回工程")));
    const name = this.host.projectNameOf(session);
    pool.append(el("span", "sub", name ? tr("按 cwd 回到「{p1}」", { p1: name }) : tr("按 cwd 回到推导出来的组")));
    const host = this.dropScope().el;
    const archived = host.querySelector<HTMLElement>('.session-sec[data-sec="archived"]');
    if (archived) host.insertBefore(pool, archived);
    else host.append(pool);
    this.host.dragPool = pool;
  }

  /**
   * #98：拖动落点的「量尺」。默认是左栏那棵树；B 那张浮层开着时换成浮层 —— 组 / 段头 / 行的
   * 类名不同，但量出来的 `DropHit` 与真正的落点判定（`hitTest()`）是同一份。
   */
  private dropScope(): { el: HTMLElement; group: string; head: string; item: string } {
    return (
      this.host.dragScope ?? { el: this.host.els.sessList, group: ".ws-sec", head: ".ws-head", item: ".session-card" }
    );
  }

  /**
   * #102：拖拽的键盘等价。卡片上 Alt+←/→ 搬到相邻组（发 `ws.move`，与指针跨组拖同一条路、
   * 同一个 `planDrop()`），Alt+↑/↓ 组内换位（重排后发 `arrange`，与指针同组拖同一条路）。
   * 到了边界（第一组的 ←、末组的 →、组顶 / 组底）就不动也不发；焦点由 renderSessions
   * 末尾的 `consumePendingFocus()` 还给移动后的那张卡。
   */
  keyNudge(card: HTMLElement, ev: KeyboardEvent): void {
    const id = card.dataset.id ?? "";
    if (!id) return;
    const dir = ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : -1;
    const sideways = ev.key === "ArrowLeft" || ev.key === "ArrowRight";
    // 树序（buildTree 的输出序）就是组在左栏里的先后；现在开着浮层时卡片还没变，树还是那棵树。
    const tree = buildTree(this.host.sessions, this.host.manage, this.host.workspaces, this.host.filter);
    const wsIds = tree.groups.map((g) => g.id);
    if (sideways) {
      const plan = keyMovePlan(id, this.cardWs(id), wsIds, dir as -1 | 1);
      if (!plan) return;
      this.host.pendingFocus = armFocus("card", id);
      this.host.act(() => this.host.send({ type: "manage", action: "ws.move", ids: plan.ids, wsId: plan.wsId }));
      return;
    }
    // 组内重排：先算出目标位，够不着（顶 / 底）就别折腾 DOM。
    const section = card.closest<HTMLElement>(".ws-sec");
    const cards = section?.querySelectorAll<HTMLElement>(".session-card");
    if (!section || !cards) return;
    const ids = [...cards].map((n) => n.dataset.id ?? "");
    const at = ids.indexOf(id);
    const to = keyShiftIndex(at, dir as -1 | 1, ids.length);
    if (to == null) return;
    // 与指针同组拖同一套：moveTo 重排（这段 DOM 直接摆），再 commitArrangement() 读 DOM 发 arrange。
    const after = moveTo(ids, id, to);
    for (const otherId of after) {
      const other = Array.from(cards).find((n) => n.dataset.id === otherId);
      if (other) section.querySelector(".session-cards")?.append(other);
    }
    this.host.pendingFocus = armFocus("card", id);
    this.commitArrangement();
  }

  /** 一整块树（或浮层）接管 dragover / drop：落点判定交给 `hitTest()`（纯函数，单测在 `web/tests/drag-unit.mjs`）。 */
  wireTreeDrops(host: HTMLElement): void {
    host.ondragover = (ev) => {
      if (!this.host.dragId) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
      this.paintDrop(this.hitAt(ev.clientY, host), host);
    };
    host.ondragleave = (ev) => {
      if (!this.host.dragId) return;
      // 在组与卡片之间移动也会冒 dragleave：只有真的离开树才清高亮。
      const to = ev.relatedTarget as Node | null;
      if (to && host.contains(to)) return;
      this.clearDropLine();
    };
    host.ondrop = (ev) => this.onTreeDrop(ev, host);
  }

  private onTreeDrop(ev: DragEvent, host: HTMLElement): void {
    const id = this.host.dragId;
    if (!id) return;
    ev.preventDefault();
    ev.stopPropagation();
    const hit = this.hitAt(ev.clientY, host);
    const fromWs = this.cardWs(id);
    this.endDrag();
    if (!hit) return;
    const plan = planDrop(id, fromWs, hit);
    if (plan.action === "move" || plan.action === "restore") {
      // 跨组 / 放回工程都只发 ws.move：不重写 order，别的组的顺序一根手指都不碰。
      this.host.act(() => this.host.send({ type: "manage", action: "ws.move", ids: plan.ids, wsId: plan.wsId }));
      return;
    }
    const node = this.dragNode(id);
    const cards = node?.parentElement;
    if (!node || !cards) return;
    const nodes = new Map(
      [...cards.querySelectorAll<HTMLElement>(".session-card")].map((n) => [n.dataset.id ?? "", n]),
    );
    // 组内重排：按落点插进去，再把这一组的新顺序读出来交给 arrange。
    for (const otherId of moveTo([...nodes.keys()], id, plan.index)) {
      const other = nodes.get(otherId);
      if (other) cards.append(other);
    }
    this.commitArrangement();
  }

  private paintDrop(hit: DropHit | null, host: HTMLElement = this.host.els.sessList): void {
    if (!hit) {
      this.clearDropLine();
      return;
    }
    // 落点线挂在「用户正在拖的那块」里：树的线不能画到浮层上（坐标是两套）。
    if (this.host.dropLine && this.host.dropLine.parentElement !== host) this.clearDropLine();
    let line = this.host.dropLine;
    if (!line) {
      line = el("div", "drop-line");
      host.append(line);
      this.host.dropLine = line;
    }
    line.style.top = `${Math.round(hit.line - host.getBoundingClientRect().top)}px`;
    line.dataset.ws = hit.wsId;
    line.dataset.index = String(hit.index);
    line.dataset.pool = String(hit.pool);
    line.title = hit.pool ? tr("放回工程") : "";
    this.host.dragPool?.classList.toggle("over", hit.pool);
  }

  private clearDropLine(): void {
    this.host.dropLine?.remove();
    this.host.dropLine = null;
    this.host.dragPool?.classList.remove("over");
  }

  /** 量一遍树：组、组里可见卡片（剔除拖动源自己）、「放回工程」。 */
  private hitAt(clientY: number, host: HTMLElement = this.dropScope().el): DropHit | null {
    const scope = this.dropScope();
    const groups = [...host.querySelectorAll<HTMLElement>(scope.group)].map((sec) => {
      const box = sec.getBoundingClientRect();
      const head = sec.querySelector<HTMLElement>(scope.head);
      const items = [...sec.querySelectorAll<HTMLElement>(scope.item)]
        .filter((card) => card.dataset.id !== this.host.dragId)
        .map((card) => {
          const r = card.getBoundingClientRect();
          return { id: card.dataset.id ?? "", top: r.top, bottom: r.bottom };
        })
        .filter((item) => item.bottom > item.top); // 收起的组：卡片量出来是 0 高，不算落点
      return {
        wsId: sec.dataset.ws ?? "",
        top: box.top,
        bottom: box.bottom,
        contentTop: head ? head.getBoundingClientRect().bottom : box.top,
        items,
      };
    });
    const poolEl = host.querySelector<HTMLElement>(".ws-pool");
    const pool = poolEl ? poolEl.getBoundingClientRect() : null;
    return hitTest(clientY, groups, pool ? { top: pool.top, bottom: pool.bottom } : null);
  }

  private cardWs(id: string): string {
    // 拖的可能是浮层里那一行：树里同名卡片与它同属一个组，先找树，再退回浮层。
    const node =
      this.dragNode(id) ?? this.host.wsPopBody?.querySelector<HTMLElement>(`.ws-pop-item[data-id="${id}"]`) ?? null;
    return node?.closest<HTMLElement>(this.dropScope().group)?.dataset.ws ?? "";
  }

  /** Read pin/order straight off the DOM after a drop: the DOM is what the user just arranged. */
  private commitArrangement(): void {
    const pin: string[] = [];
    const order: string[] = [];
    // 卡片的顺序是树里的顺序；★ 位置决定它进 pin 还是 order（★ 只在组内生效）。
    for (const card of this.host.els.sessList.querySelectorAll<HTMLElement>(
      '.session-sec:not([data-sec="archived"]) .session-card',
    )) {
      const id = card.dataset.id;
      if (!id) continue;
      if (this.host.manage.pin.includes(id)) pin.push(id);
      else order.push(id);
    }
    // The DOM cannot say where the cards the filter hides belong; keep their slots behind the rest.
    for (const s of this.host.sessions) {
      if (this.host.manage.archived.includes(s.id) || !this.host.matchesFilter(s)) continue;
      if (pin.includes(s.id) || order.includes(s.id)) continue;
      if (this.host.manage.pin.includes(s.id)) pin.push(s.id);
      else order.push(s.id);
    }
    this.sendArrangement(pin, order);
  }

  sendArrangement(pin: string[], order: string[]): void {
    this.host.manage = { ...this.host.manage, pin, order };
    this.host.renderSessions();
    this.host.act(() => this.host.send({ type: "manage", action: "arrange", pin, order }));
  }
}
