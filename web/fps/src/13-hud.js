/* ============================================================
   13 · HUD / 菜单 / 覆盖层（全部中文界面）
   ============================================================ */
const $id = (id) => document.getElementById(id);

class HUD {
  constructor() {
    const g = (id) => $id(id);
    this.el = {
      hud: g('hud'), loading: g('loading'), loadFill: g('load-fill'), loadPct: g('load-pct'), loadText: g('load-text'), loadSteps: g('load-steps'),
      fxLayer: g('fx-layer'), vignette: g('vignette-base'), hurtVig: g('hurt-vignette'), lowVig: g('lowhp-vignette'), hitFlash: g('hit-flash'), coldStart: g('cold-start'),
      menu: g('menu'), panelState: g('panel-state'), btnStart: g('btn-start'), btnRestart: g('btn-restart'), btnFull: g('btn-fullscreen'),
      quality: g('quality-select'), sensVal: g('sens-val'), sensRange: g('sens-range'), menuNote: g('menu-note'),
      lockHint: g('lock-hint'), freeNote: g('freelook-note'),
      soundBtn: g('hud-sound'), soundToggle: g('sound-toggle'), soundToggleTxt: g('sound-toggle-txt'), volRange: g('vol-range'), volVal: g('vol-val'),
      waveNum: g('wave-num'), enemyLeft: g('enemy-left'), threatLine: g('threat-line'),
      score: g('score-num'), kills: g('kills-num'), headshots: g('headshots-num'), fps: g('fps'),
      waveBanner: g('wave-banner'), streakToast: g('streak-toast'), killFeed: g('kill-feed'), dmgInd: g('dmg-indicators'),
      crosshair: g('crosshair'), hitmarker: g('hitmarker'), scorePopups: g('score-popups'),
      grenadeWarn: g('grenade-warn'), reloadHint: g('reload-hint'),
      hpNum: g('hp-num'), hpGhost: g('hp-ghost'), hpFill: g('hp-fill'), nadeNum: g('nade-num'), streakBox: g('streak-box'), streakNum: g('streak-num'), regenTag: g('regen-tag'),
      arty: g('artillery-status'), artyBar: g('artillery-bar'),
      weaponSlots: g('weapon-slots'), wpnName: g('wpn-name'), wpnMode: g('wpn-mode'), ammoMag: g('ammo-mag'), ammoRes: g('ammo-res'), ammoFill: g('ammo-track-fill'),
      scope: g('scope-overlay'),
      death: g('death-overlay'), dsWave: g('ds-wave'), dsKills: g('ds-kills'), dsScore: g('ds-score'), dsTime: g('ds-time'), btnRespawn: g('btn-respawn'),
      settleFlags: g('settle-flags'), dsRecord: g('ds-record'), dsBest: g('ds-best'), bestLine: g('best-line'),
    };
    this.t = 0;
    this.dmgPool = [];
    for (let i = 0; i < 6; i++) { const d = document.createElement('div'); d.className = 'dmg-ind'; this.el.dmgInd.appendChild(d); this.dmgPool.push({ el: d, life: 0 }); }
    this.slots = [];
    this.lastHint = ''; this.lastReloadShow = null; this.lastHp = -1; this.lastAmmoKey = '';
    this.waveBannerT = 0; this.streakT = 0; this.hitT = 0; this.hitKind = '';
    this.hurt = 0; this.flash = 0; this.lowHpK = 0; this.deadK = 0;
    this._fpsAcc = 0; this._fpsN = 0; this._fpsT = 0;
    this.freeLook = false;
    this.sound = { vol: 0.85, muted: false };
    this.best = null;
  }

  /* ---------- 加载进度 ---------- */
  setLoad(stepKey, pct, text) {
    const e = this.el;
    e.loadFill.style.width = pct + '%'; e.loadPct.textContent = Math.round(pct) + '%';
    if (text) e.loadText.textContent = text;
    if (stepKey) {
      const order = ['tex', 'world', 'fx', 'audio', 'shader'];
      const idx = order.indexOf(stepKey);
      e.loadSteps.querySelectorAll('div').forEach((d, i) => {
        d.classList.toggle('done', i < idx); d.classList.toggle('active', i === idx);
      });
    }
  }
  finishLoad() {
    const e = this.el;
    e.loadSteps.querySelectorAll('div').forEach((d) => { d.classList.remove('active'); d.classList.add('done'); });
    e.loading.classList.add('done');
    setTimeout(() => { e.loading.style.display = 'none'; }, 750);
  }

