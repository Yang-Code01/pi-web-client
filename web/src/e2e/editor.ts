/**
 * 右栏的编辑态（新建 / 改一条用例）。
 *
 * 抽出来是因为 `panel.ts` 卡在 800 行上限（D498）：这里只负责「把草稿画成表单」，
 * 保存 / 取消由调用方接。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";

export interface Draft {
  isNew: boolean;
  /** 改名前的位置（重命名 / 改组后保存时告诉桥旧目录在哪）。 */
  from?: { group: string; name: string };
  group: string;
  name: string;
  command: string;
  cwd: string;
  expect: string;
  jira: string;
  suite: string;
  dependsOn: string;
  body: string;
}

export interface EditorOpts {
  error: string | null;
  onSave: () => void;
  onCancel: () => void;
}

export function paintEditor(d: Draft, o: EditorOpts): HTMLElement {
  const wrap = el("div", "e2e-view e2e-editing");
  const head = el("div", "e2e-pane-h");
  const title = el("div", "e2e-pane-title");
  title.append(el("span", "e2e-pane-name", d.isNew ? tr("新建用例") : d.name));
  const acts = el("div", "e2e-acts");
  const save = el("button", "btn primary", tr("保存"));
  save.type = "button";
  save.onclick = o.onSave;
  const cancel = el("button", "btn ghost", tr("取消"));
  cancel.type = "button";
  cancel.onclick = o.onCancel;
  acts.append(save, cancel);
  head.append(title, el("span", "spacer"), acts);
  wrap.append(head);
  // 错误行一直挂着（空的时候 hidden）：编辑态不会因为报错整块重建，见 panel.paintPane 的守卫。
  const err = el("div", "e2e-error", o.error ?? "");
  err.hidden = !o.error;
  wrap.append(err);

  const form = el("div", "e2e-form");
  form.append(
    field(tr("组"), d.group, (v) => (d.group = v), tr("例：ABC-123，或「登录回归」")),
    field(tr("用例名"), d.name, (v) => (d.name = v), tr("例：登录后能进首页")),
    field(tr("命令"), d.command, (v) => (d.command = v), tr("留空 = 手工用例")),
    field(tr("工作目录"), d.cwd, (v) => (d.cwd = v), tr("留空 = 执行时当前会话的 cwd")),
    field(tr("期望"), d.expect, (v) => (d.expect = v), tr("跑完怎么算通过：一句话")),
    field(tr("子组"), d.suite, (v) => (d.suite = v), tr("可选；同组内按业务套件细分")),
    field(tr("前置依赖"), d.dependsOn, (v) => (d.dependsOn = v), tr("可选；先执行的用例名，多个用逗号分隔")),
    field(tr("票号"), d.jira, (v) => (d.jira = v), tr("可选；组名本身就是票号时不用填")),
  );
  wrap.append(form);

  const bodyHead = el("div", "e2e-col-h");
  bodyHead.append(el("span", "", "CASE.md"));
  if (d.isNew) bodyHead.append(el("span", "e2e-hint", tr("留空则保存时写一份骨架")));
  wrap.append(bodyHead);
  const ta = el("textarea", "e2e-body");
  ta.value = d.body;
  ta.spellcheck = false;
  ta.placeholder = tr("前置 / 步骤 / 期望（Markdown）");
  ta.oninput = () => (d.body = ta.value);
  wrap.append(ta);
  return wrap;
}

function field(label: string, value: string, onChange: (v: string) => void, hint: string): HTMLElement {
  const row = el("label", "e2e-field");
  const input = el("input", "e2e-input");
  input.value = value;
  input.placeholder = hint;
  input.spellcheck = false;
  input.oninput = () => onChange(input.value);
  row.append(el("span", "e2e-field-k", label), input);
  return row;
}
