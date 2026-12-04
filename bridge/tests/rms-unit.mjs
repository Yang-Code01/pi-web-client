/**
 * RMS 一键启动的纯函数部分（`bridge/src/rms.ts`）：不碰网络、不碰文件、不拉进程。
 *
 * 守两条最容易悄悄漂的：
 * - 登录回执怎么判「成了 / 没成」。PMS 失败时回 `{error:[{msg}]}`，成功时才有 `token`；
 *   把 HTML 当 JSON（地址填成了网页）和「成功但没 token」要给出不同的中文原因，
 *   否则用户看到的永远是同一句「失败了」。
 * - 地址校验：不接受带账号密码的 URL（那份凭据属于密码框），也不接受非 http(s)。
 *
 *   node --experimental-strip-types bridge/tests/rms-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const M = await import("../src/rms.ts");

test("tokenFromLogin：正常回执取出 token", () => {
  const body = JSON.stringify({ error: null, token: "eyJhbGciOi.x.y", user: { userId: "yangqm" } });
  assert.equal(M.tokenFromLogin(200, body), "eyJhbGciOi.x.y");
});

test("tokenFromLogin：失败回执用上游那句 msg，code 是 login_failed", () => {
  const body = JSON.stringify({ error: [{ msg: "パスワードが違います" }] });
  assert.throws(
    () => M.tokenFromLogin(200, body),
    (err) => err instanceof M.RmsError && err.code === "login_failed" && err.message === "パスワードが違います",
  );
});

test("tokenFromLogin：error 里没有 msg 时给一句兜底中文", () => {
  assert.throws(
    () => M.tokenFromLogin(200, JSON.stringify({ error: [{}] })),
    (err) => err instanceof M.RmsError && err.message === "账号或密码不对",
  );
});

test("tokenFromLogin：返回网页（地址填错）说「返回的是网页」，不说「账号或密码不对」", () => {
  assert.throws(
    () => M.tokenFromLogin(200, "<!doctype html><html></html>"),
    (err) => err instanceof M.RmsError && err.code === "bad_json" && /网页/.test(err.message),
  );
});

test("tokenFromLogin：合法 JSON 但没有 token 也能认出来", () => {
  assert.throws(
    () => M.tokenFromLogin(200, JSON.stringify({ error: null })),
    (err) => err instanceof M.RmsError && err.code === "no_token",
  );
});

test("baseUrlProblem：空、缺协议、非 http(s) 都拦", () => {
  assert.equal(M.baseUrlProblem(""), "请填 PMS 地址");
  assert.match(M.baseUrlProblem("10.6.3.2"), /完整地址/);
  assert.match(M.baseUrlProblem("ftp://10.6.3.2"), /http/);
});

test("baseUrlProblem：地址里不许带账号密码", () => {
  assert.match(M.baseUrlProblem("https://yangqm:pw@10.6.3.2"), /不要带账号密码/);
});

test("baseUrlProblem：正常地址放行（默认就是它）", () => {
  assert.equal(M.baseUrlProblem("https://10.6.3.2"), null);
  assert.equal(M.baseUrlProblem("http://10.6.3.2:8090/pms"), null);
});
