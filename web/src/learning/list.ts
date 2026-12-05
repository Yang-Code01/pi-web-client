/**
 * 学习台列表页（#865）：一个大输入框 + 当前工作区已有的学习台。
 *
 * 一页只做四件事：开一个、点开已有的、删（点两下）、切存储位置；回收处是同一页上的一个抽屉。
 * 「另有一份在 X」只读看一眼 —— 切换存储位置不迁移数据（D507），所以另一份必须能被看见，
 * 但不能在这个视图里被改。
 *
 * 列表刷新是 stale-while-revalidate 的：点在排序 / 删除这些动作之后不先清空、不先变暗，
 * 拿到新数据才换（D316 那条规矩，列表页同样适用）。
 */
import { fmtRelative, tr } from "../i18n/index.ts";
import {
  createTopic,
  deleteTopic,
  listDeleted,
  listThoughts,
  listTopics,
  restoreTopic,
  saveQa,
  setLocation,
  type DeletedRow,
  type LearningLocation,
  type ThoughtRow,
  type TopicList as TopicListData,
  type TopicRow,
} from "./api.ts";
import { renderBlock } from "./blocks.ts";
import { button, el } from "./dom.ts";
import { keptViews } from "./thoughts.ts";

export interface ListHost {
  /** 当前工作区 key（归一化 cwd，主站经 `learning:init` 送进来）。 */
  ws(): string;
  /** 打开某个学习台；`readonly` 有值时是去看另一套根（只读）。 */
  open(slug: string, readonly?: LearningLocation): void;
  /** 换一个视图（只读看另一份 / 回到现在这份）—— 走地址，因为刷新后还得回到同一页。 */
  go(hash: string): void;
}

/** 两套根的名字。放在一处，免得三个地方各写一遍中文。 */
function whereName(location: LearningLocation): string {
  return location === "global" ? tr("全局一份") : tr("跟着工作区");
}

export class TopicList {
  private readonly root: HTMLElement;
  private readonly host: ListHost;

  private data: TopicListData | null = null;
  private error = "";
  private loading = true;
  private busy = false;

  /** 正在只读看另一套根时 != null（列表页不许在这个视图里改）。 */
  private readonly viewing: LearningLocation | null;
  private trashOpen = false;
  private trash: DeletedRow[] = [];
  /** 思维模型（#871）：当前这一级里被收进收藏的那几张图，跨学习台。 */
  private thoughts: ThoughtRow[] = [];
  /** 两下删除的第一下之后：记住是哪一行在等确认。 */
  private confirming: string | null = null;
  private settingsOpen = false;
  private note = "";
  /** 刚才那句「还没写」的提示是谁写的：一动手打字就该收掉。 */
  private emptyHint = false;

  private input!: HTMLInputElement;
  private banner!: HTMLElement;
  private noteBox!: HTMLElement;
  private rows!: HTMLElement;
  private locBtn!: HTMLButtonElement;
  private pop!: HTMLElement;
  private trashBtn!: HTMLButtonElement;

  /** 点面板外面收起「存储位置」那一栏（挂/摘都认这一个函数）。 */
  private readonly onOutside = (ev: PointerEvent): void => {
    if (!this.settingsOpen) return;
    const target = ev.target as Node | null;
    if (target && (this.pop.contains(target) || this.locBtn.contains(target))) return;
    this.settingsOpen = false;
    this.paint();
  };

  /** 换页（hash 变了）时由 main.ts 调：撤掉挂在 document 上的监听。 */
  dispose(): void {
    document.removeEventListener("pointerdown", this.onOutside);
  }

  constructor(root: HTMLElement, host: ListHost, viewing: LearningLocation | null = null) {
    this.root = root;
    this.host = host;
    this.viewing = viewing;
    this.build();
  }

  // ------------------------------------------------------------ 骨架（只建一次，打字不会丢焦点）

