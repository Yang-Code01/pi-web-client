# 局域网共享市场协议 v1（`pi-lan-market/1`）

> 状态：**首版已实现并验收（2026-11-14，schema `pi-lan-market/1`）。** 决策依据 `docs/DECISIONS.md` D248（R1~R7 共 25 项决策 + 实施补记）。
> 本文是可进版本库、可给所有节点参照的协议规范与实现约定；逐文件施工清单见 `.scratch/lan-market/PLAN.md`（被 `.gitignore:7` 忽略）。
> 标「可改」的字段是可逆默认值，改动不动 25 项决策的前提。

## 1. 范围与传输

- 每个部署了本程序的节点都是**发布者**兼**镜像**，复用组播 `239.255.42.99:7866` / HTTP `7865`（`peer/src/config.ts:10-12,69-71`），零中心服务。
- `PROTO = 1` 保持不升（`peer/src/config.ts:6`）。旧节点没有 `/market/*`，返 404 时记为 `unsupported` 并跳过，**不把它从在线表剔除**。
- 节点列表来自 `bridge/src/peer.ts:106-125` 每 5 秒拉的本机 `GET /status`；打开市场 tab 时才逐个在线节点拉一次 `GET /market/manifest` 再合并，无后台同步。
- 公网隧道（`bridge/src/index.ts:1682-1683` 的 `stepUntil = 0`）下市场只读，写操作在 bridge 侧拒掉。

## 2. 三个端点

| 端点 | 暴露面 | 说明 |
| --- | --- | --- |
| `GET /market/manifest` | LAN 开放，无身份校验 | 返回 `published` / `tombstones` / `blobs` 三层快照 |
| `GET /market/blob?publisher=<nodeId>&id=<local id>&sha256=<hex>` | LAN 开放，不要求好友 | 取本节点实际持有的 zip 字节；路径沿用 R4 的 `id=&sha256=`，`publisher` 是 R5 复合主键补的查询参数 |
| `POST /market/publish` | **仅回环** | bridge 用原始字节调：发布 / 删除 / 登记镜像 |

- 路由插在 `peer/src/http.ts:137-144` 的单 `createServer` 连续 `if` 分发里；兜底仍是 `peer/src/http.ts:453-456` 的 404。
- 单包上限沿用 `peer/src/http.ts:402` 的 64 MB；超限 `413 { "error": "太大了（上限 64 MB）" }`。
- `POST /market/publish` 非回环 403（口径同 `peer/src/http.ts:77-86`）。
- `GET /market/blob` 只按 `sha256` 命中磁盘上的 `blobs/<sha256>`；`publisher` / `id` 仅用于日志与一致性核对，不相符返回 404。
- peer 侧不解析 zip（无 zip 依赖）：解包、`safeName` / `safeRelative`、sha256 计算全部在 bridge 用 `fflate ^0.8.3`（`bridge/package.json:18`）做。

## 3. `POST /market/publish` 帧格式

```
uint32BE  manifestLen      // manifest JSON 的 UTF-8 字节数（大端）
bytes     manifestJson     // 与 zip 内 manifest.json 完全同一份内容
bytes     zipBytes         // delivery:"archive" 时为 zip 原始字节；其余 / delete 时长度 0
```

- `manifest.action`：`publish` | `delete` | `mirror`。
  - `publish`：本机原创发布；同 `(publisher, id)` 更高 `version` 即改版。
  - `delete`：写墓碑，删本机对应 blob；**不动已安装**。
  - `mirror`：安装成功后登记「见过的 published 快照 + 该版本 zip 字节」为本节点可得字节。
- peer 只校验帧长、`manifestLen` 合理、`sha256` 为 64 位 hex、`size` 与实际 `zipBytes` 长度一致；`publisher` 必须等于本机 `nodeId`（`peer/src/config.ts:98-111`）。
- 技能与插件页保留「从已安装发布」与「发布技能到 Git 载体」两种入口，已移除上传手工 zip 入口及 `POST /api/market/publish-zip`；回归用例包上传（`e2e.upload`）与 `source.kind: "zip"` 也已在 D616 一并删除（用例写进库里只走 MCP 服务 `e2e`，发布在「我的用例库」点按钮）。发布者字段一律以 bridge 从本机 `/status` 读到的为准，不采信包里写死的值。
- `market.sources` 的发布候选技能除当前项目与全局目录外，还扫描本机工作区列表里的其他项目根（`scope: "other"`，带 `project` / `projectPath`），避免发布弹窗只能选当前项目和全局。

