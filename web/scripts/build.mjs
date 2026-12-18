#!/usr/bin/env node
/**
 * web 的构建：类型门禁（`tsc --noEmit`）与打包（`vite build`）**并行**跑。
 *
 * 串行时这一段实测 27s（tsc 7.8s + vite 19.6s），而两者读的是同一份源码、写的是不同地方
 * （tsc 只报告，vite 写 dist），排队等着没有意义。并行后取长边，门禁一点没松：
 * tsc 非零退出照样让整条命令非零，热部署还是停在编译这一步。
 *
 * vite 写的是 `dist.next`，两边都过了才换成 `dist`（`promote-dist.mjs`）：桥直接从磁盘给页面，
 * 并行时直接写 `dist` 会让没过类型检查的包先上线。`PI_WEB_DEFER_PROMOTE=1` 时不换，
 * 留给根目录 `scripts/build.mjs` 等所有包都过了再换。
 *
 * 直接调包里的二进制、不过 npm/npx：省一层 shell 与解析，Windows 上也不用碰 .cmd。
 */
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { STAGE, discardStage, promoteDist } from "./promote-dist.mjs";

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

// 铁幕黄昏本体（web/fps → web/public/fps/iron-dusk.html）先打好，vite 才会把它拷进 dist 公共目录
const fpsBuild = spawnSync(process.execPath, [path.join(web, "scripts", "fps-build.mjs")], {
  cwd: web,
  stdio: "inherit",
  windowsHide: true,
});
if (fpsBuild.status !== 0) {
  console.error("✗ 铁幕黄昏打包失败：web/dist 保持原样");
  process.exit(fpsBuild.status ?? 1);
}

discardStage();
const [tsc, vite] = await Promise.all([
  run("tsc", [pkgBin("typescript", "bin/tsc"), "--noEmit"]),
  run("vite", [pkgBin("vite", "bin/vite.js"), "build", "--outDir", STAGE, "--emptyOutDir"]),
]);

if (tsc) console.error("✗ 类型检查没过：web/dist 保持原样");
if (vite) console.error("✗ vite build 失败：web/dist 保持原样");
if (tsc || vite) {
  discardStage();
  process.exit(tsc || vite);
}
if (process.env.PI_WEB_DEFER_PROMOTE !== "1") promoteDist();