  private build(): void {
    const head = el("header", "ln-head");
    const title = el("h1", "ln-title", tr("Learning"));
    const acts = el("div", "ln-head-acts");
    this.trashBtn = button(tr("回收处"));
    this.trashBtn.onclick = () => {
      this.trashOpen = !this.trashOpen;
      this.settingsOpen = false;
      this.confirming = null;
      if (this.trashOpen) void this.loadTrash();
      else this.paint();
    };
    this.locBtn = button("");
    this.locBtn.setAttribute("aria-haspopup", "true");
    this.locBtn.onclick = () => {
      this.settingsOpen = !this.settingsOpen;
      this.paint();
    };
    acts.append(this.trashBtn, this.locBtn);
    head.append(title, acts);

    this.pop = el("div", "ln-pop");
    this.pop.hidden = true;
    for (const location of ["workspace", "global"] as LearningLocation[]) {
      const item = button(whereName(location), "ln-pop-item");
      item.dataset.location = location;
      item.onclick = () => void this.pickLocation(location);
      this.pop.append(item);
    }
    this.pop.append(el("p", "ln-pop-note", tr("切换不搬数据：原来那份还在原地，列表上会告诉你它在哪里。")));

    // 点外面收起：与主站的下拉同一个手感（主站那套挂在自己的 document 上，这个页面是另一个文档）。
    // 用字段存住：每次换页都会 new 一个 TopicList，匿名监听摘不掉，旧实例与它的 DOM 就永远活着。
    document.addEventListener("pointerdown", this.onOutside);

    const form = el("form", "ln-ask");
    this.input = el("input", "ln-input");
    this.input.type = "text";
    this.input.placeholder = tr("想学什么？");
    this.input.setAttribute("aria-label", tr("想学什么？"));
    const go = el("button", "ln-go", tr("开一个"));
    go.type = "submit";
    form.append(this.input, go);
    form.onsubmit = (ev) => {
      ev.preventDefault();
      void this.create();
    };
    // 空着点「开一个」以前什么都不发生 —— 看起来就是那颗按钮坏了。
    this.input.addEventListener("input", () => {
      if (!this.emptyHint || !this.input.value.trim()) return;
      this.emptyHint = false;
      this.note = "";
      this.paintNotes();
    });

    this.banner = el("div", "ln-banner");
    this.noteBox = el("div", "ln-notes");
    this.rows = el("div", "ln-rows");

    this.root.replaceChildren(head, this.pop, form, this.banner, this.noteBox, this.rows);
    this.paint();
  }

  // ------------------------------------------------------------ 取数

  mount(): void {
    void this.refresh();
  }

