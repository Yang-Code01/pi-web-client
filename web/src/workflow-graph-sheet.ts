/**
 * 工作流「说明 · 流程图」弹窗（D492）：查看 / 编辑一条流程，保存或删除走桥的 `workflows.save` / `workflows.delete`。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 1 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `WorkflowGraphHost` 里，
 * 编辑草稿（`workflowDraft`）跟着这个模块活，关掉弹窗再打开同一条流程，没保存的改动还在。
 */
import { createEl as el } from "./chat.ts";
import {
  normalizeSkill,
  stepNextIds,
  stepSkills,
  workflowProgress,
  type Workflow,
  type WorkflowProgress,
  type WorkflowState,
} from "./workflow.ts";
import { stepSources, workflowGraph } from "./workflow-graph.ts";
import {
  addNext,
  appendAfter,
  blankWorkflow,
  copyWorkflow,
  explicitNext,
  insertBetween,
  makeDefaultNext,
  plainWorkflow,
  removeNext,
  removeStep,
  updateStep,
  workflowProblems,
  type NewStep,
  type SourcedWorkflow,
  type WorkflowDraft,
} from "./workflow-edit.ts";
import type { SkillInfo } from "./types.ts";
import { tr } from "./i18n/index.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import type { SheetHost } from "./sheet-host.ts";

/** 桥对 `workflows.save` / `workflows.delete` 的回包（同一帧 `workflows` 里带的结果字段）。 */
export type WorkflowStoreReply = { saved?: unknown; error?: unknown };

export interface WorkflowGraphHost {
  sheet: SheetHost;
  send(msg: unknown): void;
  /** 写盘前先过 step-up（公网页面），过了才执行 `run`。 */
  act(run: () => void): void;
  currentId(): string | null;
  /** 当前会话的工作目录（没有就 undefined）。 */
  cwd(): string | undefined;
  skills(): SkillInfo[];
  /** 当前会话目录下有没有项目级流程文件（决定默认存到哪）。 */
  hasProjectStore(): boolean;
  workflowList(): SourcedWorkflow[];
  workflowFor(id: string): SourcedWorkflow;
  readWorkflowState(): WorkflowState;
  writeWorkflowState(state: WorkflowState): void;
  workflowEvidence(state: WorkflowState): Map<string, number>;
  /** 重画右栏队列里的工作流面板。 */
  renderQueue(): void;
}

/** 内置流程的文字是翻译键；自定义的是用户写的原文，不能再过 tr（`|`、`{}` 会被吃掉）。 */
export function wfT(workflow: Workflow, text: string): string {
  return (workflow as SourcedWorkflow).origin === "builtin" ? tr(text) : text;
}

/** 弹窗标题旁的来源徽标文字。 */
function wfBadgeText(current: SourcedWorkflow, fresh: boolean): string {
  if (fresh) return tr("新流程 · 未保存");
  if (current.overridesBuiltin)
    return current.origin === "global" ? tr("内置 · 已改（全局）") : tr("内置 · 已改（项目）");
  if (current.origin === "builtin") return tr("内置");
  return current.origin === "global" ? tr("全局") : tr("项目");
}

/** 流程图节点在当前路线上的状态：不在路线上 / 做完 / 当前 / 可跳过 / 未开始。 */
function wfNodeState(
  row: { done: boolean; optional?: boolean } | undefined,
  id: string,
  currentId: string | undefined,
): "off" | "done" | "cur" | "opt" | "todo" {
  if (!row) return "off";
  if (row.done) return "done";
  if (id === currentId) return "cur";
  if (row.optional) return "opt";
  return "todo";
}

export class WorkflowGraphSheet {
  private workflowDraft: WorkflowDraft | null = null;
  /** 流程图弹窗开着时接桥的回包（保存 / 删除的结果）。 */
  private onWorkflowStore: ((msg: WorkflowStoreReply) => void) | null = null;
  /** 「+」技能菜单开着时，技能清单晚到了就重画一遍。 */
  private wfSkillMenuFill: (() => void) | null = null;

  private readonly host: WorkflowGraphHost;

  constructor(host: WorkflowGraphHost) {
    this.host = host;
  }

  /** 桥回了 `workflows` 帧（或 step-up 过期把写操作丢了）：弹窗在等结果就交给它。 */
  storeReply(msg: WorkflowStoreReply): void {
    this.onWorkflowStore?.(msg);
  }

  /** 技能清单到了：「+」技能菜单开着就重画。 */
  skillsChanged(): void {
    this.wfSkillMenuFill?.();
  }

