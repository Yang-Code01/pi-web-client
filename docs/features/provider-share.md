# 模型配置分享

把「设置 → 登录·凭据」里的一个 provider 配置，经内网通发给同事：对方在聊天里收到一张摘要卡，点开能看**明文载荷**（含附带的 API key 与 `headers` 原文），确认后一键导入自己的 `models.json`（自定义 provider）或 `auth.json`（内置 provider 的 API key）。

界面结构按原型 B（居中弹窗向导）落下来：分享、预览、导入确认都是居中弹层。

## 怎么用

- **谁能分享**：设置 → 登录·凭据里，`models.json` 自定义 provider（含未配置密钥的）和 `auth.json` 存了 API key 的 provider 显示「分享」按钮；OAuth 登录态（如 GitHub Copilot）与仅靠环境变量配置的行不显示。
- 点「分享」打开居中弹窗：
  - 顶部是 provider 摘要（名称 / id / baseUrl / 模型数或「内置 provider」）；
  - 「同时发送 API key」开关**默认关**。只有明文 key（`models.json` 的明文 `apiKey` 或 `auth.json` 的 `api_key`）能随开关附带；`$NAME` 环境变量引用只带变量名，`!command` 只带引用文本，都不在本机执行；未配置 key 的 provider 只分享定义，卡片标「未配置密钥」；
  - 内置 provider（模型定义由 pi 自带，只是 `auth.json` 存了 key）必须打开「同时发送 API key」才能发（否则禁用发送并说明原因）；它的 key 是 env / command 引用时也不能发；
  - 接收人面板支持搜索、多选**好友**与**群聊**；发送后弹窗内显示逐人结果（已发送 / 离线，已排队 / 失败原因）。
- **卡片**：仍是一条 `kind:"text"` 消息，挂 `providerShare` 载荷。摘要卡显示名称、id、baseUrl、模型数（前几个模型名）、密钥状态标签（含 API key / 仅带变量名 / 仅带命令引用 / 不含 API key / 未配置密钥）。自己发出的卡片只能预览。
- 点「预览」打开弹层：上面是名称 / id / 来源 / baseUrl / 模型 / 密钥状态，下面是**完整明文载荷 JSON**（附带的明文 key、`headers` 原文都可见）。预览里的字段与将写入的配置一致。
- 点「导入配置」打开确认弹层：
  - 自定义 provider：写入的 provider id 可改；本机已有同名（`models.json` 已有或撞 pi 内置 id）默认改名为 `<id>-2`，也可勾选覆盖 `models.json` 的同名条目；撞 pi 内置 id 只允许改名。确认后写 `~/.pi/agent/models.json`（已有文件先备份 `.bak`）。
  - 覆盖同名时：卡片附带明文 key → 用卡片里的 key；卡片是 env 引用 → 写成这个引用原文（如 `$LITELLM_KEY`）；卡片没带 key 或只有命令引用 → **保留本机原有的非空 `apiKey`**；新增 provider 且卡片没带 key → 不写 `apiKey`。命令引用（`!command`）只出现在预览里，**不会被写进接收方的 `models.json`**。
  - 内置 provider：id 不可改，确认后通过 pi 自己的 `api_key` 登录通道把 key 写入 `~/.pi/agent/auth.json`（同名凭据会被覆盖）；本机 pi 不认识该内置 id 时提示先升级 pi 并禁用确认。
  - 导入完成后只落盘并提示（附带刷新模型目录）；不自动把导入的 provider 设为默认。重复导入同一张卡不记历史，仍按同名冲突处理。设置页下次打开「登录·凭据」时会重新读取 provider 列表。
- 群聊里收到的卡片同样可以预览和导入；离线好友沿用内网通 outbox 的排队补投。

## 边界与安全

- **密钥明文会留在聊天记录里**：打开「同时发送 API key」后，key 以明文存在于双方的内网通历史文件与该条消息载荷里；转发卡片等于扩散 key。分享弹层与预览里都有提示，默认不附带。
- **`headers` 原样带**：`models.json` 自定义 provider 的额外字段（`compat`、`headers` 等）按设计原样进入载荷；`headers` 里可能放着另外的网关令牌，分享前任确认。载荷内层的 `apiKey` 字段会被剥离，只走 key 开关那一路。
- **`!command` 不执行、也不落盘**：发送端只带上引用文本，接收端导入时不把它写进 `models.json`（否则对方一用该 provider 就会执行发送方的命令）。env 引用只带变量名，接收端没有该环境变量时会显示未配置。
- **不是保密通道**：内网通是明文 HTTP；分享载荷与其他消息一样在局域网明文传输、只落各端本机 JSONL。
- **公网 / 隧道拒绝**：`/api/peer/provider-share/*` 所有端点遇 `publicReq` 返回 403（`code: provider_share_public`），与会话分享同一条线。
- 卡片载荷整包上限 64 KB，provider 定义只收纯 JSON（深度上限 8，剥掉 `__proto__` / `prototype` / `constructor` 键）；内置 provider 载荷必须带明文 key，其余形状在收发两端各校验一次，坏形状按普通文本降级并记日志。
- 只分享配置定义与 key：不导出发送方的运行中会话、模型目录缓存或默认 provider 设置。