  private async refresh(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const [list, thoughts] = await Promise.all([
        listTopics({ ws: this.host.ws(), location: this.viewing ?? undefined }),
        // 收藏是「跨学习台」的：列表页最下面那一格不该只看当前这一份。
        listThoughts({ ws: this.host.ws() }).catch(() => ({ items: [] })),
      ]);
      this.data = list;
      this.thoughts = thoughts.items;
      this.error = "";
    } catch (err) {
      this.error = (err as Error).message;
    } finally {
      this.busy = false;
      this.loading = false;
      this.paint();
    }
  }

  private async loadTrash(): Promise<void> {
    try {
      this.trash = (await listDeleted({ ws: this.host.ws() })).items;
      this.error = "";
    } catch (err) {
      this.error = (err as Error).message;
    }
    this.paint();
  }

  private async create(): Promise<void> {
    const title = this.input.value.trim();
    if (this.busy) return;
    if (!title) {
      // 一个字没写时静默返回，用户只能看到「点了没反应」：把话说在这里，并把焦点送回输入框。
      this.emptyHint = true;
      this.note = tr("先写一句想学什么，再点「开一个」。");
      this.paintNotes();
      this.input.focus();
      return;
    }
    this.busy = true;
    this.emptyHint = false;
    this.note = tr("正在开一个学习台…");
    this.paint();
    try {
      const made = await createTopic({ ws: this.host.ws(), title });
      this.input.value = "";
      this.note = "";
      this.host.open(made.topic.slug);
    } catch (err) {
      this.note = (err as Error).message;
    } finally {
      this.busy = false;
      this.paint();
    }
  }

  private async pickLocation(location: LearningLocation): Promise<void> {
    this.settingsOpen = false;
    try {
      await setLocation(location);
      // 就地重取，不走地址：地址可能压根没变（本来就在 `#/`），`location.hash = "#/"` 不会触发
      // `hashchange`，页面就会停在旧的存储位置上（探针第一轮就这么红的）。
      await this.refresh();
    } catch (err) {
      this.note = (err as Error).message;
      this.paint();
    }
  }

  private async remove(slug: string): Promise<void> {
    try {
      await deleteTopic({ ws: this.host.ws(), slug });
      this.confirming = null;
      this.note = tr("已经挪进回收处，能从「回收处」改回来。");
      await this.refresh();
    } catch (err) {
      this.note = (err as Error).message;
      this.paint();
    }
  }

  private async restore(name: string): Promise<void> {
    try {
      await restoreTopic({ ws: this.host.ws(), name });
      await this.loadTrash();
      await this.refresh();
    } catch (err) {
      this.note = (err as Error).message;
      this.paint();
    }
  }

  // ------------------------------------------------------------ 画

  private paint(): void {
    this.paintHead();
    this.paintBanner();
    this.paintNotes();
    const nodes = this.trashOpen ? this.trashNodes() : this.rowNodes();
    // 回收处开着时不摆收藏：那是一个抽屉，抽屉里不该混进别的内容。
    if (!this.trashOpen && !this.viewing && this.thoughts.length) nodes.push(this.thoughtNodes());
    this.rows.replaceChildren(...nodes);
  }

  /** 思维模型那一格：每张被收的图一块，点一下回它所在的学习台，旁边一颗「取消收藏」。 */
  private thoughtNodes(): HTMLElement {
    const box = el("section", "ln-thoughts");
    box.append(el("p", "ln-section-cap", tr("思维模型")));
    const grid = el("div", "ln-thought-grid");
    let seq = 0;
    for (const item of this.thoughts) {
      for (const kept of keptViews(item.text, item.kept)) {
        seq += 1;
        const fig = el("figure", "ln-thought-fig");
        const body = renderBlock(kept.block, `th${seq}`);
        if (body) fig.append(body);
        const caption = el("figcaption", "ln-thought-cap", item.title);
        caption.title = tr("{title} · {p1}", { title: item.title, p1: fmtRelative(item.at) });
        fig.append(caption);
        const off = button(tr("取消收藏"), "ln-thought-off");
        off.title = tr("从思维模型里取消这一张");
        off.onclick = (ev) => {
          ev.stopPropagation();
          void this.unkeep(item, kept.index);
        };
        fig.append(off);
        fig.onclick = () => this.host.open(item.slug);
        grid.append(fig);
      }
    }
    box.append(grid);
    return box;
  }

  private async unkeep(item: ThoughtRow, index: number): Promise<void> {
    try {
      await saveQa({
        ws: this.host.ws(),
        slug: item.slug,
        id: item.qaId,
        kept: item.kept.filter((at) => at !== index),
      });
    } catch (err) {
      this.note = (err as Error).message;
      this.paint();
      return;
    }
    await this.refresh();
  }

  private paintHead(): void {
    const location = this.viewing ?? this.data?.location ?? "workspace";
    this.locBtn.textContent = tr("存储位置：{where}", { where: whereName(location) });
    this.locBtn.disabled = this.viewing !== null;
    this.trashBtn.classList.toggle("on", this.trashOpen);
    this.trashBtn.textContent = this.trashOpen ? tr("回到列表") : tr("回收处");
    this.pop.hidden = !this.settingsOpen;
    for (const item of this.pop.querySelectorAll<HTMLButtonElement>(".ln-pop-item")) {
      const on = item.dataset.location === location;
      item.classList.toggle("on", on);
      item.setAttribute("aria-pressed", String(on));
      item.disabled = this.viewing !== null;
    }
  }

  private paintBanner(): void {
    this.banner.replaceChildren();
    if (this.viewing) {
      const bar = el("div", "ln-note warn");
      bar.append(el("span", "", tr("只看不改：这是「{where}」那份", { where: whereName(this.viewing) })));
      const back = button(tr("回到现在用的这份"), "ln-link");
      back.onclick = () => this.host.go("#/");
      bar.append(back);
      this.banner.append(bar);
      return;
    }
    const other = this.data?.other;
    if (!other || other.count === 0) return;
    const bar = el("div", "ln-note");
    bar.append(
      el(
        "span",
        "",
        tr("另有一份在「{where}」，共 {n} 个学习台", { where: whereName(other.location), n: other.count }),
      ),
    );
    const look = button(tr("只读看一眼"), "ln-link");
    look.onclick = () => this.host.go(`#/o/${other.location}`);
    bar.append(look);
    this.banner.append(bar);
  }

  private paintNotes(): void {
    this.noteBox.replaceChildren();
    if (this.error) {
      const box = el("div", "ln-note err");
      box.append(el("span", "", tr("桥没有回话：{why}", { why: this.error })));
      const retry = button(tr("再试一次"), "ln-link");
      retry.onclick = () => void this.refresh();
      box.append(retry);
      this.noteBox.append(box);
      return;
    }
    if (this.note) this.noteBox.append(el("div", "ln-note", this.note));
  }

  private rowNodes(): HTMLElement[] {
    if (this.error) return [];
    if (this.loading) return [el("p", "ln-muted", tr("正在读取…"))];
    const topics = this.data?.topics ?? [];
    if (!topics.length) {
      return [
        el(
          "p",
          "ln-muted",
          this.viewing ? tr("这一份里还没有学习台。") : tr("还没有学习台 —— 在上面写一句想学什么，就有了。"),
        ),
      ];
    }
    return topics.map((row) => this.rowNode(row));
  }

  private rowNode(row: TopicRow): HTMLElement {
    const item = el("div", "ln-row");
    item.dataset.slug = row.slug;
    const hit = el("button", "ln-row-hit");
    hit.type = "button";
    hit.append(el("span", "ln-row-title", row.title));
    hit.append(el("span", "ln-row-sub", row.lastQuestion ?? row.asks));
    // 开题（#872）还在跑：先说这一句，问答数这会儿一定是 0，说出来只是噪声。
    const bits = row.preparing ? [tr("准备中…")] : [tr("{n} 个问答", { n: row.qaCount })];
    if (row.updatedAt) bits.push(fmtRelative(row.updatedAt));
    hit.append(el("span", "ln-row-meta", bits.join(" · ")));
    hit.onclick = () => this.host.open(row.slug);
    item.append(hit);

    if (!this.viewing) {
      const acts = el("div", "ln-row-acts");
      if (this.confirming === row.slug) {
        const sure = button(tr("删掉"), "ln-del on");
        sure.title = tr("挪进回收处，能改回来");
        sure.onclick = () => void this.remove(row.slug);
        const cancel = button(tr("取消"));
        cancel.onclick = () => {
          this.confirming = null;
          this.paint();
        };
        acts.append(sure, cancel);
      } else {
        const del = button(tr("删除"));
        del.onclick = () => {
          this.confirming = row.slug;
          this.paint();
        };
        acts.append(del);
      }
      item.append(acts);
    }
    return item;
  }

  private trashNodes(): HTMLElement[] {
    if (this.error) return [];
    if (!this.trash.length) return [el("p", "ln-muted", tr("回收处是空的。"))];
    return this.trash.map((row) => {
      const item = el("div", "ln-row");
      const body = el("div", "ln-row-hit");
      body.append(el("span", "ln-row-title", row.title));
      body.append(el("span", "ln-row-meta", tr("删于 {p1}", { p1: fmtRelative(row.deletedAt) })));
      item.append(body);
      const acts = el("div", "ln-row-acts");
      const back = button(tr("恢复"), "ln-restore");
      back.onclick = () => void this.restore(row.name);
      acts.append(back);
      item.append(acts);
      return item;
    });
  }
}