  /* ---------- 菜单 / 覆盖层 ---------- */
  showMenu(mode) {
    /* mode: 'main' | 'pause' | 'hide' ; 'dead' 表示阵亡统计界面接管 */
    const e = this.el;
    if (mode === 'hide' || mode === 'dead') { e.menu.classList.add('hidden'); return; }
    e.menu.classList.remove('hidden');
    const paused = mode === 'pause';
    e.panelState.textContent = paused ? 'PAUSED' : 'STANDBY';
    e.btnStart.textContent = paused ? '继续游戏' : '开始游戏';
    e.btnRestart.classList.toggle('hidden', !paused);
    e.menuNote.innerHTML = paused
      ? (this.freeLook
        ? '游戏已暂停，计时与敌人行动冻结。当前为自由瞄准模式（移动鼠标转向），点击「继续游戏」继续，或重新开始本局。'
        : '游戏已暂停，计时与敌人行动冻结。点击「继续游戏」重新锁定鼠标，或重新开始本局。')
      : '建议佩戴耳机。一局制：阵亡即结算并保存本地最佳。点击「开始游戏」后鼠标将被锁定，按 <b>Esc</b> 暂停并释放鼠标。';
    this.syncSound();
    e.death.classList.remove('show');
    e.hud.classList.add('hidden');
    e.fxLayer.classList.add('hidden');
  }
  showHUD() {
    this.el.menu.classList.add('hidden');
    this.el.hud.classList.remove('hidden');
    this.el.fxLayer.classList.remove('hidden');
    this.el.lockHint.classList.add('hidden');
  }
  showLockHint(on) { this.el.lockHint.classList.toggle('hidden', !on || this.freeLook); }
  /* 自由瞄准回退模式（当前环境无法锁定鼠标）：显示顶部提示条 */
  setFreeLook(on) {
    this.freeLook = !!on;
    this.el.freeNote.classList.toggle('hidden', !on);
    document.body.classList.toggle('freelook', !!on);
    if (on) this.el.lockHint.classList.add('hidden');
  }
  /* 同步静音按钮 / 音量滑块到当前音频设置 */
  syncSound(vol, muted) {
    if (vol !== undefined) this.sound.vol = vol;
    if (muted !== undefined) this.sound.muted = !!muted;
    const e = this.el, v = this.sound.vol, m = this.sound.muted;
    if (e.volRange && document.activeElement !== e.volRange) e.volRange.value = String(Math.round(v * 100));
    if (e.volVal) e.volVal.textContent = m ? '静音' : String(Math.round(v * 100));
    const label = m ? '已静音' : '声音开启';
    if (e.soundBtn) { e.soundBtn.classList.toggle('muted', m); e.soundBtn.setAttribute('aria-pressed', m ? 'true' : 'false'); e.soundBtn.title = m ? '已静音 · 点击或按 M 恢复声音' : '声音已开启 · 点击或按 M 静音'; }
    if (e.soundToggle) { e.soundToggle.classList.toggle('muted', m); e.soundToggle.setAttribute('aria-pressed', m ? 'true' : 'false'); }
    if (e.soundToggleTxt) e.soundToggleTxt.textContent = label;
  }

  /* ---------- 波次 / 得分 ---------- */
  setWave(num, left) {
    this.el.waveNum.textContent = String(num).padStart(2, '0');
    this.el.enemyLeft.innerHTML = `剩余敌人 <b>${left}</b>`;
  }
  setThreat(level, area) {
    const map = { low: ['低', 'var(--green)'], mid: ['中', 'var(--amber)'], high: ['高', 'var(--amber-hot)'], extreme: ['极高', 'var(--red)'] };
    const [txt, col] = map[level] || map.low;
    this.el.threatLine.innerHTML = `威胁等级 <b style="color:${col}">${txt}</b> · 区域 ${area}`;
  }
  setScore(score, kills, headshots) {
    this.el.score.textContent = score.toLocaleString('en-US');
    this.el.kills.textContent = kills; this.el.headshots.textContent = headshots;
  }
  showWaveBanner(sub, title, desc, dur = 3.4) {
    const e = this.el.waveBanner;
    e.querySelector('.wb-sub').textContent = sub; e.querySelector('.wb-title').textContent = title; e.querySelector('.wb-desc').textContent = desc;
    e.classList.add('show'); this.waveBannerT = dur;
  }
  showStreak(title, desc, dur = 2.6) {
    const e = this.el.streakToast;
    e.querySelector('.st-v').textContent = title; e.querySelector('.st-d').textContent = desc;
    e.classList.add('show'); this.streakT = dur;
  }

