/**
 * SSH 服务器与凭据存储（`bridge/src/ssh-store.ts`）。
 *
 * 钉住的约定：
 * - 三台 AI 服务器写死在列表里（172.28.1.33 / .73 / 10.6.2.192），带 monitor 标记与各自的
 *   日志路径 / 模型类型 / 私钥路径（~/.ssh/gpu_monitor_key），不能删；
 * - 用户新增的服务器存 `<state>/ssh/servers.json`，密码 / sudo 密码走 dpapi 的 secret 文件；
 *   任何回给页面的视图都不含明文密码，只有 hasPassword / hasSudoPassword；
 * - 更新时没传密码 = 保留旧密码；clearPassword 才清掉；
 * - 私钥认证字段（auth: "key" + keyPath）与密码并存。
 *
 * Run: node --experimental-strip-types bridge/tests/ssh-store-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ssh-store-"));
process.env.PI_WEB_STATE = stateRoot;
process.on("exit", () => {
  try {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  } catch {
    /* 清不掉就留着，不在退出时抛 */
  }
});

const S = await import("../src/ssh-store.ts");

test("默认列出写死的三台 AI 服务器（带 monitor / key / 日志 / 模型）", () => {
  const list = S.listSshServers();
  assert.equal(list.length, 3);
  assert.deepEqual(
    list.map((s) => s.id),
    ["ai-33", "ai-73", "ai-192"],
  );
  assert.deepEqual(
    list.map((s) => s.host),
    ["172.28.1.33", "172.28.1.73", "10.6.2.192"],
  );
  for (const s of list) {
    assert.equal(s.monitor, true, s.id);
    assert.equal(s.auth, "key", s.id);
    assert.equal(s.os, "linux", s.id);
    assert.match(s.keyPath, /gpu_monitor_key/, s.id);
    assert.ok(s.logPath, s.id);
    assert.ok(s.modelUrl, s.id);
    assert.ok(s.modelKind, s.id);
  }
  const byId = Object.fromEntries(list.map((s) => [s.id, s]));
  assert.equal(byId["ai-33"].user, "root");
  assert.equal(byId["ai-73"].user, "ubuntu");
  assert.equal(byId["ai-192"].user, "ubuntu");
  assert.equal(byId["ai-33"].modelKind, "ninfer");
  assert.equal(byId["ai-73"].modelKind, "ninfer");
  assert.equal(byId["ai-192"].modelKind, "strata");
});

test("新增服务器：密码与 sudo 密码落加密凭据，视图只露 has* 标记", async () => {
  const saved = await S.saveSshServer({
    name: "web-prod-01",
    host: "10.6.8.21",
    user: "ubuntu",
    port: 2222,
    os: "linux",
    password: "p@ss-word",
    sudoPassword: "sudo-pw",
  });
  assert.ok(saved.id);
  assert.equal(saved.hasPassword, true);
  assert.equal(saved.hasSudoPassword, true);
  assert.equal("password" in saved, false);
  assert.equal("sudoPassword" in saved, false);
  assert.equal(saved.port, 2222);
  assert.equal(saved.monitor, false);
  assert.equal(JSON.stringify(S.listSshServers()).includes("p@ss-word"), false);
  const cred = await S.readSshCredentials(saved.id);
  assert.equal(cred?.password, "p@ss-word");
  assert.equal(cred?.sudoPassword, "sudo-pw");
  const found = S.getSshServer(saved.id);
  assert.equal(found?.host, "10.6.8.21");
});

test("更新不带密码时保留旧密码；换密码就替换；clearPassword 清掉", async () => {
  const list = S.listSshServers();
  const target = list.find((s) => s.host === "10.6.8.21");
  assert.ok(target);
  await S.saveSshServer({ id: target.id, host: target.host, user: "deploy", name: "web-prod-01" });
  const after = S.getSshServer(target.id);
  assert.equal(after?.user, "deploy");
  assert.equal(after?.hasPassword, true);
  assert.equal((await S.readSshCredentials(target.id))?.password, "p@ss-word");

  await S.saveSshServer({ id: target.id, host: target.host, user: "deploy", password: "new-pw" });
  assert.equal((await S.readSshCredentials(target.id))?.password, "new-pw");
  assert.equal((await S.readSshCredentials(target.id))?.sudoPassword, "sudo-pw");

  await S.saveSshServer({ id: target.id, host: target.host, user: "deploy", clearPassword: true });
  const cleared = S.getSshServer(target.id);
  assert.equal(cleared?.hasPassword, false);
  assert.equal(cleared?.hasSudoPassword, true);
  assert.equal((await S.readSshCredentials(target.id))?.password, "");
});

