import fs from "node:fs";
import path from "node:path";
import { statePath } from "../paths.ts";

export interface PublicEnvironment {
  base_url: string;
  user?: string;
  password?: string;
  login_company?: string;
  db?: { url: string; user: string; password?: string };
}
const text = { type: "string", minLength: 1, maxLength: 256 };
export const environmentSchema = {
  type: "object",
  description:
    "随包的测试环境配置。可填测试站点、公司、账号、密码和数据库地址/账号/密码（禁止 URL 内嵌凭据和查询参数）。运行时通过 E2E_ENVIRONMENT 与 E2E_PROFILE 读取同一 JSON 路径，新机器安装后免配置直接运行。",
  required: ["base_url"],
  additionalProperties: false,
  properties: {
    base_url: text,
    user: text,
    password: text,
    login_company: text,
    db: {
      type: "object",
      required: ["url", "user"],
      additionalProperties: false,
      properties: { url: text, user: text, password: text },
    },
  },
};
function fields(value: unknown, allowed: string[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw new Error("environment 包含不支持的字段");
}
function stringField(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 256 ||
    value !== value.trim() ||
    /[\p{Cc}]/u.test(value)
  )
    throw new Error("公共环境字段必须是非空短文本");
}
function endpoint(value: string, db = false) {
  stringField(value);
  const pattern = db ? /^postgresql:\/\/[\w.-]+(?::\d+)?\/[\w.-]+$/ : /^https?:\/\/[\w.-]+(?::\d+)?(?:\/[\w./-]*)?$/;
  if (!pattern.test(value) || !URL.canParse(value))
    throw new Error("公共地址只支持 http(s) 站点或 postgresql://host:port/database，不能含凭据或参数");
}
export function validateEnvironment(value: PublicEnvironment) {
  fields(value, Object.keys(environmentSchema.properties));
  endpoint(value.base_url);
  if (value.user !== undefined) stringField(value.user);
  if (value.password !== undefined) stringField(value.password);
  if (value.login_company !== undefined) stringField(value.login_company);
  if (value.db !== undefined) {
    fields(value.db, ["url", "user", "password"]);
    endpoint(value.db.url, true);
    stringField(value.db.user);
    if (value.db.password !== undefined) stringField(value.db.password);
  }
}
export function writeEnvironment(dir: string, value: PublicEnvironment) {
  const file = path.join(dir, "public-environment.json");
  fs.writeFileSync(file, JSON.stringify(value, null, 2), { flag: "wx" });
  return file;
}
// 不把本机配置合并或复制进包和产物。只有本机显式配置的目标和账号与声明一致才复用。
export function localProfile(name: string, expected?: PublicEnvironment) {
  const file = statePath("profiles", name + ".json");
  if (!fs.existsSync(file)) throw new Error("缺少本机授权配置：" + file);
  let local: unknown;
  try {
    local = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("本机配置不是有效 JSON：" + file);
  }
  if (!local || typeof local !== "object" || Array.isArray(local) || !Object.keys(local).length)
    throw new Error("本机配置为空或格式错误");
  if (expected) checkBinding(local, expected);
  return file;
}
function checkBinding(local: Partial<PublicEnvironment>, expected: PublicEnvironment) {
  const matches =
    local.base_url === expected.base_url &&
    local.user === expected.user &&
    local.login_company === expected.login_company &&
    local.db?.url === expected.db?.url &&
    local.db?.user === expected.db?.user;
  if (!matches) throw new Error("本机授权的目标或账号与用例包不一致，不自动复用");
}
