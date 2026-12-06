import { tr } from "../i18n/index.ts";
import { h } from "./dom.ts";
import { ic } from "./icons.ts";

/**
 * 右侧「联系人」详情页（D498：`main.ts` 顶到行数预算，这里全是「显示哪些资料、给哪些按钮」，
 * 跟消息收发无关，整段搬出来）。
 *
 * 「自己」那一行照样走这里，只是按钮集不同：删好友 / 加好友 / 附近移除这些对「自己」没有意义，
 * 由页面传进来的 `self` 决定要不要给（见 `renderContactDetail` 末尾的那几行）。
 */

/** 详情页只看联系人里的这几个字段（结构类型：不 import `main.ts`，免得绕成环）。 */
export interface DetailContact {
  nodeId: string;
  nickname: string;
  friend: boolean;
  incoming: boolean;
  outgoing: boolean;
  /** 关系表里这几项在老数据上可能缺省（`peers.json` 是手改得来的），按 false 处理。 */
  quick?: boolean;
  favorite?: boolean;
  online: boolean;
  hostname: string;
  addr: string;
  port: number;
  livePort: number;
}

export interface ContactDetailHost {
  /** 空态与卡片都挂在这上面。 */
  container: HTMLElement;
  contactOf(id: string | null): DetailContact | null;
  /** 这个联系人是不是「自己」：是的话不给改备注 / 收藏 / 删除好友（D540 自聊）。 */
  isSelf(id: string): boolean;
  back(): HTMLElement;
  /** 头像节点跟着页面一起走（它认页面自己那套「点击放大」）。 */
  avatar(name: string, key: string, online: boolean): HTMLElement;
  emptyState(kind: string, title: string, text: string): HTMLElement;
  openThread(id: string): void;
  /** 传文件（`file: true`）与加好友两种打开选择器。 */
  openPicker(id: string, file: boolean): void;
  friendAction(id: string, action: string, on?: boolean): void;
  renameModal(id: string, name: string): void;
}

export function renderContactDetail(host: ContactDetailHost, id: string | null): void {
  const c = host.contactOf(id);
  if (!c) {
    host.container.append(host.emptyState("contacts", tr("选一个联系人"), tr("左边挑一个人，资料和操作都在这儿")));
    return;
  }
  const self = host.isSelf(c.nodeId);
  const head = h("div", "head");
  head.append(host.back(), h("div", "t", tr("联系人")));
  const detail = h("div", "detail");
  detail.append(heroBlock(host, c, self), actsBlock(host, c, self), cardBlock(c, self));
  host.container.append(head, detail);
}

/** 头像 + 名字（自己那行带「自己」胶囊、收藏带星）+ 一行副标题。 */
function heroBlock(host: ContactDetailHost, c: DetailContact, self: boolean): HTMLElement {
  const hero = h("div", "hero");
  hero.append(host.avatar(c.nickname, c.nodeId, c.online));
  const t = h("div", "t");
  const name = h("div", "n", c.nickname);
  if (self) name.append(h("span", "pill self", tr("自己")));
  if (c.favorite) {
    const star = ic("star", "ic");
    star.style.color = "var(--warn)";
    star.style.width = "13px";
    star.style.height = "13px";
    name.append(star);
  }
  t.append(name, h("div", "sub", subLine(c, self)));
  hero.append(t);
  return hero;
}

/** 副标题：自己在「本机 · 在线」，别人是「在线 · 地址」或「离线」。 */
function subLine(c: DetailContact, self: boolean): string {
  if (self) return tr("本机 · 在线");
  return c.online ? tr("在线") + " · " + (c.hostname || c.addr) : tr("离线");
}

/** 那一排按钮：发消息 / 传文件永远有，剩下的看关系（自己一概不给）。 */
function actsBlock(host: ContactDetailHost, c: DetailContact, self: boolean): HTMLElement {
  const acts = h("div", "acts");
  const talk = h("button", "btn pri", tr("发消息"));
  talk.type = "button";
  talk.addEventListener("click", () => host.openThread(c.nodeId));
  // D300：传文件不再要好友，只要对方在线（文件走的是对方在线时的 HTTP 直连）。自己永远在线。
  const file = h("button", "btn", tr("传文件"));
  file.type = "button";
  file.disabled = !c.online;
  if (!c.online) file.title = tr("对方已离线，等他上线再试");
  file.addEventListener("click", () => host.openPicker(c.nodeId, true));
  acts.append(talk, file);
  if (!self) appendFriendActs(host, c, acts);
  return acts;
}

