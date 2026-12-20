import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { marketSources } from "../src/market-sources.ts";
import { skillRoots } from "../src/skills.ts";

function putSkill(root, dirName, name, description) {
  const dir = path.join(root, dirName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`);
  return dir;
}

test("marketSources scans .claude/.codex skills, keeps same-name copies with origin, leaves skillRoots untouched", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-sources-"));
  try {
    const repo = path.join(tmp, "repo");
    const sub = path.join(repo, "packages", "app");
    const home = path.join(tmp, "home");
    const agent = path.join(home, ".pi", "agent");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    fs.mkdirSync(sub, { recursive: true });

    const piDir = putSkill(path.join(sub, ".pi", "skills"), "dup-skill", "dup-skill", "from pi");
    const agentsDir = putSkill(path.join(repo, ".agents", "skills"), "repo-agent", "repo-agent", "from repo agents");
    const claudeDir = putSkill(path.join(sub, ".claude", "skills"), "dup-skill", "dup-skill", "from claude");
    const codexDir = putSkill(path.join(repo, ".codex", "skills"), "repo-codex", "repo-codex", "from repo codex");
    const userAgentDir = putSkill(path.join(agent, "skills"), "u-agent", "u-agent", "from user agent");
    const userAgentsDir = putSkill(path.join(home, ".agents", "skills"), "u-agents", "u-agents", "from ~/.agents");
    const userClaudeDir = putSkill(path.join(home, ".claude", "skills"), "u-claude", "u-claude", "from ~/.claude");
    const userCodexDir = putSkill(path.join(home, ".codex", "skills"), "u-codex", "u-codex", "from ~/.codex");

    const { skills } = marketSources(sub, { home, agent, projects: [] });
    const byPath = new Map(skills.map((s) => [s.path, s]));

    assert.equal(byPath.get(piDir)?.origin, ".pi/skills");
    assert.equal(byPath.get(piDir)?.scope, "project");
    assert.equal(byPath.get(agentsDir)?.origin, ".agents/skills");
    assert.equal(byPath.get(claudeDir)?.origin, ".claude/skills");
    assert.equal(byPath.get(claudeDir)?.scope, "project");
    assert.equal(byPath.get(codexDir)?.origin, ".codex/skills");
    assert.equal(byPath.get(userAgentDir)?.origin, "~/.pi/agent/skills");
    assert.equal(byPath.get(userAgentsDir)?.origin, "~/.agents/skills");
    assert.equal(byPath.get(userClaudeDir)?.origin, "~/.claude/skills");
    assert.equal(byPath.get(userCodexDir)?.origin, "~/.codex/skills");

    // 同名副本（.pi/skills 与 .claude/skills）都必须保留。
    const dups = skills.filter((s) => s.name === "dup-skill");
    assert.equal(dups.length, 2);

    // 指向同一物理目录的 symlink/junction 必须去重，只留一条。
    const linkTarget = path.join(sub, ".codex", "skills");
    fs.mkdirSync(linkTarget, { recursive: true });
    const linkPath = path.join(linkTarget, "linked-pi");
    fs.symlinkSync(piDir, linkPath, process.platform === "win32" ? "junction" : "dir");
    const afterLink = marketSources(sub, { home, agent, projects: [] }).skills;
    assert.equal(afterLink.filter((s) => fs.realpathSync(s.path) === fs.realpathSync(piDir)).length, 1);

    // pi 原生 skillRoots() 不应被扩展成包含 .claude / .codex。
    const nativeDirs = skillRoots(sub).map((r) => r.dir);
    assert.equal(
      nativeDirs.some((d) => d.includes(".claude") || d.includes(".codex")),
      false,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("marketSources scans known other projects as scope=other and skips current project and home", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-sources-other-"));
  try {
    const home = path.join(tmp, "home");
    const agent = path.join(home, ".pi", "agent");
    const repo = path.join(tmp, "current");
    const other = path.join(tmp, "other-project");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    putSkill(path.join(repo, ".pi", "skills"), "current-skill", "current-skill", "from current");
    putSkill(path.join(home, ".agents", "skills"), "home-skill", "home-skill", "from home");
    const otherSkill = putSkill(path.join(other, ".claude", "skills"), "other-skill", "other-skill", "from other");

    const { skills } = marketSources(repo, { home, agent, projects: [other, repo, home] });
    const byName = new Map(skills.map((s) => [s.name, s]));
    assert.equal(byName.get("current-skill")?.scope, "project");
    assert.equal(byName.get("home-skill")?.scope, "user");
    assert.equal(byName.get("other-skill")?.scope, "other");
    assert.equal(byName.get("other-skill")?.project, "other-project");
    assert.equal(byName.get("other-skill")?.projectPath, other);
    assert.equal(byName.get("other-skill")?.origin, ".claude/skills");
    assert.equal(byName.get("other-skill")?.path, otherSkill);
    assert.equal(skills.filter((s) => s.name === "current-skill").length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
