# GitHub Copilot 多账号管理

在 **设置 → 登录** 的工具行（「添加本地模型」旁边）多了一个「GitHub Copilot」按钮，点开是一个管理弹窗，用来同时保存多个 GitHub Copilot 账号的凭据、查看每个账号的额度并一键切换。

> 它只管理 pi **官方内置 provider `github-copilot`** 的凭据，跟自定义 `copilot` 代理（`models.json` 里的 `http://localhost:4141/v1` 等）和 `gh` CLI 的登录身份都没有关系。自定义代理模型的请求走自己的 `apiKey`，不吃这份凭据。

## 能做什么

- **添加账号（3 种方式）**
  - **OAuth 登录新账号**：弹窗内直接发起 GitHub 设备码登录，显示设备码、一键复制、打开验证页和过期倒计时。展开「企业版域名（可选）」填 `company.ghe.com` 即可走 GitHub Enterprise 域名登录。
  - **粘贴 token**：粘贴已有的 GitHub OAuth token（`gho_…` 或 `github_pat_…`）。bridge 先调 GitHub 接口查出真实账号名再入池；输入框是密码掩码，提交后立即清空。
  - **导入当前凭据**：打开弹窗时，若 `auth.json` 里已登录了 `github-copilot` 但它还没在池子里，会显示一条提示和「导入当前凭据」按钮，一键收进池子并标为「当前使用」。
- **切换当前使用**：点卡片的「切换」后，bridge 用该账号的 refresh token 换取最新短期 Copilot token（`access` / `expires`），用 pi 自带的 `FileAuthStorageBackend`（`proper-lockfile`）加锁写进 `~/.pi/agent/auth.json` 的 `github-copilot` 键，不动其它 provider。
  - **正在运行的会话不需要重启或重新选模型**：pi 每次请求都会检查 `auth.json` 的 revision 并读取最新 token（已用真实 pi RPC 进程原型验证：外部改写 `auth.json` 后下一轮请求的 `Authorization` 立刻变成新号）。
  - 如果当前会话模型不是官方 `github-copilot/*`，切换成功后弹窗横幅会明确提醒「当前模型不会走这份凭据」。
- **额度查看与刷新**：每张账号卡展示套餐（`copilot_plan`）、AI 积分（`premium_interactions`）已用/总额、剩余百分比进度条、超额已用量与是否允许超额、月度重置时间、拉取时间。支持单卡刷新和顶部「全部刷新」（强制绕缓存、bridge 端并发上限 3）。bridge 缓存额度快照 60 秒。
- **重新授权与换 token**：卡片上的「重新授权」走 OAuth 设备码覆盖该卡的凭据；「换 token」直接粘贴新 token 覆盖。重新授权得到的若已是池里另一个 GitHub 账号，会自动合并重复卡，保留目标卡 id。当 `refresh` 被撤销（401/403）时卡片标红提示凭据失效，不自动删卡。
- **移除**：从账号池删除卡片。如果删的是当前正在 `auth.json` 里生效的号，会先弹确认框，可选「只从池移除」或「确认移除并登出」（同时清掉 `auth.json` 里的 `github-copilot`）。`Esc` 会先关确认框，再按一次才关弹窗。
- **多标签同步**：任一浏览器标签页切换或改动账号池后，bridge 广播 `copilotAccounts.state` 帧，所有打开中的弹窗同步刷新「当前使用」高亮。

## 存储与安全

- **账号池文件**：`<stateDir>/copilot-accounts.json`（目录权限 `0700`、文件 `0600`，先写临时文件再 `rename` 原子替换；Windows 上忽略 POSIX mode）。字段包含 `id`、`login`、`enterpriseUrl`、`refresh`、缓存的 `access` / `expires`、`addedAt`、`lastUsedAt`。
- **「当前使用」的判定**：看 `auth.json` 里 `github-copilot.refresh` 与池中哪张卡一致，不靠容易漂移的独立布尔位。
- **脱敏**：所有下发给页面的帧（`state`、`usage.result`、`action.result`、`oauth.*`）都只带账号视图，绝不包含 `refresh` / `access`；日志也只记账号名。
- **二次口令（StepUp）**：读取列表、查询额度、发起 OAuth 不加额外门槛；凡是要写 `auth.json` 或改池的操作（导入当前凭据、导入 token、切换、移除）全部走与 `auth.logout` 相同的 `requireStepUp()` 门禁。StepUp 过期时页面弹口令框，验证通过后用户重发一次操作即可（bridge 收到过期请求当次不执行，绝不绕过）。

## 与 Copilot 积分的联动

切换成功后 bridge 会调用当前会话的 `session.refreshCopilot()`（若存在），重拉账号额度并推给执行面板；至于 `copilot_internal/user` 接口本身，pi 的 `AuthStorage` 与积分统计模块也会在下一次请求时读到新的 token。详见 [Copilot 积分](../COPILOT-CREDITS.md)。

## 实现落点

- 桥端：
  - `bridge/src/copilot-accounts-core.ts`：池存储、OAuth 设备码轮询、GitHub 接口、额度缓存；
  - `bridge/src/copilot-auth-writer.ts`：封装 pi 的 `FileAuthStorageBackend` 加锁写 `auth.json`；
  - `bridge/src/copilot-accounts.ts`：`copilotAccounts.*` WS 路由 + `createCopilotAccountsBridge` 组装入口，`bridge/src/index.ts` 只做一行委派和 `ws.close` 取消本连接 OAuth 轮询。
- 页面端：`web/src/copilot-accounts-dialog.ts` + `copilot-accounts-dialog.css`（独立居中 Dialog，`markSurface(..., "window")`，文案走 `tr()`），`web/src/settings-login.ts` 只放按钮、顺带观察 `session` 帧记录当前 provider 并在 `handleMsg` 委派。

## 怎么验

- 单测（含 20 路并发锁写入、池空自动激活、切号不破坏其它 provider、额度缓存与 401 失效、OAuth 重授权合并、StepUp 门禁）：
  ```bash
  npm run test:copilot-accounts
  ```
- 端到端探针（起完全隔离的临时 bridge + 临时 `PI_CODING_AGENT_DIR` + 本地 mock GitHub API + Playwright 实测弹窗；不碰 7864，也不碰真实 `auth.json`）：
  ```bash
  npm run build:bridge && npm run build:web
  node probes/copilot-accounts.mjs
  ```
  （若系统 `node_modules` 没装 playwright，可设 `PW_PATH` 指向本机已有的 `playwright/index.mjs`。）

## 环境变量

测试桩可用 `PI_COPILOT_GITHUB_API_BASE` 把 Copilot 多账号池调用的 GitHub API / 换 token 基地址指到本地 mock server（详见 `docs/ENV.md`）。正常使用不需要设置。
