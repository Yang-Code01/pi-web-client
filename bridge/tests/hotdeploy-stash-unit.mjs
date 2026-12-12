/**
 * 热部署 stash 流程：在临时 git 仓库里跑真的 stash/pop，不碰本仓库。
 *
 *   node bridge/tests/hotdeploy-stash-unit.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findStash, stashPush, stashRestore } from "../../scripts/hotdeploy-git.mjs";

function git(repo, ...args) {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} 失败：${r.stderr || r.stdout}`);
  return String(r.stdout ?? "").trim();
}

function write(repo, name, text) {
  fs.writeFileSync(path.join(repo, name), text);
}

function read(repo, name) {
  return fs.readFileSync(path.join(repo, name), "utf8");
}

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "hotdeploy-stash-"));
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "hotdeploy@example.test");
  git(repo, "config", "user.name", "hotdeploy test");
  git(repo, "config", "core.autocrlf", "false");
  write(repo, "a.txt", "base\n");
  write(repo, "b.txt", "base b\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "base");
  return repo;
}

// ------------------------------------------------- ① 只暂存已跟踪改动，未跟踪原地不动
{
  const repo = makeRepo();
  // 先放一个旧 stash，确认按 message 找，不会误取 stash@{0}。
  write(repo, "b.txt", "old stash\n");
  const old = stashPush(repo, "old-stash");
  assert.equal(old.ok, true);

  write(repo, "a.txt", "local change\n");
  write(repo, "new.txt", "untracked\n");
  write(repo, "ggml-large-v3-turbo.bin", "x".repeat(4096));
  const msg = "hotdeploy-test-1";
  const pushed = stashPush(repo, msg);
  assert.equal(pushed.ok, true, "stash push 成功");
  // 未跟踪文件不参与 stash：省掉那一次几十秒的搬运（主检出根下真有 1.6GB 的模型文件）。
  assert.equal(git(repo, "status", "--porcelain"), "?? ggml-large-v3-turbo.bin\n?? new.txt", "暂存后只剩未跟踪文件");
  assert.equal(read(repo, "a.txt"), "base\n", "已跟踪改动进了 stash");
  assert.equal(read(repo, "new.txt"), "untracked\n", "未跟踪文件原地不动");
  assert.equal(read(repo, "ggml-large-v3-turbo.bin").length, 4096, "大文件也别动");
  assert.ok(findStash(repo, msg), "按 message 能找到新 stash");
  assert.ok(findStash(repo, "old-stash"), "旧 stash 还在");
  // stash 里只有已跟踪的那个改动（`stash show` 列的就是 stash 内容）。
  assert.equal(
    git(repo, "stash", "show", "--name-only", findStash(repo, msg).ref),
    "a.txt",
    "stash 里不能混进未跟踪文件",
  );

  const restored = stashRestore(repo, msg);
  assert.equal(restored.ok, true, "stash pop 成功");
  assert.equal(read(repo, "a.txt"), "local change\n");
  assert.equal(read(repo, "new.txt"), "untracked\n", "未跟踪文件全程没动过");
  assert.equal(findStash(repo, msg), null, "pop 后新 stash 应该消失");
  assert.ok(findStash(repo, "old-stash"), "旧 stash 不能被动到");

  fs.rmSync(repo, { recursive: true, force: true });
}

// ------------------------------------------------- ② pop 冲突：失败但 stash 不能丢
{
  const repo = makeRepo();
  write(repo, "a.txt", "local change\n");
  const msg = "hotdeploy-test-conflict";
  assert.equal(stashPush(repo, msg).ok, true);

  // 模拟 pull 后上游改了同一个文件，pop 必然冲突。
  write(repo, "a.txt", "remote change\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "remote changed a.txt");

  const restored = stashRestore(repo, msg);
  assert.equal(restored.ok, false, "冲突时 pop 必须报失败");
  assert.ok(findStash(repo, msg), "冲突后 stash 必须保留");

  // 清掉冲突现场，避免临时目录删不掉。
  git(repo, "reset", "--hard", "HEAD");
  fs.rmSync(repo, { recursive: true, force: true });
}

// ------------------------------------------------- ③ worker 端到端：build 失败时也要恢复 stash
{
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "hotdeploy-worker-"));
  const remote = `${repo}-remote.git`;
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "hotdeploy@example.test");
  git(repo, "config", "user.name", "hotdeploy test");
  git(repo, "config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(repo, "bridge"));
  write(repo, "bridge/package.json", JSON.stringify({ name: "fake-bridge", private: true }));
  // 真构建的失败现场长这样：tsc 的报错先出来，vite 随后刷几十行产物体积。面板要的是
  // 「为什么失败」，不是最后那几行 asset 清单（2026-12-05 截图里原因就是这么丢的）。
  write(
    repo,
    "build.mjs",
    [
      'console.log("src/fake.ts(1,2): error TS9999: 假的类型错误");',
      "for (let i = 0; i < 20; i++) console.log(`dist.next/assets/chunk-${i}.js   10.00 kB | gzip: 1.00 kB`);",
      "process.exit(1);",
    ].join("\n") + "\n",
  );
  write(repo, "package.json", JSON.stringify({ name: "fake", private: true, scripts: { build: "node build.mjs" } }));
  write(repo, ".gitignore", ".scratch/\n");
  write(repo, "tracked.txt", "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "base");
  fs.mkdirSync(remote, { recursive: true });
  git(remote, "init", "-q", "--bare");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");

  write(repo, "tracked.txt", "base\nlocal\n");
  write(repo, "new.txt", "untracked\n");
  const worker = fileURLToPath(new URL("../../scripts/hotdeploy.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [worker, "--dir", repo, "--branch", "main", "--port", "65534", "--stash"], {
    cwd: path.resolve(path.dirname(worker), ".."),
    encoding: "utf8",
  });
  assert.notEqual(run.status, 0, "build 失败时 worker 必须报错");
  // 必须真的走到编译那一步：工作区里有未跟踪文件时，stash 后的校验不能把它们当成「没暂存干净」。
  const state = JSON.parse(read(repo, ".scratch/hot-deploy/state.json"));
  assert.equal(state.result, "build-failed", `应该挂在编译，实际是 ${state.result}：${state.error}`);
  assert.match(
    String(state.error ?? ""),
    /error TS9999/,
    `失败原因要带编译报错，不能只有最后几行产物体积：${state.error}`,
  );
  assert.equal(read(repo, "tracked.txt"), "base\nlocal\n", "失败后 tracked 改动要恢复");
  assert.equal(read(repo, "new.txt"), "untracked\n", "失败后未跟踪文件要恢复");
  assert.equal(git(repo, "stash", "list"), "", "失败恢复后不应留下本轮 stash");

  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(remote, { recursive: true, force: true });
}

// ------------------------------------------------- ③b 只有未跟踪文件：不暂存，也不能因此卡在 stash
{
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "hotdeploy-worker-untracked-"));
  const remote = `${repo}-remote.git`;
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "hotdeploy@example.test");
  git(repo, "config", "user.name", "hotdeploy test");
  git(repo, "config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(repo, "bridge"));
  write(repo, "bridge/package.json", JSON.stringify({ name: "fake-bridge", private: true }));
  write(repo, "build.mjs", "process.exit(1);\n");
  write(repo, "package.json", JSON.stringify({ name: "fake", private: true, scripts: { build: "node build.mjs" } }));
  write(repo, ".gitignore", ".scratch/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "base");
  fs.mkdirSync(remote, { recursive: true });
  git(remote, "init", "-q", "--bare");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");

  write(repo, "model.bin", "pretend-1.6GB\n");
  const worker = fileURLToPath(new URL("../../scripts/hotdeploy.mjs", import.meta.url));
  spawnSync(process.execPath, [worker, "--dir", repo, "--branch", "main", "--port", "65531", "--stash"], {
    cwd: path.resolve(path.dirname(worker), ".."),
    encoding: "utf8",
  });
  const state = JSON.parse(read(repo, ".scratch/hot-deploy/state.json"));
  assert.equal(state.result, "build-failed", `应该走到编译，实际是 ${state.result}：${state.error}`);
  assert.ok(!state.stash, "只有未跟踪文件时不该造 stash");
  assert.equal(git(repo, "stash", "list"), "");
  assert.equal(read(repo, "model.bin"), "pretend-1.6GB\n", "未跟踪文件原地不动");

  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(remote, { recursive: true, force: true });
}

// ------------------------------------------------- ④ worker pop 冲突：停在恢复步骤，不进入换进程
{
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "hotdeploy-worker-conflict-"));
  const remote = `${repo}-remote.git`;
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "hotdeploy@example.test");
  git(repo, "config", "user.name", "hotdeploy test");
  git(repo, "config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(repo, "bridge"));
  write(repo, "bridge/package.json", JSON.stringify({ name: "fake-bridge", private: true }));
  write(
    repo,
    "build.mjs",
    [
      'import fs from "node:fs";',
      'fs.mkdirSync("bridge/dist", { recursive: true });',
      'fs.writeFileSync("bridge/dist/build-id.json", JSON.stringify({ id: "fake-build" }));',
      "",
    ].join("\n"),
  );
  write(repo, "package.json", JSON.stringify({ name: "fake", private: true, scripts: { build: "node build.mjs" } }));
  write(repo, ".gitignore", ".scratch/\nbridge/dist/\n");
  write(repo, "tracked.txt", "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "base");
  fs.mkdirSync(remote, { recursive: true });
  git(remote, "init", "-q", "--bare");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");

  // 远端把 tracked.txt 改掉；本地回到 base 后再改同一个文件，pop 必冲突。
  write(repo, "tracked.txt", "remote\n");
  git(repo, "add", "tracked.txt");
  git(repo, "commit", "-q", "-m", "remote changed tracked.txt");
  git(repo, "push", "-q", "origin", "main");
  git(repo, "reset", "--hard", "HEAD~1");
  write(repo, "tracked.txt", "local\n");

  const worker = fileURLToPath(new URL("../../scripts/hotdeploy.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [worker, "--dir", repo, "--branch", "main", "--port", "65533", "--stash"], {
    cwd: path.resolve(path.dirname(worker), ".."),
    encoding: "utf8",
  });
  assert.notEqual(run.status, 0, "pop 冲突时 worker 必须报错");
  const state = JSON.parse(read(repo, ".scratch/hot-deploy/state.json"));
  assert.equal(state.step, 3, "必须停在恢复本地改动这一步");
  assert.match(state.error, /本地改动恢复失败/, "错误里要说明恢复失败");
  assert.ok(state.stash, "错误里要留下 stash message");
  assert.ok(git(repo, "stash", "list").includes(state.stash), "冲突后 stash 必须保留");
  assert.ok(!read(repo, ".scratch/hot-deploy/worker.log").includes("杀掉旧 bridge"), "不能进入换进程");

  git(repo, "reset", "--hard", "HEAD");
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(remote, { recursive: true, force: true });
}

// ------------------------------------------------- ⑤ worker 端到端：目标提交已经在跑 → 不编译、不暂存
{
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "hotdeploy-worker-skip-"));
  const remote = `${repo}-remote.git`;
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "hotdeploy@example.test");
  git(repo, "config", "user.name", "hotdeploy test");
  git(repo, "config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(repo, "bridge"));
  write(repo, "bridge/package.json", JSON.stringify({ name: "fake-bridge", private: true }));
  // 只要 build 被真的调用就留下证据（而且失败），否则「已是最新」这条快路径验不出来。
  write(
    repo,
    "build.mjs",
    [
      'import fs from "node:fs";',
      'fs.mkdirSync(".scratch", { recursive: true });',
      'fs.writeFileSync(".scratch/build-ran", "1");',
      "process.exit(9);",
      "",
    ].join("\n"),
  );
  write(repo, "package.json", JSON.stringify({ name: "fake", private: true, scripts: { build: "node build.mjs" } }));
  write(repo, ".gitignore", ".scratch/\nbridge/dist/\n");
  write(repo, "tracked.txt", "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "base");
  fs.mkdirSync(remote, { recursive: true });
  git(remote, "init", "-q", "--bare");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");

  // 模拟「上一轮已经把这个提交编译过并换上来了」：dist 在，build-id 的 sha 就是 HEAD。
  const head = git(repo, "rev-parse", "--short", "HEAD");
  fs.mkdirSync(path.join(repo, "bridge", "dist"), { recursive: true });
  write(repo, "bridge/dist/index.js", "// built\n");
  write(repo, "bridge/dist/build-id.json", JSON.stringify({ id: `${head}-manual`, sha: head }));
  // 工作区还脏着：按老流程这里要先 stash（十几秒），而目标就是当前产物，根本不需要动它。
  write(repo, "tracked.txt", "local\n");

  const worker = fileURLToPath(new URL("../../scripts/hotdeploy.mjs", import.meta.url));
  const run = spawnSync(
    process.execPath,
    [worker, "--dir", repo, "--branch", "main", "--port", "65532", "--stash", "--mode", "brain"],
    {
      cwd: path.resolve(path.dirname(worker), ".."),
      encoding: "utf8",
    },
  );
  assert.equal(run.status, 0, `已是最新应该算成功：${run.stdout}${run.stderr}`);
  const last = JSON.parse(read(repo, ".scratch/hot-deploy/last-run.json"));
  assert.equal(last.result, "nochange", "结果要标明这次只是「已是最新」，而不是部署成功");
  assert.equal(fs.existsSync(path.join(repo, ".scratch", "build-ran")), false, "一条快路径：不能跑构建");
  assert.equal(read(repo, "tracked.txt"), "local\n", "本地改动不需要暂存");
  assert.equal(git(repo, "stash", "list"), "", "也不能造出一个 stash");
  const state = JSON.parse(read(repo, ".scratch/hot-deploy/state.json"));
  assert.equal(state.phase, "ok");
  assert.equal(state.step, 1, "停在「拉取所选分支」这一步就收工");

  write(repo, "README.md", "docs only\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "docs");
  const deploy = (id) =>
    spawnSync(
      process.execPath,
      [worker, "--dir", repo, "--branch", "main", "--port", "65532", "--stash", "--mode", "brain", "--running", id],
      { encoding: "utf8" },
    );
  assert.equal(deploy(`${head}-manual`).status, 0);
  const docs = JSON.parse(read(repo, ".scratch/hot-deploy/state.json"));
  assert.equal(docs.result, "nochange");
  assert.equal(docs.docsOnly, true);
  assert.equal(docs.stashRestored, true);
  assert.equal(fs.existsSync(path.join(repo, ".scratch", "build-ran")), false);
  assert.equal(read(repo, "tracked.txt"), "local\n");
  assert.notEqual(deploy("deadbeef-other").status, 0, "运行版本不匹配不能跳过构建");
  assert.equal(fs.existsSync(path.join(repo, ".scratch", "build-ran")), true);

  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(remote, { recursive: true, force: true });
}

console.log("hotdeploy-stash-unit: ok");
