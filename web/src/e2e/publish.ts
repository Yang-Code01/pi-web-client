/**
 * 把用例发到局域网市场（D555）：一条，或一整组。
 *
 * 走的是技能那条一键发布路径（`market.publish` + `source.kind: "e2e"`），不另开一套广播：
 * 协议、裁决、字节来源全是市场那一套，桥侧只多一个「装到用例库自己的目录」的分派。
 *
 * 为什么是「发这一条 / 发整组」两颗按钮、而不是勾选框多选（D555 原文写「多选」）：组本来就是
 * 发布单位（D554 一条只属一个组），而中栏每一行是 `<button>`，改成「先勾选再发布」会让「点开看」
 * 与「勾上要发」挤在同一个目标上。记在 D559。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import type { E2eHost } from "./panel.ts";

export interface E2ePublishTarget {
  group: string;
  name: string;
}

/** 短哈希：只用在市场 id 超长时，避免两截相同的组名撞到一起。 */
function shortHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * 市场条目的 id（`(publisher, id)` 是主键，改版靠 version 往上走，所以 id 必须稳定）。
 *
 * 组名 / 用例名里可能有 `/`（比如「登录/注册」），而桥侧 `safeName` 会直接拒掉带路径分隔符的 id，
 * 报的还是一句「manifest.json 缺 id / name」。所以先换成 `-`，超长再折成短哈希。
 */
export function e2eMarketId(group: string, name: string): string {
  const clean = (s: string): string => s.replace(/[\\/:*?"<>|\0]/g, "-");
  const raw = clean(`e2e-${group}-${name}`);
  if (raw.length <= 64) return raw;
  return clean(`e2e-${group.slice(0, 40)}-${shortHash(`${group}\u0000${name}`)}`);
}

interface MarketPublishFrame {
  type: "market.publish";
  cwd: string | null;
  input: {
    // 不带 `description`：桥会拿用例的「期望」当描述，这里塞空串会把它盖掉。
    item: { id: string; type: "e2e"; name: string };
    source: { kind: "e2e"; group: string; name: string };
    scope: "global";
  };
}

function frameOf(one: E2ePublishTarget, cwd: string | null): MarketPublishFrame {
  return {
    type: "market.publish",
    cwd,
    input: {
      item: { id: e2eMarketId(one.group, one.name), type: "e2e", name: one.name },
      // 组 / 用例名交给桥自己定位：页面不传路径，免得变成一条能读任意目录的通道。
      source: { kind: "e2e", group: one.group, name: one.name },
      scope: "global",
    },
  };
}

/** 发出发布请求。结果由桥的 `market.op` / `notice` 说话：这里只报「已经发出去几条」。 */
export function publishCases(host: E2eHost, cases: E2ePublishTarget[]): void {
  if (!cases.length) return;
  const cwd = host.sessionCwd();
  for (const one of cases) host.send(frameOf(one, cwd));
  host.flash(tr("已把 {p1} 条用例交给市场发布：进度与结果见「插件与 MCP → 局域网市场」", { p1: cases.length }));
}

/** 右栏标题行的「发布」：只发当前这一条。 */
export function publishOneButton(host: E2eHost, one: E2ePublishTarget): HTMLButtonElement {
  const btn = el("button", "btn ghost", tr("发布"));
  btn.type = "button";
  btn.title = tr("把这条用例发到局域网市场（别人装了会进他们自己的用例库）");
  btn.onclick = () => publishCases(host, [one]);
  return btn;
}

/** 中栏底部的「发布整组」：一条一条发，组里有几条就几个市场条目。 */
export function publishGroupButton(host: E2eHost, group: string, names: string[]): HTMLElement {
  const wrap = el("div", "e2e-publish-foot");
  const btn = el("button", "btn", tr("发布整组（{p1} 条）", { p1: names.length }));
  btn.type = "button";
  btn.disabled = !names.length;
  btn.title = tr("把这一组的每一条都发到局域网市场；已发布过的会加一个版本号");
  btn.onclick = () =>
    publishCases(
      host,
      names.map((name) => ({ group, name })),
    );
  wrap.append(btn);
  return wrap;
}
