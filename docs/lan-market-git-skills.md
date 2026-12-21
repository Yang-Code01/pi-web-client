# 局域网市场 · git 技能分发（设计稿，已实现）

> 状态：**已实现（issue #1027，PR #1028；决定记录见 D609）。**
> 实现模块：`bridge/src/market-git*.ts`、`bridge/src/market-store.ts`、`peer/src/market.ts`、`web/src/market-git-settings.ts`；v1 公告协议见 [lan-market-protocol.md](./lan-market-protocol.md)。

## 为什么

v1（`pi-lan-market/1`）是「公告 + zip 字节」模型：每个节点发公告、存 blob，同 `(publisher, id)` 只能由原发布者线性推进（version 强制 `maxSeen+1`），别人想改一版只能另起炉灶，永远合不回来；冲突模型是「最新版赢、旧的丢」。多人协作维护同一技能时，需要的是分支、合并、回滚、可审计——这些是 git 的本职。

## 范围

- **只做 `skill`**（extension 视实现顺带支持，同为文本树）；`mcp` / `e2e` 维持 v1 原样。
- v1 的 zip 公告流**原样保留**，市场页两条目录并列显示；旧节点按协议 §9 的老规矩（不认识的 `delivery` 可见不可装）。

## 仓库约定

- **一个技能 = 一个仓库**，仓库名 = 技能 id；仓库根就是技能内容（文本树）。
- 每团队一个**固定组织**（Gitea org，如 `pi-skills`）；市场页按组织过滤枚举，不列组织外的仓库。
- 首发时 bridge 用 PAT 在主载体上自动建仓；组织不存在则提示先建。
- 市场元数据（名称 / 描述 / 分类 / 依赖说明）写在仓库根 `SKILL.md` 的 YAML frontmatter，与市场页字段一一对应——**元数据随内容同一 commit 演进，单一真相源**；不用 Gitea 仓库字段当元数据（无历史、映射松散）。

## 拓扑与同步

- **主载体** = 技能创建者首发所在的 Gitea 实例；**从载体** = 其余配置实例上的 Gitea mirror 仓库（Gitea 原生 pull-mirror，同步是平台白拿，不需要自写守护进程）。
- 同步节奏 = Gitea 周期 mirror + **发布动作前手动触发一次**（API），发完即一致。
- 主挂了：发布报错提示；安装自动落到从载体并标「可能陈旧」；主回来后 mirror 自动追上。
- 载体之间只存在「从拉主」一条边，不存在双主；「谁是主」不由配置易变（避免改主瞬间的分叉裁决）。

## 权限与凭据

- 谁能改 = **Gitea 仓库协作者名单**，bridge 不自建名单（两份权限数据必然漂）；非协作者连 push 的入口都没有。
- bridge 凭据 = 每人一个 Gitea 个人访问令牌（PAT），存设置页、用仓库已有的 `dpapi.ts` 加密落盘；权限边界与审计都落在 Gitea 侧。
- 不用共享令牌 / 机器级 deploy key：那会摧毁名单与审计，和协作目标直接矛盾。

## 安装与更新

- 安装 = clone 默认分支，账本记 commit；**更新 = 远端 HEAD 领先即提示**，点了拉新 commit。不用 tag 钉版（协作中忘打 tag 就发不出去；稳定性以后需要时再补 tag 选项）。
- **全部载体不可达**：允许用本地 clone 缓存重装 / 修复到缓存的 commit，面板标「离线：可能不是最新」；没装过的人装不了，明确接受。

## 下架

- 维护者在 Gitea **archive 仓库**，市场页不列 archived 仓库；unarchive 即复活。权限白拿（只有维护者能 archive）、可逆、历史全在——不在协议里发明墓碑。
- 直接在 Gitea **删仓**同样不再显示：配置了载体的节点枚举完整成功却看不到该仓库时，把它（含别的节点镜像留下的旧记录）从市场清单里滤掉，并往本机 manifest 补 delete 墓碑收敛；`git:<org>` 发布者按规范键（org 不分大小写）比较，避免各节点把组织写成 `CAS3` / `cas3` 时墓碑压不住另一份记录。
- 已安装者不受影响（沿用 v1 口径）。

## 服务器配置与发现