## 4. `GET /market/manifest` 响应

```json
{
  "schema": "pi-lan-market/1",
  "proto": 1,
  "nodeId": "3f2b…",
  "nickname": "小杨",
  "hostname": "DESKTOP-ABC",
  "generatedAt": 1763053200000,
  "published": [
    {
      "schema": "pi-lan-market/1",
      "action": "publish",
      "publisher": "3f2b…",
      "id": "jira-helper",
      "type": "skill",
      "name": "Jira 助手",
      "description": "从工单号生成测试用例草稿",
      "version": "1.2.0",
      "category": "公司/售后/Jira",
      "nickname": "小杨",
      "hostname": "DESKTOP-ABC",
      "at": 1763053200000,
      "delivery": "archive",
      "size": 184320,
      "sha256": "…64 位 hex…",
      "dependencies": "Node >= 22，无额外依赖",
      "notes": "首次使用需填 Jira 站点地址"
    },
    {
      "schema": "pi-lan-market/1",
      "action": "publish",
      "publisher": "3f2b…",
      "id": "ABC-123-登录后能进首页",
      "type": "e2e",
      "name": "登录后能进首页",
      "description": "登录成功的冒烟回归",
      "version": 1,
      "category": "ABC-123",
      "at": 1763053200002,
      "delivery": "archive",
      "size": 2048,
      "sha256": "…64 位 hex…",
      "e2e": {
        "group": "ABC-123",
        "name": "登录后能进首页",
        "command": "node scripts/smoke.mjs",
        "expect": "进到首页且右上角有昵称",
        "cwd": "",
        "jira": "ABC-123"
      }
    }
  ],
  "tombstones": [
    {
      "schema": "pi-lan-market/1",
      "action": "delete",
      "publisher": "3f2b…",
      "id": "old-helper",
      "version": "1.1.0",
      "at": 1763053200001
    }
  ],
  "blobs": [
    { "publisher": "3f2b…", "id": "jira-helper", "version": "1.2.0", "sha256": "…", "size": 184320 }
  ]
}
```

- `published` 是**记录集合**，不是裁决结果：镜像把见过的全部公告原样转发（R7），合并端自己排序；重复转发不改变结果。
- `tombstones` 同样是见过的全部墓碑集合。
- `blobs` 只列本节点磁盘上真实存在的 `(publisher, id, version, sha256, size)`，不含绝对路径、不含配置内容（R6）。
- 首版不分页（可改）；单节点 manifest > 1 MB 时 bridge 截断并在 tab 提示。`bridge/src/peer.ts:130-155` 的 `request()` 有 `AbortSignal.timeout(4000)`，拉不动的节点按 `unsupported` 跳过。

## 5. 合并与裁决

- 主键 `(publisher, id)`；每条 published / tombstone 带 `version`（同 key 单调递增）与 `at`（发布者本机毫秒时间戳）。
- 排序键 **`(version, at)`**：`version` 高者优先；`version` 相同取 `at` 大者。
- 墓碑参与同一排序：其 `version` 记被删时的版本，`at` 大于它要压掉的公告 → 压掉所有更早公告。
- 删后同 id 重发：新公告 `version + 1` 且 `at` 更大，排在墓碑之前，条目复活（R7）。
- 列表只展示每个 key 的最新版（R4）；安装时对目标版本从 `blobs` 挑在线节点拉，确认页分列「原发布者」与「当前镜像主机」。
- 下载后按清单 `sha256` + `size` 强校验，不符拒装（R4）。
- 时钟回拨 / 手改系统时间会让排序反常 —— R6 已接受，确认页写明「局域网可信，非密码学保证」。

## 6. 包格式 `manifest.json`

`manifest.json` 放在 zip 根；字段见 §4 的 `published` 单条（删掉 `schema` 之外的冗余嵌套）。补充约定：

- `type`：`skill` | `extension` | `mcp` | `e2e`。
- `delivery` 与 `type` 组合决定安装分派（R6）：

