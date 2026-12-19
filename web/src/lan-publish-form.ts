/**
 * 局域网市场的「发布到局域网市场」表单（D248），从 `ext-manager.ts` 搬出来（D498 行数棘轮）。
 *
 * 这里只有 DOM：状态在 `ExtManager.lanPublish`，提交也在那边（`submitLanPublish`）。
 * 搬出来的理由与 `lan-market-filter.ts` 一样 —— `ext-manager.ts` 只许变小，而市场这一块还在长。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { pushEscLayer } from "./modal.ts";
import type { LanMarketSource } from "./ext-manager.ts";
import type { LanGitConfigView } from "./market-git-settings.ts";

export interface LanPublishState {
  kind: "installed" | "git";
  source: string;
  id: string;
  name: string;
  category: string;
  description: string;
  version: number;
  scope: "global" | "project";
  /** kind=git 时勾选的载体 id；未给时默认全部有 PAT 的载体。 */
  carrierIds?: string[];
}

export interface LanPublishSources {
  skills: LanMarketSource[];
  extensions: LanMarketSource[];
  mcp: LanMarketSource[];
}

export interface LanPublishOpts {
  /** 上一次填的内容（面板每次重画都从它恢复）。 */
  state: LanPublishState | null;
  sources: LanPublishSources;
  /** 设置页里配的 git 载体与固定组织；null = 还没读回来 / 没配。 */
  gitConfig?: LanGitConfigView | null;
  /** 当前的「装到」：表单改它时通过 `onScope` 回给调用方。 */
  scope: "global" | "project";
  /** 当前会话有 cwd 才能选「装到当前项目」。 */
  hasCwd: boolean;
  ro: boolean;
  busy: boolean;
  /** 一行「标签 + 控件」，由调用方给（`openLanInstall` 也在用同一套）。 */
  row: (label: string, input: HTMLElement) => HTMLElement;
  onState: (p: LanPublishState) => void;
  onScope: (s: "global" | "project") => void;
  repaint: () => void;
  submit: () => boolean;
}

/** 从已安装一键发布到局域网市场 / 发布技能到 Git 载体。 */
export function lanPublishForm(o: LanPublishOpts): HTMLElement {
  return new PublishForm(o).render();
}

/** 按需弹出的「发布到局域网市场」对话框（Variant A：不再常驻占满面板底部）。 */
export function openLanPublishModal(o: Omit<LanPublishOpts, "repaint">, overlay: (node: HTMLElement) => void): void {
  if (o.ro) return;
  if (document.querySelector(".modal.lan-publish-modal")) return;
  const modal = el("div", "modal hi lan-publish-modal");
  let curState = o.state;
  const body = el("div", "lan-publish-body");
  const paint = (): void => {
    body.replaceChildren();
    const form = new PublishForm({
      ...o,
      state: curState,
      onState: (p) => {
        curState = p;
        o.onState(p);
      },
      repaint: () => paint(),
      submit: () => {
        if (o.submit()) {
          modal.remove();
          return true;
        }
        return false;
      },
    }).renderModal(() => modal.remove());
    body.append(form);
  };
  paint();
  modal.append(body);
  // dialog-geom: 不装抓手 —— 发布表单对话框，与「上传用例包」同一形制。
  overlay(modal);
  pushEscLayer({ el: modal, onEsc: () => modal.remove() });
}

function kindOf(value: string): LanPublishState["kind"] {
  if (value === "git") return "git";
  return "installed";
}

/** 表单本体：控件一次性建好，渲染发布方式、来源下拉与元数据行。 */
class PublishForm {
  private readonly o: LanPublishOpts;
  private kind = el("select", "ns-input");
  private source = el("select", "ns-input");
  private id = el("input", "ns-input");
  private name = el("input", "ns-input");
  private category = el("input", "ns-input");
  private description = el("input", "ns-input");
  private version = el("input", "ns-input");
  private scope = el("select", "ns-input");
  private sourceMap = new Map<string, LanMarketSource>();
  private lastSource = "";
  private gitCarrierIds: string[] = [];

