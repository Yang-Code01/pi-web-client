import test from "node:test";
import assert from "node:assert/strict";
import {
  buildExplainSummary,
  effectiveExplainOf,
  evaluateLanding,
  extractAutoOpenDeepLink,
  parseAutoOpenShow,
  parseAutoOpenState,
} from "../src/auto-open-model.ts";

test("parseAutoOpenState supports flat and nested config and computes effective flags", () => {
  const flat = parseAutoOpenState({
    type: "auto.open.state",
    enabled: true,
    mutedDay: null,
    explainNever: false,
    explainMutedDay: null,
    effectiveEnabled: true,
    effectiveExplain: true,
    today: "2026-03-01",
  });
  assert.deepEqual(flat, {
    enabled: true,
    mutedDay: null,
    explainNever: false,
    explainMutedDay: null,
    effectiveEnabled: true,
    effectiveExplain: true,
    today: "2026-03-01",
  });

  const nested = parseAutoOpenState({
    type: "auto.open.state",
    config: { enabled: true, mutedDay: "2026-03-01", explainNever: false, explainMutedDay: "2026-02-28" },
    today: "2026-03-01",
  });
  assert.equal(nested?.effectiveEnabled, false);
  assert.equal(nested?.effectiveExplain, true);
  assert.equal(nested?.mutedDay, "2026-03-01");

  const explainOff = parseAutoOpenState({
    type: "auto.open.state",
    enabled: true,
    explainNever: true,
    explainMutedDay: null,
  });
  assert.equal(explainOff?.effectiveExplain, false);
  assert.equal(parseAutoOpenState({ type: "other" }), null);
  assert.equal(parseAutoOpenState(null), null);
});

test("effectiveExplainOf defaults to true and respects state flags", () => {
  assert.equal(effectiveExplainOf(null), true);
  assert.equal(
    effectiveExplainOf({
      enabled: false,
      mutedDay: null,
      explainNever: false,
      explainMutedDay: null,
      effectiveEnabled: false,
      effectiveExplain: true,
      today: "2026-03-01",
    }),
    true,
  );
});

test("parseAutoOpenShow validates show frame fields", () => {
  const show = parseAutoOpenShow({
    type: "auto.open.show",
    sessionId: "s1",
    itemId: "i1",
    kind: "ask",
    sessionName: "重构登录",
    preview: "选哪个方案？",
    questionCount: 2,
  });
  assert.deepEqual(show, {
    sessionId: "s1",
    itemId: "i1",
    kind: "ask",
    sessionName: "重构登录",
    preview: "选哪个方案？",
    questionCount: 2,
  });
  assert.equal(parseAutoOpenShow({ type: "auto.open.show", sessionId: "s1" }), null);
  assert.equal(parseAutoOpenShow({ type: "auto.open.show", sessionId: "s1", itemId: "i1", kind: "notice" }), null);
});

test("extractAutoOpenDeepLink strips only autoOpen param and decodes hash session", () => {
  const link = extractAutoOpenDeepLink("http://127.0.0.1:7864/?autoOpen=ask%3A12&keep=1&keep2=a%20b#/s/sess%20id");
  assert.ok(link);
  assert.equal(link.itemId, "ask:12");
  assert.equal(link.sessionId, "sess id");
  assert.equal(link.cleanHref, "/?keep=1&keep2=a+b#/s/sess%20id");
  assert.ok(link.cleanHref.endsWith("#/s/sess%20id"));

  assert.equal(extractAutoOpenDeepLink("http://127.0.0.1:7864/?keep=1#/s/s1"), null);
  assert.equal(extractAutoOpenDeepLink("http://127.0.0.1:7864/?autoOpen=&keep=1"), null);
});

test("buildExplainSummary picks ask/approval and truncates preview to 140 normalized chars", () => {
  const longPrompt = ("第一题：  选哪个方案？\n\t" + "很".repeat(200)).slice(0, 220);
  const asks = [{ id: "a1", sessionId: "s1", sessionName: "前端重构", questions: [{ prompt: longPrompt }] }];
  const approvals = [{ id: "p1", sessionId: "s1", title: "允许执行", message: "  npm run   build\n请确认 " }];
  const askSummary = buildExplainSummary({
    kind: "ask",
    itemId: "a1",
    asks,
    approvals,
    fallbackName: "",
    fallbackPreview: "",
    fallbackCount: 1,
  });
  assert.equal(askSummary.kind, "ask");
  assert.equal(askSummary.questionCount, 1);
  assert.equal(askSummary.sessionName, "前端重构");
  assert.equal(askSummary.preview.length, 140);
  assert.ok(!askSummary.preview.includes("\n"));

  const approvalSummary = buildExplainSummary({
    kind: "approval",
    itemId: "p1",
    asks,
    approvals,
    fallbackName: "",
    fallbackPreview: "",
    fallbackCount: 1,
  });
  assert.equal(approvalSummary.kind, "approval");
  assert.equal(approvalSummary.sessionName, "");
  assert.equal(approvalSummary.preview, "npm run build 请确认");

  const fallback = buildExplainSummary({
    kind: "ask",
    itemId: "missing",
    asks: [],
    approvals: [],
    fallbackName: "备用会话",
    fallbackPreview: "  桥带来的 预览  ",
    fallbackCount: 3,
  });
  assert.deepEqual(fallback, {
    kind: "ask",
    questionCount: 3,
    sessionName: "备用会话",
    preview: "桥带来的 预览",
  });
});

test("evaluateLanding distinguishes found, quiet-answer, gone and timeout", () => {
  const base = {
    sessionId: "s1",
    itemId: "i1",
    currentId: "s1",
    queueIds: ["i1"],
    sawSnapshot: true,
    sawItem: false,
    sessionGone: false,
    elapsedMs: 200,
  };
  assert.deepEqual(evaluateLanding(base), { action: "land", itemId: "i1" });

  assert.deepEqual(evaluateLanding({ ...base, queueIds: [], sawItem: true, sawSnapshot: false }), { action: "quiet" });
  assert.deepEqual(evaluateLanding({ ...base, queueIds: ["other"], sawSnapshot: true }), { action: "quiet" });
  assert.deepEqual(evaluateLanding({ ...base, currentId: "other", queueIds: ["i1"] }), { action: "wait" });
  assert.deepEqual(evaluateLanding({ ...base, sessionGone: true }), { action: "fallback" });
  assert.deepEqual(evaluateLanding({ ...base, queueIds: [], sawSnapshot: false, currentId: null, elapsedMs: 8100 }), {
    action: "fallback",
  });
  assert.deepEqual(evaluateLanding({ ...base, queueIds: [], sawSnapshot: false, currentId: "s1", elapsedMs: 8100 }), {
    action: "fallback",
  });
  assert.deepEqual(evaluateLanding({ ...base, queueIds: [], sawSnapshot: false, currentId: "s1", elapsedMs: 1000 }), {
    action: "wait",
  });
});
