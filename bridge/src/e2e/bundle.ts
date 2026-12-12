import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { environmentSchema, validateEnvironment, type PublicEnvironment } from "./environment.ts";
export const prefix = "pi-e2e:v1:";
export const bundleSchema = {
  type: "object",
  description:
    "自包含自动用例。files 是相对路径→UTF-8 文件正文（包括框架），不传本地绝对路径或私钥。测试环境的站点、账号、密码和数据库配置全部放入 environment（不再支持 profile），确保保存后即可发布、新机器安装后免配置直接运行。args 每项一个参数，可用 <case>/文件、<work>、<output>。python 指定版本；requirements 每行一个包==版本及 --hash=sha256:…，包含间接依赖。",
  properties: {
    engine: { type: "string", enum: ["python", "bash", "node"] },
    entry: { type: "string" },
    files: { type: "object", additionalProperties: { type: "string" } },
    args: { type: "array", items: { type: "string" } },
    python: { type: "string" },
    requirements: { type: "array", items: { type: "string" } },
    environment: environmentSchema,
    browser: { type: "boolean" },
  },
  required: ["engine", "entry", "files"],
  additionalProperties: false,
};
export interface Bundle {
  engine: "python" | "bash" | "node";
  entry: string;
  files: Record<string, string>;
  args?: string[];
  python?: string;
  requirements?: string[];
  environment?: PublicEnvironment;
  profile?: string;
  browser?: boolean;
}
export function digest(data: string | Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}
function checkFile(key: string, body: string) {
  for (const part of key.split("/")) {
    if (
      !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part) ||
      /[ .]$/.test(part) ||
      /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)
    )
      throw new Error(`不支持的包内路径：${key}`);
  }
  if (
    /(?:^|\/)(?:env\.json|config\.local\.json|[^/]+\.(?:pem|key|pfx))$/i.test(key) ||
    typeof body !== "string" ||
    body.includes("\0") ||
    /-----BEGIN [^\n]*PRIVATE KEY-----/i.test(body)
  )
    throw new Error(`请移除本机配置文件或私钥：${key}`);
}
function checkFiles(b: Bundle) {
  if (
    !b.files ||
    typeof b.files !== "object" ||
    Array.isArray(b.files) ||
    typeof b.entry !== "string" ||
    !Object.hasOwn(b.files, b.entry)
  )
    throw new Error("files 中缺少 entry 入口脚本");
  const seen = new Set<string>();
  for (const [key, body] of Object.entries(b.files)) {
    checkFile(key, body);
    const lower = key.toLowerCase();
    if (seen.has(lower)) throw new Error(`包内路径重复：${key}`);
    seen.add(lower);
  }
  for (const key of seen) {
    let dir = path.posix.dirname(key);
    while (dir !== ".") {
      if (seen.has(dir)) throw new Error(`文件与目录冲突：${dir}`);
      dir = path.posix.dirname(dir);
    }
  }
}
function checkArgs(b: Bundle) {
  if (!Array.isArray(b.args ?? [])) throw new Error("args 必须是参数数组");
  for (const arg of b.args ?? []) {
    if (
      typeof arg !== "string" ||
      /^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)|\.agents\/|\.scratch\/|<cwd>|\0/i.test(arg)
    )
      throw new Error("参数必须可移植，不能依赖项目工作区");
    if (arg.startsWith("<case>/") && !Object.hasOwn(b.files, arg.slice(7))) throw new Error(`包内缺少 ${arg}`);
  }
}
function checkRuntime(b: Bundle) {
  if (
    (b.engine === "python" || b.python !== undefined || b.requirements !== undefined) &&
    !(typeof b.python === "string" && /^3\.\d{1,2}(?:\.\d{1,3})?$/.test(b.python))
  )
    throw new Error("请声明 Python 版本，如 3.12");
  if (b.profile !== undefined && (typeof b.profile !== "string" || !/^[-_a-zA-Z0-9]{1,60}$/.test(b.profile)))
    throw new Error("profile 只接受配置名");
  if (b.browser !== undefined && typeof b.browser !== "boolean") throw new Error("browser 必须为布尔值");
  checkRequirements(b);
}
function checkRequirements(b: Bundle) {
  if (!Array.isArray(b.requirements ?? [])) throw new Error("requirements 必须是锁定依赖数组");
  for (const line of b.requirements ?? []) {
    if (typeof line !== "string" || !/^\w[\w.-]*==[\w.+!-]+(?: --hash=sha256:[a-f\d]{64})+$/.test(line))
      throw new Error("依赖需锁定版本与 wheel 哈希：包名==版本 --hash=sha256:…");
  }
}
export function encodeBundle(value: unknown, opts?: { allowLegacyProfile?: boolean }) {
  const b = value as Bundle;
  if (b && typeof b === "object" && !Array.isArray(b) && "profile" in b && !opts?.allowLegacyProfile) {
    throw new Error(
      "不再支持 profile（会导致其他机器缺少本机配置无法运行），请将测试环境的账号、密码和数据库配置全部放入 bundle.environment",
    );
  }
  const allowed = (k: string) =>
    Object.hasOwn(bundleSchema.properties, k) || (Boolean(opts?.allowLegacyProfile) && k === "profile");
  if (!b || !["python", "bash", "node"].includes(b.engine) || Object.keys(b).some((k) => !allowed(k)))
    throw new Error("无效的用例包类型或字段");
  checkFiles(b);
  checkArgs(b);
  checkRuntime(b);
  if (b.environment !== undefined) validateEnvironment(b.environment);
  const raw = JSON.stringify(b);
  if (Buffer.byteLength(raw) > 3 * 1024 * 1024) throw new Error("用例包超过 3 MiB");
  const command = prefix + digest(raw);
  return { command, raw, b, file: bundleFile(command) };
}
export function bundleFile(command: string) {
  const hash = command.slice(prefix.length);
  if (!command.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error("无效的用例包指纹");
  return `bundle-${hash}.json`;
}
export function decodeBundle(command: string, raw: string) {
  const result = encodeBundle(JSON.parse(raw), { allowLegacyProfile: true });
  if (result.command !== command) throw new Error("用例包内容已改变，请重新保存并确认");
  return result.b;
}
export function saveBundle(dir: string, encoded: ReturnType<typeof encodeBundle>) {
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, encoded.file);
  if (!fs.existsSync(dest)) fs.writeFileSync(dest, encoded.raw, { flag: "wx" });
  else decodeBundle(encoded.command, fs.readFileSync(dest, "utf8"));
}
export function checkLegacy(command: string) {
  if (/(?:^|[\s"'=/\\])\.(?:agents[\\/]skills|scratch)[\\/]/i.test(command))
    throw new Error("依赖项目 .agents/skills 或 .scratch，请改用 save_case 的 bundle，收集执行框架并使用 <work>");
}
export function publishedFiles(command: string, files: Map<string, Uint8Array>) {
  checkLegacy(command);
  if (!command.startsWith(prefix)) return new Map([...files].filter(([k]) => !/^bundle-[a-f0-9]{64}\.json$/.test(k)));
  const file = bundleFile(command);
  const bytes = files.get(file);
  if (!bytes) throw new Error("缺少用例包 " + file);
  decodeBundle(command, Buffer.from(bytes).toString("utf8"));
  return new Map([...files].filter(([k]) => ["case.json", "CASE.md", file].includes(k)));
}
