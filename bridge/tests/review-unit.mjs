/**
 * 代码评审的桥端纯逻辑：ocr 的 preview 怎么读、提示词怎么拼、模型那团文本怎么归一成意见、
 * 重跑时哪些是新的哪些还在哪些已经修掉了。
 *
 * 这层的价值全在「认不认得出还是那一条」与「不许把模型自由格式当成真数据」：
 * 判错一个 key，用户上一轮标的「误报」就会在被修好之前反复冒出来。
 *
 *   node --experimental-strip-types bridge/tests/review-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  classifyOcrFailure,
  diffCommandFor,
  findingKey,
  mergeFindings,
  parsePreview,
  sameScope,
  unaccounted,
  previewArgs,
  readReviewState,
  repoKey,
  sessionKey,
  reviewArgs,
  reviewStateFile,
  toFindings,
  writeReviewState,
  buildPrompt,
  sanitizeHistory,
  HISTORY_MAX,
  chunkFiles,
  expectRepoMismatch,
  cancelReview,
  childWhy,
  REVIEW_SILENCE_MS,
  REVIEW_TOOL_QUIET_MS,
  silenceLimit,
  windowText,
  stallRetryable,
  runGroupChild,
  clip,
  noOutputMessage,
  readChildEvent,
  unreachable,
  reviewProgresses,
  reviewRunningCount,
  reviewJobFile,
  reviewJobsDir,
  reviewJobAlive,
  sweepStaleRuns,
  resumeReviewJobs,
  setReviewNotify,
  startReview,
  setReviewLauncher,
  setPick,
  trimRuns,
  RUN_KEEP,
  TIP_PR_LIMIT,
  tipTargets,
  remoteTipTargets,
  headStamp,
  safeHeadStamp,
  localTips,
  remoteTips,
} from "../src/review.ts";
import { foldPath } from "../src/review-scope.ts";
import { ReviewCoverage } from "../src/review-coverage.ts";
import { nativeCatalogPath } from "../src/pi.ts";
import { Session } from "../src/sessions.ts";
// 判据住在 frames.ts（两侧共用，叶子模块、不 import 任何东西）。
import { isRunOutdated, tipForRun } from "../src/frames.ts";

process.env.PI_WEB_STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-"));
// 这里只考登记逻辑：真起 worker 会把「立刻失败的 PR fetch」跑成后台进程，测试看不到、也不该看。
setReviewLauncher(() => {});

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`FAIL ${name}\n     ${err?.message ?? err}`);
  }
};

const throwsCode = (code, fn) => {
  try {
    fn();
  } catch (err) {
    assert.equal(err?.code, code, `期望 code=${code}，实际 ${err?.code}: ${err?.message}`);
    return;
  }
  assert.fail(`期望抛 ${code}，实际没抛`);
};

const finding = (over = {}) => ({
  path: "web/src/a.ts",
  category: "bug",
  severity: "high",
  startLine: 10,
  endLine: 12,
  content: "空指针风险",
  existingCode: "const x = a.b.c;",
  suggestionCode: "",
  anchored: true,
  ...over,
});

// ---------------------------------------------------------------- preview

check("parsePreview 读 snake_case、camelCase 与未知字段", () => {
  const p = parsePreview(
    JSON.stringify({
      mode: "range",
      merge_base: "abc123",
      from: "main",
      to: "HEAD",
      files: [
        { path: "bridge/src/a.ts", status: "modified", additions: 3, deletions: 1, whatever: true },
        { path: "web/src/b.ts", status: "added", added: 9, removed: 0 },
      ],
      excluded: [{ path: "pnpm-lock.yaml", reason: "too_large" }],
    }),
  );
  assert.equal(p.mode, "range");
  assert.equal(p.mergeBase, "abc123");
  assert.equal(p.from, "main");
  assert.equal(p.to, "HEAD");
  assert.deepEqual(
    p.files.map((f) => f.path),
    ["bridge/src/a.ts", "web/src/b.ts"],
  );
  assert.equal(p.files[0].additions, 3);
  assert.equal(p.files[1].additions, 9, "`added/removed` 这种别名也要认");
  assert.deepEqual(p.skipped, [{ path: "pnpm-lock.yaml", reason: "too_large" }]);
});

check("parsePreview 认得真实那份输出（ocr 1.14.2 的字段名，抄下来的一份）", () => {
  const real = {
    schema_version: "1",
    mode: "workspace",
    repository: "/repo",
    from: "",
    to: "",
    merge_base: "",
    total_files: 2,
    reviewable_count: 1,
    excluded_count: 1,
    total_insertions: 11,
    total_deletions: 3,
    reviewable_files: [{ path: "bridge/src/frames.ts", status: "modified", insertions: 11, deletions: 3 }],
    excluded_files: [{ path: "package-lock.json", reason: "lockfile" }],
  };
  const p = parsePreview(JSON.stringify(real));
  assert.equal(p.mode, "workspace");
  assert.equal(p.files[0].additions, 11, "真实字段叫 insertions");
  assert.equal(p.files[0].deletions, 3);
  assert.deepEqual(p.skipped, [{ path: "package-lock.json", reason: "lockfile" }]);
});

check("parsePreview 认 reviewable_files 与 skipped 这两个别名", () => {
  const p = parsePreview(
    JSON.stringify({
      mode: "workspace",
      reviewable_files: [{ path: "a.ts" }],
      skipped: [{ path: "b.png", reason: "binary" }],
    }),
  );
  assert.deepEqual(
    p.files.map((f) => f.path),
    ["a.ts"],
  );
  assert.deepEqual(p.skipped, [{ path: "b.png", reason: "binary" }]);
  assert.equal(p.files[0].status, "", "缺 status 时不编一个出来");
});

check("parsePreview 对垃圾输入给出可读的 code", () => {
  throwsCode("preview_empty", () => parsePreview("   "));
  throwsCode("preview_unparsable", () => parsePreview("not json at all"));
  throwsCode("preview_unparsable", () => parsePreview(JSON.stringify({ nothing: 1 })));
});

check("classifyOcrFailure 分得出「没装」「太老」「跑挂了」", () => {
  assert.equal(classifyOcrFailure("exec: ocr: executable file not found in $PATH", 1), "ocr_missing");
  assert.equal(classifyOcrFailure("unknown flag: --format", 1), "ocr_too_old");
  assert.equal(classifyOcrFailure("Error: failed to resolve merge-base", 1), "failed");
  assert.equal(classifyOcrFailure("", 0), "");
});

check("previewArgs：PR 与「分支范围」同形（from/to），单提交用 -c", () => {
  assert.deepEqual(previewArgs({ mode: "pr", base: "origin/main", target: "refs/pi-web/pr-7", cwd: "/r" }), [
    "delegate",
    "preview",
    "--from",
    "origin/main",
    "--to",
    "refs/pi-web/pr-7",
    "--format",
    "json",
  ]);
});

check("previewArgs 三种模式各拼各的参数", () => {
  assert.deepEqual(previewArgs({ mode: "workspace", cwd: "/r" }), ["delegate", "preview", "--format", "json"]);
  assert.deepEqual(previewArgs({ mode: "range", base: "main", target: "HEAD", cwd: "/r" }), [
    "delegate",
    "preview",
    "--from",
    "main",
    "--to",
    "HEAD",
    "--format",
    "json",
  ]);
  assert.deepEqual(previewArgs({ mode: "commit", commit: "abc", cwd: "/r" }), [
    "delegate",
    "preview",
    "-c",
    "abc",
    "--format",
    "json",
  ]);
});

// ---------------------------------------------------------------- prompt

check("buildPrompt 点到每个文件、给出自己去取 diff 的命令、只许回 JSON", () => {
  const p = parsePreview(
    JSON.stringify({
      mode: "range",
      merge_base: "abc123",
      from: "main",
      to: "HEAD",
      files: [{ path: "bridge/src/a.ts" }, { path: "web/src/b.ts" }],
    }),
  );
  const text = buildPrompt(p, "zh", "内置规则：空指针要报");
  for (const needle of ["bridge/src/a.ts", "web/src/b.ts", "abc123", "内置规则：空指针要报"]) {
    assert.ok(text.includes(needle), `提示词里没有 ${needle}`);
  }
  assert.ok(text.includes("git --no-pager diff"), "得告诉它自己去取 diff");
  assert.ok(text.includes("只输出"), "得明确只回 JSON");
  assert.ok(/中文/.test(text), "语言要写进提示词");
  assert.ok(text.length > 400, "太短的提示词会漏掉协议");
});

check("chunkFiles：按 8 个一组切，最后一组不满也算", () => {
  const files = Array.from({ length: 19 }, (_, i) => ({ path: `f${i}.ts` }));
  const groups = chunkFiles(files);
  assert.deepEqual(
    groups.map((g) => g.length),
    [8, 8, 3],
  );
  assert.equal(new Set(groups.flat().map((f) => f.path)).size, 19, "切完不能丢文件");
  assert.deepEqual(chunkFiles([]), []);
});

check("buildPrompt 带分组时只让评这一组、并说清这是第几组", () => {
  const p = parsePreview(JSON.stringify({ mode: "workspace", files: [{ path: "a.ts" }, { path: "b.ts" }] }));
  const text = buildPrompt(p, "zh", "", { index: 2, total: 5 });
  assert.ok(text.includes("第 2 组"), text.slice(0, 120));
  assert.ok(text.includes("5 组"));
  const single = buildPrompt(p, "zh", "");
  assert.ok(!single.includes("只负责第"), "只跑一组时不要多一段噪音");
});

check("buildPrompt 说清每个文件都得交代 reviewed 或 skipped", () => {
  const p = parsePreview(JSON.stringify({ mode: "workspace", files: [{ path: "a.ts" }] }));
  const text = buildPrompt(p, "en", "");
  assert.ok(/skipped/.test(text));
  assert.ok(/reviewed/.test(text));
});

check("buildPrompt 不带 merge base 时（工作区模式）用 git diff HEAD", () => {
  const p = parsePreview(JSON.stringify({ mode: "workspace", files: [{ path: "a.ts" }] }));
  const cmd = diffCommandFor(p, "a.ts");
  assert.equal(cmd, "git --no-pager diff HEAD -- a.ts");
});

check("buildPrompt 带历史时把「判过的」写进去，并说清什么时候才该重提", () => {
  const p = parsePreview(JSON.stringify({ mode: "workspace", files: [{ path: "a.ts" }] }));
  const history = sanitizeHistory([
    {
      path: "bridge/src/receipt.ts",
      line: 398,
      category: "bug",
      verdict: "fixed",
      why: "改成一遍扫完",
      content: "每个 } 都扫一次",
      round: 24,
    },
    {
      path: "web/src/receipt.ts",
      line: 12,
      category: "style",
      verdict: "wontfix",
      why: "这行就是给人看的示例",
      round: 25,
    },
  ]);
  const text = buildPrompt(p, "zh", "", undefined, history);
  assert.ok(text.includes("前几轮已经判定过的"), "要有这一段");
  assert.ok(text.includes("bridge/src/receipt.ts:398"), "要带路径与行号");
  assert.ok(text.includes("第 24 轮"), "要带轮次");
  assert.ok(text.includes("改成一遍扫完"), "判定理由要带上");
  assert.ok(text.includes("原意见：每个 } 都扫一次"), "意见原文要带上，下一家才认得出是同一条");
  assert.ok(text.includes("算噪声"), "要明确重提算噪声");
  // 没历史时不能多出一截空标题（手评走的就是这条路）。
  assert.ok(!buildPrompt(p, "zh", "").includes("前几轮已经判定过的"));
});

check("sanitizeHistory：坏条目丢掉、长文本剪短、总量封顶", () => {
  assert.deepEqual(sanitizeHistory(null), []);
  assert.deepEqual(sanitizeHistory([{ line: 3, verdict: "fixed", why: "没有路径" }]), []);
  const long = sanitizeHistory([
    { path: "a.ts", line: -4, why: "x".repeat(500), content: "y".repeat(500), verdict: "v".repeat(40) },
  ]);
  assert.equal(long[0].line, 0, "负行号归零");
  assert.ok(long[0].why.length <= 200, "理由剪到 200 字");
  assert.ok(long[0].content.length <= 140, "意见剪到 140 字");
  assert.equal(long[0].verdict.length, 24, "判定剪到 24 字（原文 40 字，没生效时会剩 40）");
  const many = sanitizeHistory(
    Array.from({ length: 100 }, (_, i) => ({ path: `f${i}.ts`, line: i, verdict: "fixed", why: "改了" })),
  );
  assert.equal(many.length, HISTORY_MAX, "历史总量封顶");
});

// ---------------------------------------------------------------- 子进程参数

check("reviewArgs 只给只读工具、不带 AGENTS.md、不存会话", () => {
  const args = reviewArgs({ model: "wb2_mac/cn:deepseek-v4.1-flash", provider: "wb2_mac" });
  const tools = args[args.indexOf("--tools") + 1];
  assert.equal(tools, "read,bash,grep,find,ls");
  assert.ok(!/edit|write/.test(tools), "评审进程不许有写工具");
  assert.ok(args.includes("--no-context-files") || args.includes("-nc"));
  assert.ok(args.includes("--no-session"));
  assert.ok(args.includes("--print") || args.includes("-p"));
  assert.equal(args[args.indexOf("--mode") + 1], "json");
  assert.equal(args[args.indexOf("--model") + 1], "wb2_mac/cn:deepseek-v4.1-flash");
  assert.equal(args[args.indexOf("--provider") + 1], "wb2_mac");
  assert.ok(args.includes("--no-mcp"));
  assert.ok(args.includes("--no-approve") && !args.includes("--approve"), "评审进程不信任项目（D649 例外）");
  // `-ne` 之后仍要认得 Copilot 的 direct 凭据，否则评审子进程直接 401。
  assert.equal(args[args.indexOf("-e") + 1], nativeCatalogPath());
});

// ---------------------------------------------------------------- 模型输出归一

check("#1185：已评无问题不等于没交代，解析失败不等于空意见", () => {
  const files = Array.from({ length: 5 }, (_, i) => ({ path: `web/${i}.ts` }));
  const parsed = toFindings(JSON.stringify({ findings: [], reviewed: files.map((f) => f.path), skipped: [] }));
  assert.deepEqual(unaccounted({ files, skipped: [] }, parsed.skipped, parsed.findings, parsed.reviewed), []);
  assert.equal(toFindings('```json\n{"findings":[').invalid, true);
  assert.ok(!toFindings('{"findings":[],"skipped":[]}').invalid);
});

check("toFindings 认得围栏 JSON 与裸 JSON，丢缺字段的", () => {
  const fenced = toFindings(
    '好的，结果如下：\n```json\n{"findings":[{"path":"a.ts","content":"NPE","start_line":3,"end_line":4,"category":"bug","severity":"critical","existing_code":"a.b"}],"skipped":[]}\n```\n以上。',
  );
  assert.equal(fenced.findings.length, 1);
  assert.equal(fenced.findings[0].startLine, 3);
  assert.equal(fenced.findings[0].severity, "critical");
  assert.equal(fenced.findings[0].existingCode, "a.b");

  const bare = toFindings('{"findings":[{"content":"没有路径"},{"path":"b.ts"}]}');
  assert.equal(bare.findings.length, 0, "缺 path 或 content 的一律丢掉");

  const skipped = toFindings('{"findings":[],"skipped":[{"path":"c.bin","reason":"binary"}]}');
  assert.deepEqual(skipped.skipped, [{ path: "c.bin", reason: "binary" }]);
});

check("toFindings 把 start_line 0 标成未锚定，未知类别/严重度落到默认档", () => {
  const { findings } = toFindings(
    JSON.stringify({
      findings: [{ path: "a.ts", content: "x", start_line: 0, category: "nonsense", severity: "blocker" }],
    }),
  );
  assert.equal(findings[0].anchored, false);
  assert.equal(findings[0].startLine, 0);
  assert.equal(findings[0].category, "other");
  assert.equal(findings[0].severity, "low");
});

check("toFindings 认 camelCase，并且对完全不是 JSON 的输出给空结果而不是炸", () => {
  const camel = toFindings(
    JSON.stringify({ findings: [{ path: "a.ts", content: "x", startLine: 7, endLine: 8, existingCode: "q" }] }),
  );
  assert.equal(camel.findings[0].startLine, 7);
  assert.equal(camel.findings[0].existingCode, "q");
  assert.deepEqual(toFindings("模型今天不想干活").findings, []);
});

// ---------------------------------------------------------------- 认得上同一条

check("findingKey 只认 path+类别+代码片段", () => {
  const a = finding();
  const b = finding({ content: "换了一种说法", startLine: 99, severity: "low" });
  assert.equal(findingKey(a), findingKey(b), "文案 / 行号 / 严重度都不该影响身份");
  assert.notEqual(findingKey(a), findingKey(finding({ existingCode: "const y = 1;" })));
  assert.notEqual(findingKey(a), findingKey(finding({ category: "security" })));
});

check("findingKey 忽略空白差异（同一段代码被重新缩进不算新意见）", () => {
  const a = finding({ existingCode: "  if (x) {\n    y();\n  }" });
  const b = finding({ existingCode: "if (x) {\n  y();\n}" });
  assert.equal(findingKey(a), findingKey(b));
});

check("mergeFindings 分得出 新增 / 仍在 / 已解决，并保住已标的处理态", () => {
  const a = finding({ path: "a.ts", existingCode: "A" });
  const b = finding({ path: "b.ts", existingCode: "B" });
  const c = finding({ path: "c.ts", existingCode: "C" });
  const marks = { [findingKey(b)]: "false-positive" };
  const out = mergeFindings([a, b], [b, c], marks);
  assert.deepEqual(
    out.findings.map((f) => [f.path, f.state]),
    [
      ["b.ts", "persisting"],
      ["c.ts", "new"],
    ],
  );
  assert.deepEqual(out.resolved, [findingKey(a)]);
  assert.deepEqual(out.resolvedPaths, ["a.ts"], "已解决也要说得出是哪个文件");
  assert.equal(out.findings[0].mark, "false-positive");
  assert.equal(out.findings[1].mark, "", "没标过的就不带处理态");
});

check("mergeFindings 第一次跑（没有上一轮）全部是 new", () => {
  const out = mergeFindings([], [finding()], {});
  assert.equal(out.findings[0].state, "new");
  assert.deepEqual(out.resolved, []);
});

check("sameScope：PR 只跟同一个号比，分支范围要两侧都对上", () => {
  const pr7 = { mode: "pr", from: "origin/main", to: "refs/pi-web/pr-7", mergeBase: "a", pr: 7 };
  assert.equal(sameScope(pr7, { ...pr7 }), true);
  assert.equal(sameScope(pr7, { ...pr7, pr: 8 }), false, "另一个 PR 不是同一个范围");
  const range = { mode: "range", from: "main", to: "HEAD", mergeBase: "a", pr: 0 };
  assert.equal(sameScope(range, { ...range, to: "dev" }), false, "目标分支变了就不是同一件事");
});

check("sameScope：工作区 / 同一对照分支 / 同一提交才算同一个范围", () => {
  const ws = { mode: "workspace", from: "", to: "HEAD", mergeBase: "" };
  const rangeMain = { mode: "range", from: "main", to: "HEAD", mergeBase: "abc" };
  const rangeOther = { mode: "range", from: "develop", to: "HEAD", mergeBase: "def" };
  const commit1 = { mode: "commit", from: "", to: "sha1", mergeBase: "" };
  assert.equal(sameScope(ws, { ...ws }), true);
  assert.equal(sameScope(rangeMain, { ...rangeMain }), true);
  assert.equal(sameScope(rangeMain, rangeOther), false, "换了对照分支就不是同一个范围");
  assert.equal(sameScope(commit1, { ...commit1, to: "sha2" }), false);
  assert.equal(sameScope(ws, rangeMain), false, "工作区那次不能当分支评审的基线");
  assert.equal(sameScope(ws, commit1), false);
});

check("sameScope：同一仓库的两份检出即使范围相同也不是同一件事", () => {
  const wtA = { mode: "worktree", from: "main", to: "HEAD", mergeBase: "a", worktree: "F:/wt/a", pr: 0 };
  assert.equal(sameScope(wtA, { ...wtA }), true);
  assert.equal(sameScope(wtA, { ...wtA, worktree: "F:/wt/b" }), false, "换了检出就不是同一个范围");
  assert.equal(sameScope(wtA, { ...wtA, to: "dev" }), false);
});

check("foldPath：分隔符归一，Windows 上大小写也归一", () => {
  assert.equal(foldPath("C:\\repo\\wt/"), foldPath("C:/repo/wt"));
  if (process.platform === "win32") assert.equal(foldPath("C:/Repo/WT"), foldPath("c:/repo/wt"));
});

check("unaccounted：preview 说可评、模型既没报也没 skip 的文件要显式列出来", () => {
  const preview = parsePreview(
    JSON.stringify({
      mode: "workspace",
      reviewable_files: [{ path: "a.ts" }, { path: "b.ts" }, { path: "c.ts" }],
      excluded_files: [{ path: "big.bin", reason: "too_large" }],
    }),
  );
  const out = unaccounted(
    preview,
    [{ path: "c.ts", reason: "skipped" }],
    [{ path: "a.ts", category: "bug", existingCode: "x" }],
  );
  assert.deepEqual(
    out.map((s) => [s.path, s.reason]),
    [
      ["big.bin", "too_large"],
      ["c.ts", "skipped"],
      ["b.ts", "not_reported"],
    ],
    "有意见的文件算交代过了，只把真正没提的那个列出来",
  );
});

// ---------------------------------------------------------------- 落盘

check("repoKey 抹平尾斜杠与大小写差异（同一个仓库只有一个 key）", () => {
  assert.equal(repoKey("/Users/me/Repo/"), repoKey("/Users/me/Repo"));
  assert.equal(repoKey("/Users/me/Repo"), repoKey("/Users/ME/repo"));
  assert.notEqual(repoKey("/Users/me/a"), repoKey("/Users/me/b"));
});

check("reviewStateFile 落在状态目录的 review/ 下", () => {
  const file = reviewStateFile("/Users/me/repo");
  assert.ok(file.startsWith(process.env.PI_WEB_STATE), file);
  assert.ok(file.includes(path.join("review", "")), file);
});

check("落盘读回：没有文件给空状态，写进去什么读出来什么", () => {
  const repo = "/Users/me/repo";
  assert.deepEqual(readReviewState(repo), { repo, runs: [], marks: {} });
  writeReviewState(repo, {
    repo,
    marks: { k1: "ignore" },
    runs: [{ id: "r1", status: "done", findings: [] }],
  });
  const back = readReviewState(repo);
  assert.equal(back.runs.length, 1);
  assert.equal(back.marks.k1, "ignore");
});

check("会话隔离：同一个仓库里两个会话各有各的评审与处理态", () => {
  const repo = "/Users/me/two-sessions";
  writeReviewState(repo, { repo, runs: [{ id: "a", status: "done", findings: [] }], marks: {} }, "s1");
  writeReviewState(repo, { repo, runs: [{ id: "b", status: "done", findings: [] }], marks: { k: "accept" } }, "s2");
  assert.equal(readReviewState(repo, "s1").runs[0].id, "a");
  assert.equal(readReviewState(repo, "s2").runs[0].id, "b");
  assert.deepEqual(readReviewState(repo, "s1").marks, {}, "处理态也不许串");
  assert.equal(readReviewState(repo, "s3").runs.length, 0, "没评过的会话是空的");
  assert.notEqual(reviewStateFile(repo, "s1"), reviewStateFile(repo, "s2"));
  assert.equal(sessionKey(""), "_nosession");
});

check("期望仓库（#666）：同仓放行、跨仓拒、任一方为空不拦", () => {
  // 两个来源一个是链接原文、一个是 git remote 归一过的：大小写与空格不算差异。
  assert.equal(expectRepoMismatch("acme/widgets", "Acme/Widgets"), false);
  assert.equal(expectRepoMismatch("acme/widgets", " acme/widgets "), false);
  assert.equal(expectRepoMismatch("yang-code01/pi-web-client", "acme/widgets"), true);
  // 不带这个字段（老页面、手输号、别的入口）或认不出本地仓库时一律不拦：这里不是新的闸。
  assert.equal(expectRepoMismatch("acme/widgets", ""), false);
  assert.equal(expectRepoMismatch("", "acme/widgets"), false);
  assert.equal(expectRepoMismatch("", ""), false);
});

check("期望仓库：别仓的号在开跑之前就被拒（不 fetch、不起子进程）", () => {
  // startReview 的这道闸必须在 resolvePullRequest 之前：那一步会 `git fetch refs/pull/N/head`，
  // 号是别仓的就等于把错的东西拉进这个仓库。
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-pr-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/widgets.git"], { cwd: repo });
  let code = "";
  try {
    startReview({ dir: repo, mode: "pr", pr: 12, expectRepo: "acme/other", lang: "zh" });
  } catch (err) {
    code = err.code;
  }
  assert.equal(code, "pr_foreign_repo");
  assert.equal(fs.existsSync(reviewStateFile(repo, "")), false, "拒掉的那一次不该落状态");
});

// ---- 并发（D420）：一个会话同时评两条，额度只按会话算 -----------------------

/** 一个没有 remote 的临时仓库：pr 模式会在 resolvePullRequest 里立刻失败，闸门逻辑跑得飞快。 */
function bareRepo(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `pi-web-review-${name}-`));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

