import { tr } from "../i18n/index.ts";

/**
 * 会话行 / 联系人右键菜单的内容（D498：`main.ts` 顶到行数预算，菜单里全是「弹什么、点一下做什么」，
 * 跟消息收发无关，所以整段搬出来）。页面只负责开菜单、干动作，这里负责决定有哪些项。
 *
 * 两个菜单都被「自己」那个入口切成两半：自己不是一个关系记录，固定 / 免打扰 / 改备注 / 拉群 /
 * 删除好友这些都是对「对方」而言的，对自己那行一律不给（见 `isSelf` 分支）。
 */

/** 主界面 `openMenu()` 认的菜单项。 */
export interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  run: () => void;
}

/** 菜单只看会话行里的这几个字段（结构类型：不 import `main.ts`，免得绕成环）。 */
export interface MenuThread {
  nodeId: string;
  nickname: string;
  online: boolean;
  pinned: boolean;
  muted: boolean;
  unread: number;
  group?: { left?: boolean; announceOnly?: boolean; publisher?: string } | null;
}

/** 菜单只看联系人里的这几个字段。 */
export interface MenuContact {
  nodeId: string;
  nickname: string;
  friend: boolean;
  incoming: boolean;
  outgoing: boolean;
  quick?: boolean;
  favorite?: boolean;
  online: boolean;
}

export interface ThreadMenuHost {
  isSelf(nodeId: string): boolean;
  openMenu(x: number, y: number, items: MenuItem[]): void;
  openThread(nodeId: string): void;
  /** 挑文件发给这个人 / 这个群（送出去就传）。 */
  pickFile(nodeId: string): void;
  copyNodeId(nodeId: string): void;
  readonlyGroup(t: MenuThread): boolean;
  patch(peer: string, patch: { pinned?: boolean; muted?: boolean }): void;
  markUnread(t: MenuThread): void;
  /** 「标记为已读」走完整流程：打水位 → 重拉列表 → 当前页重画。 */
  markRead(t: MenuThread): void;
  members(t: MenuThread): void;
  renameGroup(t: MenuThread): void;
  leaveGroup(t: MenuThread): void;
  rename(t: MenuThread): void;
  newGroup(preset: string[]): void;
}

export interface ContactMenuHost {
  isSelf(nodeId: string): boolean;
  openMenu(x: number, y: number, items: MenuItem[]): void;
  openThread(nodeId: string): void;
  pickFile(nodeId: string): void;
  copyNodeId(nodeId: string): void;
  /** `quick` 是「快捷添加（可聊天）」，`favorite` 收藏，`remove` 删除好友 / 从附近移除。 */
  friendAction(nodeId: string, action: "quick" | "favorite" | "remove", on?: boolean): void;
  rename(nodeId: string, nickname: string): void;
}

export function threadMenu(x: number, y: number, t: MenuThread, host: ThreadMenuHost): void {
  // 「自己」：没有对方可改的东西（固定 / 免打扰 / 改备注 / 拉群 / 已读都是对人而言的）。
  if (host.isSelf(t.nodeId)) {
    host.openMenu(x, y, [
      { label: tr("打开对话"), icon: "msg", run: () => host.openThread(t.nodeId) },
      { label: tr("传文件"), icon: "attach", run: () => host.pickFile(t.nodeId) },
      { label: tr("复制 nodeId"), icon: "copy", run: () => host.copyNodeId(t.nodeId) },
    ]);
    return;
  }
  // 只读更新组：成员不能发文件，菜单也别给「传文件」——否则挑完文件才被协议侧拒（评审 #8）。
  const readonly = host.readonlyGroup(t);
  host.openMenu(x, y, [
    { label: tr("打开对话"), icon: "msg", run: () => host.openThread(t.nodeId) },
    // D300：传文件只要求对方在线，不再要求是好友。
    ...(t.online && !readonly ? [{ label: tr("传文件"), icon: "attach", run: () => host.pickFile(t.nodeId) }] : []),
    {
      label: t.pinned ? tr("取消固定") : tr("固定"),
      icon: "pin",
      run: () => host.patch(t.nodeId, { pinned: !t.pinned }),
    },
    {
      label: t.muted ? tr("取消免打扰") : tr("消息免打扰"),
      icon: "bellOff",
      run: () => host.patch(t.nodeId, { muted: !t.muted }),
    },
    ...(t.unread ? [] : [{ label: tr("标为未读"), icon: "msg", run: () => host.markUnread(t) }]),
    { label: tr("标记为已读"), icon: "check", run: () => host.markRead(t) },
    ...(t.group
      ? [
          { label: tr("群成员"), icon: "group", run: () => host.members(t) },
          ...(t.group.left ? [] : [{ label: tr("改群名"), icon: "me", run: () => host.renameGroup(t) }]),
          ...(t.group.left
            ? []
            : [{ label: tr("退出群聊"), icon: "trash", danger: true, run: () => host.leaveGroup(t) }]),
        ]
      : [
          { label: tr("改备注名"), icon: "me", run: () => host.rename(t) },
          { label: tr("拉人建群"), icon: "group", run: () => host.newGroup([t.nodeId]) },
        ]),
    { label: tr("复制 nodeId"), icon: "copy", run: () => host.copyNodeId(t.nodeId) },
  ]);
}

export function contactMenu(x: number, y: number, c: MenuContact, host: ContactMenuHost): void {
  // 「自己」：不能改备注 / 收藏 / 删除（它不是一个关系记录，只是个固定入口）。
  if (host.isSelf(c.nodeId)) {
    host.openMenu(x, y, [
      { label: tr("发消息"), icon: "msg", run: () => host.openThread(c.nodeId) },
      { label: tr("传文件"), icon: "attach", run: () => host.pickFile(c.nodeId) },
      { label: tr("复制 nodeId"), icon: "copy", run: () => host.copyNodeId(c.nodeId) },
    ]);
    return;
  }
  host.openMenu(x, y, [
    { label: tr("发消息"), icon: "msg", run: () => host.openThread(c.nodeId) },
    ...(!c.friend && !c.incoming && !c.quick && c.online
      ? [
          {
            label: tr("快捷添加（可聊天）"),
            icon: "userPlus",
            run: () => host.friendAction(c.nodeId, "quick", true),
          },
        ]
      : []),
    // D300：传文件只要求在线。
    ...(c.online ? [{ label: tr("传文件"), icon: "attach", run: () => host.pickFile(c.nodeId) }] : []),
    { label: tr("改备注名"), icon: "me", run: () => host.rename(c.nodeId, c.nickname) },
    {
      label: c.favorite ? tr("取消收藏") : tr("收藏"),
      icon: "star",
      run: () => host.friendAction(c.nodeId, "favorite", !c.favorite),
    },
    ...(!c.friend && !c.quick && !c.incoming && !c.outgoing && c.online
      ? [{ label: tr("从附近移除"), icon: "trash", danger: true, run: () => host.friendAction(c.nodeId, "remove") }]
      : []),
    { label: tr("复制 nodeId"), icon: "copy", run: () => host.copyNodeId(c.nodeId) },
    ...(c.friend
      ? [{ label: tr("删除好友"), icon: "trash", danger: true, run: () => host.friendAction(c.nodeId, "remove") }]
      : []),
  ]);
}
