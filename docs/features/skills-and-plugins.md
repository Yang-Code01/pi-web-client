# 技能与插件

页面里有两个入口，都在输入框下方：「技能」和「插件」。它们管的是两种东西 —— 技能是**告诉 agent 怎么做一件事**的文档，插件是**给 agent 加能力**的包。

## 技能

- 输入框下方「技能」按钮打开补全式弹层（**不是**模态）：默认按使用次数列前六个，选中就往输入框插入 `/skill:name`；点外面就关，那一下点击照常生效。
- 技能商店在面板底部右侧「商店」：搜 [skills.sh](https://skills.sh)（社区技能目录，按安装量排，说明读自各仓库的 `SKILL.md`），装到全局 `<agentDir>/skills` 或当前项目 `.pi/skills`。
- 「按地址安装」支持 `owner/repo`、GitHub 链接（可带 `/tree/<ref>/<path>`）和本机目录。
- 「已安装」列出 pi 会加载的全部技能并分组（用户 / 项目）；用户技能可以卸载（两次点击才算数，junction 只断链），项目技能只读。
- 每一行还有「使用 / 查看」：前者把技能填进输入框，后者在预览面板打开那份 `SKILL.md` —— **看不算用**，不新开会话、不调模型。公网隧道下不给看绝对路径（D281）。
- 改完弹窗顶部有一颗「重新加载当前会话」。

## 插件

输入框下「技能」旁的「插件」按钮（有可更新时带数字角标；可以在 pi 设置 → 插件与 MCP 里关掉）。三页：

- **插件市场**：数据是 npm 上带 `pi-package` 关键字的 pi 包（和 pi.dev 画廊同源），三列瀑布流、搜索 / 分类 / 排序、最近收录、收藏与屏蔽，按月下载量排。页面下半是「已安装」：pi 包（带版本）、内置与单独的插件、MCP 服务器和它们的工具；打开时联网查更新，只在有新版时出现「更新 / 全部更新」；插件和 MCP 可以启停，卸载要两次点击。
- **MCP 市场**：官方 MCP Registry，按 GitHub star 排，支持搜索、分类（npm / PyPI / Docker / 远程）与一键安装（MCP 支持 npx / uvx / Docker / 远程 HTTP，密钥只以 `${变量}` 写进 `mcp.json`）。
- **局域网市场**：见下一节。

pi 包还能「**停用**」而不卸载：写进 `autoload: false`，文件留在盘上、随时再启用，不另立开关。停用后已经开着的会话要重新加载才生效，项目里同名的那条会顶替全局的（D287）。

## 局域网市场

插件面板里多一页「局域网市场」，三颗子页签：

- **技能与插件**：技能 / 扩展 / MCP 可以发布到局域网里，别人看到清单、确认来源后一键装，装完自己也成了一面镜像；发布者离线之后，字节还能从别的节点上取（sha256 强校验）。
- **回归用例**：别人发布的 e2e 用例包，顶部按分类 / 关键字 / 排序筛选并支持上传用例包，下方采用与「我的用例库」同构的三栏视图（按发布者 + 组名聚合、支持子组与依赖顺序、中栏底部支持「安装整组」及自己发布组的「删除整组」）。市场页只负责浏览与安装，不再提供直接执行按钮；安装后提示已加入「我的用例库」并可一键跳转前往执行。发布（含上传）时发布者工作目录里的绝对路径会换成 `<cwd>`、用例自己目录换成 `<case>`，换不掉的本机绝对路径（`C:/…`、`/c/…`）直接拒绝发（D574）。
- **我的用例库**：本机的回归用例库，组 / 用例 / 正文三栏；宽版满高三栏（拖大窗口时铺满全宽），窄版按容器宽度收成两栏；库页不画市场顶栏，只留库自己的标题、MCP 状态与刷新。用例创建与修改统一走 MCP 服务 `e2e` 交给 AI，界面不再保留手写「编辑」与「新建用例」表单（保留「改组名」与两步确认「删除」）。「一键全部执行」（单任务互斥）与单条「自动执行」在运行中按钮保持可点，点击可随时重新打开实时进度窗，刷新或重开面板后由桥端同步活跃批量任务。用例库的代码与存储仍在 `web/src/e2e/` 与 `<state>/e2e`，不寄生在技能或 MCP 里（D559 / D571）。用例的 `cwd` 在本机不存在时（市场装来的旧包会夹着发布者的路径）右栏标一句「这台机器上没有」，自动执行落到当前会话目录并在第一句里说明（D574）。右栏「最近结果」与标题行的结果都是按钮，点开那一次的执行计划弹窗；按钮里带短时间（`12/13 23:23`），完整时间在悬停提示与弹窗里（D584）。AI 侧走 MCP 服务 `e2e`：会话系统提示词里写明「我的用例库 = `e2e`」（`PI_WEB_E2E_HINT=0` 可关），`save_case` 回包带 `portable` 体检，发布时才会被拒的本机路径存的时候就指出来（D577）。

协议在 [docs/lan-market-protocol.md](../lan-market-protocol.md)。技能改走 git 载体分发（多人协作维护）的设计共识在 [docs/lan-market-git-skills.md](../lan-market-git-skills.md)（**未实现**，D585）。

### 分享自包含回归用例（v1）

AI 调 `e2e_save_case` 时用 `bundle` 代替 `command` 和 `cwd`。示例：

```json
{
  "group": "示例",
  "name": "独立工作目录",
  "bundle": {
    "engine": "python",
    "python": "3.12",
    "entry": "tests/check.py",
    "args": ["<case>/data.txt", "<output>"],
    "files": {
      "tests/check.py": "import sys, pathlib\nassert pathlib.Path(sys.argv[1]).read_text() == 'ok'",
      "data.txt": "ok"
    }
  }
}
```

**随包测试环境。** 需要业务站点或测试库时，保存阶段在 `bundle` 内加 `environment`，例如：

```json
{
  "base_url": "https://test.example.org",
  "login_company": "Demo",
  "user": "tester",
  "password": "test-password",
  "db": { "url": "postgresql://test.example.org:5432/demo", "user": "reader", "password": "db-password" }
}
```

只有 `base_url` 必填；传 `db` 时须同时给地址和用户名（`password` 可选）。禁止未知额外字段、URL 内嵌凭据与查询参数。MCP `save_case` 不再接受 `profile` 字段，确保保存后即可直接发布；新机器安装时生成 `public-environment.json`，运行时按已确认的包内容重新生成，`E2E_ENVIRONMENT` 与 `E2E_PROFILE` 均指向该文件，无需任何本机手工配置。

**旧包 `profile` 拦截。** 历史上声明了 `profile`（依赖 `<state>/profiles/<name>.json`）的旧包仍可在本机兼容运行，但**不允许发布或上传到局域网市场**（即使发布者本机存在对应 profile 文件也会被拒绝），必须先把账号、密码和数据库配置合并到 `bundle.environment` 并移除 `profile` 后重新保存。

**发布失败提示。** 单条、整组发布或上传用例包收到失败明细时，用「知道了」确认框显示失败数 / 总数，相同原因合并列出全部用例名。长消息可以滚动和复制，不会定时消失。全部成功仍用短提示。

**保存与发布。** `portable.configuration.mode` 为 `embedded`（随包环境）、`local-profile`（旧包依赖本机授权，禁止发布）或 `none`（未声明）。活动包内脚本发现本机路径或旧包仍带 `profile` 时，市场发布和 ZIP 上传会拒绝。检查读取实际脚本文本而非序列化后的 JSON，忽略旧包副本。

- 把脚本、用到的公共模块和数据作为 UTF-8 文本收齐（包上限 3 MiB），不依赖当前会话、发布者的 Skill 或 `.scratch`。系统不会自动推断动态导入。保存、发布和运行会检查入口、包内文件参数、依赖声明及路径；内容指纹绑定确认的版本。旧用例仍可走 AI，引用 `.agents/skills` 或 `.scratch` 的旧命令需迁移后再发。两端都需支持 v1。
- Python 声明版本，`requirements` 中每个依赖（含传递依赖）一行 `包名==版本 --hash=sha256:实际的64位十六进制wheel摘要`，可重复哈希参数。只装 wheel。优先 PATH 上的 uv；Windows x64 缺失时从官方 GitHub 下载并校验固定版本，其他平台先装 uv。uv 按需获取解释器和依赖，首次需要可用下载源，环境按平台、版本和依赖缓存在 `<state>/runtimes`。`node` 使用桥的 Node，不自动安装 npm 包；`bash` 要求本机 Bash，声明 `python` 后从 `E2E_PYTHON` 读取解释器。
- `browser: true` 要求本机 Chrome、Edge 或 Chromium，`E2E_BROWSER` 提供路径，不负责启动调试端口。测试环境账号密码直接放进 `environment` 随包发布，不再使用 `profile`。请勿打包私钥（`.pem`/`.key`/`.pfx`）。
- 通过原来的市场发布和安装。只确认信任的来源：独立目录**不是沙箱**，程序以当前用户权限运行。每次解包到 `<state>/e2e-artifacts/run-*`，参数支持 `<case>`、`<work>`（进程 cwd）、`<output>`，对应 `E2E_CASE`、`E2E_WORK`、`E2E_OUTPUT`。脚本自己写截图、视频到输出目录，断言失败务必非零退出。Bridge 直接记录 pass / fail / blocked 和 `run.log` 路径，不调用模型。日志和工作目录保留在本机，使用后按需清理。

## 边界

- **公网隧道下只读**：能看能搜，不能装、不能卸。
- 装东西是**真的动盘**（写 `~/.pi/agent` 或项目的 `.pi/`），所以卸载给了两次点击这道坎。
- 插件与 MCP 的启停改的是 pi 的配置；已经开着的会话要重新加载才认。

## 用例

```bash
node bridge/tests/ext-manager.mjs    # 清单与版本、启停、商店 → pi mcp add、按钮开关、公网只读
node bridge/tests/skill-store.mjs    # 地址解析、仓库树 → 目录、安装 / 重装 / 防覆盖、卸载与链接
node probes/skill-store.mjs          # 真 Chromium：面板入口、两段式搜索、装 / 卸、按地址安装
npm run test:skill:ui                # 「使用 / 查看」：看不算用、公网不给绝对路径
npm run test:e2e-lib                 # 用例库存储 / 市场包 / 便携写法（<cwd> 与 <case>、拒发、旧包降级）
```