function startThrows(o) {
  try {
    startReview(o);
  } catch (err) {
    return err;
  }
  return null;
}

check("并发（D420）：同一会话两条能一起跑，第三条在开跑前就被拒", () => {
  const a = bareRepo("cap-a");
  const b = bareRepo("cap-b");
  const c = bareRepo("cap-c");
  const session = "cap-session";
  const first = startReview({ dir: a, mode: "pr", pr: 1, session, lang: "zh" });
  const one = startReview({ dir: b, mode: "pr", pr: 2, session, lang: "zh" });
  assert.ok(first.runId && one.runId && first.runId !== one.runId, "两条各是一个 runId");
  const third = startThrows({ dir: c, mode: "pr", pr: 3, session, lang: "zh" });
  assert.equal(third?.code, "busy", "第三条必须当场被拒");
  assert.equal(String(third?.params?.p1), "2", "理由里要说清上限是 2");
  // 额度按会话算、跨仓库共用；另一个会话不受影响。
  const other = startReview({ dir: c, mode: "pr", pr: 3, session: "another", lang: "zh" });
  assert.ok(other.runId);
  cancelReview(a, session);
  cancelReview(b, session);
  cancelReview(c, "another");
});

check("并发（D420）：同一个 PR 在同一次会话里只许一条（dup_pr），别的号放行", () => {
  const repo = bareRepo("dup");
  const session = "dup-session";
  startReview({ dir: repo, mode: "pr", pr: 691, session, lang: "zh" });
  const again = startThrows({ dir: repo, mode: "pr", pr: 691, session, lang: "zh" });
  assert.equal(again?.code, "dup_pr");
  assert.equal(String(again?.params?.p1), "691", "提示里要带号");
  // 同一个号在另一个会话里是另一回事
  const otherSession = startReview({ dir: repo, mode: "pr", pr: 691, session: "dup-other", lang: "zh" });
  assert.ok(otherSession.runId);
  // 同一个会话里换一个号照开
  const otherPr = startReview({ dir: repo, mode: "pr", pr: 692, session, lang: "zh" });
  assert.ok(otherPr.runId);
  cancelReview(repo, session);
  cancelReview(repo, "dup-other");
});