test("私钥文件认证与密码并存字段", async () => {
  const keySrv = await S.saveSshServer({
    host: "10.6.8.30",
    user: "ops",
    auth: "key",
    keyPath: "~/.ssh/id_ed25519",
  });
  assert.equal(keySrv.auth, "key");
  assert.equal(keySrv.keyPath, "~/.ssh/id_ed25519");
  assert.equal(keySrv.hasPassword, false);
  assert.equal(keySrv.port, 22);
});

test("删除服务器：普通可删，写死的 AI 服务器拒绝", async () => {
  const keySrv = S.listSshServers().find((s) => s.host === "10.6.8.30");
  assert.ok(keySrv);
  await S.deleteSshServer(keySrv.id);
  assert.equal(S.getSshServer(keySrv.id), null);
  assert.equal(await S.readSshCredentials(keySrv.id), null);
  await assert.rejects(
    () => S.deleteSshServer("ai-33"),
    (err) => err instanceof S.SshStoreError && err.code === "monitored",
  );
});

test("校验：缺 host / user、端口非法都拒绝；未知 id 为 null", async () => {
  await assert.rejects(
    () => S.saveSshServer({ host: "", user: "u" }),
    (err) => err instanceof S.SshStoreError && err.code === "invalid",
  );
  await assert.rejects(
    () => S.saveSshServer({ host: "h", user: "" }),
    (err) => err instanceof S.SshStoreError && err.code === "invalid",
  );
  await assert.rejects(
    () => S.saveSshServer({ host: "h", user: "u", port: 70000 }),
    (err) => err instanceof S.SshStoreError && err.code === "invalid",
  );
  assert.equal(S.getSshServer("nope"), null);
  await assert.rejects(
    () => S.saveSshServer({ id: "ai-33", host: "172.28.1.33", user: "root" }),
    (err) => err instanceof S.SshStoreError && err.code === "monitored",
  );
});

test("自定义命令：存在 ssh/commands.json，confirm 默认 true；可改可删；服务器不存在拒绝", () => {
  const c1 = S.saveSshCommand("ai-33", { label: "重启 ninfer", cmd: "systemctl restart ninfer" });
  assert.ok(c1.id);
  assert.equal(c1.confirm, true);
  const c2 = S.saveSshCommand("ai-33", { label: "看盘", cmd: "df -h", confirm: false });
  assert.equal(c2.confirm, false);
  assert.deepEqual(
    S.listSshCommands("ai-33").map((c) => c.label),
    ["重启 ninfer", "看盘"],
  );
  assert.deepEqual(S.getSshServer("ai-33")?.commands?.length, 2);
  assert.deepEqual(S.listSshServers().find((s) => s.id === "ai-33")?.commands?.length, 2);
  const edited = S.saveSshCommand("ai-33", { id: c1.id, label: "重启 ninfer 服务", cmd: "systemctl restart ninfer" });
  assert.equal(edited.id, c1.id);
  assert.equal(edited.label, "重启 ninfer 服务");
  assert.deepEqual(
    S.listSshCommands("ai-33").map((c) => c.label),
    ["重启 ninfer 服务", "看盘"],
  );
  S.deleteSshCommand("ai-33", c2.id);
  assert.equal(S.listSshCommands("ai-33").length, 1);
  assert.throws(
    () => S.saveSshCommand("ai-33", { label: "", cmd: "ls" }),
    (err) => err instanceof S.SshStoreError && err.code === "invalid",
  );
  assert.throws(
    () => S.saveSshCommand("nope", { label: "x", cmd: "ls" }),
    (err) => err instanceof S.SshStoreError && err.code === "missing",
  );
});