| type | delivery | zip 内容 | 安装动作 |
| --- | --- | --- | --- |
| `skill` | `archive` | `payload/**` 实体文件 | 解到技能目录 + 写 `.market-meta.json` |
| `skill` | `git`（issue #1027 / D609，见下） | 空（无 zip 字节） | clone 仓库默认分支到技能目录 + 账本记 commit |
| `extension` | `archive` + `extensionKind:"loose"` | `payload/**` 文件 / 目录 | 放到 `.pi/extensions/<id>/` + 登记 settings |
| `extension` | `source-ref` + `source:"npm:…"` + `requiresNetwork:true` | 空 | `piCli({op:"pkg.install", source, local})` |
| `mcp` | `config-fragment` + `config:{mcpServers:{…}}` + `requiredVars:["JIRA_TOKEN"]` | 空 | 确认页填 `${VAR}` → `piCli({op:"mcp.add", …})` |
| `e2e` | `archive` + `e2e:{…}` | `payload/<用例名>/CASE.md` + `case.json` + 脚本 | 解到**用例库自己的目录** `<state>/e2e/<组>/<用例>/`（`bridge/src/e2e/store.ts`），账本记全局一份 |

### `delivery: "git"`：git 载体技能（issue #1027 / D609）

设计稿 `docs/lan-market-git-skills.md`（issue #1026）：一个技能 = 一个 Gitea 仓库（仓库名 = 技能 id），市场元数据写在仓库根 `SKILL.md` 的 frontmatter 里、随内容同一 commit 演进。本节记协议形状、存储、安装更新、发布与仓库枚举。

- **记录形状**：`published` 单条多一个可选 `git` 对象，`delivery` 白名单多一个 `"git"`：

  ```json
  {
    "delivery": "git",
    "git": { "url": "https://gitea.example.com/team/my-skill.git", "commit": "3f2b…（4~64 位 hex）" }
  }
  ```

- **门禁**（账本 / 清单两处 `normalizeRecord` 共用同一规则，`bridge/src/market-git.ts` 的 `normalizeGitRef`；peer 侧因依赖方向白名单各维一份同形状）：`url` 非空字符串（截 2000），`commit` 是 4~64 位十六进制（小写化）。畸形就**丢字段保行**——手改 / 半截的账本或公告不该拖垮整条记录。
- **`size` / `sha256`**：git 条目没有 zip 字节，沿用 `source-ref` / `config-fragment` 的口径——`size: 0`，`sha256` 填「去掉 `sha256` 字段后的规范 manifest JSON」的 sha256；**不进 `blobs`**。
- **双写口径（可见性）**：v2 节点把枚举到的 git 条目也写进自己的 manifest（`delivery: "git"`）；v1 节点的 `normalizeRecord` 把不认识的 `delivery` 落回 `"archive"`、`git` 字段被洗掉 → 找不到字节 → **可见不可装**，正好满足 issue 验收口径，不需要按 schema 号分流。
- **SKILL.md frontmatter 市场字段**：`bridge/src/skills.ts` 的 `frontmatter()` 除 `name` / `description` 外还读 `category` / `dependencies`，与市场页表单字段一一对应（写法同 `description`：单行 / 引号 / `>` 折叠 / `|` 保换行）。
- **账本**：`market-installed.json` 的行多一个可选 `git: { url, commit }`，记装的那个 commit；v1 安装的行为 `undefined`，读回时逐行过 `normalizeGitRef`（坏 git 字段丢字段保行）。另记 `gitSource: "primary" | "mirror" | "offline"` 供列表标「可能陈旧 / 离线：可能不是最新」。
- **安装 / 更新**：按清单的 `git.url` 先拉主载体，再试配置载体上的同名 mirror 地址，拉进 `<state>/market-git/cache/<hash>.git` 裸仓缓存，检出清单的 commit 到技能目录；清单 commit 与账本不同即 `hasUpdate`，再次安装即覆盖更新。全部载体不可达时退回本地缓存里装过的旧 commit（`gitSource:"offline"`），没有缓存则报「git 载体都拉不到：…」。
- **载体配置**：`<state>/market-git/config.json` 存固定组织 `org` 与 Gitea 载体列表；每个载体的 PAT 存 `<state>/market-git/pat/<carrierId>.secret`（`dpapi.ts`，Windows DPAPI、其余平台 0600），页面只看到 `hasToken`。WS 帧：`market.git.config`（读）/ `market.git.config.set`（写，拒公网并过口令闸门）。
- **发布与 Git 管理工作台**：`market.git.publish` 在固定组织下首发自动建仓（组织不存在原样回 Gitea 的错误），按受控同步边界（保留 `README.md / LICENSE / .gitignore / .gitea/** / .github/**` 保护文件、按 `selectedPaths` 与 `resolutionMap` 写入、校验 `baseCommit` 防并发覆盖）更新根 `SKILL.md` frontmatter、以自定义 `message` 提交并 push 目标分支，可选创建 `tag` 并把基线写入 `<state>/market-git/bindings.json`；其余勾选载体建 pull-mirror 并调 `mirror-sync`。配套 WS 动作经 `market-ws.ts` 统一回 `market.git.res`：只读 `inspect` / `history` / `diff` / `probe`，写操作 `pull` / `branch` / `tag` / `revert` / `sync` / `archive` / `binding.reset`。
- **仓库枚举（市场页）**：按 `org` 列所有配置载体的仓库，过滤 `archived`；同名仓库优先取非 mirror 那份做主载体（主不可达时可用 mirror 的 commit 与 SKILL.md 内容）。元数据读默认分支根 `SKILL.md` 的 frontmatter，`git.commit` 取默认分支当前 commit；结果以 `publisher: "git:<org>"` 双写进本机 peer manifest。列表并列展示 v1 公告与 git 仓库，确认页显示仓库 URL、当前 commit 与 Gitea 协作者设置入口；不再枚举到的旧条目向本机 manifest 发 delete 墓碑清理（archive / 删仓后不残留，unarchive 时 version/at 抬过墓碑复活）。