check("并发（D420）：按 runId 停一条，另一条不受影响", () => {
  const repo = bareRepo("cancel");
  const session = "cancel-session";
  const a = startReview({ dir: repo, mode: "pr", pr: 1, session, lang: "zh" });
  const b = startReview({ dir: repo, mode: "pr", pr: 2, session, lang: "zh" });
  assert.deepEqual(
    reviewProgresses(repo, session)
      .map((p) => p.runId)
      .sort(),
    [a.runId, b.runId].sort(),
    "两条各有一份进度",
  );
  assert.equal(cancelReview(repo, "other-session", a.runId), false, "别的会话停不动这条");
  assert.equal(cancelReview(repo, session, "no-such-run"), false);
  assert.equal(cancelReview(repo, session, a.runId), true);
  // 子进程可能还在退出的路上：额度与同号查重都不提前放开（否则同一份 diff 会有两个进程）。
  // 同一个 tick 里它还在 active 上，所以这里必然是 dup_pr，而不是重新开跑。
  throwsCode("dup_pr", () => startReview({ dir: repo, mode: "pr", pr: 1, session, lang: "zh" }));
  assert.equal(reviewProgresses(repo, session).length, 2, "a 还在收尾，先别把它从进度里摘掉");
  cancelReview(repo, session, b.runId);
});

