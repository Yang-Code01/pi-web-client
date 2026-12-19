/**
 * 设置 → 插件与 MCP 里的「Git 技能载体（Gitea）」配置（issue #1027 PR③）。
 *
 * 载体列表 + 固定组织 + 每个载体一把 PAT；令牌只写不读，页面只看到「已保存」。
 * 实际落盘由桥的 `market.git.config.set` 做（PAT 走 dpapi.ts）。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";

export interface LanGitCarrierView {
  id: string;
  url: string;
  hasToken: boolean;
}

export interface LanGitConfigView {
  org: string;
  carriers: LanGitCarrierView[];
}

export interface LanGitCarrierInput {
  url: string;
  token?: string;
  clearToken?: boolean;
}

export interface MarketGitSettingsOpts {
  state: LanGitConfigView | null;
  error?: string | null;
  busy?: boolean;
  save: (input: { org: string; carriers: LanGitCarrierInput[] }) => void;
}

interface DraftCarrier {
  url: string;
  token: string;
  hasToken: boolean;
  clearToken: boolean;
}

interface DraftState {
  org: string;
  rows: DraftCarrier[];
}

let cachedDraft: { key: string; draft: DraftState } | null = null;

function draftKey(state: LanGitConfigView | null): string {
  if (!state) return "";
  return `${state.org}\u0000${state.carriers.map((c) => `${c.id}:${c.url}:${c.hasToken ? 1 : 0}`).join("\u0001")}`;
}

function draftFrom(state: LanGitConfigView | null): DraftState {
  return {
    org: state?.org ?? "",
    rows: (state?.carriers ?? []).map((c) => ({
      url: c.url,
      token: "",
      hasToken: c.hasToken,
      clearToken: false,
    })),
  };
}

export function resetMarketGitSettingsDraft(): void {
  cachedDraft = null;
}

class GitSettingsPanel {
  private readonly o: MarketGitSettingsOpts;
  private readonly draft: DraftState;
  private readonly body = el("div", "git-carriers");

  constructor(o: MarketGitSettingsOpts) {
    this.o = o;
    const key = draftKey(o.state);
    if (cachedDraft?.key === key) {
      this.draft = cachedDraft.draft;
    } else {
      this.draft = draftFrom(o.state);
      cachedDraft = { key, draft: this.draft };
    }
  }

  private addRow(): void {
    this.draft.rows.push({ url: "", token: "", hasToken: false, clearToken: false });
    this.paintRows();
  }

  private input(value: string, placeholder: string, type = "text"): HTMLInputElement {
    const input = el("input", "ns-input");
    input.type = type;
    input.value = value;
    input.placeholder = placeholder;
    return input;
  }

  private row(c: DraftCarrier, idx: number): HTMLElement {
    const box = el("div", "git-carrier-row");
    const url = this.input(c.url, tr("Gitea 实例地址（https://gitea.example.com）"));
    url.oninput = () => (c.url = url.value.trim());
    const token = this.input(c.token, c.hasToken ? tr("已保存 PAT（留空不改）") : tr("个人访问令牌 PAT"), "password");
    token.oninput = () => {
      c.token = token.value.trim();
      if (c.token) c.clearToken = false;
    };
    const remove = el("button", "btn ghost", tr("移除"));
    remove.type = "button";
    remove.onclick = () => {
      this.draft.rows.splice(idx, 1);
      this.paintRows();
    };
    box.append(url, token, remove);
    if (c.hasToken) {
      const clear = el("label", "settings-hint");
      const box2 = el("input");
      box2.type = "checkbox";
      box2.checked = c.clearToken;
      box2.onchange = () => (c.clearToken = box2.checked);
      clear.append(box2, el("span", "", tr("清除已保存的 PAT")));
      box.append(clear);
    }
    return box;
  }

  private paintRows(): void {
    this.body.replaceChildren(...this.draft.rows.map((c, i) => this.row(c, i)));
    if (!this.draft.rows.length) {
      this.body.append(el("div", "settings-hint", tr("还没有配置载体。至少加一个 Gitea 实例才能发技能。")));
    }
  }

  render(): HTMLElement {
    const wrap = el("details", "ext-form");
    wrap.open = true;
    wrap.append(el("summary", "", tr("Git 技能载体（Gitea）")));
    wrap.append(
      el("div", "settings-hint", tr("一个技能 = 一个仓库；市场按固定组织枚举仓库，元数据读仓库根 SKILL.md。")),
    );
    const org = this.input(this.draft.org, tr("组织名（如 pi-skills）"));
    org.oninput = () => (this.draft.org = org.value.trim());
    const orgRow = el("label", "settings-row");
    orgRow.append(el("span", "settings-label", tr("固定组织")), org);
    wrap.append(
      orgRow,
      this.body,
      el("div", "settings-hint", tr("PAT 只在保存时写进本机（DPAPI 加密），页面不会再读出来。")),
    );
    const add = el("button", "btn ghost", tr("添加载体"));
    add.type = "button";
    add.onclick = () => this.addRow();
    const save = el("button", "btn primary", tr("保存 Git 配置"));
    save.type = "button";
    save.disabled = Boolean(this.o.busy);
    save.onclick = () => {
      const carriers: LanGitCarrierInput[] = this.draft.rows
        .filter((c) => c.url)
        .map((c) => {
          const row: LanGitCarrierInput = { url: c.url };
          if (c.token) row.token = c.token;
          else if (c.clearToken) row.clearToken = true;
          return row;
        });
      this.o.save({ org: this.draft.org, carriers });
    };
    if (this.o.error) wrap.append(el("div", "err", this.o.error));
    const foot = el("div", "settings-foot");
    foot.append(add, el("span", "spacer"), save);
    wrap.append(foot);
    this.paintRows();
    return wrap;
  }
}

export function marketGitSettingsSection(o: MarketGitSettingsOpts): HTMLElement {
  return new GitSettingsPanel(o).render();
}
