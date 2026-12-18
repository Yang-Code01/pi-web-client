/* ============================================================
   09 · 玩家：移动 / 视角 / 后坐力 / 镜头晃动 / 生命与恢复
   ============================================================ */
class Player {
  constructor(camera) {
    this.camera = camera;
    this.pos = new THREE.Vector3(4, 0.05, 8);
    this.vel = new THREE.Vector3();
    this.yaw = -0.5; this.pitch = 0;
    this.radius = 0.38; this.height = 1.75; this.eyeH = 1.62; this.eyeHCur = 1.62;
    this.crouching = false; this.crouchT = 0; this.sprinting = false; this.grounded = true;
    this.maxHp = 100; this.hp = 100; this.alive = true; this.deadT = 0; this.invuln = 0;
    this.regenDelay = 0; this.regening = false;
    this.kickP = 0; this.kickY = 0; this.kickVP = 0; this.kickVY = 0;
    this.shakeAmp = 0; this.shakeT = 0;
    this.bobPhase = 0; this.stepDist = 0; this.speedNow = 0;
    this.mouseAccX = 0; this.mouseAccY = 0;
    this.adsT = 0; this.adsFov = 76;
    this.deadRoll = 0; this.deadDrop = 0;
    this.keys = new Set();
    this.jumpBuf = 0; this._jumpHeld = false;
    this.baseFov = 76;
    this.landCount = 0;
    this._fwd = new THREE.Vector3();
  }

  resetAt(x, z, yaw = 0) {
    this.pos.set(x, groundY(x, z) + 0.02, z);
    this.vel.set(0, 0, 0); this.vel._grounded = true;
    this.yaw = yaw; this.pitch = 0; this.kickP = this.kickY = this.kickVP = this.kickVY = 0;
    this.hp = this.maxHp; this.alive = true; this.deadT = 0; this.invuln = 3.0; this.regenDelay = 99; this.regening = false;
    this.deadRoll = 0; this.deadDrop = 0; this.shakeAmp = 0; this.crouching = false; this.crouchT = 0;
  }

  /* 鼠标视角（像素增量） */
  look(dx, dy, sens) {
    if (!this.alive) return;
    const zoomF = Math.tan((this.adsFov * PI) / 360) / Math.tan((this.baseFov * PI) / 360);
    const f = lerp(1, zoomF, smoothstep(0, 1, this.adsT));
    const k = 0.0021 * sens * f;
    this.yaw -= dx * k; this.pitch -= dy * k;
    this.pitch = clamp(this.pitch, -1.5, 1.5);
    this.mouseAccX += dx * k; this.mouseAccY += dy * k;
  }
  /* 后坐力冲量（度） */
  addRecoilKick(pitchDeg, yawDeg) {
    this.kickVP += pitchDeg * 24;
    this.kickVY += yawDeg * 24;
  }
  addShake(amp) { this.shakeAmp = Math.min(1.4, this.shakeAmp + amp); }

  takeDamage(amount, fromX, fromZ, cause = 'bullet') {
    if (!this.alive || this.invuln > 0 || G.game.state !== 'playing') return;
    this.hp -= amount; this.regenDelay = 4.2; this.regening = false;
    this.addShake(Math.min(0.5, amount * 0.012));
    G.game.onPlayerDamaged(amount, fromX, fromZ, cause);
    if (this.hp <= 0) { this.hp = 0; this.die(cause); }
  }
  heal(v) { if (this.alive) this.hp = Math.min(this.maxHp, this.hp + v); }

  die(cause) {
    if (!this.alive) return;
    this.alive = false; this.deadT = 0;
    this.vel.set(0, 0, 0);
    if (G.weapons) { G.weapons.setTrigger(false); G.weapons.setADS(false); G.weapons.cancelReload(); }
    G.game.onPlayerDeath(cause);
  }