  /* ---------- 生命 / 手雷 / 连杀 ---------- */
  setHP(hp, max, regening, invuln) {
    const pct = Math.max(0, Math.min(100, (hp / max) * 100));
    this.el.hpFill.style.width = pct + '%';
    this.el.hpGhost.style.width = pct + '%';
    const num = Math.ceil(hp);
    if (num !== this.lastHp) { this.el.hpNum.textContent = num; this.lastHp = num; }
    this.el.hpFill.classList.toggle('low', hp <= max * 0.32);
    this.el.hpNum.style.color = hp <= max * 0.32 ? 'var(--red)' : '';
    this.el.regenTag.classList.toggle('show', !!regening);
    this.lowHpK = Math.max(0, 1 - hp / (max * 0.45));
  }
  setNades(n) { this.el.nadeNum.textContent = n; }
  setStreak(n) { this.el.streakNum.textContent = n; this.el.streakBox.classList.toggle('hot', n >= 3); }

  /* ---------- 武器 / 弹药 ---------- */
  buildWeaponSlots(defs) {
    this.el.weaponSlots.innerHTML = '';
    this.slots = defs.map((d, i) => {
      const s = document.createElement('div'); s.className = 'wslot';
      s.innerHTML = `<span class="num">${i + 1}</span><span>${d.name}</span>`;
      this.el.weaponSlots.appendChild(s); return s;
    });
  }
  setAmmo(hd, curIdx, slotsState) {
    const key = hd.name + '|' + hd.mag + '|' + hd.reserve + '|' + hd.low + '|' + curIdx + '|' + slotsState.map((s) => s.mag + ':' + s.res).join(',');
    if (key === this.lastAmmoKey) return; this.lastAmmoKey = key;
    this.el.wpnName.textContent = hd.name; this.el.wpnMode.textContent = hd.mode;
    this.el.ammoMag.textContent = hd.mag; this.el.ammoRes.textContent = hd.reserve;
    this.el.ammoMag.classList.toggle('low', hd.low);
    this.el.ammoFill.style.width = Math.max(0, Math.min(100, (hd.mag / hd.magCap) * 100)) + '%';
    this.el.ammoFill.classList.toggle('low', hd.low);
    this.slots.forEach((s, i) => {
      s.classList.toggle('active', i === curIdx);
      s.classList.toggle('empty', slotsState[i].mag + slotsState[i].res === 0);
    });
  }

  /* ---------- 准星 / 命中 / 受击 ---------- */
  setCrosshair(spreadDeg, hide, fovDeg) {
    const ch = this.el.crosshair;
    ch.classList.toggle('ads', !!hide);
    if (hide) return;
    // 把角度扩散映射为屏幕像素： gap ≈ tan(deg/2) / tan(fov/2) * 半屏高
    const half = window.innerHeight * 0.5;
    const px = Math.tan((spreadDeg * Math.PI) / 360) / Math.tan((fovDeg * Math.PI) / 360) * half;
    const gap = Math.max(3, Math.min(70, px));
    ch.style.setProperty('--gap', gap.toFixed(1) + 'px');
    ch.style.setProperty('--len', (gap > 26 ? 6 : 8) + 'px');
  }
  showHitmarker(kind) {
    const e = this.el.hitmarker;
    e.classList.remove('head', 'kill'); e.classList.add('show');
    if (kind === 'head') e.classList.add('head');
    else if (kind === 'kill') e.classList.add('kill');
    this.hitT = kind === 'kill' ? 0.32 : 0.18;
  }
  damageFrom(angleRad) {
    let slot = this.dmgPool.find((d) => d.life <= 0) || this.dmgPool.reduce((a, b) => (a.life < b.life ? a : b), this.dmgPool[0]);
    slot.life = 1.1;
    slot.el.style.setProperty('--rot', (angleRad * 180 / Math.PI).toFixed(1) + 'deg');
    slot.el.style.opacity = '1';
  }
  setScope(on) { this.el.scope.classList.toggle('hidden', !on); }
  hurtFlash(strength = 1) { this.hurt = Math.min(1, this.hurt + 0.55 * strength); }
  hitFlash(strength = 1) { this.flash = Math.min(1, this.flash + 0.5 * strength); }

  /* ---------- 击杀信息流 / 得分飘字 ---------- */
  killFeed(victim, how, bonus, cls = '') {
    const box = this.el.killFeed;
    const item = document.createElement('div'); item.className = 'kf-item ' + cls;
    item.innerHTML = `<span class="kf-victim">${victim}</span><span class="kf-how">${how}</span><span class="kf-bonus">+${bonus}</span>`;
    box.appendChild(item);
    while (box.children.length > 6) box.removeChild(box.firstChild);
    setTimeout(() => { item.classList.add('fade'); setTimeout(() => item.remove(), 520); }, 3200);
  }
  scorePopup(x, y, text, cls = '') {
    const box = this.el.scorePopups;
    while (box.children.length > 22) box.removeChild(box.firstChild);
    const d = document.createElement('div'); d.className = 'spop ' + cls;
    d.textContent = text; d.style.left = x.toFixed(0) + 'px'; d.style.top = y.toFixed(0) + 'px';
    box.appendChild(d);
    setTimeout(() => d.remove(), 1200);
  }

