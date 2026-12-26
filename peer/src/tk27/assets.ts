/**
 * TK27 客户端静态资源：本地磁盘缓存 + 首次回源 rxnd.de + 局域网入口改造（index.html / lan-boot.js）。
 * 同一份缓存目录也供服务端碰撞模拟用 Node ESM import 原版 src/sim、src/net/proto.js。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const UPSTREAM_ORIGIN = "https://rxnd.de";
export const UPSTREAM_BASE = "https://rxnd.de/tk27/";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

export interface AssetResult {
  status: number;
  body: Uint8Array;
  contentType: string;
  cache?: string;
}

const MIME_BY_EXT = MIME;
const inflight = new Map<string, Promise<Uint8Array | null>>();
let cacheRoot = "";
const modulePromises = new Map<string, Promise<Record<string, unknown>>>();

export function tk27CacheRoot(): string {
  return cacheRoot;
}

export function configureTk27Cache(dir: string): void {
  cacheRoot = dir;
  fs.mkdirSync(dir, { recursive: true });
  // 缓存下来的上游 .js 是 ESM：给 Node 一个 package.json 声明 type=module，import() 才能直接执行
  const pkg = path.join(dir, "package.json");
  if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, '{"type":"module"}\n', "utf8");
}

export function contentTypeOf(rel: string): string {
  const clean = rel.split("?")[0].split("#")[0];
  return MIME_BY_EXT[path.extname(clean).toLowerCase()] ?? "application/octet-stream";
}

/** rel 只允许普通相对路径段：拒绝 ..、反斜杠、控制字符与空段越界。 */
export function safeRel(raw: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!rel || rel.includes("\\") || rel.includes("\0")) return null;
  const parts = rel.split("/");
  for (const p of parts) if (p === "..") return null;
  const clean = parts.filter((p) => p !== "" && p !== ".").join("/");
  return clean || null;
}

function diskPath(rel: string): string | null {
  if (!cacheRoot) return null;
  const abs = path.resolve(cacheRoot, rel);
  const rootWithSep = path.resolve(cacheRoot) + path.sep;
  if (!abs.startsWith(rootWithSep)) return null;
  return abs;
}

function readDisk(rel: string): Uint8Array | null {
  const abs = diskPath(rel);
  if (!abs) return null;
  try {
    if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) return null;
    return new Uint8Array(fs.readFileSync(abs));
  } catch {
    return null;
  }
}

/** 模块相对依赖的全部磁盘落盘完成（含根文件本身）后，才允许开始 import()。 */
const moduleTrees = new Map<string, Promise<void>>();

function writeDisk(rel: string, data: Uint8Array): void {
  const abs = diskPath(rel);
  if (!abs) return;
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, abs);
  } catch {
    // 缓存写失败不影响本次响应
  }
}

/** 从缓存的 index.html importmap 提取 `./v-xxxxxxxx/` 版本段，供裸路径 404 时兜底。 */
export function upstreamVersionPrefix(): string {
  const raw = readDisk(INDEX_CACHE_REL);
  if (!raw) return "";
  const m = /"\.\/((v-[0-9a-f]+)\/)/.exec(Buffer.from(raw).toString("utf8"));
  return m ? `${m[2]}/` : "";
}

async function fetchUpstream(rel: string, search = ""): Promise<Uint8Array | null> {
  const urls = [UPSTREAM_BASE + rel + search];
  const ver = upstreamVersionPrefix();
  if (ver && !rel.startsWith("v-")) urls.push(`${UPSTREAM_BASE}${ver}${rel}${search}`);
  for (const u of urls) {
    try {
      const res = await fetch(u, {
        signal: AbortSignal.timeout(25000),
        headers: { "accept-encoding": "identity" },
      });
      if (!res.ok) continue;
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > 0) return buf;
    } catch {
      // 直连失败则换下一个候选地址
    }
  }
  return null;
}

