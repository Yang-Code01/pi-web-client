/**
 * 内网通 MCP（`/mcp/peer`）的 23 颗工具定义（11 读 + 12 写，读写严格分离，D639）。
 */
export interface PeerMcpToolDef {
  name: string;
  description: string;
  annotations?: { readOnlyHint: true };
  inputSchema: Record<string, unknown>;
}

const idStr = { type: "string", description: "精确的 nodeId 或 groupId（禁止用昵称猜人，防重名误发）" };
const nodeIdStr = { type: "string", description: "精确的 nodeId（先用 peer_find 或 peer_contacts 获取）" };
const groupIdStr = { type: "string", description: "精确的 groupId（先用 peer_groups 获取）" };

const RO = { readOnlyHint: true as const };

export const PEER_MCP_TOOLS: PeerMcpToolDef[] = [
  // ------------------------------------------------------------------ 11 颗只读工具
  {
    name: "peer_status",
    description: "查看本机内网通状态（自身 nodeId、昵称、端口、在线人数与只读配置摘要）。",
    annotations: RO,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "peer_find",
    description: "在内网通里按昵称、主机名或 nodeId 搜人，返回是否在线、是不是好友/快捷联系人、备注名和 nodeId。",
    annotations: RO,
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "按昵称 / 主机名 / nodeId 过滤，留空列全部" } },
      additionalProperties: false,
    },
  },
  {
    name: "peer_contacts",
    description: "列出通讯录与关系（含「自己」、待接受好友请求、收藏、快捷联系人）。",
    annotations: RO,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "peer_ignored",
    description: "查看内网通「忽略名单」里的 nodeId。",
    annotations: RO,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "peer_threads",
    description: "列出内网通对话列表（置顶、静音、未读数、草稿、群标记与最后一条摘要）。",
    annotations: RO,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "peer_messages",
    description: "读取单个对话的历史消息（折叠后的最新内容、编辑/撤回状态、回执与 AI 代发/代办标识）。",
    annotations: RO,
    inputSchema: {
      type: "object",
      properties: {
        peer: idStr,
        limit: { type: "number", description: "最多条数，默认 30，上限 200" },
      },
      required: ["peer"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_search",
    description:
      "跨全部对话（1:1 对话、群、「自己」自聊）搜索历史消息与资料：不区分大小写的多词 AND 子串匹配，覆盖正文/文件名/记录包/引用摘要/会话分享标题，排除已撤回原文并匹配编辑后内容。返回摘要、fileId 与本机路径元信息（exists 标明是否仍在盘上；看正文请再用 read 工具）。",
    annotations: RO,
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "关键词（多词用空格分隔，按 AND 匹配）" },
        kind: { type: "string", enum: ["all", "text", "file", "mixed", "note", "sessionShare", "link"] },
        from: { type: "string", description: "发送者 nodeId" },
        peer: { type: "string", description: "限定单个对话 id（nodeId 或 groupId）" },
        direction: { type: "string", enum: ["all", "in", "out"] },
        since: { type: "string", description: "起始时间（毫秒时间戳或 ISO 日期）" },
        until: { type: "string", description: "截止时间（毫秒时间戳或 ISO 日期）" },
        limit: { type: "number", description: "每页条数，默认 30，上限 100" },
        offset: { type: "number", description: "分页偏移，默认 0" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "peer_groups",
    description: "列出我所在的群与成员名册（标明是否只读更新组 announceOnly、是否已退出 left）。",
    annotations: RO,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "peer_files",
    description: "查询文件元信息（传 id）或最近传输列表（不传 id，可选按 peer 过滤）。",
    annotations: RO,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "文件 id（查单个文件本机路径、大小、mime、是否存在）" },
        peer: { type: "string", description: "可选：按对话 id 过滤传输列表" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "peer_stickers",
    description: "列出「我的表情」收藏清单。",
    annotations: RO,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "peer_preview_session",
    description: "只读预览内网通里收到的会话分享护照摘要（「基于它新建会话」仍需在界面操作）。",
    annotations: RO,
    inputSchema: {
      type: "object",
      properties: {
        peer: idStr,
        id: { type: "string", description: "会话分享卡片的消息 id" },
      },
      required: ["peer", "id"],
      additionalProperties: false,
    },
  },

  // ------------------------------------------------------------------ 12 颗写入工具
  {
    name: "peer_discover_add",
    description: "在组播不可达的网段里手动添加节点地址（如 192.168.1.7:7865），或触发一次刷新发现。",
    inputSchema: {
      type: "object",
      properties: {
        addr: { type: "string", description: "可选：主机:端口，留空则只刷新发现" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "peer_friend",
    description: "管理好友与关系：request / quick / accept / favorite / rename（日常写），remove（高风险，需确认）。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["request", "quick", "accept", "favorite", "rename", "remove"] },
        peer: nodeIdStr,
        nickname: { type: "string", description: "rename 时的新备注名" },
        favorite: { type: "boolean", description: "favorite 时的开关" },
      },
      required: ["action", "peer"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_ignored_clear",
    description: "清空内网通忽略名单（高风险操作，询问/严格模式下需用户确认）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "peer_send",
    description: "给指定 nodeId / groupId 发送纯文字消息（标记「AI 代发」；支持引用、话题、重要/紧急）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: idStr,
        text: { type: "string", description: "正文，上限 32 KB（UTF-8）" },
        replyTo: {
          type: "object",
          properties: { id: { type: "string" }, from: { type: "string" }, excerpt: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
        topic: { type: "string", description: "群话题根消息 id" },
        priority: { type: "string", enum: ["important", "urgent"] },
      },
      required: ["peer", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_send_mixed",
    description:
      "发送图文竖排混合消息（至少 2 个片段，文字与本机绝对路径文件）。目录外路径升为高风险确认；明显凭据路径全模式硬拒发。",
    inputSchema: {
      type: "object",
      properties: {
        peer: idStr,
        parts: {
          type: "array",
          minItems: 2,
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["text", "file"] },
              text: { type: "string" },
              path: { type: "string" },
              name: { type: "string" },
            },
            required: ["kind"],
            additionalProperties: false,
          },
        },
        replyTo: {
          type: "object",
          properties: { id: { type: "string" }, from: { type: "string" }, excerpt: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
        priority: { type: "string", enum: ["important", "urgent"] },
      },
      required: ["peer", "parts"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_send_file",
    description:
      "发送本机绝对路径普通文件（标记「AI 代发」）。工作区/收件箱/发出目录/上传暂存区以外的路径升为高风险确认；明显凭据路径全模式硬拒发。",
    inputSchema: {
      type: "object",
      properties: {
        peer: idStr,
        path: { type: "string", description: "本机文件绝对路径" },
        name: { type: "string", description: "可选：对方看到的显示文件名" },
      },
      required: ["peer", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_send_note",
    description: "发送一条记录包卡片到指定 1:1 对话或「自己」（群暂不支持记录包）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: nodeIdStr,
        note: {
          type: "object",
          properties: {
            title: { type: "string" },
            body: { type: "string" },
            kind: { type: "string", enum: ["bug", "change", "idea", "other"] },
            status: { type: "string", enum: ["open", "done", "ignored"] },
          },
          required: ["title"],
          additionalProperties: false,
        },
      },
      required: ["peer", "note"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_send_session",
    description: "把当前或指定 pi 会话导出为分享快照并发送会话护照卡片给同事或群（高风险：导出整段对话分支，需确认）。",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "要分享的 pi 会话 id" },
        peers: { type: "array", minItems: 1, items: idStr, description: "接收方 nodeId 或 groupId 列表" },
      },
      required: ["sessionId", "peers"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_message_action",
    description:
      "对已有消息执行操作（标记「AI 代办」）：edit / react / pin / retry / retry_mixed（日常写），recall（高风险，需确认）。edit / recall 在对方离线或旧版时可能仅本机生效。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["edit", "recall", "react", "pin", "retry", "retry_mixed"] },
        peer: idStr,
        id: { type: "string", description: "目标消息或混合附件 id" },
        text: { type: "string", description: "edit 时的新正文" },
        name: { type: "string", description: "edit 文件卡时的新显示名" },
        emoji: { type: "string", description: "react 时的表情" },
        on: { type: "boolean", description: "react / pin 时的开关，默认 true" },
      },
      required: ["action", "peer", "id"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_thread_state",
    description: "更新本机对话状态：read（标已读）、pin（置顶）、mute（静音）、draft（草稿）。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["read", "pin", "mute", "draft"] },
        peer: idStr,
        at: { type: "number", description: "read 水位时间戳" },
        id: { type: "string", description: "read 水位消息 id" },
        on: { type: "boolean", description: "pin / mute 开关" },
        draft: { type: "string", description: "draft 文本（传空串即清空）" },
      },
      required: ["action", "peer"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_group_manage",
    description:
      "管理群聊（标记「AI 代办」）：create / rename / invite / rejoin（日常写），leave（高风险，需确认）。拒写只读更新组。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "rename", "invite", "leave", "rejoin"] },
        id: { ...groupIdStr, description: "rename / invite / leave / rejoin 时的群 id" },
        name: { type: "string", description: "create / rename 时的群名" },
        members: { type: "array", items: nodeIdStr, description: "create / invite 时的成员 nodeId 列表" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "peer_sticker_manage",
    description: "管理与发送收藏表情：send（标「AI 代发」）/ add（日常写），remove（高风险，需确认）。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["send", "add", "remove"] },
        id: { type: "string", description: "send / remove 时的表情 id" },
        peer: { ...idStr, description: "send 时的接收方 nodeId 或 groupId" },
        path: { type: "string", description: "add 时的本机图片绝对路径" },
        name: { type: "string", description: "add 时的表情显示名" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];