check("并发（D420）：进度只按「仓库 + 会话」发给自己的会话", () => {
  const repo = bareRepo("isolate");
  const a = startReview({ dir: repo, mode: "pr", pr: 7, session: "s1", lang: "zh" });
  startReview({ dir: repo, mode: "pr", pr: 8, session: "s2", lang: "zh" });
  assert.deepEqual(
    reviewProgresses(repo, "s1").map((p) => p.runId),
    [a.runId],
  );
  assert.equal(reviewProgresses(repo, "s3").length, 0);
  cancelReview(repo, "s1");
  cancelReview(repo, "s2");
});

// ---- 徽标（D453）：这个会话现在有几条评审在跑（页面靠它说「评审中」） ----------

check("会话在跑的评审条数：起一条是 1，并跑第二条是 2，别的会话不串", () => {
  const a = bareRepo("count-a");
  const b = bareRepo("count-b");
  const session = "count-session";
  assert.equal(reviewRunningCount(session), 0, "没开跑就是 0");
  startReview({ dir: a, mode: "pr", pr: 1, session, lang: "zh" });
  assert.equal(reviewRunningCount(session), 1);
  startReview({ dir: b, mode: "pr", pr: 2, session, lang: "zh" });
  assert.equal(reviewRunningCount(session), 2, "并跑两条报 2（页面上是「评审中 2」）");
  // 额度按会话算、跨仓库共用：另一个会话自己那几条不算到这个会话头上。
  assert.equal(reviewRunningCount("count-other"), 0);
  // 没有会话 id 的老入口（HTTP / 手输）不与任何会话混算。
  assert.equal(reviewRunningCount(""), 0);
  cancelReview(a, session);
  cancelReview(b, session);
  // 停止只是「请求取消」：子进程还在退出的路上，额度不放开 —— 徽标也就不该先掉一格。
  assert.equal(reviewRunningCount(session), 2);
});

check("会话在跑的评审条数：起不来的那条当场收尾，不算在跑", () => {
  const repo = bareRepo("count-spawn");
  const session = "count-spawn";
  startReview({ dir: repo, mode: "workspace", session, lang: "zh" });
  assert.equal(reviewRunningCount(session), 1);
  setReviewLauncher(() => {
    throw new Error("spawn boom");
  });
  try {
    startReview({ dir: repo, mode: "workspace", session, lang: "zh" });
  } finally {
    setReviewLauncher(() => {});
  }
  assert.equal(reviewRunningCount(session), 1, "起不来那条收尾了，只剩前面那条");
  cancelReview(repo, session);
});

check("会话在跑的评审条数：桥重启后接回的评审也算在跑", () => {
  const prev = process.env.PI_WEB_STATE;
  process.env.PI_WEB_STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-count-resume-"));
  try {
    const repo = "/Users/me/count-resume";
    const session = "cr";
    const startedAt = new Date().toISOString();
    writeReviewState(
      repo,
      { repo, runs: [{ id: "cr", status: "running", findings: [], startedAt }], marks: {} },
      session,
    );
    fs.mkdirSync(reviewJobsDir(), { recursive: true });
    fs.writeFileSync(
      reviewJobFile("cr"),
      JSON.stringify({
        runId: "cr",
        repo,
        session,
        startedAt,
        opts: { mode: "workspace", lang: "zh" },
        pid: process.pid,
      }),
    );
    assert.equal(reviewRunningCount(session), 0, "接回之前内存里没有它");
    assert.equal(resumeReviewJobs(), 1);
    assert.equal(reviewRunningCount(session), 1, "换脑 / 桥重启之后徽标要接回「评审中」");
  } finally {
    process.env.PI_WEB_STATE = prev;
  }
});

check("会话在跑的评审条数：变一次就通知一次（页面靠这一帧改徽标）", () => {
  const seen = [];
  setReviewNotify({ onActive: (session) => seen.push(`${session}:${reviewRunningCount(session)}`) });
  try {
    const repo = bareRepo("count-notify");
    const session = "count-notify";
    startReview({ dir: repo, mode: "workspace", session, lang: "zh" });
    assert.deepEqual(seen, [`${session}:1`], "起跑那一刻就要带上新条数推一帧");
    cancelReview(repo, session);
  } finally {
    setReviewNotify({});
  }
});

check("会话状态那一格：0 写显式 null（不是 undefined），同样的条数不重复广播", () => {
  // 徽标读的是桥内存里那一格（`SessionState.review`）：这一格坏了，页面要么永远清不掉「评审中」，
  // 要么每 500ms 的 ticker 都白推一帧同样的状态。
  const s = new Session("pi", null, { id: "review-badge-state" });
  const seen = [];
  s.on("state", (st) => seen.push(st.review ?? "absent"));
  s.setReviewCount(0);
  assert.deepEqual(seen, [], "本来就没有评审 → 从无到 0 不必广播");
  s.setReviewCount(2);
  s.setReviewCount(2);
  assert.deepEqual(seen, [2], "同样的条数只发一帧");
  s.setReviewCount(0);
  assert.deepEqual(seen, [2, "absent"], "0 要发出来：undefined 过 JSON 会被整条丢掉，页面就永远清不掉「评审中」");
  assert.equal(s.state.review, null, "显式 null 才是「没有评审在跑」");
});

check("并发（D420）：桥重启后 sweep 按「条」计数，不只是按文件", () => {
  const prev = process.env.PI_WEB_STATE;
  process.env.PI_WEB_STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-sweep-"));
  try {
    const repo = "/Users/me/sweep";
    const running = (id) => ({ id, status: "running", findings: [] });
    writeReviewState(repo, { repo, runs: [running("a"), running("b")], marks: {} }, "s1");
    writeReviewState(repo, { repo, runs: [running("c"), { id: "d", status: "done", findings: [] }], marks: {} }, "s2");
    assert.equal(sweepStaleRuns(), 3, "两个会话共三条在跑");
    const all = [...readReviewState(repo, "s1").runs, ...readReviewState(repo, "s2").runs];
    assert.equal(all.filter((r) => r.status === "running").length, 0);
    assert.equal(all.find((r) => r.id === "d").status, "done", "已经跑完的那条不许动");
  } finally {
    process.env.PI_WEB_STATE = prev;
  }
});

