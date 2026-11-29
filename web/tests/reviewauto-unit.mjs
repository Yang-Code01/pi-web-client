/**
 * 自动评审的页面那半（D462）：阶段条怎么切、一行话怎么拼、回执怎么对上意见。
 *
 * 这层不重画 DOM，只钉几个纯函数 —— 它们决定「卡片上那句话是不是真的」：
 * 判错了会把「跳过」写成「签收」、把「还没评」写成「进行中」。
 *
 *   node --experimental-strip-types web/tests/reviewauto-unit.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";

// 断言的是 `tr()` 吐出来的**中文**。模块默认语言是 zh-Hans，但那是隐式的 —— 哪天有别的用例 /
// 环境先切过语言，这里的断言会一起失败。node 下没有 `document`、`setLang()` 用不了，
// 所以钉住前提：不是 zh-Hans 就当场说明为什么，而不是让几十条断言莫名其妙一起红。
const { getLang } = await import("../src/i18n/index.ts");
assert.equal(getLang(), "zh-Hans", "这些用例断言的是中文文案：运行前语言必须是 zh-Hans");
const { fmtTok, roundLine, roundResult, roundStatusLabel, stageChips, stageClass, statePill, verdictOf, verdictLabel, waitText, worstSeverity, footerText, noteText, errorText, convClean, convFromJson, convProblems, convStoreKey, CONV_EMPTY, DEFAULT_CHECK } =
  await import("../src/reviewauto.ts");

/**
 * 一轮的夹具。`fix` 这类嵌套对象**故意只给用到的字段**（纯 JS，不按 `AutoFixView` 逐格补齐）：
 * 某条用例要读别的字段时自己补，别指望这里的默认值。
 */
const round = (n, over = {}) => ({
  n,
  slot: n % 2 === 1 ? "A" : "B",
  label: `m${n}`,
  model: "m",
  provider: "p",
  runId: `r${n}`,
  status: "clean",
  sha: "aaaaaaa",
  findings: 0,
  severity: {},
  note: "",
  ...over,
});

const state = (over = {}) => ({
  session: "s",
  status: "running",
  wait: "",
  cur: 1,
  rounds: [],
  reason: "",
  reasonCode: "",
  tokens: 0,
  summary: "",
  startedAt: new Date().toISOString(),
  endedAt: "",
  stopping: false,
  config: { mode: "pr", pr: 747, branch: "feat/x", maxRounds: 10, autoMerge: false, models: { a: { provider: "p", model: "a", label: "A" }, b: { provider: "p", model: "b", label: "B" } }, repo: "/r" },
  merge: { pr: 747, state: "waiting", note: "" },
  ...over,
});

test("token 数字", () => {
  assert.equal(fmtTok(0), "0 tok");
  assert.equal(fmtTok(940), "940 tok");
  assert.equal(fmtTok(31400), "31.4k tok");
  assert.equal(fmtTok(2_500_000), "2.5M tok");
});

test("阶段条：最多 6 格，取最近的几轮", () => {
  const rounds = Array.from({ length: 9 }, (_, i) => round(i + 1));
  const chips = stageChips(state({ rounds, cur: 9 }));
  assert.equal(chips.length, 6);
  assert.equal(chips[0].n, 4);
  assert.equal(chips.at(-1).n, 9);
});

test("阶段条：不超过 6 轮时全给出来，且按轮号升序（乱序进来也一样）", () => {
  // 与上一条（> 6 轮只留最近 6 格）钉的是两件事：这里验「不截断 + 排序」，
  // 而且 `stageChips` 只看 rounds —— status 不参与，用 signed 只是顺手。
  const rounds = [round(3), round(1), round(2)];
  assert.deepEqual(stageChips(state({ rounds, status: "signed" })).map((r) => r.n), [1, 2, 3]);
});

test("状态词：跳过 ≠ 签收", () => {
  assert.equal(roundStatusLabel({ status: "skipped" }), "已跳过");
  assert.equal(roundStatusLabel({ status: "stopped" }), "已停止");
  assert.equal(roundStatusLabel({ status: "clean" }), "零意见");
  assert.notEqual(roundStatusLabel({ status: "skipped" }), roundStatusLabel({ status: "clean" }));
});

test("已停止的轮次：阶段条归 skip，结论写「已停止 · 原因」", () => {
  const stopped = round(1, { status: "stopped", note: "user-stopped" });
  const st = state({ rounds: [stopped], cur: 1, status: "paused" });
  assert.equal(stageClass(stopped, st), "skip", "先判 stopped，别落到 failed");
  assert.equal(roundResult(stopped), "已停止 · 你按了停止");
});

