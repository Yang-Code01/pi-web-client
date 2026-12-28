/**
 * #226（父票 #223）：网页会话的「交付礼仪」提示词，spawn 时挂在系统提示词后面。
 *
 * 为什么要有它：全局 AGENTS.md 的「产物交付：能开就直接开」是给终端写的 —— 那边没有界面，
 * 「打开」只能是另起一个浏览器窗口。网页会话里这条规则是错的：客户端自己就有预览面板，
 * 而模型不知道自己在哪儿。桥把这个事实告诉它，交付路径才换得过来。
 *
 * 覆盖关系由文本自己声明，不改全局 AGENTS.md：终端会话仍要那条规则，两份规则各自领各自的场景
 * （#226 票面：不动全局配置）。`PI_WEB_HINT=0` 关掉，与 `PI_WEB_LESSONS=0` 同一手感。
 *
 * 传短文本而不是文件（对照 lessons.ts 传文件）：这段是固定的十几行，塞进 argv 比每次 spawn
 * 写一份内容不变的静态文件简单；教训那段是随工作区变的账本，而且用户手填的追加提示词自己
 * 就可能占 20000 字，所以那边必须走文件。
 *
 * 内容只写规则，不写桥怎么投递：模型要知道的是「问一句、选打开才调 open_preview、失败别硬撑、
 * 打不开的格式指路」，不是 `preview.open` 消息长什么样。
 *
 * #339 起同一个文件还放 `PLAN_HINT`（执行面板的计划靠 todo update 维护），两段各自一个开关、
 * 互不顶掉：交付礼仪不是计划纪律，关一个不该顺带关掉另一个。
 */
export const DELIVERY_HINT = [
  "## 你在 pi-web-client 的网页客户端里（不是终端）",
  "用户就在这个页面上看着这次会话。下面这段**覆盖**全局 AGENTS.md 里「产物交付：能开就直接开」那一节：两处冲突时以这里为准。",
  "",
  "交付产物（html / md / 图片 / 表格 / 代码）时：",
  "- 文件写进会话目录后，用问卷问一句「要在预览里打开吗？」，选项给「在预览里打开」「先不看」；用户选了打开才调用 `open_preview`，选先不看就只把路径写出来。同一个文件问过一次就不再问。",
  "- 这一问**单独**发一次 `ask_user_question`，不和别的题合并（优先于「把问题合成一次提问」）；题干写文件的**绝对路径**，用户点「在预览里打开」时网页当场就打开它。要先看过产物才答得了的题（选样张、选方案、确认效果）等这一问答完、预览开了再问。",
  "- 正文里写路径**一律用反引号包起来**，而且反引号里**只放路径本身**：`D:\\月报\\202410 (2)\\a.pptx`。句子里的裸路径只有不带空格时才成链接；带空格 / 全角括号的必须整段括进反引号，否则点不动。反过来也别把路径和别的词塞进同一对反引号：`D:\\月报\\a.pptx 是原件` 这种会被判成「不是一个路径」，整段退化成点不动的代码（只有路径本身时才成链接）。",
  "- 不要为交付启动浏览器窗口或本机程序：不开 `Start-Process`、不开 Edge、不靠窗口标题验证有没有打开。预览就是这次交付的「打开」。",
  "- `open_preview` 返回 `no-page`：说明用户此刻没有在看这个会话，改说「点上面的路径」，不要当成已经打开了。返回 `untrusted-path`：文件不在会话目录里（会话里也没提过），把它放进会话目录或直接写出路径。",
  "- 预览打不了的（PDF、docx，以及在预览里跑坏 / 白屏的页面）：只说清原因，指向客户端里已有的「用本机程序打开」出口，让用户自己点；你不要替他开窗口。",
].join("\n");

/**
 * #339：执行面板的「计划」只有 todo 工具一个数据源 —— 模型不 update，面板就一直停在创建时。
 *
 * 为什么还要这段：扩展自己的 `promptGuidelines`（@juicesharp/rpiv-todo 的 todo.ts:58-68）已经写了
 * 「开工前标 in_progress、完成立刻标、不许批量收尾」，但那是抽象要求，弱模型（deepseek-v4.1-flash）
 * 不照做：2026-11-10 的会话里 create 之后 99 次工具调用、0 次 todo 更新，右侧 8 行全 ○。
 * 这段把**机制**讲清楚（面板读的是快照，不调用它就不会变），比再喊一遍「记得更新」更容易被遵守。
 *
 * `PI_WEB_PLAN_HINT=0` 关掉，与 `PI_WEB_HINT` / `PI_WEB_LESSONS` 各自独立；终端会话不经过这里。
 */