check("换脑（D446）：执行进程还活着的 running 不许被 sweep 标成桥重启", () => {
  const prev = process.env.PI_WEB_STATE;
  process.env.PI_WEB_STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-live-sweep-"));
  try {
    const repo = "/Users/me/live-sweep";
    const session = "s1";
    const startedAt = new Date().toISOString();
    const run = (id, at) => ({ id, status: "running", findings: [], startedAt: at });
    writeReviewState(repo, { repo, runs: [run("live", startedAt)], marks: {} }, session);
    fs.mkdirSync(reviewJobsDir(), { recursive: true });
    const writeJob = (runId, at, pid) =>
      fs.writeFileSync(
        reviewJobFile(runId),
        JSON.stringify({ runId, repo, session, startedAt: at, opts: { mode: "workspace", lang: "zh" }, pid }),
      );
    writeJob("live", startedAt, process.pid);
    // 心跳证明这个 pid 确实是这次评审的 worker；只写 job 会在 15 秒 pid 宽限过后偶发被判死。
    fs.writeFileSync(
      path.join(reviewJobsDir(), "live.beat"),
      JSON.stringify({ pid: process.pid, startedAt, at: Date.now() }),
    );
    assert.equal(sweepStaleRuns(), 0, "worker 还活着，不许标成桥重启");
    assert.equal(readReviewState(repo, session).runs[0].status, "running");

    const deadStartedAt = new Date(Date.now() + 1).toISOString();
    // 用一个不可能存活的 pid：spawn 出来的 pid 退出后可能被系统复用，会偶发把这条当成活的。
    const deadPid = 2 ** 31 - 2;
    const deadJob = {
      runId: "dead",
      repo,
      session,
      startedAt: deadStartedAt,
      opts: { mode: "workspace", lang: "zh" },
      pid: deadPid,
    };
    assert.equal(reviewJobAlive(deadJob), false, "测试选的 deadPid 必须不在运行");
    writeReviewState(repo, { repo, runs: [run("live", startedAt), run("dead", deadStartedAt)], marks: {} }, session);
    writeJob("dead", deadStartedAt, deadPid);
    assert.equal(sweepStaleRuns(), 1, "只收尸已经死掉的那条");
    const runs = readReviewState(repo, session).runs;
    assert.equal(runs.find((r) => r.id === "live").status, "running");
    assert.equal(runs.find((r) => r.id === "dead").status, "stale");

    // pid 活着不代表还是这个 worker：有 pid 却没心跳，超过 15 秒的短宽限后可能只是系统复用了这个 pid。
    const reusedStartedAt = new Date(Date.now() - 20_000).toISOString();
    writeReviewState(
      repo,
      { repo, runs: [run("live", startedAt), run("reused", reusedStartedAt)], marks: {} },
      session,
    );
    writeJob("reused", reusedStartedAt, process.pid);
    assert.equal(sweepStaleRuns(), 1, "pid 还活着但 20 秒没心跳，不能当成评审还在跑");
    assert.equal(readReviewState(repo, session).runs.find((r) => r.id === "reused").status, "stale");

    // job 文件可能被杀软 / 半截写入挡住；这时新鲜心跳仍能证明 worker 在跑，不能收尸。
    const beatOnlyStartedAt = new Date().toISOString();
    writeReviewState(repo, { repo, runs: [run("beat-only", beatOnlyStartedAt)], marks: {} }, session);
    fs.writeFileSync(reviewJobFile("beat-only"), "{ 半截");
    fs.writeFileSync(
      path.join(reviewJobsDir(), "beat-only.beat"),
      JSON.stringify({ pid: process.pid, startedAt: beatOnlyStartedAt, at: Date.now() }),
    );
    assert.equal(sweepStaleRuns(), 0, "job 读不出来但心跳新鲜，不许标成桥重启");
    assert.equal(readReviewState(repo, session).runs.find((r) => r.id === "beat-only").status, "running");

    // opts 形状不对的 job 不是合法契约；pid 还活着也不能当成评审在跑。
    const badOptsStartedAt = new Date().toISOString();
    writeReviewState(repo, { repo, runs: [run("bad-opts", badOptsStartedAt)], marks: {} }, session);
    fs.writeFileSync(
      reviewJobFile("bad-opts"),
      JSON.stringify({ runId: "bad-opts", repo, session, startedAt: badOptsStartedAt, opts: {}, pid: process.pid }),
    );
    assert.equal(sweepStaleRuns(), 1, "opts 不是认识的 contract，不能证明评审还活着");
    assert.equal(readReviewState(repo, session).runs.find((r) => r.id === "bad-opts").status, "stale");
  } finally {
    process.env.PI_WEB_STATE = prev;
  }
});

check("换脑（D446）：接回的进度逐字段归一化，别把盘上的字符串当数字广播", () => {
  const prev = process.env.PI_WEB_STATE;
  process.env.PI_WEB_STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-resume-progress-"));
  try {
    const repo = "/Users/me/resume-progress";
    const session = "rp";
    const runId = "normalize";
    const startedAt = new Date().toISOString();
    writeReviewState(
      repo,
      { repo, runs: [{ id: runId, status: "running", findings: [], startedAt }], marks: {} },
      session,
    );
    fs.mkdirSync(reviewJobsDir(), { recursive: true });
    fs.writeFileSync(
      reviewJobFile(runId),
      JSON.stringify({ runId, repo, session, startedAt, opts: { mode: "workspace", lang: "zh" }, pid: process.pid }),
    );
    fs.writeFileSync(
      path.join(reviewJobsDir(), `${runId}.progress.json`),
      JSON.stringify({
        repo,
        runId,
        status: "running",
        phase: "review",
        totalFiles: "8",
        reviewedFiles: "2",
        currentFile: "demo.txt",
        tokens: "7",
        startedAt,
        error: "",
        errorCode: "",
        group: "1",
        groups: "2",
        log: [{ at: "1", text: "开始" }],
        plan: [{ index: "1", files: "3", findings: "0", state: "done", startedAt, finishedAt: startedAt }, {}],
        findings: [
          {
            key: "k1",
            path: "demo.txt",
            startLine: "3",
            endLine: "4",
            category: "bug",
            severity: "high",
            content: "boom",
            existingCode: "x",
            suggestionCode: "",
            anchored: true,
            state: "new",
            mark: "accept",
          },
          { key: "", path: "missing-key.txt" },
        ],
      }),
    );
    assert.equal(resumeReviewJobs(), 1, "合法 job + 进度应该接回来");
    const p = reviewProgresses(repo, session).find((x) => x.runId === runId);
    assert.equal(p.totalFiles, 8, "字符串数字要归一成 number");
    assert.equal(p.reviewedFiles, 2);
    assert.equal(p.tokens, 7);
    assert.equal(p.group, 1);
    assert.equal(p.log[0].at, 1);
    assert.equal(p.plan.length, 1, "坏 plan 条目要丢掉，好的留下");
    assert.equal(p.plan[0].files, 3);
    assert.equal(p.plan[0].state, "done");
    assert.equal(p.findings.length, 1, "缺 key 的 finding 要丢掉");
    assert.equal(p.findings[0].startLine, 3);
    assert.equal(p.findings[0].severity, "high");
    assert.equal(p.findings[0].mark, "accept");
  } finally {
    process.env.PI_WEB_STATE = prev;
  }
});

check("换脑（D446）：一条 job 接不回来不许把整个脑启动拖垮", () => {
  const prev = process.env.PI_WEB_STATE;
  process.env.PI_WEB_STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-resume-boom-"));
  try {
    const repo = "/Users/me/resume-boom";
    const session = "rs";
    const startedAt = new Date().toISOString();
    writeReviewState(
      repo,
      { repo, runs: [{ id: "boom", status: "running", findings: [], startedAt }], marks: {} },
      session,
    );
    fs.mkdirSync(reviewJobsDir(), { recursive: true });
    fs.writeFileSync(
      reviewJobFile("boom"),
      JSON.stringify({
        runId: "boom",
        repo,
        session,
        startedAt,
        opts: { mode: "workspace", lang: "zh" },
        pid: process.pid,
      }),
    );
    setReviewNotify({
      onProgress: () => {
        throw new Error("broadcast boom");
      },
    });
    assert.equal(resumeReviewJobs(), 0, "接不回来就跳过，不能把异常抛出去");
    assert.ok(fs.existsSync(reviewJobFile("boom")), "job 文件留着下次开机再试");
  } finally {
    setReviewNotify({});
    process.env.PI_WEB_STATE = prev;
  }
});

check("worker 起不来：当场收成 worker_spawn，不留在 active 里", () => {
  const repo = bareRepo("spawn-fail");
  const session = "spawn-fail";
  let runId = "";
  setReviewLauncher(() => {
    throw new Error("spawn boom");
  });
  try {
    ({ runId } = startReview({ dir: repo, mode: "workspace", session, lang: "zh" }));
  } finally {
    setReviewLauncher(() => {});
  }
  const run = readReviewState(repo, session).runs.find((r) => r.id === runId);
  assert.equal(run.status, "failed");
  assert.equal(run.errorCode, "worker_spawn");
  assert.match(run.error, /spawn boom/);
  assert.equal(reviewProgresses(repo, session).length, 0, "起不来就不许留在进度表里转圈");
  assert.ok(!fs.existsSync(reviewJobFile(runId)), "起不来要把 job 文件也清掉");
});

// 裁剪只在 startReview() 加完新记录后做（trimRuns）；写盘本身不裁剪，
// 否则标一条意见、改一次 pick 走 writeReviewState() 就会把用户正看着的那条挤掉。
check("写盘本身不裁剪：标意见 / 改 pick 不许把正看着的那条挤掉", () => {
  const repo = "/Users/me/many";
  const runs = Array.from({ length: 21 }, (_, i) => ({ id: `r${i}`, status: "done", findings: [] }));
  writeReviewState(repo, { repo, runs, marks: {} });
  assert.equal(readReviewState(repo).runs.length, 21);
});

check("加新记录时的裁剪：留最后 20 次，更早的滚掉", () => {
  const runs = Array.from({ length: 25 }, (_, i) => ({ id: `k${i}`, status: "done", findings: [] }));
  const state = { repo: "/Users/me/trim", runs, marks: {} };
  trimRuns(state);
  assert.equal(state.runs.length, RUN_KEEP);
  assert.equal(state.runs[0].id, "k5");
  assert.equal(state.runs[state.runs.length - 1].id, "k24");
});