### `e2e` 子对象（D561）

`type: "e2e"` 的公告**可以**多带一个 `e2e` 对象，让「没安装也能浏览」：

| 字段 | 说明 |
| --- | --- |
| `group` | 组名（D560：组就是组名字符串；`ABC-123` 这种写法就是 Jira 票）。安装落盘时用它当第一层目录 |
| `name` | 用例名，同时也是落盘的第二层目录与会话名 |
| `command` | 那条命令；空串 = 手工用例 |
| `expect` | 期望摘要（一句话判据） |
| `cwd` | 建议的工作目录；空串 = 用执行时会话的 cwd。发布时发布者的绝对路径不会原样发出去（见下面「用例里的便携写法」） |
| `jira` | 可选票号，与组名解耦 |

- 子对象**只是索引**，不是权威：装的时候以 zip 里那份 `case.json` 为准，落盘目录名由 `group` / `name` 决定（不合法就拒绝安装，不做 slug 化 —— 名字就是身份）。
- 缺 `e2e` 的 `type: "e2e"` 公告仍然可装：组退到 `category`，再退到「未分组」。
- `e2e` 不分「全局 / 当前项目」两档：用例库只有一份（`<state>/e2e`），安装只记全局账本。
- **旧节点**：两处 `normalizeRecord` 对不认识的 `type` 落回 `skill`，所以旧桥会把 `e2e` 条目显示成「技能」，且没有这个 type 的安装分派 —— 列表里能看见，装不了（`marketInstall` 会回「不认识的包类型」）。升级前不要指望旧节点能装。
- `source-ref` / `config-fragment` 没有 zip 字节：`size: 0`，`sha256` 填「去掉 `sha256` 字段后的规范 manifest JSON」的 sha256，用于发现公告被改；它们不进 `blobs`，列表打「需联网」/「需填变量」标。
- zip 配额复用 `bridge/src/skillstore.ts:588-590`：单文件 ≤ 16 MB、总解压 ≤ 64 MB、文件数 ≤ 400；拒绝绝对路径、`..`、盘符、NUL、符号链接；不含 `node_modules` / 站点包 / 大二进制。
- MCP 只分享配置片段，不内置运行时代码；secret 由各人自己填（R3）。

### 用例里的便携写法 `<cwd>` / `<case>`（D574）

用例的 `command` 与 `cwd` 指的是**运行那台机器**上的目录，原样发出去换台机器就指向不存在的路径（用户现场：同事装了点「自动执行」，只得到「开会话失败：工作目录不存在：C:/api/.scratch/…」）。约定：