/** 拿一个上游相对路径（如 `public/models/switchyard.bin`、`src/net/proto.js`）的字节：磁盘缓存优先，没有再回源并落盘。 */
export async function fetchAssetBytes(rel: string, search = ""): Promise<Uint8Array | null> {
  const cached = readDisk(rel);
  if (cached) return cached;
  const key = rel + search;
  const prev = inflight.get(key);
  if (prev) return prev;
  const p = fetchUpstream(rel, search)
    .then((bytes) => {
      if (bytes) writeDisk(rel, bytes);
      return bytes;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, p);
  return p;
}

/** index.html 在磁盘上的缓存文件名（与游戏 public 目录区分，避免路径冲突）。 */
const INDEX_CACHE_REL = "__tk27_index_upstream.html";

export function rewriteIndexHtml(html: string): string {
  let out = html.replace(/<script[^>]*\/hub\/pad\/switch\.js[^>]*><\/script>/gi, "");
  // 同步脚本放 <head> 最前面：先包好 WebSocket（给 /tk27/ws 带上 ?room=），再等模块脚本跑起来
  const brandHead = `<title>MiniCod</title>`;
  if (/<title>[^<]*<\/title>/i.test(out)) out = out.replace(/<title>[^<]*<\/title>/i, brandHead);
  else out = brandHead + out;
  const injectHead = `<script>window.__TK27_LAN__=true;</script>\n<script src="./lan-zh.js"></script>\n<script src="./lan-boot.js"></script>`;
  if (out.includes("<head>")) out = out.replace("<head>", `<head>\n${injectHead}`);
  else out = injectHead + "\n" + out;
  return out;
}

export async function serveIndexHtml(): Promise<AssetResult> {
  const abs = diskPath(INDEX_CACHE_REL);
  // 优先从本地缓存 / 磁盘读 index.html（不依赖外网，也不因 24h 过期再回源）；磁盘没有才拉一次上游
  let raw: string | null = null;
  try {
    if (abs && fs.existsSync(abs)) {
      raw = fs.readFileSync(abs, "utf8");
    }
  } catch {
    raw = null;
  }
  if (!raw) {
    const fresh = await fetchUpstream("", "");
    if (fresh) {
      raw = Buffer.from(fresh).toString("utf8");
      writeDisk(INDEX_CACHE_REL, fresh);
    }
  }
  if (!raw) {
    // 磁盘过期缓存兜底（断网时仍能进）
    const stale = readDisk(INDEX_CACHE_REL);
    if (stale) raw = Buffer.from(stale).toString("utf8");
  }
  if (!raw) {
    return {
      status: 502,
      contentType: "text/plain; charset=utf-8",
      body: new TextEncoder().encode("TK27 资源拉取失败：请确认本机能访问 https://rxnd.de 后重试。"),
    };
  }
  return {
    status: 200,
    contentType: MIME[".html"],
    cache: "no-cache",
    body: new TextEncoder().encode(rewriteIndexHtml(raw)),
  };
}

/** 非模块二进制资源（模型、贴图）供 HTTP 路由与房间世界构建共用。 */
export async function serveAsset(rel: string, search: string): Promise<AssetResult> {
  const ct = contentTypeOf(rel);
  const cached = readDisk(rel);
  if (cached) return { status: 200, body: cached, contentType: ct, cache: "public, max-age=3600" };
  const fresh = await fetchAssetBytes(rel, search);
  if (!fresh)
    return { status: 404, body: new TextEncoder().encode("not found"), contentType: "text/plain; charset=utf-8" };
  return { status: 200, body: fresh, contentType: ct, cache: "public, max-age=3600" };
}

const IMPORT_SPEC_RE =
  /(?:\bimport\s*(?:[^'"]*?\sfrom\s*)?|\bexport\s+[^'"]*?\sfrom\s*|\bimport\s*\(\s*)(['"])(\.[^'"]*?)\1/g;

/** Node import() 解析相对导入时不会等我们的 fetch：先把整棵相对依赖树并发拉进磁盘缓存，再 import 入口。 */
export async function ensureModuleTree(rootRel: string): Promise<void> {
  let tree = moduleTrees.get(rootRel);
  if (!tree) {
    tree = (async () => {
      const pending = new Map<string, Promise<{ bytes: Uint8Array | null; children: string[] }>>();
      const loadNode = (rel: string): Promise<{ bytes: Uint8Array | null; children: string[] }> => {
        let p = pending.get(rel);
        if (!p) {
          p = (async () => {
            const bytes = await fetchAssetBytes(rel);
            const children: string[] = [];
            if (bytes && (rel.endsWith(".js") || rel.endsWith(".mjs"))) {
              const text = Buffer.from(bytes).toString("utf8");
              for (const m of text.matchAll(IMPORT_SPEC_RE)) {
                const spec = m[2].split("?")[0].split("#")[0];
                const child = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
                if (child.startsWith("src/") || child === "src" || !child.startsWith("..")) {
                  children.push(child);
                }
              }
            }
            return { bytes, children };
          })();
          pending.set(rel, p);
        }
        return p;
      };

      const seen = new Set<string>();
      const walk = async (rel: string): Promise<void> => {
        if (seen.has(rel)) return;
        seen.add(rel);
        const node = await loadNode(rel);
        await Promise.all(node.children.map(walk));
      };
      await walk(rootRel);
      // 此时全部依赖字节已在内存；再统一一次写盘，避免 import() 早于别的分支写完盘。
      for (const [rel, p] of pending) {
        const { bytes } = await p;
        if (!bytes) throw new Error(`缺少 TK27 模块 ${rel}（请确认能访问 rxnd.de）`);
        const abs = diskPath(rel);
        if (!abs) throw new Error("tk27 cache 未初始化");
        if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) writeDisk(rel, bytes);
      }
    })().catch((err: unknown) => {
      moduleTrees.delete(rootRel);
      throw err;
    });
    moduleTrees.set(rootRel, tree);
  }
  return tree;
}

/** 动态 import 缓存目录里的上游 ES Module（相对缓存根的 rel，如 `src/net/proto.js`），进程内只 import 一次。 */
export function importCachedModule<T extends Record<string, unknown> = Record<string, unknown>>(
  rel: string,
): Promise<T> {
  let p = modulePromises.get(rel);
  if (!p) {
    p = (async () => {
      await ensureModuleTree(rel);
      const abs = diskPath(rel);
      if (!abs) throw new Error("tk27 cache 未初始化");
      const mod = (await import(pathToFileURL(abs).href)) as Record<string, unknown>;
      return mod;
    })();
    p.catch(() => modulePromises.delete(rel));
    modulePromises.set(rel, p);
  }
  return p.then((m) => m as T);
}

/** /hub/profiles/game.mjs 的本地桩：不让局域网玩家去连 rxnd 账号系统。 */
export const HUB_STUB_JS = `export async function identity() { return null; }\nexport async function getTicket() { return null; }\nexport default { identity, getTicket };\n`;

export const HUB_SWITCH_STUB_JS = `export default {};\n`;

/**
 * 自动进房脚本：只在 ?lan=1 时生效。
 * 关键点（踩过坑）：
 * - 原版 Play 按钮会先跑 askSky() fetch sky?map=...，本机 peer 没这个端点，等到 2.5s 超时后还可能返回非 today 天气导致 maps.play 重载地图再 leaveRoom（发 bye + 关 WS）。
 * - 所以这里给 WebSocket 与 fetch 固定天气为 today（服务端 welcome 也发 today），并在地图站起后直接调 window.TK.play()（内部 join()，不走 maps.play），再 menu.open(false) 收起菜单。
 */
export const LAN_BOOT_JS = `(function () {
  var q = new URLSearchParams(location.search);
  if (q.get('lan') !== '1') return;

  var roomId = q.get('room') || '';
  var NativeWS = window.WebSocket;
  var WrappedWS = function (url, protocols) {
    try {
      var u = new URL(url, location.href);
      if (u.pathname === '/tk27/ws') {
        if (roomId && !u.searchParams.get('room')) u.searchParams.set('room', roomId);
        url = u.toString();
      }
    } catch (e) {}
    return protocols === undefined ? new NativeWS(url) : new NativeWS(url, protocols);
  };
  WrappedWS.prototype = NativeWS.prototype;
  WrappedWS.CONNECTING = NativeWS.CONNECTING;
  WrappedWS.OPEN = NativeWS.OPEN;
  WrappedWS.CLOSING = NativeWS.CLOSING;
  WrappedWS.CLOSED = NativeWS.CLOSED;
  window.WebSocket = WrappedWS;

  var nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    try {
      var raw = typeof input === 'string' ? input : input && input.url;
      if (raw) {
        var u = new URL(raw, location.href);
        if (u.pathname.endsWith('/sky') && u.searchParams.has('map')) {
          return Promise.resolve(new Response(JSON.stringify({ sky: 'today' }), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
      }
    } catch (e) {}
    return nativeFetch.call(this, input, init);
  };

  var name = (q.get('name') || '').slice(0, 40);
  var cls = q.get('cls') || 'vanguard';
  var mode = q.get('mode') || 'ffa';
  var targetMap = q.get('map') || 'switchyard';
  try {
    var s = JSON.parse(localStorage.getItem('tk27') || '{}');
    if (name) s.name = name;
    if (cls) s.cls = cls;
    // 局域网帧率与首次加载优先：软渲染或低核显卡下 shadow / rain / msaa 全开会让一次菜单地图加载卡上一分钟
    s.scale = q.get('scale') ? Number(q.get('scale')) : 0.75;
    s.msaa = 0;
    s.gfxShadows = 0;
    s.gfxRain = 0;
    s.gfxSparks = false;
    s.reflections = false;
    s.mirrors = false;
    s.gfxSmall = 0;
    // 不默认强开自动全屏：全屏只由用户主动点「进入全屏」触发，避免破坏用户设置与指针锁定
    if (s.fullscreen === undefined || s.fullscreen === null) s.fullscreen = false;
    s.mode = mode;
    s.map = targetMap;
    s.sky = 'today';
    localStorage.setItem('tk27', JSON.stringify(s));
  } catch (e) {}

  // 游戏内标题与加载页品牌统一显示 MiniCod（上游轮询重写 document.title / logo 时持续覆盖）
  function brandTitle() {
    try {
      if (document.title !== 'MiniCod') document.title = 'MiniCod';
      var logos = document.querySelectorAll('#load .name, #load .logo, #menu header h1');
      for (var i = 0; i < logos.length; i++) {
        var el = logos[i];
        if (el.textContent !== 'MiniCod' && !(el.closest && el.closest('#load.failed'))) el.textContent = 'MiniCod';
      }
    } catch (e) {}
  }
  setInterval(brandTitle, 500);
  brandTitle();

  // 外层大厅「返回大厅 / 切页签」跨源无法直接调 iframe 的 exitPointerLock，用 postMessage 通知；校验来源 origin
  window.addEventListener('message', function (e) {
    try {
      if (e.origin !== location.origin && e.origin !== 'null') return;
      if (!e.data || typeof e.data !== 'object') return;
      if (e.data.type === 'minicod:release-lock') {
        if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
      } else if (e.data.type === 'minicod:exit-fullscreen' && document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(function () {});
      }
    } catch (err) {}
  });

  window.addEventListener('beforeunload', function (e) { e.stopImmediatePropagation(); }, true);
  window.__TK_LAN = { room: roomId, map: targetMap, mode: mode, joined: false, alive: false, id: 0 };

  var st = document.createElement('style');
  st.textContent = '#menu .maps, #menu .modes, #menu .mapstrip, #menu .modestrip, #menu .swap { display: none !important; }' +
    // 「进入全屏」按钮：样式贴合菜单底栏 .go 按钮（橙色块 + 斜切角），放在 .go 左边；对局中缩成右上角小胶囊
    '#menu footer .mc-fs { align-self: stretch; width: 15rem; flex: none; background: #0b141d; color: #f6f2e8; border: 0; border-left: .35rem solid var(--acc); font: italic 700 2rem/1 var(--font); cursor: pointer; }' +
    '#menu footer .mc-fs:hover { background: #162330; color: #ff9a57; }' +
    '.mc-hud-fs { position: fixed; top: 1rem; right: 1rem; z-index: 40; padding: .42rem 1rem; border: 0; border-radius: .4rem; background: rgba(11,20,29,.78); color: #f6f2e8; font: 600 13px/1.2 "Microsoft YaHei",system-ui,sans-serif; cursor: pointer; opacity: .82; }' +
    '.mc-hud-fs:hover { background: #ff7417; color: #1a0d05; opacity: 1; }' +
    '.mc-hud-fs[hidden] { display: none !important; }';
  (document.head || document.documentElement).appendChild(st);

  // 拦截浏览器手势（Edge 右键拖动返回/前进、鼠标中键自动滚动）：capture + preventDefault
  var blockNavGesture = function (e) {
    try { e.preventDefault(); } catch (err) {}
  };
  // 注意：不要在 pointerdown 上 preventDefault —— 按 W3C 规范它会抑制后续 mousedown 兼容事件，让游戏收不到右键开镜！
  // 只拦 mousedown / contextmenu（仍能阻止浏览器默认手势/菜单），游戏照常收到 mousedown(button=2)。
  window.addEventListener('contextmenu', blockNavGesture, true);
  window.addEventListener('mousedown', function (e) { if (e.button === 2 || e.button === 1) blockNavGesture(e); }, true);
  window.addEventListener('mouseup', function (e) { if (e.button === 2 || e.button === 1) blockNavGesture(e); }, true);
  window.addEventListener('auxclick', function (e) { if (e.button === 1 || e.button === 3 || e.button === 4) blockNavGesture(e); }, true);
  document.addEventListener('dragstart', blockNavGesture, true);

  function toggleGameFullscreen(ev) {
    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
    try {
      if (document.fullscreenElement) {
        var p = document.exitFullscreen();
        if (p && p.catch) p.catch(function () {});
      } else {
        var target = document.documentElement;
        if (target && target.requestFullscreen) {
          var p2 = target.requestFullscreen({ navigationUI: 'hide' });
          if (p2 && p2.catch) p2.catch(function () {
            try { target.requestFullscreen().catch(function () {}); } catch (e) {}
          });
        }
      }
    } catch (e) {}
  }

  function syncFsButtons() {
    var fs = !!document.fullscreenElement;
    var txt = fs ? '退出全屏' : '进入全屏';
    var b1 = document.querySelector('#menu footer .mc-fs');
    if (b1) b1.textContent = txt;
    var b2 = document.getElementById('mc-hud-fs');
    if (b2) b2.textContent = txt;
    // 菜单关闭（对局中）显示浮动小按钮，打开菜单（开始游戏/继续游戏底栏）由底栏按钮承担
    if (b2) {
      var menuOpen = !!(window.TK && window.TK.menu && window.TK.menu.isOpen) || !document.querySelector('#menu');
      b2.hidden = menuOpen;
    }
  }
  document.addEventListener('fullscreenchange', function () {
    syncFsButtons();
    setTimeout(syncFsButtons, 120);
  });

  function installFsButtons() {
    var footer = document.querySelector('#menu footer');
    var go = footer && footer.querySelector('.go');
    if (footer && go && !footer.querySelector('.mc-fs')) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mc-fs';
      btn.textContent = document.fullscreenElement ? '退出全屏' : '进入全屏';
      btn.addEventListener('click', toggleGameFullscreen, true);
      // mousedown 在捕获阶段拦掉，避免触发菜单外点击或指针锁定逻辑
      btn.addEventListener('mousedown', function (e) { e.stopPropagation(); }, true);
      footer.insertBefore(btn, go);
    }
    var hudBtn = document.getElementById('mc-hud-fs');
    if (!hudBtn) {
      hudBtn = document.createElement('button');
      hudBtn.type = 'button';
      hudBtn.id = 'mc-hud-fs';
      hudBtn.className = 'mc-hud-fs';
      hudBtn.textContent = document.fullscreenElement ? '退出全屏' : '进入全屏';
      hudBtn.hidden = true;
      hudBtn.addEventListener('click', toggleGameFullscreen, true);
      hudBtn.addEventListener('mousedown', function (e) { e.stopPropagation(); }, true);
      document.body.appendChild(hudBtn);
    }
    syncFsButtons();
  }
  // 菜单 DOM 重建/重绘时补装按钮并同步状态
  setInterval(installFsButtons, 600);
  if (document.body) installFsButtons();
  else document.addEventListener('DOMContentLoaded', installFsButtons, { once: true });

  function installGameplay() {
    var TK = window.TK;
    if (!TK || !TK.input || TK.input.__tkLanPatched) return;
    TK.input.__tkLanPatched = true;
    // 关键：requestPointerLock 必须在用户手势的同步栈里第一个发出，不能先 await requestFullscreen
    //（await 会跨过任务边界消耗 transient user activation，导致指针锁定被拒退化为 free 鼠标拖动）。
    // 若已在浏览器全屏中（用户点过「进入全屏」），则鼠标天然被锁定在全屏画面内，Edge 手势不会触发；
    // 若不在全屏，也照常先锁指针，全屏交给用户显式点「进入全屏」。
    TK.input.lock = async function () {
      try {
        if (this.canvas.requestPointerLock) {
          var p = this.canvas.requestPointerLock();
          if (p && p.catch) await p.catch(function () {});
        }
      } catch (e) {}
      if (!this.caught && !this.locked) {
        // 锁定失败：提示点击画面重试，不静默降级成 free 鼠标拖动（free 下右键拖鼠标正是触发手势的动作）
        if (window.__TK_LAN) window.__TK_LAN.lockFailed = true;
      }
    };
    document.addEventListener('mousedown', function (e) {
      try {
        var tk = window.TK;
        if (!tk || !tk.input || !tk.link || !tk.link.key || tk.menu.isOpen) return;
        // 点击画布优先尝试真正锁定鼠标；只有锁定 API 不可用（如触屏/受限 iframe）才退回 free
        if (e.target === tk.input.canvas && !tk.input.caught) tk.input.lock();
      } catch (e) {}
    }, true);
  }

  function boot() {
    if (!document.body) return;
    var tip = document.createElement('div');
    tip.style.cssText = 'position:fixed;left:50%;bottom:110px;transform:translateX(-50%);z-index:99999;padding:8px 14px;border-radius:8px;background:rgba(18,24,30,.88);color:#f3f6f7;font:13px/1.4 system-ui,sans-serif;pointer-events:none;white-space:nowrap;';
    tip.textContent = '内网通房间：正在加载地图…';
    document.body.appendChild(tip);

    var startedAt = Date.now();
    var nextTryAt = 0, hideTipAt = 0;
    setInterval(function () {
      try {
        var TK = window.TK;
        if (!TK || !TK.net) return;
        installGameplay();
        window.__TK_LAN.alive = !!TK.net.alive;
        window.__TK_LAN.id = TK.net.who || 0;
        window.__TK_LAN.names = TK.names ? Array.from(TK.names().values()).map(function (p) { return { id: p.id, name: p.name, kills: p.kills, score: p.score }; }) : [];
        var now = Date.now();
        if (hideTipAt && now >= hideTipAt) { tip.style.display = 'none'; hideTipAt = 0; }
        var hasKey = !!(TK.link && TK.link.key);
        if (hasKey) {
          if (!window.__TK_LAN.joined) {
            window.__TK_LAN.joined = true;
            try { if (TK.menu && TK.menu.isOpen) TK.menu.open(false); } catch (e) {}
            // 不自动 begin() 成 free 模式：保持鼠标未锁定状态，由玩家点画面锁定开打，避免未锁定时的右键拖动
            tip.style.display = '';
            tip.textContent = '内网通房间已连接 · 点击画面开打（锁定鼠标后右键开镜不会触发浏览器手势）· Esc 打开菜单';
            hideTipAt = now + 6000;
          }
          return;
        }
        if (window.__TK_LAN.joined) {
          window.__TK_LAN.joined = false;
          tip.style.display = '';
          tip.textContent = '连接断开，正在重连…';
        }
        if (now - startedAt > 180000) {
          tip.textContent = '地图加载超时，请返回大厅重新进房';
          return;
        }
        // 走原版原生菜单按钮进房：opts.play 会调 maps.play（内部 bring + game.move 换好地图与 mode）
        // 再经 stay()/enter() 发 hello，这样 world.map 与天气都和房间一致，不会触发地图重载或 leaveRoom。
        if (!TK.menu || document.body.dataset.lobby !== '1') return;
        tip.textContent = '正在准备地图并进入房间…';
        if (now < nextTryAt) return;
        var go = document.querySelector('#menu .go');
        if (go && !go.disabled) {
          nextTryAt = now + 4000;
          try { go.click(); } catch (e) {}
        }
      } catch (e) {}
    }, 700);
  }
  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
`;