check("「评什么」存得下也读得回（空串照原样存，别被默认值顶掉）", () => {
  const repo = "/Users/me/pickrepo";
  const pick = { mode: "range", pr: 0, base: "main", target: "", commit: "", worktree: "" };
  assert.deepEqual(setPick(repo, pick, "s1").pick, pick);
  assert.deepEqual(readReviewState(repo, "s1").pick, pick);
});

// ---- 过时（#741）：完成态记录核对「现在的 tip 是多少」 ----------------------

/** 异步的那几条（`remoteTips` 要发一次 ls-remote）：`check()` 只认同步函数。 */
const checkAsync = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`FAIL ${name}\n     ${err?.message ?? err}`);
  }
};

/** 一条已经收尾的记录：只填核对 tip 会读到的那几项，其余留空。 */
const doneRun = (over = {}) => ({
  id: "r1",
  status: "done",
  mode: "range",
  from: "main",
  to: "HEAD",
  mergeBase: "abc",
  pr: 0,
  prTitle: "",
  prHead: "",
  prBase: "",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:01:00.000Z",
  headSha: "aaaa1111",
  findings: [],
  ...over,
});

check("tipTargets 只核对「完成的、分支或 PR 的、记了被评 sha 的」记录", () => {
  const runs = [
    doneRun({ id: "range", to: "HEAD" }),
    doneRun({ id: "pr", mode: "pr", pr: 7, to: "refs/pi-web/pr-7" }),
    doneRun({ id: "ws", mode: "workspace", to: "HEAD", from: "" }),
    doneRun({ id: "commit", mode: "commit", to: "abc1234", from: "" }),
    doneRun({ id: "failed", status: "failed" }),
    doneRun({ id: "stopped", status: "stopped" }),
    doneRun({ id: "running", status: "running" }),
    doneRun({ id: "old", headSha: undefined }),
    doneRun({ id: "no-from", from: "" }),
  ];
  assert.deepEqual(
    tipTargets(runs).map((t) => t.ref),
    ["HEAD", "refs/pi-web/pr-7"],
    "工作区、单提交、没跑成的、老记录都不核对",
  );
});

check("tipTargets 新的在前，按 ref 去重（同一个分支评过两次只核对一次）", () => {
  const runs = [
    doneRun({ id: "a", to: "HEAD", startedAt: "2026-01-01T00:00:00.000Z" }),
    doneRun({ id: "b", to: "feat/x", startedAt: "2026-01-02T00:00:00.000Z" }),
    doneRun({ id: "c", to: "HEAD", startedAt: "2026-01-03T00:00:00.000Z" }),
  ];
  assert.deepEqual(
    tipTargets(runs).map((t) => t.ref),
    ["HEAD", "feat/x"],
  );
});

check("remoteTipTargets 按 PR 号去重、最多 3 个（留着最新的那一份 ref）", () => {
  const runs = [];
  for (let i = 1; i <= 5; i += 1) {
    runs.push(
      doneRun({ id: `p${i}`, mode: "pr", pr: i, to: `refs/pi-web/pr-${i}`, startedAt: `2026-01-0${i}T00:00:00.000Z` }),
    );
  }
  // 同一个号评了第二次：只该查一次
  runs.push(
    doneRun({ id: "p5again", mode: "pr", pr: 5, to: "refs/pi-web/pr-5", startedAt: "2026-01-09T00:00:00.000Z" }),
  );
  const picked = remoteTipTargets(tipTargets(runs));
  assert.deepEqual(
    picked.map((t) => t.pr),
    [5, 4, 3],
    `上限是 ${TIP_PR_LIMIT} 个，新的优先`,
  );
  assert.equal(picked.filter((t) => t.pr === 5).length, 1, "同一个 PR 只留一条");
});

await checkAsync("localTips 拿本地 rev-parse 的结果当 tip；认不出这个 ref 就不给 key", async () => {
  const runs = [doneRun({ id: "a", to: "HEAD" }), doneRun({ id: "b", to: "feat/gone" })];
  const out = await localTips(runs, async (ref) => (ref === "HEAD" ? "b".repeat(40) : ""));
  assert.deepEqual(out.tips, { HEAD: "b".repeat(40) }, "认不出的 ref 是「不知道」，不是空串");
  assert.ok(out.at > 0, "这份值带着它的时刻");
  // 形状不对的东西（注入的实现 / git 吐出多行）不许当成 sha 用
  const junky = await localTips(runs, async () => `deadbeef\n${"c".repeat(40)}`);
  assert.deepEqual(junky.tips, {});
});

check("比记录还旧的快照不拿来判：刚跑完的那一轮不该被说成「有新提交」", () => {
  const done = doneRun({ id: "a", finishedAt: "2026-01-02T00:00:00.000Z", headSha: "aaaa1111" });
  const tips = { HEAD: "aaaa1111" };
  const snapAt = Date.parse("2026-01-01T00:00:00.000Z"); // 快照比记录旧
  assert.equal(tipForRun(done, tips, snapAt), "", "旧快照 -> 不知道");
  assert.equal(isRunOutdated(done, tips, snapAt), false);
  // 快照比记录新：照常判
  const freshAt = Date.parse("2026-01-03T00:00:00.000Z");
  assert.equal(tipForRun(done, tips, freshAt), "aaaa1111");
  assert.equal(isRunOutdated(done, tips, freshAt), false, "一样就不算过时");
  assert.equal(isRunOutdated(done, { HEAD: "bbbb2222" }, freshAt), true);
  // 桥没给时刻（0 = 老桥）时照旧比，不因此把所有标都关掉
  assert.equal(tipForRun(done, tips, 0), "aaaa1111");
});

check("`pr` 模式却没有号的那几条：判不了，也不该长出「重新评审」", () => {
  const bad = doneRun({ id: "bad", mode: "pr", pr: 0, to: "refs/pi-web/pr-0" });
  assert.deepEqual(tipTargets([bad]), []);
});

await checkAsync("headStamp：收尾时记被评的 sha，`HEAD` 再记当时那条分支", async () => {
  const deps = { shaOf: async () => "a".repeat(40), branch: async () => "feat/a" };
  assert.deepEqual(await headStamp({ to: "HEAD" }, deps), { headSha: "a".repeat(40), headRef: "feat/a" });
  assert.deepEqual(
    await headStamp({ to: "feat/x" }, deps),
    { headSha: "a".repeat(40) },
    "分支名本身就是 ref，不用记当时在哪",
  );
  // 分离头指针 / 认不出这个 ref：宁可少记一项，也不编一个值
  assert.deepEqual(await headStamp({ to: "HEAD" }, { shaOf: async () => "a".repeat(40), branch: async () => "" }), {
    headSha: "a".repeat(40),
  });
  assert.deepEqual(await headStamp({ to: "feat/gone" }, { shaOf: async () => "", branch: async () => "feat/a" }), {});
});

await checkAsync("`to: HEAD` 只在**同一条分支**上比：换分支不是「有新提交」", async () => {
  const sha = "b".repeat(40);
  const runs = [doneRun({ id: "a", to: "HEAD", headRef: "feat/a" })];
  // 桥这一层只负责回答「HEAD 现在指向哪个提交」；「这条记录该不该采信」按**每条记录**判。
  assert.deepEqual((await localTips(runs, async () => sha)).tips, { HEAD: sha }, "HEAD 照常回答 sha");
  const at = Date.parse("2026-01-05T00:00:00.000Z");
  const head = { HEAD: sha };
  assert.equal(tipForRun(runs[0], head, at, "feat/a"), sha, "同一条分支：照旧比");
  assert.equal(tipForRun(runs[0], head, at, "feat/b"), "", "换到别的分支：核对不了，不标");
  // 分离头指针（现在没有分支名）与老记录（当时没记分支）都退回「照旧比」。
  assert.equal(tipForRun(runs[0], head, at, ""), sha);
  assert.equal(tipForRun(doneRun({ id: "b", to: "HEAD" }), head, at, "feat/b"), sha);
});

await checkAsync("补印章失败不许把已完成的评审带下水（safeHeadStamp 吞掉异常）", async () => {
  const boom = {
    shaOf: async () => {
      throw new Error("git 挂了");
    },
    branch: async () => "feat/a",
  };
  assert.deepEqual(await safeHeadStamp({ to: "HEAD" }, boom), {}, "记不上就不记");
  // 正常情况照旧给值
  assert.deepEqual(
    await safeHeadStamp({ to: "HEAD" }, { shaOf: async () => "a".repeat(40), branch: async () => "feat/a" }),
    { headSha: "a".repeat(40), headRef: "feat/a" },
  );
});

check("同一个 `HEAD` 下别的分支留下的记录，不许借当前分支的 tip 说它过时", () => {
  // 场景：先在 feat/a 评过一次（headSha=aaaa），后来在 feat/b 又评一次（headSha=bbbb）。
  // 现在人在 feat/b 上，HEAD=bbbb。`tips` 按 ref 共享（只有一条 HEAD），
  // 但 feat/a 那条**不能**拿 bbbb 跟自己的 aaaa 比 —— 那不是「有新提交」，是换了分支。
  const a = "a".repeat(40);
  const b = "b".repeat(40);
  const at = Date.parse("2026-01-05T00:00:00.000Z");
  const onA = doneRun({ id: "a", to: "HEAD", headRef: "feat/a", headSha: a, finishedAt: "2026-01-01T00:00:00.000Z" });
  const onB = doneRun({ id: "b", to: "HEAD", headRef: "feat/b", headSha: b, finishedAt: "2026-01-02T00:00:00.000Z" });
  const tips = { HEAD: b };
  assert.equal(isRunOutdated(onA, tips, at, "feat/b"), false, "feat/a 那条不该被标");
  assert.equal(isRunOutdated(onB, tips, at, "feat/b"), false, "当前分支那条与 tip 相等，也不标");
  // 同一分支上真的又提交了：照标
  assert.equal(isRunOutdated(onB, { HEAD: "c".repeat(40) }, at, "feat/b"), true);
});