- 载体列表**每人本机设置页配置**；发布表单默认勾选全部健康载体（push 到主即可，从靠 mirror）。
- 市场页**从配置的 Gitea 实例枚举组织下的仓库**做目录，不沿用公告流；目录与内容同源，不会「公告说有、仓库里没有」。

## 边界与已接受的代价

- 打破 v1 的两条根基：**零中心服务**（至少要有 Gitea 常驻）与**零配置**（每台安装机要能访问 Gitea + 存 PAT）。这是为多人协作付出的、明确选择的代价（D609）。
- bridge 依赖 git CLI：仓库已有封装（`bridge/src/git.ts` / `gitops.ts` / `gitremote.ts`），不是新负担。
- 二进制负载（截图、模型）v2 不收：与 v1 zip 配额「不含大二进制」一致；真需要时走 sha256 sidecar 或 LFS，另行决定。

## 发布工作台重构（Git 管理工作台）

在原有首发建仓 + mirror 同步的基础上，发布弹窗升级为受控同步工作台（模块：`bridge/src/market-git-bindings.ts`、`market-git-sync.ts`、`market-git-workbench.ts`、`web/src/lan-git-workbench.ts`、`lan-git-wb-*.ts`）：

- **旁侧基线账本**：`<state>/market-git/bindings.json` 按源目录物理路径记录 `{ org, id, repoUrl, branch, baseCommit, managedFiles[] }`，不往用户技能目录写额外 dotfile；已从市场安装的目录自动读取 `.market-meta.json` 里的 `git.commit` 当初始基线。
- **受控同步与保护边界**：不再 `clearWorktree()` 盲目清空整仓覆盖。默认保护保留 `README.md`、`LICENSE`、`LICENSE.md`、`.gitignore`、`.gitattributes`、`.gitea/**`、`.github/**`；默认忽略 `.git`、`.market-meta.json`、`node_modules`、`.DS_Store`、`Thumbs.db` 与符号链接；支持 `selectedPaths` 勾选发布与 `resolutionMap` 冲突选择。
- **6 态同步状态机与 TOCTOU 护栏**：`untracked` / `clean` / `ahead` / `behind` / `diverged` / `archived`。远端领先且本地有改动（或无基线且远端同名文件不同）时拦截直接覆盖；服务端发布再次校验 `remoteHead === baseCommit`，仅在显式 `forceOverwrite: true` 时在远端 HEAD 上生成新覆盖提交（不使用 `git push --force`）。
- **WS 帧**：经 `market-ws.ts` 路由（统一回包 `market.git.res`）：只读 `market.git.inspect` / `history` / `diff` / `probe`；写操作（拒公网并过口令闸门）`market.git.pull`（3-way 检查，有冲突保留本地并返回冲突文件列表） / `branch`（新建分支） / `tag` / `revert`（`mode: "local"` 会清理目标提交后新增的未受保护文件） / `sync` / `archive` / `binding.reset`（重置本地基线绑定）以及升级后的 `market.git.publish`（frontmatter 支持 `name / description / category / dependencies / notes`，未传基线且无 `forceOverwrite` 时拦截覆盖）。
- **发布按钮防重**：`market.git.publish` 回包（`market.op`）到达前按钮显示「发布中…」并禁用，防止连续点击重复发提交；失败回包后恢复可点。
- **本地同名保护**：列表为技能条目计算 `localExists`（复用 `marketSkillRoots` 扫市场根与项目/用户 `.pi` / `.agents` / `.claude` / `.codex` 技能目录，有同名目录即算，不管是否账本里的）；本地已有而非市场安装的条目按钮显示「本地已有」并禁用，直接调 `market.install` 也拒绝覆盖并提示先手动移除或重命名；只有账本里同一 `(publisher,id)` 记的就是该目标路径时才允许更新覆盖。

## 实现拆分（建议的 PR 序列）

1. **协议与存储**：`SKILL.md` frontmatter 解析、账本加 git 字段（`git url / commit`）、v1/v2 目录并存的市场列表。
2. **安装链路**：clone / fetch 默认分支、commit 记账、离线缓存重装、「可能陈旧」标注。
3. **发布链路**：设置页载体列表 + PAT（dpapi）、首发自动建仓、发布 = push 主 + 触发从 mirror。
4. **市场页**：按组织枚举、archived 过滤、更新提示（HEAD 对比）。