/**
 * MCP 市场的纯函数单测：类型归类、star 排序、精确匹配优先。
 *
 *   node --experimental-strip-types web/tests/mcpmarket-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mcpKinds, rankMcpSearch, sortMcp } from "../src/mcpmarket.ts";
import { serverForItem } from "../src/mcpmarket-shared.ts";

const item = (name, extra = {}) => ({
  name,
  title: name,
  description: "",
  version: "1.0.0",
  repo: null,
  stars: 0,
  options: [],
  ...extra,
});
const opt = (kind, identifier = "pkg") => ({
  kind,
  label: kind,
  identifier,
  version: null,
  transport: "stdio",
  env: [],
  headers: [],
  args: [],
});

test("mcpKinds：一台服务可以同时有多种安装方式，去重保序", () => {
  const server = item("demo", { options: [opt("npm"), opt("remote"), opt("npm")] });
  assert.deepEqual(mcpKinds(server), ["npm", "remote"]);
});

test("sortMcp：默认 star 降序，同 star 按标题", () => {
  const list = [item("b", { stars: 10 }), item("a", { stars: 10 }), item("c", { stars: 30 })];
  assert.deepEqual(
    sortMcp(list, "stars", "desc").map((x) => x.name),
    ["c", "a", "b"],
  );
  assert.deepEqual(
    sortMcp(list, "name", "asc").map((x) => x.name),
    ["a", "b", "c"],
  );
});

test("rankMcpSearch：查询时精确名字 / 标题先于大 star 的模糊结果", () => {
  const list = [
    item("other", { stars: 90000 }),
    item("exa", { stars: 100, title: "Exa" }),
    item("@scope/exa", { stars: 50 }),
  ];
  assert.deepEqual(
    rankMcpSearch(list, "exa", "stars", "desc").map((x) => x.name),
    ["exa", "@scope/exa", "other"],
  );
});

const installed = (name, transport) => ({
  name,
  scope: "global",
  source: "C:\\Users\\me\\.pi\\agent\\mcp.json",
  enabled: true,
  exposure: "deferred",
  transport,
  state: "connected",
  tools: [],
  error: null,
  version: { registry: null, identifier: null, version: null, latest: null, update: false },
});

test("serverForItem：本机 HTTP 服务的 URL 里带 npm 包名同字（/mcp/e2e?t=…）不算装了那个 npm 服务", () => {
  // 实景：本机 e2e 是桥自己做的 HTTP MCP（http://127.0.0.1:7864/mcp/e2e?t=…），
  // Registry 的 io.github.e2e-inc/e2e 是另一回事（npm 包名恰好叫 e2e）。
  const e2eRegistry = item("io.github.e2e-inc/e2e", {
    title: "e2e",
    options: [{ ...opt("npm", "e2e"), version: "0.26.1" }],
  });
  const localE2e = installed("e2e", "http://127.0.0.1:7864/mcp/e2e?t=…");
  assert.equal(serverForItem(e2eRegistry, { installedMcp: [localE2e] }), null);
});

test("serverForItem：远程 HTTP 选项与本机同 URL（忽略 query / 末尾斜杠）仍算同一个服务", () => {
  const remoteRegistry = item("example/demo", {
    options: [
      {
        ...opt("remote", "https://mcp.example.com/mcp"),
        transport: "streamable-http",
        url: "https://mcp.example.com/mcp",
      },
    ],
  });
  const localRemote = installed("demo", "https://mcp.example.com/mcp?t=…");
  assert.equal(serverForItem(remoteRegistry, { installedMcp: [localRemote] })?.name, "demo");
});

test("serverForItem：stdio 命令行里装的 npm 包仍按 identifier 认出来", () => {
  const registry = item("io.github.harusame64/desktop-touch", {
    options: [opt("npm", "@harusame64/desktop-touch-mcp")],
  });
  const localStdio = installed("desktop-touch", "npx -y @harusame64/desktop-touch-mcp");
  assert.equal(serverForItem(registry, { installedMcp: [localStdio] })?.name, "desktop-touch");
});