await checkAsync("localTips 不碰网络：PR 那几条留给远端那半", async () => {
  let asked = 0;
  const runs = [doneRun({ id: "pr", mode: "pr", pr: 7, to: "refs/pi-web/pr-7" })];
  await localTips(runs, async () => {
    asked += 1;
    return "c".repeat(40);
  });
  assert.equal(asked, 0);
});

await checkAsync("remoteTips 一次 ls-remote 拿一批；失败或抛错的那个号不出现（不是空串）", async () => {
  const runs = [
    doneRun({ id: "a", mode: "pr", pr: 1, to: "refs/pi-web/pr-1" }),
    doneRun({ id: "b", mode: "pr", pr: 2, to: "refs/pi-web/pr-2" }),
    doneRun({ id: "c", mode: "pr", pr: 3, to: "refs/pi-web/pr-3", startedAt: "2026-01-05T00:00:00.000Z" }),
  ];
  const calls = [];
  const out = await remoteTips(runs, async (prs) => {
    calls.push([...prs]);
    // 2 号远端没答（PR 没了 / 超时）：不该冒充「没变」。
    return { heads: { 1: "d".repeat(40) }, at: 1000 };
  });
  assert.deepEqual(out.tips, { "refs/pi-web/pr-1": "d".repeat(40) });
  assert.equal(out.at, 1000, "缓存那一刻要跟着走（页面的旧快照闸靠它）");
  assert.equal(calls.length, 1, "一批只发一次 ls-remote");
  assert.deepEqual([...calls[0]].sort(), [1, 2, 3], "三个号在同一次里问");
});

await checkAsync("远端整个坏掉时一条 key 都不给（超时 = 不知道，不是「没变」）", async () => {
  const runs = [doneRun({ id: "a", mode: "pr", pr: 1, to: "refs/pi-web/pr-1" })];
  const out = await remoteTips(runs, async () => {
    throw new Error("ls-remote 超时");
  });
  assert.deepEqual(out, { tips: {}, at: 0 });
});

check("换脑（D446）：job 还没写回 pid 时，用新鲜心跳接回评审", () => {
  const prev = process.env.PI_WEB_STATE;
  process.env.PI_WEB_STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-beat-resume-"));
  try {
    const repo = "/Users/me/beat-resume";
    const session = "br";
    const runId = "beat-resume";
    // 120 秒前开的评审，早过了 60 秒启动宽限；worker 已经写了心跳，只是 job 里的 pid 还没补上。
    const startedAt = new Date(Date.now() - 120_000).toISOString();
    writeReviewState(
      repo,
      { repo, runs: [{ id: runId, status: "running", findings: [], startedAt }], marks: {} },
      session,
    );
    fs.mkdirSync(reviewJobsDir(), { recursive: true });
    fs.writeFileSync(
      reviewJobFile(runId),
      JSON.stringify({ runId, repo, session, startedAt, opts: { mode: "workspace", lang: "zh" } }),
    );
    fs.writeFileSync(
      path.join(reviewJobsDir(), `${runId}.beat`),
      JSON.stringify({ pid: process.pid, startedAt, at: Date.now() }),
    );
    assert.equal(resumeReviewJobs(), 1, "心跳能证明 worker 还在，不能因为 job 缺 pid 就丢下它");
    assert.equal(reviewProgresses(repo, session).length, 1);
  } finally {
    process.env.PI_WEB_STATE = prev;
  }
});

// ---- 子进程「一句话没答」的原因与文案（D454）------------------------------------
//
// 真机那次：网关 192.168.31.36:7863 掉线，子进程 37 行事件、退出码 0、0 token，
// 面板只能说「退出码 0、输出 37 行」并建议换个更便宜的模型。这里把它变成能指路的错。

check("readChildEvent：error 收尾的单子拿得到 provider 原话", () => {
  // 抓自真机那次（wb2api 网关 192.168.31.36 掉线）的那个 message_end。
  const ev = {
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      provider: "wb2api",
      model: "cn:glm-5.4",
      usage: { input: 0, output: 0, totalTokens: 0 },
      stopReason: "error",
      errorMessage: "Connection error.: connect EHOSTDOWN 192.168.31.36:7863 - Local (192.168.31.72:56888)",
    },
  };
  const got = readChildEvent(ev);
  assert.match(got.error ?? "", /EHOSTDOWN 192\.168\.31\.36:7863/);
  assert.equal(got.tokens, 0, "0 token 也要落下来，不能被当成没用量");
  assert.equal(got.text, undefined, "空 content 不许被当成「答了一句话」");
});

check("readChildEvent：正常回答只给 text + tokens", () => {
  const got = readChildEvent({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: '{"findings":[]}' }],
      stopReason: "stop",
      usage: { totalTokens: 1443 },
    },
  });
  assert.equal(got.text, '{"findings":[]}');
  assert.equal(got.tokens, 1443);
  assert.equal(got.error, undefined);
});

check("readChildEvent：别的类型 / 用户消息不响", () => {
  assert.deepEqual(readChildEvent({ type: "turn_start" }), {});
  assert.equal(
    readChildEvent({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "hi" }] } }).text,
    undefined,
  );
});

check("readChildEvent：没有 usage 时不凭空造一个 0", () => {
  const got = readChildEvent({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
  });
  assert.equal(got.tokens, undefined, "没有 usage 与「用了 0 token」对调用方是两回事");
  assert.equal(got.text, "ok");
});

check("readChildEvent：thinking / tool 块不算「答了一句话」", () => {
  const got = readChildEvent({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "想一想" },
        { type: "toolCall", name: "read" },
      ],
      usage: { totalTokens: 9 },
    },
  });
  assert.equal(got.text, undefined);
  assert.equal(got.tokens, 9);
});

check("childWhy：子进程自己报的错最优先", () => {
  const why = childWhy({
    error: "Connection error.: connect EHOSTDOWN 192.168.31.36:7863",
    silent: false,
    stderr: "",
    code: 0,
    lines: 37,
  });
  assert.match(why, /EHOSTDOWN/);
  assert.doesNotMatch(why, /37 行/, "有原话时不该只剩下行数");
});

check("childWhy：没原话才退到沉默/退出码", () => {
  assert.equal(
    childWhy({ error: "", silent: true, stderr: "", code: null, lines: 0 }),
    "90 秒没有任何输出（超过静默窗口，进程被中止）",
  );
  assert.equal(childWhy({ error: "", silent: false, stderr: "boom\nmore", code: 1, lines: 3 }), "boom");
  assert.equal(childWhy({ error: "", silent: false, stderr: "", code: 0, lines: 37 }), "退出码 0、输出 37 行");
});

// D519：真机上那一组是「有工具在跑」那一档杀掉的（安静 12 分 20 秒），但面板写着「90 秒」——
// 事故时长和卡在哪个工具上一起丢了。现在两档各自报数，并把在途工具带出来。
check("childWhy：12 分钟被工具窗口杀掉时，说清窗口与卡住的工具（不能再说 90 秒）", () => {
  const why = childWhy({
    error: "",
    silent: true,
    silentWindow: REVIEW_TOOL_QUIET_MS,
    silentFor: 739_900,
    stalledTool: "bash: grep -rn queueTab . --include=*.ts",
    stderr: "",
    code: null,
    lines: 12,
  });
  assert.match(why, /12 分钟/, `实际：${why}`);
  assert.match(why, /bash: grep -rn queueTab/, `实际：${why}`);
  assert.doesNotMatch(why, /90 秒/, `实际：${why}`);
  assert.doesNotMatch(why, /退出码 null/, `实际：${why}`);
});

check("childWhy：30 分钟硬超时不叫「沉默」", () => {
  const why = childWhy({ error: "", silent: false, hardTimeout: true, stderr: "", code: null, lines: 3 });
  assert.match(why, /30 分钟/, `实际：${why}`);
  assert.match(why, /硬超时/, `实际：${why}`);
});

check("windowText：两档都写成人话", () => {
  assert.equal(windowText(90_000), "90 秒");
  assert.equal(windowText(720_000), "12 分钟");
  assert.equal(windowText(1_000), "1 秒");
});

check("stallRetryable：只给「被沉默守卫杀掉」的那一种换家", () => {
  assert.equal(stallRetryable({ silent: true }), true);
  assert.equal(stallRetryable({ silent: true, hardTimeout: true }), false, "硬超时跑满 30 分钟，换家等于再等 30 分钟");
  assert.equal(stallRetryable({ silent: true, aborted: true }), false, "用户按停不该重试");
  assert.equal(stallRetryable({ silent: false, code: 1 }), false, "崩了/报错的走既有重试管");
});