  constructor(o: LanPublishOpts) {
    this.o = o;
    const carriers = o.gitConfig?.carriers ?? [];
    const allowed = new Set(carriers.filter((c) => c.hasToken).map((c) => c.id));
    const saved = o.state?.carrierIds;
    if (!carriers.length) this.gitCarrierIds = [];
    else if (saved) this.gitCarrierIds = saved.filter((id) => allowed.has(id));
    else this.gitCarrierIds = [...allowed];
  }

  private get saved(): LanPublishState {
    return (
      this.o.state ?? {
        kind: "installed",
        source: "",
        id: "",
        name: "",
        category: tr("其他"),
        description: "",
        version: 1,
        scope: this.o.scope,
      }
    );
  }

  render(): HTMLElement {
    const wrap = el("details", "ext-form");
    wrap.open = true;
    wrap.append(el("summary", "", tr("发布到局域网市场")));
    this.fillBody(wrap, () => {
      this.sync();
      this.o.submit();
    });
    return wrap;
  }

  renderModal(onCancel: () => void): HTMLElement {
    const wrap = el("form", "lan-publish-form");
    wrap.append(el("h2", "lan-publish-title", tr("发布到局域网市场")));
    const handleSubmit = (): void => {
      this.sync();
      this.o.submit();
    };
    wrap.onsubmit = (ev) => {
      ev.preventDefault();
      handleSubmit();
    };
    this.fillBody(wrap, handleSubmit, onCancel, true);
    return wrap;
  }

  private fillBody(wrap: HTMLElement, onSubmit: () => void, onCancel?: () => void, isForm = false): void {
    const o = this.o;
    wrap.append(
      el(
        "div",
        "settings-hint",
        tr("每个用户都能上传技能、扩展、MCP 服务。分类只是各人本地自建的归类路径，不校验成员身份。"),
      ),
    );
    this.kind.append(new Option(tr("从已安装发布"), "installed"), new Option(tr("发布技能到 Git 载体"), "git"));
    this.kind.value = this.saved.kind;
    this.kind.onchange = () => {
      this.sync();
      this.fillSources();
      o.repaint();
    };
    wrap.append(o.row(tr("发布方式"), this.kind));
    this.setupInputs();
    this.fillSources();
    if (this.saved.source && this.sourceMap.has(this.saved.source)) this.source.value = this.saved.source;
    this.lastSource = this.source.value;
    this.applySourceDefaults("");
    wrap.append(
      o.row(tr("来源"), this.source),
      o.row(tr("标识"), this.id),
      o.row(tr("名称"), this.name),
      o.row(tr("分类"), this.category),
      o.row(tr("描述"), this.description),
    );
    if (this.kind.value === "git") wrap.append(this.gitCarrierPicker());
    else wrap.append(o.row(tr("版本"), this.version), o.row(tr("装到"), this.scope));
    const submit = el("button", "btn primary", tr("发布"));
    submit.type = isForm ? "submit" : "button";
    submit.disabled = o.ro || o.busy;
    if (!isForm) submit.onclick = onSubmit;
    const foot = el("div", "settings-foot");
    foot.append(el("span", "spacer"));
    if (onCancel) {
      const cancel = el("button", "btn ghost", tr("取消"));
      cancel.type = "button";
      cancel.onclick = onCancel;
      foot.append(cancel);
    }
    foot.append(submit);
    wrap.append(foot);
  }