export const PLAN_HINT = [
  "## 右侧「执行 → 计划」读的是你的 `todo` 工具快照",
  "它不会根据你的工具调用推断进度：你不调用 `todo` 更新，面板就一直是创建时的样子（全 ○、每项 0 步），无论你实际做完多少。所以：",
  "- 要么别建计划；一旦建了，开始某一项之前先 `todo` `update` 成 `in_progress`，做完立刻标 `completed`，再去下一项。",
  "- 不要攒到最后一次性批量标记；也不要在回话里说「已完成第 N 步」却不更新计划。",
  "- 计划本身变了（拆分、合并、加任务、任务不再需要）就当场 `update` / `create`，别留一行对不上现实的旧任务。",
].join("\n");

/**
 * D577：「我的用例库」就是 MCP 服务 `e2e`。
 *
 * 为什么要有这段：`e2e` 按 D562 注册成 `exposure: "deferred"`，pi-mcp-adapter 每轮只在 `mcp` 工具说明里
 * 列一个服务名 `e2e`，服务的 description 不进提示词。用户嘴里是界面上的叫法（「我的用例库」「局域网市场」），
 * 模型手里只有三个字母，于是先去找磁盘上叫「用例库」的目录、再去翻别的项目 —— 2026-12-11 的会话里用户
 * 说了五遍才调到它。这段只把叫法对上，不进工具 schema（5 个工具的 schema 仍按需取，D562 的初衷不变）。
 *
 * 只在 `e2e` 真的登记在 `mcp.json` 里时挂（撞名 / 没登记时说了反而误导）；`PI_WEB_E2E_HINT=0` 关掉。
 */
export const E2E_HINT = [
  "## 「我的用例库」= MCP 服务 `e2e`",
  '用户说「用例库 / 我的用例库 / 回归用例 / 局域网市场里的用例」，指的是本客户端「插件 → 局域网市场 → 我的用例库」，读写只走 MCP 服务 `e2e`（先 `mcp({ server: "e2e" })` 看工具，`e2e_save_case` 存、`e2e_record_run` 记结果），不是磁盘上哪个叫「用例库」的目录。',
  "- 发布自动用例用 `e2e_save_case` 的 `bundle`（不传 command/cwd），把测试、框架和公共模块的文本放入 files；声明 Python 版本和带哈希的 requirements，参数用 `<case>/…` / `<work>`。测试环境的站点、公司、账号、密码和数据库地址/账号/密码全部随包放入 bundle.environment，脚本从 E2E_ENVIRONMENT 或 E2E_PROFILE 读取 JSON 文件（不再支持 profile），确保保存后即可发布且新机器安装后免配置直接运行。旧格式运行目录用 `<cwd>`。回包 `portable.ok` 为 false 就按 `hint` 改完再存。",
].join("\n");

/**
 * 内网通 = MCP 服务 `peer`（D640）：同 D577 对 `e2e` 的处理，补的是叫法，不改 `deferred`。
 *
 * 为什么要有这段：`peer` 以 `exposure: "deferred"` 登记，23 颗工具的 schema 不进每轮提示词，
 * 要先经 `mcp({ server: "peer" })` / tool_search 按需取。弱模型被要求「发给内网通的某某」时
 * 只跑一次 bash 就断言「当前会话无法调用内网通的工具」（2026-12-28 实测），接着去 MCP 市场点
 * 一下「登录…」（其实只是 `pi mcp login peer` 连了一下、打印 23 tools）就以为是要登录才能用。
 * 只在 `peer` 真登记在 `mcp.json` 里时挂；`PI_WEB_PEER_HINT=0` 关掉。
 */
export const PEER_HINT = [
  "## 「内网通」= MCP 服务 `peer`",
  '用户说「内网通」「发给某人」「在群里说一声」，走的是 MCP 服务 `peer`（23 颗工具，deferred）：先 `mcp({ server: "peer" })` 看工具，再用 `peer_find` / `peer_contacts` / `peer_groups` 拿到精确 nodeId 或 groupId，发文字 `peer_send`、发文件 `peer_send_file`、图文混排 `peer_send_mixed`。',
  "- 不要只跑一次 bash 就说「当前会话无法调用内网通的工具」——工具一直都在，只是按需取。发出去的内容带「AI 代发」标记；凭据类路径一律拒发。",
].join("\n");

/** spawn 时追加到系统提示词的几段（顺序：交付 → 计划 → 用例库 → 内网通），各自一个开关、互不顶掉。 */
export function webHintArgs(e2eRegistered: boolean, peerRegistered = false): string[] {
  const out: string[] = [];
  if (process.env.PI_WEB_HINT !== "0") out.push("--append-system-prompt", DELIVERY_HINT);
  if (process.env.PI_WEB_PLAN_HINT !== "0") out.push("--append-system-prompt", PLAN_HINT);
  if (e2eRegistered && process.env.PI_WEB_E2E_HINT !== "0") out.push("--append-system-prompt", E2E_HINT);
  if (peerRegistered && process.env.PI_WEB_PEER_HINT !== "0") out.push("--append-system-prompt", PEER_HINT);
  return out;
}