// D519：卡住的那一组换另一家再试一次 —— 真机上 deepseek 卡满 12 分钟，孪生 gemini 35 秒就交卷。
function receiptFixture(replies, extra = {}) {
  const files = Array.from({ length: 29 }, (_, i) => ({ path: `web/f${i}.ts` }));
  const calls = [],
    notes = [];
  const groups = [files.slice(0, 8), files.slice(8, 16), files.slice(16, 24), files.slice(24)];
  const coverage = new ReviewCoverage({
    preview: { files, mode: "range", from: "base", to: "head", skipped: [] },
    groups,
    lang: "zh",
    rules: "",
    signal: new AbortController().signal,
    parse: toFindings,
    note: (text) => notes.push(text),
    child: async (prompt, override) => {
      calls.push([prompt.match(/web\/f\d+\.ts/g), override?.model]);
      return { code: 0, text: replies.shift() };
    },
    ...extra,
  });
  return { coverage, calls, notes, files, groups };
}

await checkAsync("#1185：双模型 16+8，只补共同漏掉的 5 个，再换家补剩余 1 个", async () => {
  const names = Array.from({ length: 29 }, (_, i) => `web/f${i}.ts`);
  const { coverage, calls, groups } = receiptFixture(
    [
      JSON.stringify({ reviewed: names.slice(24, 28), findings: [{ path: names[0], content: "越组" }] }),
      JSON.stringify({ findings: [{ path: names[28], content: "补评发现" }] }),
    ],
    {
      fallback: { model: "A" },
      primary: () => ({ status: "done", skipped: names.slice(16).map((path) => ({ path, reason: "not_reported" })) }),
    },
  );
  groups.forEach((files, i) =>
    coverage.accept(JSON.stringify({ reviewed: i === 2 ? names.slice(16, 24) : [] }), files, i + 1),
  );
  await coverage.repair(() => {});
  assert.deepEqual(calls, [
    [names.slice(24), undefined],
    [[names[28]], "A"],
  ]);
  assert.equal(coverage.findings.length, 1);
  assert.equal(coverage.findings[0].group, 4);
  assert.equal(coverage.paths.size, 13);
});

await checkAsync("补评无法解析或明确跳过不签收，保留原意见，达到上限就停", async () => {
  const { coverage, calls, notes, files } = receiptFixture(
    ["bad json", '{"skipped":[{"path":"web/f1.ts","reason":"没看"}]}'],
    {
      fallback: { model: "A" },
      primary: () => ({ status: "done", skipped: [{ path: "web/f1.ts", reason: "not_reported" }] }),
    },
  );
  coverage.accept('{"findings":[{"path":"web/f0.ts","content":"原意见"}]}', files, 1);
  await coverage.repair(() => {});
  assert.equal(calls.length, 2);
  assert.ok(notes.some((n) => n.includes("JSON")));
  assert.equal(coverage.findings.length, 1);
  assert.equal(coverage.paths.has("web/f1.ts"), false);
});

await checkAsync("主评审不抢补，已取消不补，单模型只补一次", async () => {
  for (const extra of [{ fallback: { model: "B" } }, { signal: AbortSignal.abort() }, {}]) {
    const { coverage, calls, files } = receiptFixture(["{}"], extra);
    coverage.accept(JSON.stringify({ reviewed: files.slice(1) }), files, 1);
    await coverage.repair(() => {});
    assert.equal(calls.length, extra.signal || extra.fallback ? 0 : 1);
  }
});

await checkAsync("runGroupChild：卡住就换另一家重试一次，答上了算这一组的", async () => {
  const calls = [];
  const child = (prompt, over) => {
    assert.equal(prompt, "prompt");
    calls.push(over?.model ?? "primary");
    if (calls.length === 1) {
      return Promise.resolve({
        code: null,
        text: "",
        silent: true,
        silentWindow: 720_000,
        stalledTool: "bash: grep -rn x .",
      });
    }
    return Promise.resolve({ code: 0, text: '{"findings":[],"skipped":[]}', silent: false });
  };
  const retried = [];
  const out = await runGroupChild(child, "prompt", { provider: "github-copilot", model: "gemini-3.8-flash" }, (first) =>
    retried.push(first.stalledTool),
  );
  assert.equal(out.retried, true);
  assert.equal(calls.length, 2, `实际起了 ${calls.length} 次`);
  assert.equal(calls[1], "gemini-3.8-flash", `重试要用兜底那一家，实际：${calls[1]}`);
  assert.equal(out.res.code, 0, "换家之后的结果就是这一组的结果");
  assert.equal(retried[0], "bash: grep -rn x .", "时间线要能写出卡在哪个工具上");
});

await checkAsync("runGroupChild：没兜底 / 不是卡住时不重试", async () => {
  let calls = 0;
  const crashed = () => {
    calls += 1;
    return Promise.resolve({ code: 1, text: "", silent: false, stderr: "boom" });
  };
  const a = await runGroupChild(crashed, "p", { provider: "p", model: "m" });
  assert.equal(a.retried, false);
  assert.equal(calls, 1, "崩了的不该换家（同 prompt 只会再撞一次）");
  const b = await runGroupChild(
    () => {
      calls += 1;
      return Promise.resolve({ code: null, text: "", silent: true, silentWindow: 90_000 });
    },
    "p",
    undefined,
  );
  assert.equal(b.retried, false, "手评没有另一家，卡住就如实报失败");
});

// D484：真机那次全仓 grep 安静跑了 6 分 5 秒（一行输出都没有），90 秒一刀切会把正常干活的子进程杀掉，
// 面板只剩「第 1 组的评审进程退出码 null」。有工具在跑就放宽，没工具才按基础窗口。
check("沉默判活：没工具 90 秒，有工具在跑放宽到 12 分钟", () => {
  assert.equal(REVIEW_SILENCE_MS, 90_000);
  assert.equal(REVIEW_TOOL_QUIET_MS, 720_000);
  assert.equal(silenceLimit(0), 90_000);
  assert.equal(silenceLimit(1), 720_000);
  assert.equal(silenceLimit(3), 720_000);
});

check("unreachable：只认「连不上」，单次请求的瞬时毛病留给重试", () => {
  // 建立连接那一步失败：跟评哪个文件无关，后面的组只会撞同一堵墙 → 收工
  assert.equal(unreachable("Connection error.: connect EHOSTDOWN 192.168.31.36:7863"), true);
  assert.equal(unreachable("Request timed out.: Connect Timeout Error (attempted address: 10.0.0.2:7863)"), true);
  assert.equal(unreachable("connect ECONNREFUSED 127.0.0.1:7863"), true);
  assert.equal(unreachable("connect ETIMEDOUT 10.0.0.2:7863"), true, "连接超时算连不上");
  assert.equal(unreachable("getaddrinfo ENOTFOUND wb2.invalid"), true);
  // 单次请求的瞬时故障：重试一次常常就过去了，与 429 同一类，不该让它把后面的组一起拖死
  assert.equal(unreachable("socket hang up: connection reset by peer"), false);
  assert.equal(unreachable("read ECONNRESET"), false);
  assert.equal(unreachable("write EPIPE"), false);
  assert.equal(unreachable("Headers Timeout Error (10000ms)"), false);
  // 宽泛词 / 无网络语义的文本也不算
  assert.equal(unreachable("Invalid connection header"), false);
  assert.equal(unreachable("tool timed out after 30s"), false);
  assert.equal(unreachable("maximum context length exceeded"), false);
});

check("clip：原话不搬家，超过上限就截", () => {
  assert.equal(clip("  短  的 "), "短 的");
  const long = "x".repeat(500);
  assert.equal(clip(long).length, 300);
  assert.ok(clip(long).endsWith("…"));
});

check("noOutputMessage：上游整段 body 不会原样落进失败文案", () => {
  const text = noOutputMessage(`Connection error.: connect EHOSTDOWN 10.0.0.2:7863 ${"body ".repeat(200)}`, 0);
  assert.ok(text.length < 500, `实际 ${text.length} 字`);
  assert.match(text, /没连上/);
});

check("noOutputMessage：网关类故障不许说成「换个更便宜的模型」", () => {
  const text = noOutputMessage("Connection error.: connect EHOSTDOWN 192.168.31.36:7863 - Local (192.168.31.72)", 0);
  assert.match(text, /没连上/);
  assert.match(text, /192\.168\.31\.36:7863/, "地址要原样带出来，否则人看不出是哪台机器");
  assert.doesNotMatch(text, /更便宜/);
  assert.match(text, /来源/);
});

check("noOutputMessage：别的原话照实说，并保留缩小范围那条路", () => {
  const text = noOutputMessage("maximum context length exceeded", 115_271);
  assert.match(text, /115k token/);
  assert.match(text, /maximum context length exceeded/);
  assert.match(text, /缩小/);
  assert.doesNotMatch(text, /没连上/);
});

check("noOutputMessage：没原话时仍然是一句可行动的失败", () => {
  const text = noOutputMessage("", 0);
  assert.match(text, /没有给出结论/);
  assert.match(text, /缩小/);
});

if (failures) {
  console.error(`\n${failures} 项失败`);
  process.exit(1);
}
console.log("\n全部通过");