  /**
   * 「说明 · 流程图」：整条工作流的竖向节点图 + 右侧详情；「编辑」模式就地改流程（D492）。
   * 查看：蓝色实线是当前选择下要走的路，虚线是另一条可选的路；点节点看那一步的说明、来自与去向。
   * 编辑：连线中点的「+」插一步（选技能或空步骤），末尾步骤下面的「+」接一步，节点角上「×」删掉；
   * 右侧改名字、技能、说明、可跳过与去向。改内置流程 = 存一份同 id 的副本，「还原内置」删掉它。
   */
  open(workflowId: string, startMode: "view" | "edit" = "view"): void {
    type Draft = WorkflowDraft;
    let current: SourcedWorkflow = this.host.workflowFor(workflowId);
    let mode: "view" | "edit" = startMode;
    let selected: string | null = null;
    let menu: HTMLElement | null = null;
    let pending: "save" | "delete" | null = null;
    let error = "";

    const localized = (w: SourcedWorkflow): Workflow => {
      const plain = plainWorkflow(w);
      if (w.origin !== "builtin") return plain;
      return {
        ...plain,
        name: tr(w.name),
        summary: tr(w.summary),
        steps: plain.steps.map((s) => ({ ...s, label: tr(s.label), desc: tr(s.desc) })),
      };
    };
    const defaultScope = (w: SourcedWorkflow): "global" | "project" => {
      if (w.origin === "global") return "global";
      if (w.origin === "project" || this.host.hasProjectStore()) return "project";
      return "global";
    };
    const draft = (): Draft => {
      const kept = this.workflowDraft;
      if (kept && kept.baseId === current.id) return kept;
      const made: Draft = {
        baseId: current.id,
        draft: explicitNext(localized(current)),
        scope: defaultScope(current),
        dirty: false,
        fresh: false,
      };
      this.workflowDraft = made;
      return made;
    };
    const progressOf = (w: Workflow): WorkflowProgress => {
      const state = this.host.readWorkflowState();
      return workflowProgress(w, this.host.workflowEvidence(state), state.overrides[w.id], state.choices);
    };
    const takenIds = (): string[] => [
      ...this.host.workflowList().map((w) => w.id),
      ...(this.workflowDraft ? [this.workflowDraft.draft.id] : []),
    ];

    this.host.sheet.begin("display");
    const back = el("div", "sheet-back");
    const sheet = el("div", "sheet wf-graph-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", tr("说明 · 流程图"));

    const head = el("div", "sheet-head wf-graph-head");
    const title = el("div", "sheet-title wf-sheet-title");
    const titleText = el("span", "wf-g-title");
    const badge = el("span", "wf-g-badge");
    title.append(titleText, badge);
    const seg = el("div", "wf-seg wf-mode");
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", tr("查看或编辑"));
    const modeBtn = (value: "view" | "edit", label: string): HTMLButtonElement => {
      const button = el("button", "wf-next-btn", label) as HTMLButtonElement;
      button.type = "button";
      button.setAttribute("role", "radio");
      button.dataset.act = `wf-mode-${value}`;
      button.onclick = () => {
        if (mode === value) return;
        mode = value;
        selected = null;
        closeMenu();
        paint();
      };
      seg.append(button);
      return button;
    };
    const viewBtn = modeBtn("view", tr("查看"));
    const editBtn = modeBtn("edit", tr("编辑"));
    const hint = el("div", "wf-sheet-hint");
    const close = el("button", "btn ghost", tr("关闭")) as HTMLButtonElement;
    close.type = "button";
    close.onclick = () => this.host.sheet.close();
    head.append(title, seg, hint, close);

    const canvas = el("div", "wf-graph");
    const side = el("div", "wf-graph-side");
    const body = el("div", "wf-graph-body");
    body.append(canvas, side);
    const foot = el("div", "sheet-foot wf-graph-foot");
    sheet.append(head, body, foot);
    back.append(sheet);

    const closeMenu = (): void => {
      menu?.remove();
      menu = null;
      this.wfSkillMenuFill = null;
    };
    sheet.addEventListener("mousedown", (event) => {
      const target = event.target as Element | null;
      if (menu && target && !menu.contains(target) && !target.closest(".wf-g-plus")) closeMenu();
    });
    sheet.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && menu) {
          event.stopPropagation();
          closeMenu();
        }
      },
      true,
    );

    const mutate = (
      next: Workflow,
      repaint: { graph?: boolean; side?: boolean } = { graph: true, side: true },
    ): void => {
      const d = draft();
      d.draft = next;
      d.dirty = true;
      error = "";
      if (selected && !next.steps.some((s) => s.id === selected)) selected = null;
      if (repaint.graph) paintGraph();
      if (repaint.side) paintSide();
      paintFoot();
    };

    /** 「+」弹出的技能菜单：搜索 + 已装的技能 + 空步骤。挂在画布上，跟着画布滚。 */
    const openMenu = (stage: HTMLElement, x: number, y: number, pick: (step: NewStep) => void): void => {
      closeMenu();
      if (!this.host.skills().length && this.host.currentId())
        this.host.send({ type: "skills", sessionId: this.host.currentId() });
      const box = el("div", "wf-skill-menu");
      box.dataset.macSurface = "menu";
      const stageWidth = stage.offsetWidth;
      box.style.left = `${Math.max(4, Math.min(x - 120, stageWidth - 244))}px`;
      box.style.top = `${y + 14}px`;
      const search = el("input", "wf-skill-search") as HTMLInputElement;
      search.type = "search";
      search.placeholder = tr("搜索技能…");
      search.setAttribute("aria-label", tr("搜索技能…"));
      const list = el("div", "wf-skill-list");
      list.setAttribute("role", "listbox");
      const item = (name: string, sub: string, cls: string, onPick: () => void): HTMLButtonElement => {
        const button = el("button", `wf-skill-item ${cls}`) as HTMLButtonElement;
        button.type = "button";
        button.setAttribute("role", "option");
        button.append(el("span", "wf-skill-name", name));
        if (sub) button.append(el("span", "wf-skill-sub", sub));
        button.onclick = () => {
          closeMenu();
          onPick();
        };
        return button;
      };
      const fill = (): void => {
        const q = search.value.trim().toLowerCase();
        list.replaceChildren(
          item(tr("空步骤"), tr("不绑技能，自己写说明"), "blank", () => pick({ label: tr("新步骤") })),
        );
        const skills = this.host
          .skills()
          .filter((s) => !q || s.name.toLowerCase().includes(q) || (s.description ?? "").toLowerCase().includes(q))
          .slice(0, 80);
        if (skills.length) list.append(el("div", "wf-skill-group", tr("已装的技能")));
        for (const s of skills) {
          list.append(
            item(s.name, s.description ?? "", "skill", () =>
              pick({ label: normalizeSkill(s.name), skill: normalizeSkill(s.name), desc: s.description ?? "" }),
            ),
          );
        }
        if (!skills.length)
          list.append(
            el("div", "wf-skill-empty", this.host.skills().length ? tr("没有匹配的技能") : tr("正在读取技能…")),
          );
      };
      search.oninput = fill;
      search.onkeydown = (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          (list.querySelector(".wf-skill-item.skill") as HTMLButtonElement | null)?.click();
        }
      };
      fill();
      box.append(search, list);
      stage.append(box);
      menu = box;
      this.wfSkillMenuFill = fill;
      search.focus();
    };

    const paintGraph = (): void => {
      closeMenu();
      const editing = mode === "edit";
      const workflow: Workflow = editing ? draft().draft : current;
      const t = (text: string): string => (editing ? text : wfT(current, text));
      const progress = editing ? null : progressOf(current);
      const route = progress?.steps.map((row) => row.step.id) ?? [];
      const rowOf = new Map(progress?.steps.map((row) => [row.step.id, row]) ?? []);
      const currentId = progress && progress.current >= 0 ? progress.steps[progress.current]?.step.id : undefined;
      const graph = workflowGraph(workflow);

      const W = 132,
        H = 44,
        GX = 24,
        GY = editing ? 30 : 22,
        PAD = 20;
      const lanes = graph.edges.reduce((max, edge) => Math.max(max, edge.lane), 0);
      const laneSpace = lanes ? 16 + lanes * 12 : 0;
      const rowWidth = graph.breadth * (W + GX) - GX;
      const gw = PAD * 2 + laneSpace + rowWidth;
      const gh = PAD * 2 + graph.depth * (H + GY) - GY + (editing ? 36 : 0);
      const centerX = PAD + laneSpace + rowWidth / 2;
      const pos = new Map(
        graph.nodes.map((node) => [
          node.id,
          {
            x: centerX - W / 2 + (node.col - (node.width - 1) / 2) * (W + GX),
            y: PAD + node.depth * (H + GY),
          },
        ]),
      );
      const minX = Math.min(...[...pos.values()].map((p) => p.x));

      const stage = el("div", "wf-graph-stage");
      stage.style.width = `${gw}px`;
      stage.style.height = `${gh}px`;
      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("width", String(gw));
      svg.setAttribute("height", String(gh));
      svg.setAttribute("aria-hidden", "true");
      const defs = document.createElementNS(svgNS, "defs");
      for (const [id, cls] of [
        ["wfg-arr", "wf-g-tip"],
        ["wfg-arr-on", "wf-g-tip on"],
      ] as const) {
        const marker = document.createElementNS(svgNS, "marker");
        for (const [k, v] of Object.entries({
          id,
          viewBox: "0 0 8 8",
          refX: "7",
          refY: "4",
          markerWidth: "7",
          markerHeight: "7",
          orient: "auto",
        }))
          marker.setAttribute(k, v);
        const tip = document.createElementNS(svgNS, "path");
        tip.setAttribute("d", "M0 0 8 4 0 8z");
        tip.setAttribute("class", cls);
        marker.append(tip);
        defs.append(marker);
      }
      svg.append(defs);
      const plus = (x: number, y: number, act: string, label: string, onPick: (step: NewStep) => void): void => {
        const button = el("button", "wf-g-plus", "+") as HTMLButtonElement;
        button.type = "button";
        button.dataset.act = act;
        button.title = label;
        button.setAttribute("aria-label", label);
        button.style.left = `${x - 9}px`;
        button.style.top = `${y - 9}px`;
        button.onclick = () => (menu ? closeMenu() : openMenu(stage, x, y, onPick));
        stage.append(button);
      };
      for (const edge of graph.edges) {
        const a = pos.get(edge.from)!,
          b = pos.get(edge.to)!;
        const fromAt = route.indexOf(edge.from);
        const on = !editing && fromAt >= 0 && route[fromAt + 1] === edge.to;
        const path = document.createElementNS(svgNS, "path");
        let mid: [number, number];
        if (edge.skip) {
          // 跨层的边走左侧通道，不压在中间的节点上；通道号越大越靠外。
          const lx = minX - 10 - edge.lane * 12;
          const y1 = a.y + H / 2,
            y2 = b.y + H / 2;
          path.setAttribute(
            "d",
            `M${a.x} ${y1} Q${lx} ${y1} ${lx} ${y1 + 12} L${lx} ${y2 - 12} Q${lx} ${y2} ${b.x - 2} ${y2}`,
          );
          mid = [lx, (y1 + y2) / 2];
        } else {
          const x1 = a.x + W / 2,
            y1 = a.y + H,
            x2 = b.x + W / 2,
            y2 = b.y - 2,
            my = (y1 + y2) / 2;
          path.setAttribute("d", `M${x1} ${y1} C${x1} ${my} ${x2} ${my} ${x2} ${y2}`);
          mid = [(x1 + x2) / 2, my];
        }
        path.setAttribute("class", `wf-g-edge${on ? " on" : ""}${editing ? " edit" : ""}`);
        path.setAttribute("marker-end", on ? "url(#wfg-arr-on)" : "url(#wfg-arr)");
        path.dataset.edge = `${edge.from}>${edge.to}`;
        svg.append(path);
        if (editing) {
          plus(mid[0], mid[1], `wf-plus-${edge.from}>${edge.to}`, tr("在这里插一步"), (step) => {
            const out = insertBetween(draft().draft, edge.from, edge.to, step);
            selected = out.id;
            mutate(out.workflow);
          });
        }
      }
      stage.prepend(svg);

      const buttons = new Map<string, HTMLButtonElement>();
      for (const node of graph.nodes) {
        const step = workflow.steps.find((s) => s.id === node.id)!;
        const p = pos.get(node.id)!;
        const row = rowOf.get(node.id);
        const state = editing ? "todo" : wfNodeState(row, node.id, currentId);
        const button = el(
          "button",
          `wf-g-node ${state}${step.optional ? " optional" : ""}${selected === node.id ? " sel" : ""}`,
        ) as HTMLButtonElement;
        button.type = "button";
        button.dataset.step = node.id;
        button.style.left = `${p.x}px`;
        button.style.top = `${p.y}px`;
        button.style.width = `${W}px`;
        button.style.height = `${H}px`;
        const name = el("span", "wf-g-label");
        if (row?.done) name.append(el("span", "wf-g-check", "✓"));
        name.append(t(step.label) || tr("（未命名）"));
        button.append(name, el("span", "wf-g-skill", stepSkills(step).join(" · ") || (editing ? tr("无技能") : "")));
        button.onclick = () => {
          selected = node.id;
          for (const [key, other] of buttons) other.classList.toggle("sel", key === node.id);
          paintSide();
        };
        buttons.set(node.id, button);
        stage.append(button);
        if (editing && workflow.steps.length > 1) {
          const del = el("button", "wf-g-del", "×") as HTMLButtonElement;
          del.type = "button";
          del.dataset.act = `wf-del-${node.id}`;
          del.title = tr("删掉这一步");
          del.setAttribute("aria-label", tr("删掉这一步"));
          del.style.left = `${p.x + W - 9}px`;
          del.style.top = `${p.y - 7}px`;
          del.onclick = () => mutate(removeStep(draft().draft, node.id));
          stage.append(del);
        }
        if (editing && !stepNextIds(workflow, step).length) {
          plus(p.x + W / 2, p.y + H + 20, `wf-plus-after-${node.id}`, tr("在后面接一步"), (next) => {
            const out = appendAfter(draft().draft, node.id, next);
            selected = out.id;
            mutate(out.workflow);
          });
        }
      }
      if (!editing && !selected) selected = currentId ?? workflow.steps[0]?.id ?? null;
      if (selected) buttons.get(selected)?.classList.add("sel");
      const keep = { left: canvas.scrollLeft, top: canvas.scrollTop };
      canvas.replaceChildren(stage);
      canvas.scrollLeft = keep.left;
      canvas.scrollTop = keep.top;
    };

    const field = (label: string, control: HTMLElement, note?: string): HTMLElement => {
      const box = el("label", "wf-field");
      box.append(el("span", "wf-field-label", label), control);
      if (note) box.append(el("span", "wf-field-note", note));
      return box;
    };
    const popup = (select: HTMLSelectElement): HTMLElement => {
      const wrap = el("div", "wf-picker wf-popup");
      select.classList.add("wf-select");
      wrap.append(select, el("span", "wf-caret"));
      return wrap;
    };
    const option = (value: string, text: string, on = false): HTMLOptionElement => {
      const o = el("option", "", text) as HTMLOptionElement;
      o.value = value;
      o.selected = on;
      return o;
    };

    const paintSide = (): void => {
      side.replaceChildren();
      if (mode === "view") {
        const workflow = current;
        const t = (text: string): string => wfT(current, text);
        const progress = progressOf(workflow);
        const rowOf = new Map(progress.steps.map((row) => [row.step.id, row]));
        const currentId = progress.current >= 0 ? progress.steps[progress.current]?.step.id : undefined;
        const labelOf = (id: string): string => t(workflow.steps.find((s) => s.id === id)?.label ?? id);
        const step = workflow.steps.find((s) => s.id === selected) ?? workflow.steps[0];
        const detail = el("div", "wf-g-detail");
        if (step) {
          const info = el("dl", "wf-g-info");
          const rowInfo = (label: string, value: string): void => {
            info.append(el("dt", "", label), el("dd", "", value));
          };
          const skills = stepSkills(step);
          if (skills.length) rowInfo(tr("技能"), skills.join(" · "));
          const row = rowOf.get(step.id);
          const stateLabel = {
            off: tr("不在当前路线上"),
            done: tr("已完成"),
            cur: tr("当前步"),
            opt: tr("可跳过"),
            todo: tr("未开始"),
          };
          rowInfo(tr("状态"), stateLabel[wfNodeState(row, step.id, currentId)]);
          const sources = stepSources(workflow, step.id);
          rowInfo(tr("来自"), sources.length ? sources.map(labelOf).join(tr("、")) : tr("起点"));
          const nexts = stepNextIds(workflow, step);
          rowInfo(
            tr("去向"),
            nexts.length
              ? nexts
                  .map((n, i) => (i === 0 && nexts.length > 1 ? tr("{p1}（默认）", { p1: labelOf(n) }) : labelOf(n)))
                  .join(tr("、"))
              : tr("终点"),
          );
          detail.append(el("div", "wf-g-name", t(step.label)), el("div", "wf-g-desc", t(step.desc)), info);
        }
        const forks = workflow.steps.filter((s) => stepNextIds(workflow, s).length > 1).map((s) => t(s.label));
        const about = el("div", "wf-g-about");
        about.append(
          el("p", "", t(workflow.summary)),
          el("p", "", tr("每一步对应一个技能：右栏按会话里真的跑过的技能自动打勾，也可以手动点圆点改。")),
        );
        if (forks.length) {
          about.append(
            el(
              "p",
              "",
              tr("带分叉的步骤（{p1}）后面可以走不同的路；选哪条只影响后面的步数，已完成的不会丢。", {
                p1: forks.join(tr("、")),
              }),
            ),
          );
        }
        const legend = el("div", "wf-g-legend");
        for (const [cls, label] of [
          ["done", tr("已完成")],
          ["cur", tr("当前")],
          ["opt", tr("可跳过")],
          ["off", tr("不在当前路线")],
        ] as const) {
          const key = el("span", "wf-g-key");
          key.append(el("i", `wf-g-swatch ${cls}`), el("span", "", label));
          legend.append(key);
        }
        about.append(legend);
        side.append(detail, about);
        return;
      }

      // ---- 编辑：上面是整条流程的名字与简介，下面是选中那一步的检查器。
      const d = draft();
      const flow = el("section", "wf-ed-sec");
      flow.append(el("div", "wf-ed-title", tr("流程")));
      const name = el("input", "wf-input") as HTMLInputElement;
      name.value = d.draft.name;
      name.dataset.act = "wf-ed-name";
      name.oninput = () => {
        mutate({ ...draft().draft, name: name.value }, {});
        titleText.textContent = name.value || tr("（未命名）");
      };
      const summary = el("textarea", "wf-input") as HTMLTextAreaElement;
      summary.rows = 2;
      summary.value = d.draft.summary;
      summary.oninput = () => mutate({ ...draft().draft, summary: summary.value }, {});
      flow.append(field(tr("名称"), name), field(tr("简介"), summary));
      side.append(flow);

      const stepBox = el("section", "wf-ed-sec");
      const step = d.draft.steps.find((s) => s.id === selected);
      if (!step) {
        stepBox.append(
          el("div", "wf-ed-title", tr("这一步")),
          el("div", "wf-ed-empty", tr("点图里的步骤来编辑；点连线上的「+」插一步，节点右上角的「×」删掉。")),
        );
        side.append(stepBox);
        return;
      }
      stepBox.append(el("div", "wf-ed-title", tr("这一步")));
      const label = el("input", "wf-input") as HTMLInputElement;
      label.value = step.label;
      label.dataset.act = "wf-ed-label";
      label.oninput = () => mutate(updateStep(draft().draft, step.id, { label: label.value }), { graph: true });

      const skill = el("select") as HTMLSelectElement;
      skill.dataset.act = "wf-ed-skill";
      skill.append(option("", tr("（不绑技能）"), !step.skill));
      const names = [
        ...new Set(
          this.host
            .skills()
            .map((s) => normalizeSkill(s.name))
            .filter(Boolean),
        ),
      ];
      if (step.skill && !names.includes(step.skill)) names.unshift(step.skill);
      for (const n of names) skill.append(option(n, n, n === step.skill));
      skill.onchange = () =>
        mutate(updateStep(draft().draft, step.id, { skill: skill.value || undefined }), { graph: true });

      const desc = el("textarea", "wf-input") as HTMLTextAreaElement;
      desc.rows = 3;
      desc.value = step.desc;
      desc.oninput = () => mutate(updateStep(draft().draft, step.id, { desc: desc.value }), {});

      const opt = el("label", "wf-switch-row");
      const optInput = el("input", "wf-switch") as HTMLInputElement;
      optInput.type = "checkbox";
      optInput.setAttribute("role", "switch");
      optInput.checked = !!step.optional;
      optInput.onchange = () =>
        mutate(updateStep(draft().draft, step.id, { optional: optInput.checked }), { graph: true });
      opt.append(el("span", "", tr("可跳过（不算进步数）")), optInput);

      stepBox.append(field(tr("步骤名"), label), field(tr("用哪个技能"), popup(skill)), field(tr("说明"), desc), opt);

      // 去向：第一条是默认路线；点别的设为默认，× 去掉，下拉加一条分叉。
      const nexts = stepNextIds(d.draft, step);
      const nextBox = el("div", "wf-ed-nexts");
      nextBox.append(el("span", "wf-field-label", tr("接下来去哪")));
      const chips = el("div", "wf-ed-chips");
      nexts.forEach((id, i) => {
        const target = d.draft.steps.find((s) => s.id === id);
        const chip = el("div", `wf-ed-chip${i === 0 ? " primary" : ""}`);
        const main = el("button", "wf-ed-chip-main") as HTMLButtonElement;
        main.type = "button";
        main.append(el("span", "", target?.label || id));
        if (i === 0 && nexts.length > 1) main.append(el("span", "wf-ed-chip-tag", tr("默认")));
        main.title = i === 0 ? tr("默认路线") : tr("设为默认");
        main.disabled = i === 0;
        main.onclick = () => mutate(makeDefaultNext(draft().draft, step.id, id));
        const x = el("button", "wf-ed-chip-x", "×") as HTMLButtonElement;
        x.type = "button";
        x.title = tr("去掉这条去向");
        x.setAttribute("aria-label", tr("去掉这条去向"));
        x.onclick = () => mutate(removeNext(draft().draft, step.id, id));
        chip.append(main, x);
        chips.append(chip);
      });
      if (!nexts.length) chips.append(el("span", "wf-ed-empty", tr("没有去向：这是终点。")));
      const candidates = d.draft.steps.filter((s) => s.id !== step.id && !nexts.includes(s.id));
      nextBox.append(chips);
      if (candidates.length) {
        const add = el("select") as HTMLSelectElement;
        add.dataset.act = "wf-ed-addnext";
        add.append(option("", nexts.length ? tr("加一条去向（分叉）…") : tr("接到…"), true));
        for (const s of candidates) add.append(option(s.id, s.label || s.id));
        add.onchange = () => {
          if (add.value) mutate(addNext(draft().draft, step.id, add.value));
        };
        nextBox.append(popup(add));
      }
      stepBox.append(nextBox);

      const remove = el("button", "wf-btn danger", tr("删掉这一步")) as HTMLButtonElement;
      remove.type = "button";
      remove.disabled = d.draft.steps.length <= 1;
      remove.onclick = () => mutate(removeStep(draft().draft, step.id));
      stepBox.append(remove);
      side.append(stepBox);
    };

    const paintFoot = (): void => {
      foot.hidden = mode !== "edit";
      foot.replaceChildren();
      if (mode !== "edit") return;
      const d = draft();
      const left = el("div", "wf-foot-left");
      const copy = el("button", "wf-btn", tr("复制为新流程")) as HTMLButtonElement;
      copy.type = "button";
      copy.dataset.act = "wf-copy";
      copy.onclick = () =>
        startFresh(copyWorkflow(draft().draft, tr("{p1} 副本", { p1: draft().draft.name }), takenIds()));
      const blank = el("button", "wf-btn", tr("新建空白流程")) as HTMLButtonElement;
      blank.type = "button";
      blank.dataset.act = "wf-blank";
      blank.onclick = () => startFresh(blankWorkflow(tr("新流程"), tr("第一步"), takenIds()));
      left.append(copy, blank);
      if (!d.fresh && current.overridesBuiltin) {
        const restore = el("button", "wf-btn", tr("还原内置")) as HTMLButtonElement;
        restore.type = "button";
        restore.dataset.act = "wf-restore";
        restore.onclick = () => {
          if (
            !window.confirm(
              tr("删掉改过的这一份，回到内置的「{p1}」？", { p1: tr(this.host.workflowFor(current.id).name) }),
            )
          )
            return;
          send("delete", current.origin === "global" ? "global" : "project");
        };
        left.append(restore);
      } else if (!d.fresh && current.origin !== "builtin") {
        const del = el("button", "wf-btn danger", tr("删除流程")) as HTMLButtonElement;
        del.type = "button";
        del.dataset.act = "wf-delete";
        del.onclick = () => {
          if (!window.confirm(tr("删除「{p1}」？文件会从磁盘上删掉。", { p1: current.name }))) return;
          send("delete", current.origin === "global" ? "global" : "project");
        };
        left.append(del);
      }

      const right = el("div", "wf-foot-right");
      const problems = workflowProblems(d.draft).map(
        (p) => ({ name: tr("流程要有名字"), steps: tr("至少要有一步"), label: tr("每一步都要有名字") })[p],
      );
      const note = el("span", "wf-foot-note", error || problems[0] || (d.dirty ? tr("有改动未保存") : ""));
      if (error) note.classList.add("err");
      const scope = el("select") as HTMLSelectElement;
      scope.dataset.act = "wf-scope";
      scope.setAttribute("aria-label", tr("保存位置"));
      const hasProject = this.host.hasProjectStore();
      const proj = option("project", tr("存到项目（.pi/workflows）"), d.scope === "project");
      proj.disabled = !hasProject;
      scope.append(proj, option("global", tr("存到全局（所有项目）"), d.scope === "global" || !hasProject));
      scope.onchange = () => {
        draft().scope = scope.value === "global" ? "global" : "project";
      };
      if (!hasProject) d.scope = "global";
      const discard = el("button", "wf-btn", tr("放弃改动")) as HTMLButtonElement;
      discard.type = "button";
      discard.hidden = !d.dirty && !d.fresh;
      discard.onclick = () => {
        this.workflowDraft = null;
        if (d.fresh) current = this.host.workflowFor(this.host.readWorkflowState().selected);
        selected = null;
        error = "";
        paint();
      };
      const save = el("button", "wf-btn primary", pending === "save" ? tr("保存中…") : tr("保存")) as HTMLButtonElement;
      save.type = "button";
      save.dataset.act = "wf-save";
      save.disabled = !!pending || problems.length > 0 || (!d.dirty && !d.fresh);
      save.onclick = () => send("save", draft().scope);
      right.append(note, popup(scope), discard, save);
      foot.append(left, right);
    };

    const startFresh = (workflow: Workflow): void => {
      const scope = this.host.hasProjectStore() ? "project" : "global";
      current = { ...workflow, origin: scope, overridesBuiltin: false };
      this.workflowDraft = { baseId: workflow.id, draft: workflow, scope, dirty: true, fresh: true };
      selected = workflow.steps[0]?.id ?? null;
      error = "";
      paint();
    };

    const send = (kind: "save" | "delete", scope: "global" | "project"): void => {
      const sessionId = this.host.currentId();
      if (!sessionId) return;
      // 写盘：公网页面要先过 step-up（桥端同样拦）；排在验证框后面，过了才真发、才进 pending。
      const payload = kind === "save" ? { workflow: plainWorkflow(draft().draft) } : { id: current.id };
      this.host.act(() => {
        if (!this.host.sheet.isCurrent(back)) return;
        pending = kind;
        error = "";
        const base = { sessionId, scope, ...(this.host.cwd() ? { cwd: this.host.cwd() } : {}) };
        this.host.send({ type: kind === "save" ? "workflows.save" : "workflows.delete", ...base, ...payload });
        paintFoot();
      });
    };

    this.onWorkflowStore = (msg) => {
      if (!this.host.sheet.isCurrent(back)) {
        this.onWorkflowStore = null;
        return;
      }
      if (!pending) return;
      const was = pending;
      pending = null;
      if (msg.error) {
        error = String(msg.error);
        paintFoot();
        return;
      }
      const wasCustom = current.origin !== "builtin" && !current.overridesBuiltin;
      this.workflowDraft = null;
      selected = null;
      let id = current.id;
      if (was === "save" && typeof msg.saved === "string") id = msg.saved;
      if (was === "delete" && wasCustom) id = this.host.workflowList()[0]!.id;
      current = this.host.workflowFor(id);
      mode = "view";
      this.host.writeWorkflowState({ ...this.host.readWorkflowState(), selected: current.id });
      this.host.renderQueue();
      paint();
    };

    const paint = (): void => {
      const d = mode === "edit" ? draft() : null;
      const fresh = d?.fresh === true;
      titleText.textContent = d ? d.draft.name || tr("（未命名）") : wfT(current, current.name);
      badge.textContent = wfBadgeText(current, fresh);
      let origin: string = current.origin;
      if (current.overridesBuiltin) origin = "modified";
      if (fresh) origin = "fresh";
      badge.dataset.origin = origin;
      viewBtn.classList.toggle("on", mode === "view");
      editBtn.classList.toggle("on", mode === "edit");
      viewBtn.setAttribute("aria-checked", String(mode === "view"));
      editBtn.setAttribute("aria-checked", String(mode === "edit"));
      viewBtn.disabled = fresh;
      let hintText = tr("蓝色实线 = 当前路线；虚线 = 可选的另一条路。点节点看说明。");
      if (mode === "edit" && current.origin === "builtin" && !fresh)
        hintText = tr("改内置流程会存成同名的一份，随时能还原。点连线上的「+」插一步。");
      else if (mode === "edit") hintText = tr("点连线上的「+」插一步；点步骤在右边改。");
      hint.textContent = hintText;
      sheet.classList.toggle("editing", mode === "edit");
      paintGraph();
      paintSide();
      paintFoot();
    };

    paint();
    attachWindowGeom("workflow-graph", { back, panel: sheet, min: [560, 420] });
    this.host.sheet.mount(back);
  }
}