  /* 复活：位置由 Game 选择（离敌人最远的出生点） */
  respawnAt(x, z, yaw) {
    this.pos.set(x, groundY(x, z) + 0.02, z);
    this.vel.set(0, 0, 0); this.vel._grounded = true;
    this.yaw = yaw; this.pitch = 0;
    this.kickP = this.kickY = this.kickVP = this.kickVY = 0; this.shakeAmp = 0;
    this.hp = this.maxHp; this.alive = true; this.deadT = 0; this.invuln = 3.2; this.regenDelay = 99;
    this.deadRoll = 0; this.deadDrop = 0; this.crouching = false; this.crouchT = 0; this.sprinting = false;
  }

  update(dt) {
    const cam = this.camera;
    const w = G.weapons;

    /* ----- 死亡：镜头倒地 ----- */
    if (!this.alive) {
      this.deadT += dt;
      this.deadDrop = damp(this.deadDrop, 1, 4.0, dt);
      const u = clamp01(this.deadDrop);
      this.deadRoll = damp(this.deadRoll, 1.05, 3.2, dt);
      const eye = lerp(1.62, 0.32, smoothstep(0, 1, u));
      cam.position.set(this.pos.x, groundY(this.pos.x, this.pos.z) + eye + Math.sin(u * PI) * 0.05, this.pos.z);
      cam.rotation.set(lerp(this.pitch, 0.16, u), this.yaw + u * 0.35, -this.deadRoll * 0.95, 'YXZ');
      if (cam.fov !== this.baseFov) { cam.fov = damp(cam.fov, this.baseFov, 6, dt); cam.updateProjectionMatrix(); }
      this.adsT = 0;
      return;
    }

    /* ----- 冷却 / 恢复 ----- */
    this.invuln = Math.max(0, this.invuln - dt);
    this.regenDelay = Math.max(0, this.regenDelay - dt);
    if (this.hp < this.maxHp && this.regenDelay <= 0) {
      this.hp = Math.min(this.maxHp, this.hp + 14 * dt); this.regening = true;
    } else this.regening = false;

    /* ----- 输入意图 ----- */
    const K = this.keys;
    const fwdIn = (K.has('KeyW') ? 1 : 0) - (K.has('KeyS') ? 1 : 0);
    const strIn = (K.has('KeyD') ? 1 : 0) - (K.has('KeyA') ? 1 : 0);
    const wantCrouch = K.has('ControlLeft') || K.has('KeyC');
    this.crouching = wantCrouch;
    this.crouchT = damp(this.crouchT, this.crouching ? 1 : 0, 11, dt);
    this.eyeHCur = lerp(1.62, 1.02, smoothstep(0, 1, this.crouchT));
    const adsBlock = w.adsHeld || w.adsT > 0.3;
    const typing = (w.state === 'reloading' || w.state === 'throwing' || w.state === 'switching');
    this.sprinting = K.has('ShiftLeft') && fwdIn > 0 && !this.crouching && !adsBlock && !typing && this.grounded;
    // 速度
    let maxSpd = this.sprinting ? 7.0 : 4.6;
    if (this.crouching) maxSpd = 2.35;
    else if (adsBlock) maxSpd = Math.min(maxSpd, 2.9);

    // 期望方向（相对 yaw）
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    let wx = -sy * fwdIn + cy * strIn, wz = -cy * fwdIn - sy * strIn;
    const wl = Math.hypot(wx, wz); if (wl > 0.001) { wx /= wl; wz /= wl; }
    const grounded = !!this.vel._grounded;

    // 水平速度：加速 / 减速
    const accel = grounded ? 46 : 9;
    const tx = wx * maxSpd, tz = wz * maxSpd;
    const ax = tx - this.vel.x, az = tz - this.vel.z;
    const al = Math.hypot(ax, az);
    if (al > 0.001) {
      const step = Math.min(al, accel * dt * (wl > 0.001 ? 1 : 1.25));
      this.vel.x += (ax / al) * step; this.vel.z += (az / al) * step;
    }

    // 跳跃
    if (K.has('Space')) { if (!this._jumpHeld) { this.jumpBuf = 0.14; this._jumpHeld = true; } }
    else this._jumpHeld = false;
    this.jumpBuf = Math.max(0, this.jumpBuf - dt);
    if (this.jumpBuf > 0 && grounded && !this.crouching) {
      this.vel.y = 7.1; this.jumpBuf = 0; this.vel._grounded = false;
      G.audio.land(0.25, true);
    }

    /* ----- 物理推进 ----- */
    const prevVy = this.vel.y;
    const wasGrounded = grounded;
    moveCharacter(this.pos, this.vel, dt, this.radius, this.height, 0.55);
    const nowGrounded = !!this.vel._grounded;
    if (!wasGrounded && nowGrounded && prevVy < -3.2) {
      const strength = clamp01((-prevVy - 2.5) / 9);
      w && w.onLand(0.3 + strength);
      this.addShake(0.08 + strength * 0.22);
      G.audio.land(0.35 + strength * 0.65, false);
    }

    /* ----- 脚步与镜头步伐 ----- */
    const hs = Math.hypot(this.vel.x, this.vel.z);
    this.speedNow = hs;
    if (nowGrounded && hs > 0.6) {
      this.bobPhase += dt * (5.0 + hs * 1.05) * (this.sprinting ? 1.18 : 1);
      this.stepDist += hs * dt;
      const stride = this.sprinting ? 2.45 : this.crouching ? 1.5 : 1.95;
      if (this.stepDist > stride) {
        this.stepDist = 0;
        const surf = groundSurface(this.pos.x, this.pos.z);
        G.audio.footstep(this.sprinting, surf, this.pos.x, this.pos.y + 0.1, this.pos.z);
        G.enemies && G.enemies.notifyNoise(this.pos.x, this.pos.y, this.pos.z, this.sprinting ? 13 : this.crouching ? 3 : 7, 'step');
      }
    } else this.stepDist = Math.min(this.stepDist, 1.5);

    /* ----- 后坐力弹簧 & 镜头晃动 ----- */
    const KK = 170, CC = 19;
    this.kickVP += (-KK * this.kickP - CC * this.kickVP) * dt; this.kickP += this.kickVP * dt;
    this.kickVY += (-KK * this.kickY - CC * this.kickVY) * dt; this.kickY += this.kickVY * dt;
    this.shakeT += dt;
    this.shakeAmp *= Math.exp(-dt * 6.5);
    const sh = this.shakeAmp;
    const shP = Math.sin(this.shakeT * 57.3) * sh * 0.05 + Math.sin(this.shakeT * 31.1 + 1.3) * sh * 0.03;
    const shY = Math.sin(this.shakeT * 43.7 + 0.6) * sh * 0.045;
    const shR = Math.sin(this.shakeT * 39.2 + 2.1) * sh * 0.035;

    /* ----- 相机 ----- */
    const adsK = smoothstep(0, 1, this.adsT);
    const bobAmp = (this.sprinting ? 0.055 : this.crouching ? 0.022 : 0.036) * clamp01(hs / 4.6) * (1 - adsK * 0.75) * (nowGrounded ? 1 : 0.25);
    const bobY = Math.sin(this.bobPhase * 2) * bobAmp;
    const bobX = Math.cos(this.bobPhase) * bobAmp * 0.55;
    const eye = this.eyeHCur + bobY;
    cam.position.set(this.pos.x + bobX * cy, this.pos.y + eye, this.pos.z - bobX * sy);
    cam.rotation.set(this.pitch + (this.kickP * PI) / 180 + shP, this.yaw + (this.kickY * PI) / 180 + shY, shR + Math.cos(this.bobPhase) * bobAmp * 0.08, 'YXZ');

    // FOV：基础 → 开镜 FOV
    const targetFov = lerp(this.baseFov, this.adsFov, adsK);
    if (Math.abs(cam.fov - targetFov) > 0.01) { cam.fov = damp(cam.fov, targetFov, 18, dt); cam.updateProjectionMatrix(); }
    this.camFov = cam.fov;
  }
}
