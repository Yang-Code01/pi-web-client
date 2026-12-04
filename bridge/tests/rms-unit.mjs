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

// ---------------------------------------------------------------- 注册表里的 exe 路径

/** 真机上 `reg query "…\RMS\shell\open\command" /ve` 的实际输出（中文系统的「默认」= 英文的 (Default)）。 */
const REG_SAMPLE = String.raw`
HKEY_CLASSES_ROOT\RMS\shell\open\command
    (默认)    REG_SZ    "C:\Program Files (x86)\hyron-js\RMS\ResourceManagerSystem.exe" "%1"
`;

const EXE_ON_C = String.raw`C:\Program Files (x86)\hyron-js\RMS\ResourceManagerSystem.exe`;

test("parseExeFromCommand：带引号的命令取出 exe，%1 不进结果", () => {
  assert.equal(M.parseExeFromCommand(REG_SAMPLE), EXE_ON_C);
});

test("parseExeFromCommand：REG_EXPAND_SZ 与不带引号（只有 .exe 前一段可信）都认", () => {
  const expand = '    (Default)    REG_EXPAND_SZ    "D:/tools/rms/ResourceManagerSystem.exe" "%1"';
  assert.equal(M.parseExeFromCommand(expand), "D:/tools/rms/ResourceManagerSystem.exe");
  const bare = String.raw`    (Default)    REG_SZ    C:\RMS\ResourceManagerSystem.exe %1`;
  assert.equal(M.parseExeFromCommand(bare), String.raw`C:\RMS\ResourceManagerSystem.exe`);
});

test("parseExeFromCommand：键不存在 / 输出是错误文本 → 空串（交给兜底常量）", () => {
  assert.equal(M.parseExeFromCommand(""), "");
  assert.equal(M.parseExeFromCommand("错误: 系统找不到指定的注册表项或值。"), "");
  assert.equal(M.parseExeFromCommand("    (Default)    REG_SZ    "), "");
});

test("parseExeFromCommand：键不存在 / 输出是错误文本 → 空串（交给兜底常量）", () => {
  assert.equal(M.parseExeFromCommand(""), "");
  assert.equal(M.parseExeFromCommand("错误: 系统找不到指定的注册表项或值。"), "");
  assert.equal(M.parseExeFromCommand("    (Default)    REG_SZ    "), "");
});
