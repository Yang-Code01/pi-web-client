# 截屏问 / 随手问 property tests 清单与计划

范围（2026-12-25 确认）：只做**截屏 / 随手问**相关的已修 bug。方式：**零依赖 seeded generator**（不引 fast-check）。先出清单与计划 + 模板 + 首批试点，跑通后按 Phase 批量实现。决策条目等 #1136 合入后再按当时 main 最大号顺延登记，避免撞号。

## 分层与模板

- **P1 纯规则**（Node `node:test`，秒级，跨平台进 CI）：协议/配置/校验/状态机/落盘编解码；任意输入不抛、规范化且幂等。
- **P2 桥协调 / 会话状态**（真桥 + 桩 pi / 假助手 / 临时状态目录，进 CI）：生成事件顺序/暂停恢复失败换代，断言恰好一次、保序、不泄露、不丢待发。
- **P3 浏览器 / Windows 桌面**（Playwright 或真机探针）：DOM 不溢出、层不叠、可见性/帧采样稳定；真桌面硬件行为不进 CI。
- 模板：`tools/property.mjs`（mulberry32 + `gen.int/bool/string/array/oneOf/option/tuple/json` + `forAll/assertProperty/describeFailure`；固定 3 seed × 150 runs，失败带 `seed/run/value`）。
- 首批试点：`bridge/tests/scratch-shot-property.mjs`（11 条，已接入 `npm run test:scratch-shot`，`docs/TESTING.md` 已记）：
  ① 合法热键经别名/大小写/空白/乱序仍同一规范键且幂等；② 任意字符串不抛、成功可再规范、失败码白名单；
  ③ 录制器任意松键顺序恰好提交一次并复位；④ 多主键阻塞不提交、随机事件流不抛且提交必规范；
  ⑤ 配置解析任意 JSON 兜底/规范化/幂等；⑥ 配置补丁合法规范化/幂等、非法不改入参；⑦ 提示词规范化/附加列表去重保序/上限；
  ⑧ 模板校验/兜底标题/坏文件不抛且不变量稳定；⑨ 待发落盘回读保真保序/坏文件回空；
  ⑩ 启动清理真值表与 `resetScratchDir` 单项失败继续删其余；⑪ harness 固定 seed 可复现、失败带 seed/run/value。

## 可勾选 bug 清单

`[x]` = 已落 property 且运行通过；`[ ]` 待后续 Phase。每项：症状 → 必须恒成立的属性。

### Phase 1：纯规则（P1，CI）

- [x] **D620 热键语法/别名/规范顺序**（`normalizeHotkey`）：任意大小写/别名/空白/乱序都得到同一规范组合；无修饰键/多主键/Win-Meta/保留组合被拒；结果幂等。
- [x] **D620/D624 热键录制器**（`reduceHotkeyRecord`）：任意松键顺序恰好提交一次规范热键并复位；按第二主键期间 `single-key` 不提交；随机事件流不抛，提交值必规范。
- [x] **D620 配置解析**（`parseScratchShotConfig`）：任意 JSON 形状不抛、输出规范化且幂等；坏字段退回默认。
- [x] **D624 模板协议**（`scratch-prompts-protocol.ts`）：任意标题/正文校验、空标题取正文前 12 字、长度 ≤4000/80、模板 ≤100；解析文件任意输入不抛、坏项剔除、id 唯一、再解析稳定。
- [x] **D620 待发落盘**（`scratch-shot-pending.ts`）：合法待发数组写读完全等（序/id/text/图字节/mime）；坏 JSON、坏项、超 50 条安全过滤或忽略。
- [x] **D620 配置补丁 / 提示词列表**（`applyConfigPatch` / `normalizePrompt` / `normalizeShotPrompts`）：任意 patch 形状不抛；合法只改目标字段；非法回 `{ok:false,field,code}` 且配置不变；列表 ≤50、逐条 ≤4000、大小写不敏感去重保序、中段换行保留。
- [x] **D606 启动清理计划**（`planBootScratch`）：hosted × liveIds(null/[]/含当前) × record(null/暂停/不在 live) 全布尔组合真值表；`resetScratchDir` 单项失败继续删其余、失败有日志不静默吞。

### Phase 2：桥协调 / 会话状态（P2，跨平台真桥）

