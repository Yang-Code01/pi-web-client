import { encodeDictEntries } from "./lan-zh-dict.ts";

/**
 * 注入到 TK27 页面的界面汉化脚本（作为 <head> 最前的同步 <script src="./lan-zh.js"> 加载）。
 *
 * 为什么走 DOM 文本层汉化而不是改上游源码：
 * - 上游 `src/menu.js` / `src/hud.js` / `src/ui/settings/*.js` 大量用 innerHTML 模板在每次打开菜单、切页签、刷新设置时重画，
 *   一次性替换会被下一次重绘冲掉；MutationObserver 监听文本节点、属性与动态插入的子树，重绘后 0～16ms 内自动补翻。
 * - 不改上游 JS 里的 `MODES[...].id`、class id、武器 key 等逻辑标识符，联机协议与代码判断完全不受影响。
 * - 不翻译枪型号（SR-28 等）和键盘键位字母（W / A / S / D / Space / Left Shift 等），避免玩家认不出键位。
 *
 * 注意：本文件是模板字符串，内部浏览器代码禁止出现反引号与 ${。
 */
export const LAN_ZH_JS = `(function () {
  if (window.__TK_ZH_READY__) return;
  window.__TK_ZH_READY__ = true;
  document.documentElement.lang = 'zh-CN';
  document.documentElement.style.setProperty('--font', '"TK Barlow", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif');
  try { document.title = 'TK27 · 内网通联机'; } catch (e) {}
  var st = document.createElement('style');
  st.textContent = '#load, #load * { font-family: "TK Mono", "Microsoft YaHei", "PingFang SC", sans-serif; }' +
    '#menu .how { display: flex; flex-wrap: wrap; justify-content: space-between; column-gap: .8rem; row-gap: .35rem; align-items: center; } #menu .how span { white-space: nowrap; } #menu .help { grid-template-columns: 1.6fr 1fr; } #menu .help span, #menu .kb span { white-space: nowrap; } #menu .kb { overflow-y: auto; } #menu [data-row] { line-height: 1.1; }' +
    '#menu .cap { font-size: 0.8rem; overflow: hidden; }';
  (document.head || document.documentElement).appendChild(st);

  var data = ${encodeDictEntries()};
  var dict = Object.create(null), rules = [], capShort = Object.create(null);
  data[0].forEach(function (kv) { dict[kv[0]] = kv[1]; });
  data[1].forEach(function (kv) { dict[kv[0]] = kv[1]; });
  data[2].forEach(function (kv) { try { rules.push([new RegExp(kv[0]), kv[1]]); } catch (e) {} });
  data[3].forEach(function (kv) { capShort[kv[0]] = kv[1]; });
  window.__TK_ZH = { dictSize: Object.keys(dict).length, translated: 0 };

  function hasCJK(s) { return /[\\u3400-\\u9fff]/.test(s); }

  function trText(raw) {
    if (typeof raw !== 'string' || !raw) return null;
    var s = raw.replace(/\\s+/g, ' ').trim();
    if (!s || hasCJK(s)) return null;
    if (dict[s]) return dict[s];
    for (var i = 0; i < rules.length; i++) { if (rules[i][0].test(s)) return s.replace(rules[i][0], rules[i][1]); }
    var m = s.match(/^([^,]+), ([^.]+)\\. ([^.]+)\\. (.+)\\.?$/);
    if (m) {
      var g = (trText(m[4]) || m[4].replace(/\\.$/, '')).replace(/\\.$/, '');
      return (trText(m[1]) || m[1]) + ' · ' + (trText(m[2]) || m[2]) + ' · ' + (trText(m[3]) || m[3]) + ' · ' + g;
    }
    return null;
  }

  function fixCaps(root) {
    if (!root || !root.querySelectorAll) return;
    var byAct = { MELEE: '挥刀', USE: '互动', GRENADE: '手雷', PLATE: '护板', BANDAGE: '绷带', MEDKIT: '药包', GESTURE: '手势', SPRAY: '喷漆', MARK: '标记', DROP: '丢枪', SWAP: '切枪', MAP: '地图', SCORE: '计分', SCORES: '计分', SWITCH: '切枪', MAIN: '主枪', SIDE: '手枪', KNIFE: '小刀', SPRINT: '冲刺', CROUCH: '下蹲', JUMP: '跳跃', RELOAD: '换弹' };
    var caps = Array.from(root.querySelectorAll ? root.querySelectorAll('.cap') : []);
    if (root.closest && root.closest('.cap')) caps.push(root.closest('.cap'));
    if (root.querySelectorAll) { var cs = root.querySelectorAll('em'); for (var j = 0; j < cs.length; j++) { var pc = cs[j].closest('.cap'); if (pc && caps.indexOf(pc) < 0) caps.push(pc); } }
    for (var i = 0; i < caps.length; i++) {
      var c = caps[i], em = c.querySelector ? c.querySelector('em') : null;
      if (!em) continue;
      var actKey = c.getAttribute('data-act') || '';
      var shortT = byAct[actKey] || capShort[em.textContent] || '';
      if (shortT && em.textContent !== shortT) { em.textContent = shortT; window.__TK_ZH.translated++; }
    }
  }

  function skipElement(el) {
    if (!el || el.nodeType !== 1) return true;
    var tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'NOSCRIPT' || tag === 'CANVAS' || tag === 'SVG' || tag === 'H1') return true;
    
    if (el.getAttribute('data-tkzh-skip') === '1') return true;
    return false;
  }

  function walk(root) {
    if (!root) return;
    var stack = [root], n, tag, out, p, orig, keyLabel;
    while (stack.length) {
      n = stack.pop();
      if (n.nodeType === 1) {
        if (n.classList && n.classList.contains('cap')) { fixCaps(n); continue; }
        if (skipElement(n)) continue;
        tag = n.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          for (var j = n.childNodes.length - 1; j >= 0; j--) stack.push(n.childNodes[j]);
        }
        for (var a = 0; a < 3; a++) {
          var attr = a === 0 ? 'aria-label' : a === 1 ? 'placeholder' : 'title';
          var av = n.getAttribute && n.getAttribute(attr);
          if (!av) continue;
          var aOrig = n['__tkZhA_' + attr];
          var aLast = n['__tkZhLA_' + attr];
          if (aOrig !== undefined && av !== aLast) aOrig = undefined;
          if (aOrig === undefined) aOrig = av;
          var at = null;
          if (attr === 'aria-label' && /, (second )?key$/.test(aOrig)) {
            var isSecond = /, second key$/.test(aOrig);
            keyLabel = aOrig.replace(/, (second )?key$/, '');
            at = (dict[keyLabel] || keyLabel) + (isSecond ? '（副键）' : '（主键）');
          } else {
            at = trText(aOrig);
          }
          if (at && at !== av) n.setAttribute(attr, at);
          n['__tkZhA_' + attr] = aOrig;
          n['__tkZhLA_' + attr] = at || av;
        }
      } else if (n.nodeType === 3) {
        p = n.parentElement;
        if (p && (skipElement(p) || p.tagName === 'INPUT' || p.tagName === 'TEXTAREA')) continue;
        orig = n.__tkZhOrig;
        if (orig !== undefined && n.nodeValue !== n.__tkZhLast) orig = undefined;
        if (orig === undefined) orig = n.nodeValue;
        out = trText(orig);
        if (out && out !== n.nodeValue) {
          n.nodeValue = out;
          n.__tkZhOrig = orig;
          n.__tkZhLast = out;
          window.__TK_ZH.translated++;
        } else {
          n.__tkZhOrig = orig;
          n.__tkZhLast = n.nodeValue;
        }
      }
    }
  }

  var observer = null, queued = false, pendingRoots = new Set(), watching = false;
  var OPTS = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'placeholder', 'title'] };
  function watch() {
    if (observer && document.documentElement) { observer.observe(document.documentElement, OPTS); watching = true; }
  }
  function flush() {
    queued = false;
    var roots = Array.from(pendingRoots);
    pendingRoots.clear();
    if (observer && watching) { observer.disconnect(); watching = false; }
    try { for (var i = 0; i < roots.length; i++) { walk(roots[i]); fixCaps(roots[i]); } } catch (e) {}
    watch();
  }
  function schedule(target) {
    if (target) pendingRoots.add(target);
    if (!queued) { queued = true; setTimeout(flush, 16); }
  }
  function startObserver() {
    if (typeof MutationObserver !== 'function' || !document.documentElement) return;
    observer = new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) schedule(list[i].target);
    });
    walk(document.body || document.documentElement);
    watch();
    setInterval(function () { if (document.body) { walk(document.body); fixCaps(document.body); } }, 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startObserver, { once: true });
  else startObserver();
})();
`;