test("轮次上的说明：桥只给码，这里翻成人话；认不出来的原样给", () => {
  assert.equal(noteText("skipped"), "你跳过了这一轮");
  assert.equal(noteText("user-stopped"), "你按了停止");
  assert.equal(noteText("migrated"), "早先停在这一轮，结果没收口");
  assert.equal(errorText({ errorCode: "child_no_output", error: "90 秒没有任何输出" }), "评审进程 90 秒没有任何输出，被当成卡住中止");
  assert.equal(errorText({ errorCode: "weird", error: "网关掉线" }), "网关掉线");
  assert.equal(noteText("stale"), "桥重启了，这一轮没跑完");
  assert.equal(noteText(""), "");
  assert.equal(noteText("模型写的一句理由"), "模型写的一句理由");
});

test("一轮的标题行：四种状态各说各的", () => {
  assert.match(roundLine(round(1, { status: "clean" })), /签收/);
  assert.match(roundLine(round(1, { status: "clean", note: "dismissed" })), /误报/);
  assert.match(roundLine(round(2, { status: "skipped" })), /跳过/);
  assert.match(roundLine(round(2, { status: "failed" })), /失败/);
  assert.match(roundLine(round(2, { status: "findings", findings: 3, fix: { files: 2, added: 5, removed: 1 } })), /3 条意见.*2 个文件/s);
});

test("抬头那枚状态：跑着给轮次、签收给结论", () => {
  assert.equal(statePill(state({ status: "running", cur: 3 })).text, "第 3 / 10 轮");
  assert.equal(statePill(state({ status: "signed" })).text, "两家已签收");
  assert.equal(statePill(state({ status: "merged" })).tone, "ok");
  assert.equal(statePill(state({ status: "paused", cur: 4 })).tone, "warn");
  assert.equal(statePill(state({ status: "stopped" })).text, "已停止");
  assert.equal(statePill(state({ status: "running", cur: 3, stopping: true })).text, "停止中 · 第 3 轮");
  assert.equal(statePill(state({ status: "running", cur: 3, stopping: true })).tone, "stop");
});

