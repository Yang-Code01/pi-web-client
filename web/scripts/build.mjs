#!/usr/bin/env node
/**
 * web 的构建：类型门禁（`tsc --noEmit`）与打包（`vite build`）**并行**跑。
 *
 * 串行时这一段实测 27s（tsc 7.8s + vite 19.6s），而两者读的是同一份源码、写的是不同地方
 * （tsc 只报告，vite 写 dist），排队等着没有意义。并行后取长边，门禁一点没松：
 * tsc 非零退出照样让整条命令非零，热部署还是停在编译这一步。
 *
 * 直接调包里的二进制、不过 npm/npx：省一层 shell 与解析，Windows 上也不用碰 .cmd。
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const web = path.resolve(import.meta.dirname, "..");
const resolve = createRequire(path.join(web, "package.json")).resolve;
const pkgBin = (name, file) => path.join(path.dirname(resolve(`${name}/package.json`)), file);

function run(label, script) {
  return new Promise((done) => {
    const child = spawn(process.execPath, script, { cwd: web, stdio: "inherit", windowsHide: true });
    child.on("error", (e) => {
      console.error(`✗ ${label} 起不来：${e.message}`);
      done(1);
    });
    child.on("exit", (code, signal) => done(code ?? (signal ? 1 : 0)));
  });
}

const [tsc, vite] = await Promise.all([
  run("tsc", [pkgBin("typescript", "bin/tsc"), "--noEmit"]),
  run("vite", [pkgBin("vite", "bin/vite.js"), "build"]),
]);

if (tsc) console.error("✗ 类型检查没过（vite 的产物不完整，但退出码会让整条构建失败）");
if (vite) console.error("✗ vite build 失败");
process.exit(tsc || vite);