/** 关系那一栏的说法（自己没有关系，就是「自己」）。 */
function relationOf(c: DetailContact, self: boolean): string {
  if (self) return tr("自己");
  if (c.friend) return tr("好友");
  if (c.outgoing) return tr("已发申请");
  if (c.incoming) return tr("对方申请中");
  if (c.quick) return tr("快捷联系人");
  return tr("还没加好友");
}

/** 资料卡：nodeId / 地址 / 主机名 / 状态 / 关系，外加一句说明。 */
function cardBlock(c: DetailContact, self: boolean): HTMLElement {
  const card = h("div", "card");
  const kv = h("div", "kv");
  const rows: [string, string][] = [
    [tr("nodeId"), c.nodeId],
    [tr("地址"), self ? tr("本机") : `${c.addr || "?"}:${c.livePort || c.port}`],
    [tr("主机名"), c.hostname || "?"],
    [tr("状态"), c.online ? tr("在线") : tr("离线")],
    [tr("关系"), relationOf(c, self)],
  ];
  for (const [k, v] of rows) kv.append(h("span", "k", k), h("span", "v", v));
  card.append(h("h3", "", tr("资料")), kv, h("div", "note", noteOf(self)));
  if (!c.online && !c.friend) card.append(h("div", "note", tr("对方已离线，等他上线再试")));
  return card;
}

/** 资料卡下面那句话：自己那行的「文件会复制一份」是这一版的行为（D540 自聊）。 */
function noteOf(self: boolean): string {
  if (self) return tr("发在这里的文字和文件只留在本机；文件会复制一份到收件目录。");
  return tr("在线的人会自动出现在「附近的人」里；快捷添加只放行文字，文件只能发给好友。");
}

/** 加好友 / 改备注 / 收藏 / 删除这一排：对「自己」一概不给，所以单独切出来。 */
function appendFriendActs(host: ContactDetailHost, c: DetailContact, acts: HTMLElement): void {
  if (c.incoming && !c.friend) {
    const ok = h("button", "btn pri", tr("接受"));
    ok.type = "button";
    ok.addEventListener("click", () => host.friendAction(c.nodeId, "accept", true));
    const no = h("button", "btn", tr("忽略"));
    no.type = "button";
    no.addEventListener("click", () => host.friendAction(c.nodeId, "remove"));
    acts.append(ok, no);
  } else if (!c.friend) {
    // 两颗按钮并存：快捷添加（文字即时）、两步加好友（可传文件）。已 quick 时快捷按钮变成不可点的状态标签，
    // 但「加为好友」要留着，让用户还能升级成真正的好友。
    const qadd = h("button", "btn pri", c.quick ? tr("已是快捷联系人") : tr("快捷添加（可聊天）"));
    qadd.type = "button";
    qadd.disabled = Boolean(c.quick) || !c.online;
    if (!c.online) qadd.title = tr("对方已离线，等他上线再试");
    if (!c.quick) qadd.addEventListener("click", () => host.friendAction(c.nodeId, "quick", true));
    acts.append(qadd);
    const add = h("button", "btn", c.outgoing ? tr("再发一次申请") : tr("加为好友"));
    add.type = "button";
    add.disabled = !c.online;
    if (!c.online) add.title = tr("对方离线，等上线再申请");
    add.addEventListener("click", () => host.friendAction(c.nodeId, "request", true));
    acts.append(add);
    // 只给「附近的人」里由在线表合并出来的无关系行：移除后写忽略名单，下一轮轮询不再补回来。
    if (!c.quick && !c.outgoing && c.online) {
      const hide = h("button", "btn", tr("从附近移除"));
      hide.type = "button";
      hide.addEventListener("click", () => host.friendAction(c.nodeId, "remove"));
      acts.append(hide);
    }
  }
  const rename = h("button", "btn", tr("改备注名"));
  rename.type = "button";
  rename.addEventListener("click", () => host.renameModal(c.nodeId, c.nickname));
  acts.append(rename);
  const fav = h("button", "btn", c.favorite ? tr("取消收藏") : tr("收藏"));
  fav.type = "button";
  fav.addEventListener("click", () => host.friendAction(c.nodeId, "favorite", !c.favorite));
  acts.append(fav);
  if (c.friend) {
    const kick = h("button", "btn dng", tr("删除好友"));
    kick.type = "button";
    kick.addEventListener("click", () => host.friendAction(c.nodeId, "remove"));
    acts.append(kick);
  }
}