test("正在干什么：合并在跑时说的是合并", () => {
  assert.match(waitText(state({ wait: "merge", status: "running" })), /合并 PR #747/);
  assert.match(waitText(state({ wait: "fix", status: "running" })), /修完/);
  assert.match(waitText(state({ status: "running", stopping: true })), /改完就停/);
  assert.equal(waitText(state({ status: "signed" })), "");
});

test("最严重的意见：按 严重→高→中→低 挑", () => {
  assert.equal(worstSeverity({ severity: { low: 2, high: 1 } }), "high");
  assert.equal(worstSeverity({ severity: {} }), "");
});

test("回执对得上意见：先按 path+行，再退回只按 path", () => {
  const r = round(1, {
    verdicts: [
      { path: "a.ts", line: 9, verdict: "fixed", why: "改了" },
      { path: "b.ts", line: 0, verdict: "false-positive", why: "不成立" },
    ],
  });
  assert.equal(verdictOf(r, { path: "a.ts", startLine: 9 })?.verdict, "fixed");
  assert.equal(verdictOf(r, { path: "b.ts", startLine: 4 })?.verdict, "false-positive");
  assert.equal(verdictOf(r, { path: "c.ts", startLine: 1 }), null);
  assert.equal(verdictOf(null, { path: "a.ts", startLine: 9 }), null);
});

test("三种判定各有说法", () => {
  assert.equal(verdictLabel("fixed"), "已修");
  assert.equal(verdictLabel("false-positive"), "误报");
  assert.equal(verdictLabel("wontfix"), "不改");
  assert.equal(verdictLabel(""), "");
});

test("阶段条那一格：跑完 / 跑着 / 等修 / 跳过 / 失败各一种样式", () => {
  const st = { cur: 2, status: "running" };
  assert.equal(stageClass(round(1, { status: "findings" }), st), "done", "跑完且有意见的那一轮已经填满");
  assert.equal(stageClass(round(2, { status: "running" }), st), "now");
  // 当前轮「有意见、等会话修」：不是「正在评」，单独一格 wait
  assert.equal(stageClass(round(2, { status: "findings" }), st), "wait");
  // 暂停在同一轮（等人处理）：不画成「等修」—— 整条都停着
  assert.equal(stageClass(round(2, { status: "findings" }), { cur: 2, status: "paused" }), "done");
  assert.equal(stageClass(round(3, { status: "findings" }), st), "done");
  assert.equal(stageClass(round(4, { status: "clean" }), st), "ok");
  assert.equal(stageClass(round(5, { status: "skipped" }), st), "skip");
  assert.equal(stageClass(round(6, { status: "failed" }), st), "bad");
});

test("回执对得上意见：「只写路径」的判定只认领一条，不给同文件每条意见背书", () => {
  const r = round(1, { status: "findings", verdicts: [{ path: "a.ts", line: 0, verdict: "fixed", why: "" }] });
  const f1 = { path: "a.ts", startLine: 3 };
  const f2 = { path: "a.ts", startLine: 9 };
  // `used` 由同一个 render 持有（与 renderAutoPanel / AutoRoundSheet 里的用法一致）
  const used = new Set();
  assert.equal(verdictOf(r, f1, used)?.verdict, "fixed");
  assert.equal(verdictOf(r, f2, used), null, "同一条判定不能给第二条意见用");
  // 不传 used（单独查一条）：照常能查到 —— 默认参数每次是新集合
  assert.equal(verdictOf(r, f2)?.verdict, "fixed");
  // `-1` = 整份文件：与桥端同一个口径
  const whole = round(1, { verdicts: [{ path: "a.ts", line: -1, verdict: "false-positive", why: "" }] });
  assert.equal(verdictOf(whole, f2)?.verdict, "false-positive");
});

test("一轮的结论不含抬头：明细行与 title 各拼一次", () => {
  assert.equal(roundResult(round(3, { status: "findings", findings: 2, fix: { files: 1, added: 3, removed: 1 } })), "2 条意见 → 已修 1 个文件");
  assert.ok(!roundResult(round(3, { status: "clean" })).includes("#3"), "结论里不带 #n A 抬头");
  assert.equal(roundLine(round(3, { status: "clean" })), "#3 A · 零意见 · 签收");
});

test("底行：轮数 + token + 用时", () => {
  const started = new Date(Date.now() - 7 * 60_000).toISOString();
  const text = footerText({ rounds: [round(1), round(2)], tokens: 12000, startedAt: started, endedAt: "", status: "running" });
  assert.match(text, /2 轮/);
  assert.match(text, /12\.0k tok/);
  assert.match(text, /分钟/);
});

test("底行：已经停下但缺 endedAt 的记录，用时不再一直往上涨", () => {
  const started = new Date(Date.now() - 7 * 60_000).toISOString();
  const base = { rounds: [round(1)], tokens: 100, startedAt: started, endedAt: "" };
  const stopped = footerText({ ...base, status: "stopped" });
  assert.doesNotMatch(stopped, /分钟/, "拿不到结束时刻就不报用时（否则每次重绘都在涨）");
  // 有 endedAt 就照实报
  const withEnd = footerText({ ...base, status: "stopped", endedAt: new Date(Date.parse(started) + 3 * 60_000).toISOString() });
  assert.match(withEnd, /3 分钟/);
  // 还在跑 / 暂停中：用「现在」
  assert.match(footerText({ ...base, status: "paused" }), /分钟/);
});

test("仓库约定：认不出的值退回默认（与桥端 normalizeConventions 同口径）", () => {
  assert.deepEqual(convClean(undefined), CONV_EMPTY);
  assert.deepEqual(convClean({ remote: "up stream", mergeMethod: "ff", worktree: "../wt", check: "  " }), CONV_EMPTY);
  assert.deepEqual(convClean({ check: "go test ./...", remote: "upstream", mergeMethod: "squash", worktree: "../{repo}-wt/{branch}" }), {
    check: "go test ./...",
    remote: "upstream",
    mergeMethod: "squash",
    worktree: "../{repo}-wt/{branch}",
  });
  // 落在主检出里面的布局与「带空格的远端名」一样：清洗时退回默认（面板上另有红字挡住开始）
  assert.equal(convClean({ worktree: "{repo}-wt/{branch}" }).worktree, "");
  assert.equal(convProblems({ worktree: "{repo}-wt/{branch}" }).worktree, "inside");
  // 长度上限与桥端同一个数：面板先截，省得看着像填进去了
  assert.equal(convClean({ check: "x".repeat(500) }).check.length, 200);
});

test("仓库约定：按评审目录分开存，读坏了退回默认", () => {
  assert.equal(convStoreKey("/a/b"), "pi.review.conv./a/b");
  // 首尾空白不算两个仓库（`reviewRepoDir()` 的几种来源会带空格）
  assert.equal(convStoreKey("  /a/b  "), convStoreKey("/a/b"));
  assert.notEqual(convStoreKey("/a/b"), convStoreKey("/a/c"));
  assert.deepEqual(convFromJson(null), CONV_EMPTY);
  assert.deepEqual(convFromJson("{not json"), CONV_EMPTY);
  assert.deepEqual(convFromJson(JSON.stringify({ remote: "upstream" })), { ...CONV_EMPTY, remote: "upstream" });
});

test("检查命令的 placeholder 与桥端默认值是同一句（改一边就会红）", async () => {
  // 面板那句走 `tr(DEFAULT_CHECK)` 才有英文日文，真正拼进提示词的是 `DEFAULT_CHECK`：
  // 两本词典里必须**有这一条键**，否则英文界面拿到的是中文，或干脆退回键本身。
  const { en } = await import("../src/i18n/en.ts");
  const { ja } = await import("../src/i18n/ja.ts");
  assert.ok(Object.hasOwn(en, DEFAULT_CHECK), "en 词典缺这一条");
  assert.ok(Object.hasOwn(ja, DEFAULT_CHECK), "ja 词典缺这一条");
  assert.ok(en[DEFAULT_CHECK].trim() && ja[DEFAULT_CHECK].trim(), "空串不算翻译");
});