  /* ---------- 提示 ---------- */
  setReloadHint(show, text, warn) {
    const e = this.el.reloadHint;
    if (show) {
      if (text !== this.lastHint) { e.textContent = text; this.lastHint = text; }
      e.classList.toggle('warn', !!warn); e.classList.add('show');
    } else e.classList.remove('show', 'warn');
  }
  setGrenadeWarn(on) { this.el.grenadeWarn.classList.toggle('show', !!on); }
  setArtillery(on, progress) {
    this.el.arty.classList.toggle('show', !!on);
    if (on) this.el.artyBar.style.width = Math.max(0, Math.min(100, progress * 100)).toFixed(1) + '%';
  }

  /* ---------- 阵亡 ---------- */
  showDeath(on) {
    this.el.death.classList.toggle('show', !!on);
    if (on) { this.el.menu.classList.add('hidden'); this.el.hud.classList.add('hidden'); this.el.scope.classList.add('hidden'); }
  }
  setDeathStats(st) {
    this.el.dsWave.textContent = st.wave; this.el.dsKills.textContent = st.kills; this.el.dsScore.textContent = st.score.toLocaleString('en-US');
    const m = Math.floor(st.time / 60), s = Math.floor(st.time % 60);
    this.el.dsTime.textContent = `${m}:${String(s).padStart(2, '0')}`;
  }
  /* 一局制结算：面板在倒地镜头播完后才显示；新纪录标红，并显示本地最佳 */
  setSettlement(st) {
    const e = this.el;
    e.dsWave.textContent = st.wave; e.dsKills.textContent = st.kills; e.dsScore.textContent = st.score.toLocaleString('en-US');
    const m = Math.floor(st.time / 60), s = Math.floor(st.time % 60);
    e.dsTime.textContent = `${m}:${String(s).padStart(2, '0')}`;
    e.settleFlags.textContent = `本局结束 · 爆头 ${st.headshots} · 最高连杀 ${st.maxStreak}`;
    const r = st.record || {}, tags = [];
    if (r.score) tags.push('最高分');
    if (r.wave) tags.push('最高波次');
    if (r.kills) tags.push('最多击杀');
    e.dsRecord.textContent = tags.length ? '★ 新纪录 · ' + tags.join(' · ') : '';
    e.dsRecord.classList.toggle('new', tags.length > 0);
    const b = st.best;
    e.dsBest.innerHTML = b && b.score > 0
      ? `本地最佳 <b>${b.score.toLocaleString('en-US')}</b> 分 · 第 <b>${b.wave}</b> 波 · 击杀 <b>${b.kills}</b> · 爆头 <b>${b.headshots || 0}</b>`
      : '本地最佳 · 暂无记录';
    this.best = b || null;
    this.renderBestLine();
  }
  /* 主菜单里的历史最佳一行 */
  setBest(best) { this.best = best || null; this.renderBestLine(); }
  renderBestLine() {
    const e = this.el.bestLine, b = this.best;
    if (!e) return;
    const has = !!(b && b.score > 0);
    e.classList.toggle('has', has);
    e.innerHTML = has
      ? `本地最佳 · <b>${b.score.toLocaleString('en-US')}</b> 分 · 第 <b>${b.wave}</b> 波 · 击杀 <b>${b.kills}</b>`
      : '本地最佳 · 暂无记录';
  }

  /* ---------- 每帧刷新（轻量状态机） ---------- */
  update(dt) {
    this.t += dt;
    const e = this.el;
    if (this.waveBannerT > 0) { this.waveBannerT -= dt; if (this.waveBannerT <= 0) e.waveBanner.classList.remove('show'); }
    if (this.streakT > 0) { this.streakT -= dt; if (this.streakT <= 0) e.streakToast.classList.remove('show'); }
    if (this.hitT > 0) { this.hitT -= dt; if (this.hitT <= 0) e.hitmarker.classList.remove('show', 'head', 'kill'); }
    for (const d of this.dmgPool) {
      if (d.life > 0) { d.life -= dt; if (d.life <= 0.4) d.el.style.opacity = '0'; }
    }
    // 受伤红晕 / 低血量去饱和 / 闪白
    this.hurt = Math.max(0, this.hurt - dt * 1.9); this.flash = Math.max(0, this.flash - dt * 4.5);
    const lowVig = Math.max(this.lowHpK * 0.85, this.deadK * 0.5);
    e.hurtVig.style.opacity = this.hurt.toFixed(3);
    e.lowVig.style.opacity = lowVig.toFixed(3);
    e.hitFlash.style.opacity = this.flash.toFixed(3);
  }
  tickFps(fps) {
    this.el.fps.firstElementChild.textContent = Math.round(fps);
  }
}