## 协议与实现位置

- 载荷：`peer/src/provider-share.ts`（`v:1`，`builtin`、`provider` 定义、`key` 四种形状、`createdAt`；`PROVIDER_SHARE_LIMITS`）。
- 消息字段：`peer/src/message-extras.ts` 的 `providerShare`；`/send` 的 `shareExtras(body)` 同时接 `sessionShare` / `providerShare`。`peer/src/history.ts` 的 `Entry` 增加可选 `providerShare`。旧客户端只看到 fallback 文字。
- 桥端：
  - `bridge/src/provider-share.ts`：载荷类型与校验、`buildProviderSharePayload`（从 `models.json` / `auth.json` 组装）、`mergeProviderShareIntoModelsDoc`（覆盖时保留旧 key 等合并规则）、fallback 文案；
  - `bridge/src/provider-share-api.ts`：`sendProviderShare` / `importProviderShare` / `localShareContext`（读本地配置、发送到好友或群、导入落盘 / 走 pi 写入 `auth.json`）；
  - `bridge/src/peer-provider-share-router.ts`（由 `peer-session-share-router.ts` 一并分派，index 只加一行接线）：
    - `POST /api/peer/provider-share/send` `{ providerId, includeKey, recipients }` → `{ recipients: [{ peer, status, cardEntryId?, error? }] }`；
    - `POST /api/peer/provider-share/import` `{ peer, id, providerId?, overwrite? }` → `{ id, target: "models.json" | "auth.json", overwrote }`；
    - `GET /api/peer/provider-share/local` → `{ ids, builtinIds }`（给导入确认弹层算同名冲突，不回 key）。
  - `bridge/src/pilogin.ts`：`ProviderAuthView.shareKey`（`literal` / `env` / `command` / `none` + 引用原文，素材来源 `models` / `auth`，永不回显明文 value）与 `saveApiKey()`（内置 provider 导入）；`bridge/src/api-key-meta.ts` 抽出 `classifyApiKey` 供两边共用。
- 页面：
  - 主界面：`web/src/settings-login.ts` 在可分享行插入「分享」按钮，`web/src/provider-share-sheet.ts` 是居中弹窗向导（挂 `.st-console` 内 `.ps-overlay-host`，随字号缩放；Esc / 取消 / 关闭关弹层，不点遮罩关）；样式在 `web/src/settings-console.css` 的 `.ps-*`。
  - 内网通：`web/src/peer/provider-share-card.ts` 画摘要卡与预览 / 导入弹层（`openPeerDialog`）；`web/src/peer/share-card.ts` 是会话分享 / 模型配置分享的统一分发入口（`peer/main.ts` 只换 import 路径，不动行数预算）；样式在 `web/src/peer/peer.css` 的 `.psc-*`。
- 原型留档：三套 UI 原型（A 行内展开、B 居中弹窗、C 右侧固定侧栏 + 气泡内展开）提交在废分支 `proto/provider-share-ui`（`docs/prototypes/provider-share-prototype.html`，`?variant=A|B|C` 切换），主线只留选定的 B 方案实现与 D630 的结论。

## 怎么验

```bash
npm run test:provider-share
# = peer/test/provider-share.test.ts（载荷校验 / extras 收发）
# + bridge/tests/provider-share-unit.mjs（组装 / 合并规则 / 发送 / 导入写 models.json / 内置写 auth.json）
```

页面这条缝用测试实例手工走一遍：`pi-web-client-test-dev` 起两份隔离实例（不碰正式 7864 与 `~/.pi`）→ 在一份的设置 → 登录·凭据点「分享」→ 选好友或群、按需打开「同时发送 API key」→ 另一份的内网通里点「预览」→「导入配置」→ 改名 / 覆盖 / 保留 key / 清除同名等分支都看一遍；内置 provider（先 `填 API key` 或终端 `/login` 存一个）再走一次写 `auth.json`。

## 相关

- [内网通](peer.md) —— 文件通道、outbox、回执、群聊与会话分享。
- [设置与 pi](settings-and-pi.md) —— 登录·凭据与本地模型向导。
- [会话分享](session-share.md) —— 同类「文字卡片 + 可选载荷」的前一条链路。
- 决策：`docs/DECISIONS.md` 的 D630。
- 原型：废分支 `proto/provider-share-ui` 的 `docs/prototypes/provider-share-prototype.html`（选定 B）。