- **发布 / 上传时**：`cwd` 里的绝对路径、以及命令里同一目录的三种写法（`D:/a`、`D:\a`、git-bash 的 `/d/a`）都换成 `<cwd>`；用例自己目录的绝对路径换成 `<case>`；换完之后 `cwd` 落成空串（等价于「用执行时会话的 cwd」），**例外**是发布者的 `cwd` 就等于用例自己的目录 —— 那时发 `<case>`，装上去照旧开在用例目录里。发布者本机的 `case.json` 一个字都不动。
- **换不掉的本机绝对路径直接拒绝发**：盘符锚定的 `C:/…`、`/c/…`，既不在 `cwd` 之下也不在用例目录里 —— 这种路径别人机器上没有，要改成相对路径、或者把脚本放进用例包用 `<case>` 引用。判定要求这截路径落在 token 头上（`s/a/b/g`、`feature/a/b` 里的 `/a/` 不算）。
- **安装不改写**：包里的 `case.json` 原样落盘（`<cwd>` / `<case>` 留着）。
- **运行时替换**：`e2e.run` 把 `<cwd>` 换成开会话用的目录、`<case>` 换成 `<state>/e2e/<组>/<用例>`，`<cwd>` 也可以直接写在 `cwd` 字段里（=`<case>` 则是开在用例目录里）。
- **占位符只换字符串、不补引号**：用例名 / 目录名里有空格时，命令里自己写引号（`bash "<case>/e2e.sh"`），否则替换完会被按空格劈开。
- **旧包不判死**：已经发出去的包夹着发布者的绝对 `cwd`，安装照旧成功；运行时发现本机没有这个目录，就落到一个一定存在的目录（当前会话的，没开会话就用用例自己的）并在第一句里说明「原路径是发布者机器上的」，用例库面板同步标一句「这台机器上没有」。

## 7. 落盘、缓存与安装

```
~/.pi-peer/market/                      # stateDir() 见 peer/src/config.ts:31-38,98-111
  index.json                           # { published: [...], tombstones: [...], blobs: [...] }
  blobs/<sha256>                       # zip 原始字节
  meta/<sha256>.json                   # { publisher, id, version, size, at, original:boolean,
                                       #   installedAt, lastUsedAt }
```

- 2 GB 软上限（可改）：超限优先淘汰 `original:false` 且 `installedAt` 为空、`lastUsedAt` 最久远的镜像字节；本机原创发布与墓碑记录不淘汰。
- 安装落点与现有来源标记隔离（R5）：统一写 `.market-meta.json` `{ publisher, id, version, sha256, installedAt, scope }`，**不写** `.pi-store.json`、不写 `marker.local`、不挂到 `pkg.list` 的 `local` 来源；卸载走市场自己删目录 + 撤登记。避开 `bridge/src/skillstore.ts:640-653`、`bridge/src/market.ts:241-271`、`bridge/src/picli.ts:57-87` 三处已知坑。
- `scope` 沿用「全局 / 当前项目」下拉（`web/src/app.ts:13032-13038`）：全局 = `agentDir`，项目 = `<cwd>/.pi`。
- 墓碑只隐藏条目并删镜像缓存，**不动已安装**；新版只提示、不静默升级。

## 8. 信任模型与残留风险

- **不加签名**（R6）：公告 / 墓碑明文合并，sha256 只负责字节不被传输偷换；「仅原发布者可改删」是协作约定，不是密码学保证。
- 已接受的风险：同网段可冒名发布 / 伪造墓碑藏条目；原发布者离线期间镜像仍可装且墓碑等其上线才收敛；pi 包离线装不了；时钟回拨使裁决反常；blobs 全量公开暴露「这台装过哪些包」；2 GB 淘汰最久未用的镜像字节。
- 安装确认页必须明示：原发布者、当前镜像主机、完整文件清单、依赖 / 启动说明、MCP `${VAR}` 输入框，以及上述风险。

## 9. 兼容性与演进

- 旧节点：无 `/market/*` → 404 → `unsupported`，在线表照常显示；不升 `PROTO`。
- git 条目对旧节点：`delivery` 白名单没有 `"git"` → 落回 `"archive"` → 可见不可装（见 §6「`delivery: "git"`」的双写口径），在线表与 v1 zip 公告流不受影响。
- 协议演进：`schema` 取 `pi-lan-market/1`，未来不兼容升级改 schema 号并让 bridge 按号分流；本版不预留未知字段忽略策略以外的兼容承诺。
- 可改默认值：端点路径、1 MB manifest 截断、8 并发拉取、2 GB 上限、分类示例「公司 / 项目 / 其他」、`.market-meta.json` 文件名、tab 文案（走 `tr()` 并补 `web/src/i18n/en.ts` / `web/src/i18n/ja.ts`）。
