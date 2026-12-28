/**
 * Probe：表格浮窗的两处回归（用户报障）。
 *
 * 1. 滚动条：暗色主题里纸张是白的，mac 主题的浅色滑块在纸上等于看不见；右侧与底部滚动条
 *    必须真的看得清（按截图像素量对比度）。
 * 2. 单元格里指向本机文件的超链接（Excel 里最常见的「同目录/子目录相对路径」「file: 绝对
 *    地址」）：点一下应当把那个文件交给预览打开，而不是在底栏闪「这个超链接指向的位置打不开」。
 *
 * 真 Chromium + 隔离真桥，不碰 7864。Run: npm run build && node probes/sheet-scroll-link.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const { zipSync, strToU8 } = await import(
  pathToFileURL(path.join(REPO, "bridge/node_modules/fflate/esm/browser.js")).href
);
const PORT = Number(process.env.PI_WEB_PORT ?? 7881);
const ROOT = path.join(REPO, ".scratch/sheet-scroll-link-probe");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const WORK = path.join(ROOT, "work");
const BASE = `http://127.0.0.1:${PORT}`;
const SID = "zz-sheet-scroll-link";

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, SESSIONS, WORK, path.join(WORK, "sub")]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(STATE, "ui.json"), JSON.stringify({ chrome: { files: true } }));

// ---------- fixture：一张能滚动（150 行 × 60 列）的表，五个本地文件链接 ----------
const CT = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;
const ROOTRELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
const WB = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="链接" sheetId="1" r:id="rId1"/><sheet name="目标" sheetId="2" r:id="rId2"/></sheets></workbook>`;
const WBRELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`;
const STYLES = `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`;

const video3Abs = path.join(WORK, "clip three.mp4");
const video4Abs = path.join(WORK, "clip four.mp4");
const sheetCells = [
  ["A1", "相对路径（百分号转义）"],
  ["A2", "同目录"],
  ["A3", "子目录"],
  ["A4", "file: 绝对地址"],
  ["A5", "绝对 Windows 路径"],
  ["A6", "页内跳转"],
  ["A7", "打开另一张表"],
].map(
  ([ref, text]) => `<row r="${Number(ref.slice(1))}"><c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c></row>`,
);

const SHEET = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<dimension ref="A1:BH150"/>
<sheetData>${sheetCells.join("")}</sheetData>
<hyperlinks>
<hyperlink ref="A2" r:id="rId1"/>
<hyperlink ref="A3" r:id="rId2"/>
<hyperlink ref="A4" r:id="rId3"/>
<hyperlink ref="A5" r:id="rId4"/>
<hyperlink ref="A6" location="'目标'!A1"/>
<hyperlink ref="A7" r:id="rId5"/>
</hyperlinks>
</worksheet>`;
const SHEET2 = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:B2"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>目标页</t></is></c></row></sheetData></worksheet>`;
const SHEETRELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="clip%20one.mp4" TargetMode="External"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="sub/clip%20two.mp4" TargetMode="External"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${pathToFileURL(video3Abs).href}" TargetMode="External"/>
<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${video4Abs}" TargetMode="External"/>
<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="other.xlsx" TargetMode="External"/>
</Relationships>`;
fs.writeFileSync(
  path.join(WORK, "scrolllink.xlsx"),
  zipSync({
    "[Content_Types].xml": strToU8(CT),
    "_rels/.rels": strToU8(ROOTRELS),
    "xl/workbook.xml": strToU8(WB),
    "xl/_rels/workbook.xml.rels": strToU8(WBRELS),
    "xl/worksheets/sheet1.xml": strToU8(SHEET),
    "xl/worksheets/sheet2.xml": strToU8(SHEET2),
    "xl/worksheets/_rels/sheet1.xml.rels": strToU8(SHEETRELS),
    "xl/styles.xml": strToU8(STYLES),
  }),
);
// 浏览器解不了的假 mp4 够了：我们只要看它被送进预览（落到 viewer 的兜底卡）而不是底栏报错。
for (const rel of ["clip one.mp4", "sub/clip two.mp4", "clip three.mp4", "clip four.mp4"]) {
  fs.writeFileSync(path.join(WORK, rel), Buffer.from("not really a video ".repeat(32)));
}
// 另一张真存在的 xlsx（给「有未保存改动时点链接去开它」那条用）。
fs.copyFileSync(path.join(WORK, "scrolllink.xlsx"), path.join(WORK, "other.xlsx"));

const sessionDir = path.join(SESSIONS, `--${SID}--`);
fs.mkdirSync(sessionDir, { recursive: true });
const at = new Date().toISOString();
const rows = [
  { type: "session", version: 3, id: SID, timestamp: at, cwd: WORK },
  {
    type: "message",
    id: "m1",
    parentId: null,
    timestamp: at,
    message: { role: "user", content: [{ type: "text", text: "sheet scroll link probe" }] },
  },
  { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name: "sheet scroll link probe" },
];
fs.writeFileSync(path.join(sessionDir, `${SID}.jsonl`), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, label) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* retry */
    }
    await sleep(120);
  }
  throw new Error(`timeout waiting for ${label}`);
}
let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const bridge = spawn(process.execPath, ["bridge/dist/index.js"], {
  cwd: REPO,
  env: { ...process.env, PI_WEB_PORT: String(PORT), PI_WEB_STATE: STATE, PI_WEB_TUNNEL: "0", PI_AGENT_DIR: AGENT },
  stdio: ["ignore", "pipe", "pipe"],
});
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(String(b)));
bridge.stderr.on("data", (b) => bridgeOut.push(String(b)));

