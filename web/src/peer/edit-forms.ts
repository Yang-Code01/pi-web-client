import { tr } from "../i18n/index.ts";
import { plainText, textToRich } from "../notes/rich.ts";
import { h } from "./dom.ts";

/**
 * 「编辑一条已发消息」的入口分发与小弹层（D499）。
 *
 * 文字 / 混合消息进底部输入框（`edit-ui.ts`）；文件卡只换显示名、记录包改标题 / 正文 /
 * 分类 / 状态，这两个各开一个小弹层 —— 底部输入框装不下它们的字段。
 *
 * 从 `main.ts` 搬出来的（D498 行数棘轮）：这边只管画与提交，弹层外壳 / 输入框 / 按钮
 * 这些页面级工具由宿主传进来。
 */

/** 这里只关心编辑用到的那几个字段；页面那边的 `Entry` 结构上满足它。 */
export interface EditableEntry {
  id: string;
  kind: string;
  text?: string;
  parts?: (
    | { kind: "text"; text: string }
    | { kind: "file"; fileId: string; file: { name: string; size: number; mime: string } }
  )[];
  file?: { name: string };
  note?: { title: string; body: string; kind: string; status: string };
}

export interface EditFormsHost {
  /** `modalShell`：标题栏 + body + footer + mount。 */
  shell(title: string): { body: HTMLElement; foot: HTMLElement; mount: () => void };
  input(placeholder: string): HTMLInputElement;
  button(label: string, cls: string, run: () => void): HTMLButtonElement;
  close(): void;
  toast(text: string): void;
  /** 文字 / 混合消息：交给底部输入框那套。 */
  compose(e: EditableEntry): void;
  /** 发一条编辑并重画（成功之后调用方负责关弹层）。 */
  submit(e: EditableEntry, edit: Record<string, unknown>): Promise<void>;
  /** 记录包的分类 / 状态标签表（值 → 显示名）。 */
  kinds: Record<string, string>;
  statuses: Record<string, string>;
}

/** 消息菜单里的「编辑」落到哪儿：按原消息的种类分三条路。 */
export function startEdit(host: EditFormsHost, e: EditableEntry): void {
  if (e.kind === "file") return renameFileModal(host, e);
  if (e.kind === "note") return editNoteModal(host, e);
  host.compose(e);
}

/** 下拉框：键是写进协议的稳定值，值才是给人看的标签（分类 / 状态都用它）。 */
export function pickSelect(labels: Record<string, string>, current: string): HTMLSelectElement {
  const sel = h("select");
  for (const [value, label] of Object.entries(labels)) {
    const opt = h("option", "", label);
    opt.value = value;
    opt.selected = value === current;
    sel.append(opt);
  }
  return sel;
}

/** 文件卡的「编辑」：只换显示名。文件本体、对端落盘名、sha 都不动。 */
function renameFileModal(host: EditFormsHost, e: EditableEntry): void {
  const ui = host.shell(tr("修改文件名"));
  const input = host.input(tr("文件名"));
  input.value = e.file?.name ?? "";
  input.maxLength = 120;
  ui.body.append(input);
  const save = host.button(tr("保存"), "btn pri", () => void go());
  ui.foot.append(
    host.button(tr("取消"), "btn", () => host.close()),
    save,
  );
  ui.mount();
  input.focus();
  input.select();
  const go = async (): Promise<void> => {
    const name = input.value.trim();
    if (!name) return host.toast(tr("文件名不能是空的"));
    save.disabled = true;
    try {
      await host.submit(e, { name });
      host.close();
    } catch (err) {
      host.toast((err as Error).message);
      save.disabled = false;
    }
  };
  input.addEventListener("keydown", (ev) => {
    // 组字中上屏的那一下回车不是「提交」；`save.disabled` 时请求已经在飞，别重复 POST。
    if (ev.key !== "Enter" || ev.isComposing || save.disabled) return;
    void go();
  });
}

/** 记录包的「编辑」：标题 / 正文 / 分类 / 状态；截图清单不动。 */
function editNoteModal(host: EditFormsHost, e: EditableEntry): void {
  const note = e.note;
  if (!note) return;
  const ui = host.shell(tr("编辑记录"));
  const title = host.input(tr("标题"));
  title.value = note.title;
  title.maxLength = 200;
  // 正文是净化过的 HTML：弹层里按**纯文本**改（`plainText` 保留段落与 `<br>` 的换行，
  // 不是把整篇压成一行）。没改动就原样发回去，格式不会因为只改了标题就丢。
  const plainBody = plainText(note.body);
  const body = h("textarea", "note-edit-body");
  body.value = plainBody;
  const kind = pickSelect(host.kinds, note.kind);
  const status = pickSelect(host.statuses, note.status);
  const line = h("div", "note-edit-row");
  line.append(kind, status);
  ui.body.append(title, body, line);
  const save = host.button(tr("保存"), "btn pri", () => void go());
  ui.foot.append(
    host.button(tr("取消"), "btn", () => host.close()),
    save,
  );
  ui.mount();
  title.focus();
  const go = async (): Promise<void> => {
    const nextTitle = title.value.trim();
    if (!nextTitle) {
      host.toast(tr("标题不能是空的"));
      return;
    }
    save.disabled = true;
    try {
      await host.submit(e, {
        note: {
          title: nextTitle,
          // 改过就把纯文本按「空行切段、单换行当 <br>」写回富文本（并转义一次），
          // 不能把 textarea 里的裸文本直接当 HTML 存 —— `&`、`<` 会被二次转义（评审 #847）。
          body: body.value === plainBody ? note.body : textToRich(body.value),
          kind: kind.value,
          status: status.value,
        },
      });
      host.close();
    } catch (err) {
      host.toast((err as Error).message);
      save.disabled = false;
    }
  };
}