- [ ] **D620 回环三闸**（`ScratchShot.handleHttp`）：任意 method/path/headers/peer/tunnel/token 组合，隧道/非回环/错 token/disabled 都拒绝且不执行副作用；仅本机回环 + 正确 token 进入。
- [ ] **D620 公网只读**：`publicReq` 快照 pending 原图清空/脱敏；`set`/`test` 拒绝且不触发 stepup；截图帧只投递本机非公网页面。
- [ ] **D620 待发补发**：任意暂停/恢复/失败序列下 `flushPending` 不丢剩余；第一条成功才 shift；中途暂停即停；序列化不并发重入；成功后精确一次 `session.prompt(text, [image], ..., followUp)`。
- [ ] **D620 试一下/助手生命周期**：常驻在时走管道不另起进程；管道不通回退一次性且同时至多一个；连续触发不叠进程；停开关/关桥/换代杀掉常驻与一次性；重启助手先等旧进程退出。
- [ ] **D233/D365 随手问常驻**：空闲阈值/GC/批量休眠/回收都不动 scratch；暂停态 `openLive` 被拒；开始恢复同 id/file/pid；多标签同一 `paused`；清空保持暂停且连图待发一起清。
- [ ] **D365/D368 失效与队列**：404 重开时排队句留在输入框并只补发一次；失败/重试不双发不丢句；无 id 先补一次 open；横幅只留对应会话，主会话与随手问不串。
- [ ] **D606 换脑接回随手问**：identity 快照任意缺字段/畸形不抛；同 id 接回历史/pid/scratch 标记/名称/cwd/权限；未知身份隐藏不进列表；启动快照到达前 defer、paused 记录保留、残留清掉。
- [ ] **D239/D630 图片会话语义**：实时用户消息 id 跨脑代唯一（固定 `user:1` 不出现）；`promptImages` 任意索引取回原字节/mime；纯图消息按 `clientId` 恰好配对一次；超上限丢最旧不串号；贴图入口归属当前面板。
- [ ] **D411/D416 引用与输入**：选段 `quoteBlock` 插入光标处不覆盖草稿；输入高度/发送/清空在任意文本长度与换行下可预期；拖选 chip 只认有面积矩形、边界夹回不越界。

### Phase 3：浏览器 / Windows 夹具（P3）

- [ ] **D621 `.ss-*` 全局撞类名**：生成 视口宽 × 字号 100/125/150/200% × 中/英/日，设置浮层按钮单行、标签不截断、键帽不拆行、输入框占满、顶栏不横向溢出。
- [ ] **D624 选词残留/重入/IME/设置闪退**：任意取消/确认/失败序列后 `promptPicking`/`capturing`/一次性循环正确复位；重复热键不叠第二窗；IME 组字回车不选中/不新建；保存失败不误报；未知模板帧不 stepup。
- [ ] **D624 列表稳定/重绘**：pickPrompt 开关与附加词增删时列表不闪没；hover 内容签名不变时复用节点；悬停只切 `.sel` 不重建 DOM。
- [ ] **D627 windowsHide 可见性锁死**（Windows 探针）：任意首次显示路径（常驻遮罩/一次性遮罩/选词窗）`IsWindowVisible=true`；选词中重复触发热键只激活已有窗；Esc 取消不上传也不锁后续。
- [ ] **D620 助手回环解析**（C# `FetchPrompts` / `prompts/add`，Windows 探针）：JSON 解析对截断/坏形状不炸；追加去重大小写不敏感；上传失败保留已发送、不误报已保存。
- [ ] **D606 / 8e864cb8 窗口标题匹配**（C# `IsPiWindowTitle`，Windows 探针）：生成 Chrome/Edge 标题变体（profile 名、U+200B 零宽、中文/英文 `and N more pages / 和另外 N 个页面`、待答数字 `(n) `）→ pi 页标题全命中、无关标题全拒绝。
- [ ] **D629 选词窗闪动**（Windows 探针）：任意鼠标跨行移动序列下连续采样帧里选中条始终存在；行索引不越界、hover/选中不叠错。
- [ ] **D621-B / 8e864cb8 Edge 标题误开新 tab**（Windows 探针）：标题语料全命中 pi 窗、不误认无关窗；有本机页面时 `focus-miss` 不开 `?scratch=1` 深链，无页面时只开一次。
- [ ] **D465/605 抽屉拖拽几何**：任意拖拽向量（纯纵向/斜线/超界/字号缩放）抽屉 inline 高度永远为空、高度不变、只存 `{w}`；双击复原；拖动不覆盖被视口夹小的旧记忆。
- [ ] **D466 随手问正文重排**：生成超长词/URL/表格/代码块/图片 × 面板宽 × 字号，`.scratch-list` 与 `.sc-row` 不横向溢出（pre/table 自己内部滚）；markdown 块级样式覆盖 p/ul/pre/table/img/hr/li.task。
- [ ] **D239 贴图管线**：任意图片尺寸/比例/格式，压缩后长边 ≤2048、JPEG 0.86、宽高比误差有界；解不出位图退回原字节；非图片不插入；清除/404 重开后图片随句重发。
- [ ] **D630 旧图缓存**（#1136 已有 Playwright 固定回归）：生成多组换桥次数 × 新图尺寸/字节，URL 每次换键且实际渲染是新图；页面旧 `user:N` 气泡只在刷新前显示旧缓存。
- [ ] **D416 选区问一下胶囊**（如纳入）：不同缩放/主题下贴最后有面积 rect、越界翻面、按下不丢选区。

## 判据与边界

- Phase 1/2 每条 property 固定 seed 可重复失败并打印 `seed/run/value`；无随机 flake、无新增依赖。
- Phase 3 至少覆盖 DOM/几何/可见性/帧采样的“任意参数都不变坏”，不把真实 Windows 桌面塞进 CI。
- 每个已修 bug 在本清单有复选框、属性一句话、对应测试文件/Phase；修回归时现有固定用例仍全绿。
- 不把功能需求（D619/D623/D628 等）冒充 bug；不自动 shrinking、不引入 fast-check、不猜未写入 DECISIONS/git 的“隐含 bug”；P3 硬件/桌面行为只做真机探针夹具。