  /** 各个输入框的静态属性与初值。 */
  private setupInputs(): void {
    const o = this.o;
    const p = this.saved;
    this.scope.append(new Option(tr("装到全局"), "global"), new Option(tr("装到当前项目"), "project"));
    this.scope.value = p.scope;
    this.scope.disabled = !o.hasCwd;
    this.scope.onchange = () => {
      this.sync();
      o.onScope(this.scope.value === "project" ? "project" : "global");
    };
    this.id.placeholder = tr("标识（同一发布者内唯一）");
    this.name.placeholder = tr("名称");
    this.category.placeholder = tr("分类（例：公司 / 项目 / 其他）");
    this.description.placeholder = tr("描述（可选）");
    this.version.type = "number";
    this.version.min = "1";
    this.version.value = String(p.version);
    this.id.value = p.id;
    this.name.value = p.name;
    this.category.value = p.category;
    this.description.value = p.description;
    for (const input of [this.id, this.name, this.category, this.description, this.version]) {
      input.onchange = () => this.sync();
    }
    this.source.onchange = () => {
      this.applySourceDefaults(this.lastSource);
      this.lastSource = this.source.value;
      this.sync();
    };
  }

  /** 「来源」下拉：列已安装的技能 / 扩展 / MCP；Git 载体只发技能。 */
  private fillSources(): void {
    this.source.replaceChildren();
    this.sourceMap.clear();
    const groups: [string, LanMarketSource[]][] =
      this.kind.value === "git"
        ? [[tr("技能"), this.o.sources.skills]]
        : [
            [tr("技能"), this.o.sources.skills],
            [tr("扩展"), this.o.sources.extensions],
            [tr("MCP 服务"), this.o.sources.mcp],
          ];
    for (const [label, list] of groups) {
      for (const s of list) {
        const suffix = s.scope === "project" ? " · " + tr("当前项目") : "";
        const value = label + ":" + s.path;
        this.sourceMap.set(value, s);
        this.source.append(new Option(label + " · " + s.name + suffix, value));
      }
    }
    if (!this.source.options.length) this.source.append(new Option(tr("没有找到"), ""));
  }

  /** 首次带出或切换来源时，若标识 / 名称为空或仍等于上一个来源的默认值，就更新为新来源。 */
  private applySourceDefaults(prevSource: string): void {
    const prev = this.sourceMap.get(prevSource);
    const next = this.sourceMap.get(this.source.value);
    if (!next) return;
    const curName = this.name.value.trim();
    const curId = this.id.value.trim();
    if (!curName || curName === prev?.name) this.name.value = next.name;
    if (!curId || curId === prev?.id) this.id.value = next.id;
  }

  /** git 发布要选载体：默认勾选全部已配 PAT 的；没有配置时给一句该去哪儿配。 */
  private gitCarrierPicker(): HTMLElement {
    const box = el("div", "git-carriers");
    const cfg = this.o.gitConfig;
    if (!cfg?.carriers.length) {
      box.append(el("div", "settings-hint", tr("还没配置 Git 载体与组织（设置 → 插件与 MCP → Git 技能载体）。")));
      return box;
    }
    box.append(el("div", "settings-hint", tr("固定组织：{p1}", { p1: cfg.org || tr("未填写") })));
    for (const c of cfg.carriers) {
      const line = el("label", "git-carrier-row");
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = this.gitCarrierIds.includes(c.id);
      cb.disabled = !c.hasToken;
      cb.onchange = () => {
        if (cb.checked) {
          if (!this.gitCarrierIds.includes(c.id)) this.gitCarrierIds.push(c.id);
        } else this.gitCarrierIds = this.gitCarrierIds.filter((id) => id !== c.id);
        this.sync();
      };
      line.append(cb, el("span", "", c.hasToken ? c.url : tr("{p1}（未配置 PAT）", { p1: c.url })));
      box.append(line);
    }
    return box;
  }

  private sync(): void {
    const kind = kindOf(this.kind.value);
    this.o.onState({
      kind,
      source: this.source.value,
      id: this.id.value.trim(),
      name: this.name.value.trim(),
      category: this.category.value.trim(),
      description: this.description.value.trim(),
      version: Number(this.version.value) || 1,
      scope: this.scope.value === "project" ? "project" : "global",
      ...(this.o.gitConfig?.carriers.length ? { carrierIds: [...this.gitCarrierIds] } : {}),
    });
  }
}