let browser = null;
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 15000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));

  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 15000, "session card");
  // 用户是在深色主题下报的障：mac 的滚动条滑块是半透明白，落在白纸上等于隐形。
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem("pi.prefs") || "{}");
    localStorage.setItem("pi.prefs", JSON.stringify({ ...prefs, theme: "mac-dark" }));
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 15000, "session card after reload");
  check(
    "深色主题已生效",
    (await page.evaluate(() => document.documentElement.dataset.theme)) === "mac-dark",
    await page.evaluate(() => document.documentElement.dataset.theme ?? ""),
  );

  await page.locator(".session-card").first().click();
  await page.locator(".topbar .icon-btn", { hasText: "文件管理器" }).first().waitFor({ timeout: 15000 });
  await page
    .locator(".topbar .icon-btn", { hasText: "文件管理器" })
    .first()
    .evaluate((el) => el.click());
  const row = page.locator(".file-row", { hasText: "scrolllink.xlsx" }).first();
  await row.waitFor({ timeout: 20000 });
  await row.evaluate((el) => el.click());
  await page.locator(".sd-cell").first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(350);

  // ---------------------------------------------------------------- 1) 滚动条看得清
  const geom = await page.evaluate(() => {
    const v = document.querySelector(".sd-view");
    if (!v) return null;
    const r = v.getBoundingClientRect();
    return {
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      offsetW: v.offsetWidth,
      offsetH: v.offsetHeight,
      scrollW: v.scrollWidth,
      clientW: v.clientWidth,
      scrollH: v.scrollHeight,
      clientH: v.clientHeight,
    };
  });
  check(
    "表格两侧真的有滚动条",
    !!geom && geom.scrollW > geom.clientW && geom.scrollH > geom.clientH,
    JSON.stringify(geom),
  );
  if (geom) {
    const png = await page.screenshot({ clip: { x: geom.x, y: geom.y, width: geom.w, height: geom.h } });
    fs.mkdirSync(path.join(REPO, "probes/out/sheet-scroll-link"), { recursive: true });
    fs.writeFileSync(path.join(REPO, "probes/out/sheet-scroll-link/view.png"), png);
    const probe = await page.evaluate(
      async ({ b64, w, h }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const cv = document.createElement("canvas");
        cv.width = img.width;
        cv.height = img.height;
        const ctx = cv.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
        const lum = (x, y) => {
          const i = (y * cv.width + x) * 4;
          return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        };
        const minOf = (xs, ys) => {
          let min = 255;
          for (const x of xs) for (const y of ys) min = Math.min(min, lum(x, y));
          return min;
        };
        const rightX = [];
        for (let x = w - 12; x < w; x++) rightX.push(x);
        const bottomY = [];
        for (let y = h - 12; y < h; y++) bottomY.push(y);
        const allX = Array.from({ length: cv.width }, (_, i) => i);
        const allY = Array.from({ length: cv.height }, (_, i) => i);
        return { right: minOf(rightX, allY), bottom: minOf(allX, bottomY) };
      },
      { b64: png.toString("base64"), w: Math.round(geom.w), h: Math.round(geom.h) },
    );
    check("右侧滚动条滑块看得清（最暗像素明显深于白）", probe.right <= 200, `min luminance=${Math.round(probe.right)}`);
    check(
      "底部滚动条滑块看得清（最暗像素明显深于白）",
      probe.bottom <= 200,
      `min luminance=${Math.round(probe.bottom)}`,
    );
  }

  // ---------------------------------------------------------------- 2) 本地文件超链接交给预览
  const clickLink = async (r, name) => {
    const cell = page.locator(`.sd-cell[data-r="${r}"][data-c="0"]`).first();
    const box = await cell.boundingBox();
    if (!box) {
      check(`点第 ${r + 1} 行的链接`, false, "cell not rendered");
      return;
    }
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(800);
    const opener = await page.evaluate(() => document.querySelector(".sd-status")?.textContent ?? "");
    const viewer = await page.evaluate(() => {
      const root = document.querySelector(".viewer");
      if (!root) return null;
      return {
        name: root.querySelector(".viewer-name")?.textContent ?? "",
        text: root.textContent ?? "",
      };
    });
    check(`第 ${r + 1} 行：没有闪「打不开」`, !opener.includes("打不开"), opener.trim());
    check(`第 ${r + 1} 行：预览打开了 ${name}`, viewer?.name === name, JSON.stringify(viewer));
    // 关掉预览回到表格，接着测下一条；先确认预览真关上了，免得下一条靠上一条的残留蒙混过关。
    // 焦点落在表格里时 Esc 不会关预览（非模态浮窗的 Esc 是 focusScoped 的），点标题栏的关闭按钮。
    await page.locator('.viewer .viewer-btn[title^="关闭"]').first().click();
    await sleep(300);
    check(`第 ${r + 1} 行：关掉后预览已关闭`, (await page.locator(".viewer").count()) === 0);
  };

  await clickLink(1, "clip one.mp4");
  await clickLink(2, "clip two.mp4");
  await clickLink(3, "clip three.mp4");
  await clickLink(4, "clip four.mp4");
  // 页内跳转仍要能切表（别被文件分支抢走）。
  const cellText = (r, c) =>
    page.evaluate(
      ([rr, cc]) => document.querySelector(`.sd-cell[data-r="${rr}"][data-c="${cc}"]`)?.textContent?.trim() ?? null,
      [r, c],
    );
  const inner = page.locator('.sd-cell[data-r="5"][data-c="0"]').first();
  const ibox = await inner.boundingBox();
  if (ibox) await page.mouse.click(ibox.x + ibox.width / 2, ibox.y + ibox.height / 2);
  await sleep(500);
  const activeTab = await page.evaluate(
    () => document.querySelector('.sd-wstab[aria-selected="true"]')?.textContent?.trim() ?? "",
  );
  check("页内跳转切到「目标」表", activeTab === "目标", activeTab);
  check("目标表内容出来了", (await cellText(0, 0)) === "目标页", String(await cellText(0, 0)));

  // ---------------------------------------------------------------- 3) 有未保存改动时，文件链接不能静默丢掉它
  await page.locator(".sd-wstab", { hasText: "链接" }).first().click();
  await sleep(500);
  await page.locator(".sd-editbtn").first().click();
  await sleep(300);
  const b1 = page.locator('.sd-cell[data-r="0"][data-c="1"]').first();
  const b1box = await b1.boundingBox();
  if (b1box) await page.mouse.click(b1box.x + b1box.width / 2, b1box.y + b1box.height / 2);
  await sleep(200);
  await page.keyboard.type("dirty");
  await page.keyboard.press("Enter");
  await sleep(300);
  check(
    "改动账上有了未保存的格",
    (await cellText(0, 1)) === "dirty",
    `cell=${await cellText(0, 1)} editBtn=${await page.locator(".sd-editbtn").first().textContent()} status=${await page.locator(".sd-status").first().textContent()}`,
  );
  const otherLink = page.locator('.sd-cell[data-r="6"][data-c="0"]').first();
  const obox = await otherLink.boundingBox();
  if (obox) {
    await page.keyboard.down("Control");
    await page.mouse.click(obox.x + obox.width / 2, obox.y + obox.height / 2);
    await page.keyboard.up("Control");
  }
  await sleep(600);
  const statusNow = await page.evaluate(() => document.querySelector(".sd-status")?.textContent ?? "");
  check("脏改动挡住了另一张表的文件链接", statusNow.includes("先保存改动"), statusNow.trim());
  check(
    "当前仍是 scrolllink.xlsx，改动没丢",
    (await page.evaluate(() => document.querySelector(".sd-name")?.textContent?.trim() ?? "")) === "scrolllink.xlsx" &&
      (await cellText(0, 1)) === "dirty",
    await page.evaluate(() => document.querySelector(".sd-name")?.textContent ?? ""),
  );
} catch (err) {
  failures++;
  console.error("probe error:", err?.message ?? err);
  console.error(bridgeOut.join("").slice(-2000));
} finally {
  if (browser) await browser.close();
  bridge.kill();
}
console.log(failures ? `\n${failures} 项失败` : "\n全部通过");
process.exit(failures ? 1 : 0);
