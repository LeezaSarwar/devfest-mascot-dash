(() => {
  'use strict';

  /* ==================== CONSTANTS & CONFIG ==================== */
  const STORAGE_KEYS = {
    BEST_SCORE: 'mascot_dash_best_score_v1',
    BEST_COINS: 'mascot_dash_best_coins_v1',
    MUTED: 'mascot_dash_muted_v1',
  };

  const GAME_STATES = {
    LANDING: 'LANDING',
    PLAYING: 'PLAYING',
    PAUSED: 'PAUSED',
    DYING: 'DYING',
    GAME_OVER: 'GAME_OVER',
  };

  const PHYSICS = {
    GRAVITY: 2350,
    APEX_GRAVITY_MULT: 0.72,
    JUMP_VELOCITY: -790,
    DOUBLE_JUMP_VELOCITY: -710,
    FAST_DROP_VELOCITY: 1120,
    MAX_FALL_SPEED: 1350,
    COYOTE_TIME: 0.085,
    JUMP_BUFFER: 0.11,
    BASE_SPEED: 375,
    MAX_SPEED: 840,
    SPEED_RAMP_PER_SEC: 9.5,
  };

  const SECTOR_SCORE_STEP = 500;
  const COIN_BASE_POINTS = 25;

  const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
  const randRange = (min, max) => min + Math.random() * (max - min);
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ==================== STORAGE MANAGER ==================== */
  class StorageManager {
    static getInt(key, fallback = 0) {
      try {
        const raw = window.localStorage.getItem(key);
        const parsed = parseInt(raw, 10);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
      } catch {
        return fallback;
      }
    }

    static setInt(key, value) {
      try {
        window.localStorage.setItem(key, String(Math.max(0, Math.floor(value))));
      } catch {
        // Ignore storage quota or private mode errors
      }
    }

    static getBool(key, fallback = false) {
      try {
        const raw = window.localStorage.getItem(key);
        if (raw === null) return fallback;
        return raw === 'true';
      } catch {
        return fallback;
      }
    }

    static setBool(key, value) {
      try {
        window.localStorage.setItem(key, value ? 'true' : 'false');
      } catch {
        // Ignore storage errors
      }
    }
  }

  /* ==================== WEB AUDIO SOUND & MUSIC ENGINE ==================== */
  class AudioManager {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.musicGain = null;
      this.sfxGain = null;
      this.muted = StorageManager.getBool(STORAGE_KEYS.MUTED, false);

      this.musicPlaying = false;
      this.musicTimerId = null;
      this.nextNoteTime = 0;
      this.stepIndex = 0;

      // Upbeat synthwave arpeggio pattern (frequencies in Hz)
      this.bassPattern = [
        110.0, 110.0, 130.81, 146.83,
        164.81, 164.81, 146.83, 130.81,
        98.0, 98.0, 110.0, 130.81,
        146.83, 164.81, 196.0, 164.81,
      ];
      this.leadPattern = [
        440.0, 0, 523.25, 659.25,
        587.33, 0, 523.25, 440.0,
        392.0, 0, 440.0, 523.25,
        587.33, 659.25, 783.99, 659.25,
      ];
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return false;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.musicGain = this.ctx.createGain();
        this.sfxGain = this.ctx.createGain();

        this.musicGain.gain.value = 0.24;
        this.sfxGain.gain.value = 0.52;
        this.masterGain.gain.value = this.muted ? 0 : 1;

        this.musicGain.connect(this.masterGain);
        this.sfxGain.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);
      }

      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return true;
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      StorageManager.setBool(STORAGE_KEYS.MUTED, this.muted);
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.02);
      }
      if (this.muted) {
        this.stopMusic();
      }
    }

    toggleMute() {
      this.setMuted(!this.muted);
      return this.muted;
    }

    startMusic() {
      if (this.muted || this.musicPlaying) return;
      if (!this.ensureContext()) return;

      this.musicPlaying = true;
      this.stepIndex = 0;
      this.nextNoteTime = this.ctx.currentTime + 0.05;

      if (this.musicTimerId !== null) {
        clearInterval(this.musicTimerId);
      }
      this.musicTimerId = window.setInterval(() => this._scheduleMusic(), 45);
    }

    stopMusic() {
      this.musicPlaying = false;
      if (this.musicTimerId !== null) {
        clearInterval(this.musicTimerId);
        this.musicTimerId = null;
      }
    }

    _scheduleMusic() {
      if (!this.musicPlaying || !this.ctx || this.muted) return;
      if (this.ctx.state === 'suspended') return;

      const stepDuration = 0.145; // ~103-104 BPM 16th/8th groove
      while (this.nextNoteTime < this.ctx.currentTime + 0.14) {
        const idx = this.stepIndex % this.bassPattern.length;
        const bassFreq = this.bassPattern[idx];
        const leadFreq = this.leadPattern[idx];

        this._playMusicTone(bassFreq, this.nextNoteTime, 0.11, 'sawtooth', 0.14, 480);
        if (leadFreq > 0 && (this.stepIndex % 2 === 0 || idx > 11)) {
          this._playMusicTone(leadFreq, this.nextNoteTime, 0.12, 'triangle', 0.11, 1800);
        }

        this.nextNoteTime += stepDuration;
        this.stepIndex += 1;
      }
    }

    _playMusicTone(freq, startTime, duration, type, volume, cutoffHz) {
      if (!this.ctx || !this.musicGain) return;
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(cutoffHz, startTime);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(volume, startTime + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.musicGain);

      osc.start(startTime);
      osc.stop(startTime + duration + 0.02);
    }

    playJump(isDouble = false) {
      if (this.muted || !this.ensureContext()) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = isDouble ? 'sine' : 'triangle';
      const startFreq = isDouble ? 360 : 230;
      const endFreq = isDouble ? 860 : 540;

      osc.frequency.setValueAtTime(startFreq, now);
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.13);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.24, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + 0.17);

      if (isDouble) {
        const shimmer = this.ctx.createOscillator();
        const shimmerGain = this.ctx.createGain();
        shimmer.type = 'triangle';
        shimmer.frequency.setValueAtTime(640, now + 0.02);
        shimmer.frequency.exponentialRampToValueAtTime(1180, now + 0.15);
        shimmerGain.gain.setValueAtTime(0.001, now + 0.02);
        shimmerGain.gain.linearRampToValueAtTime(0.14, now + 0.04);
        shimmerGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
        shimmer.connect(shimmerGain);
        shimmerGain.connect(this.sfxGain);
        shimmer.start(now + 0.02);
        shimmer.stop(now + 0.18);
      }
    }

    playDrop() {
      if (this.muted || !this.ensureContext()) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(380, now);
      osc.frequency.exponentialRampToValueAtTime(135, now + 0.1);
      gain.gain.setValueAtTime(0.16, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + 0.12);
    }

    playCoin(combo = 1) {
      if (this.muted || !this.ensureContext()) return;
      const now = this.ctx.currentTime;
      const semitoneLift = Math.min(combo - 1, 7) * 0.055;
      const base = 987.77 * (1 + semitoneLift); // B5+

      const playPing = (freq, delay, dur) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + delay);
        gain.gain.setValueAtTime(0.001, now + delay);
        gain.gain.linearRampToValueAtTime(0.22, now + delay + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
        osc.connect(gain);
        gain.connect(this.sfxGain);
        osc.start(now + delay);
        osc.stop(now + delay + dur + 0.01);
      };

      playPing(base, 0, 0.09);
      playPing(base * 1.334, 0.05, 0.14);
    }

    playSectorUp() {
      if (this.muted || !this.ensureContext()) return;
      const now = this.ctx.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, i) => {
        const t = now + i * 0.065;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.18, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        osc.connect(gain);
        gain.connect(this.sfxGain);
        osc.start(t);
        osc.stop(t + 0.2);
      });
    }

    playCrash() {
      if (this.muted || !this.ensureContext()) return;
      const now = this.ctx.currentTime;

      // Low impact punch
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(165, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.34);
      gain.gain.setValueAtTime(0.32, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + 0.38);

      // Noise burst
      const bufferSize = Math.floor(this.ctx.sampleRate * 0.22);
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i += 1) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
      }

      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(950, now);
      filter.frequency.exponentialRampToValueAtTime(140, now + 0.22);

      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.28, now);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.sfxGain);
      noise.start(now);
    }

    playClick() {
      if (this.muted || !this.ensureContext()) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(720, now);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + 0.05);
    }
  }

  /* ==================== PARTICLE & FLOATING TEXT SYSTEM ==================== */
  class ParticleSystem {
    constructor() {
      this.particles = [];
      this.rings = [];
      this.popups = [];
      this.maxParticles = 160;
    }

    clear() {
      this.particles.length = 0;
      this.rings.length = 0;
      this.popups.length = 0;
    }

    emit(x, y, count, options = {}) {
      const {
        colors = ['#00f5d4', '#4285f4'],
        speedMin = 40,
        speedMax = 180,
        angleMin = 0,
        angleMax = Math.PI * 2,
        sizeMin = 2.5,
        sizeMax = 5.5,
        lifeMin = 0.25,
        lifeMax = 0.55,
        gravity = 420,
      } = options;

      for (let i = 0; i < count; i += 1) {
        if (this.particles.length >= this.maxParticles) {
          this.particles.shift();
        }
        const angle = randRange(angleMin, angleMax);
        const speed = randRange(speedMin, speedMax);
        const life = randRange(lifeMin, lifeMax);
        this.particles.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          size: randRange(sizeMin, sizeMax),
          color: colors[Math.floor(Math.random() * colors.length)],
          life,
          maxLife: life,
          gravity,
        });
      }
    }

    emitRing(x, y, color = '#00f5d4', maxRadius = 44) {
      this.rings.push({
        x,
        y,
        radius: 8,
        maxRadius,
        color,
        life: 0.3,
        maxLife: 0.3,
      });
    }

    emitPopup(x, y, text, color = '#fbbc05') {
      this.popups.push({
        x,
        y,
        vy: -72,
        text,
        color,
        life: 0.72,
        maxLife: 0.72,
      });
    }

    update(dt, worldScrollSpeed) {
      for (let i = this.particles.length - 1; i >= 0; i -= 1) {
        const p = this.particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        p.vy += p.gravity * dt;
        p.x += (p.vx - worldScrollSpeed * 0.18) * dt;
        p.y += p.vy * dt;
      }

      for (let i = this.rings.length - 1; i >= 0; i -= 1) {
        const r = this.rings[i];
        r.life -= dt;
        if (r.life <= 0) {
          this.rings.splice(i, 1);
          continue;
        }
        const progress = 1 - r.life / r.maxLife;
        r.radius = lerp(10, r.maxRadius, progress);
      }

      for (let i = this.popups.length - 1; i >= 0; i -= 1) {
        const pop = this.popups[i];
        pop.life -= dt;
        if (pop.life <= 0) {
          this.popups.splice(i, 1);
          continue;
        }
        pop.y += pop.vy * dt;
      }
    }

    draw(ctx) {
      // Shockwave rings
      for (const r of this.rings) {
        const alpha = clamp(r.life / r.maxLife, 0, 1);
        ctx.save();
        ctx.globalAlpha = alpha * 0.85;
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(r.x, r.y, r.radius, r.radius * 0.42, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Particles
      for (const p of this.particles) {
        const alpha = clamp(p.life / p.maxLife, 0, 1);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.shadowColor = p.color;
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Floating score popups
      for (const pop of this.popups) {
        const alpha = clamp(pop.life / pop.maxLife, 0, 1);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = '700 16px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = pop.color;
        ctx.shadowColor = 'rgba(0,0,0,0.75)';
        ctx.shadowBlur = 6;
        ctx.fillText(pop.text, pop.x, pop.y);
        ctx.restore();
      }
    }
  }

  /* ==================== FUTURISTIC NEON CITY PARALLAX ==================== */
  class BackgroundRenderer {
    constructor() {
      this.time = 0;
      this.stars = Array.from({ length: 65 }, () => ({
        xRatio: Math.random(),
        yRatio: randRange(0.04, 0.56),
        size: randRange(0.8, 2.2),
        phase: randRange(0, Math.PI * 2),
        speed: randRange(1.2, 3.4),
      }));

      this.farBuildings = this._generateBuildings(18, 95, 195, 58, 96, 0.14);
      this.midBuildings = this._generateBuildings(15, 70, 155, 62, 108, 0.32);
      this.nearPillars = Array.from({ length: 8 }, (_, i) => ({
        offset: i * 260,
        hasSign: i % 2 === 0,
        signColor: ['#00f5d4', '#4285f4', '#fbbc05', '#ff3d71'][i % 4],
      }));
      this.speedLines = Array.from({ length: 14 }, () => ({
        x: Math.random() * 1400,
        yRatio: randRange(0.15, 0.78),
        len: randRange(45, 130),
        speedMult: randRange(1.3, 2.0),
      }));

      this.scrollFar = 0;
      this.scrollMid = 0;
      this.scrollNear = 0;
      this.scrollTrack = 0;
    }

    _generateBuildings(count, minH, maxH, minW, maxW, hueShift) {
      const signs = ['KHI-26', 'GDG', '<DEV/>', 'AI LAB', 'CLOUD', 'NEON'];
      const palette = ['#00f5d4', '#4285f4', '#ff3d71', '#fbbc05', '#34a853'];
      const list = [];
      let cursor = 0;
      for (let i = 0; i < count; i += 1) {
        const w = Math.round(randRange(minW, maxW));
        const h = Math.round(randRange(minH, maxH));
        const accent = palette[i % palette.length];
        list.push({
          x: cursor,
          w,
          h,
          accent,
          spire: i % 3 === 0,
          dome: i % 5 === 2,
          sign: i % 4 === 1 ? signs[i % signs.length] : null,
          rows: Math.floor((h - 24) / 16),
          cols: Math.floor((w - 16) / 14),
          hueShift,
        });
        cursor += w + Math.round(randRange(6, 18));
      }
      return { items: list, totalWidth: cursor };
    }

    update(dt, speed) {
      this.time += dt;
      this.scrollFar += speed * 0.12 * dt;
      this.scrollMid += speed * 0.28 * dt;
      this.scrollNear += speed * 0.52 * dt;
      this.scrollTrack += speed * dt;

      for (const line of this.speedLines) {
        line.x -= speed * line.speedMult * dt;
        if (line.x < -160) {
          line.x = 1400 + Math.random() * 350;
          line.yRatio = randRange(0.15, 0.78);
        }
      }
    }

    draw(ctx, width, height, groundY, speedRatio) {
      // 1. Deep cyber twilight sky gradient
      const skyGrad = ctx.createLinearGradient(0, 0, 0, groundY);
      skyGrad.addColorStop(0, '#060918');
      skyGrad.addColorStop(0.55, '#101638');
      skyGrad.addColorStop(1, '#1d1646');
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, width, groundY);

      // 2. Stars
      for (const s of this.stars) {
        const alpha = 0.35 + 0.55 * Math.sin(this.time * s.speed + s.phase);
        ctx.fillStyle = `rgba(226, 232, 240, ${alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(s.xRatio * width, s.yRatio * groundY, s.size, 0, Math.PI * 2);
        ctx.fill();
      }

      // 3. Futuristic Synthwave Moon / Holographic Horizon Orb
      const orbX = width * 0.76;
      const orbY = groundY * 0.34;
      const orbR = clamp(Math.min(width, groundY) * 0.14, 34, 68);

      const orbHalo = ctx.createRadialGradient(orbX, orbY, orbR * 0.4, orbX, orbY, orbR * 2.2);
      orbHalo.addColorStop(0, 'rgba(0, 245, 212, 0.24)');
      orbHalo.addColorStop(0.5, 'rgba(155, 93, 229, 0.12)');
      orbHalo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = orbHalo;
      ctx.beginPath();
      ctx.arc(orbX, orbY, orbR * 2.2, 0, Math.PI * 2);
      ctx.fill();

      const orbGrad = ctx.createLinearGradient(orbX, orbY - orbR, orbX, orbY + orbR);
      orbGrad.addColorStop(0, '#00f5d4');
      orbGrad.addColorStop(0.5, '#4285f4');
      orbGrad.addColorStop(1, '#ff3d71');
      ctx.save();
      ctx.globalAlpha = 0.78;
      ctx.fillStyle = orbGrad;
      ctx.beginPath();
      ctx.arc(orbX, orbY, orbR, 0, Math.PI * 2);
      ctx.fill();
      // Subtle cyber scanline slices on moon
      ctx.fillStyle = '#121536';
      for (let i = 0; i < 4; i += 1) {
        const sy = orbY + orbR * (0.12 + i * 0.2);
        ctx.fillRect(orbX - orbR, sy, orbR * 2, 2.5 + i * 1.1);
      }
      ctx.restore();

      // 4. Far Skyline Layer
      this._drawBuildingLayer(ctx, width, groundY, this.farBuildings, this.scrollFar, '#0e1635', '#17234d', false);

      // 5. Mid Skyline Layer with neon signs & windows
      this._drawBuildingLayer(ctx, width, groundY, this.midBuildings, this.scrollMid, '#121b40', '#1d2b5c', true);

      // 6. Elevated Neon Monorail / Highway Beams (Near Layer)
      const railY = groundY - 46;
      ctx.fillStyle = 'rgba(12, 18, 42, 0.85)';
      ctx.fillRect(0, railY, width, 6);
      ctx.fillStyle = 'rgba(0, 245, 212, 0.25)';
      ctx.fillRect(0, railY + 5, width, 2);

      const pillarSpan = 260 * this.nearPillars.length;
      const nearOffset = this.scrollNear % pillarSpan;
      for (const p of this.nearPillars) {
        let px = ((p.offset - nearOffset) % pillarSpan + pillarSpan) % pillarSpan - 120;
        if (px > width + 60) continue;
        ctx.fillStyle = '#11183a';
        ctx.fillRect(px, railY + 6, 14, groundY - (railY + 6));
        ctx.fillStyle = p.signColor;
        ctx.globalAlpha = 0.65;
        ctx.fillRect(px + 5, railY + 12, 4, groundY - (railY + 18));
        ctx.globalAlpha = 1;
      }

      // 7. Speed Streak Lines when moving fast
      if (speedRatio > 0.2) {
        ctx.save();
        ctx.strokeStyle = 'rgba(0, 245, 212, 0.16)';
        ctx.lineWidth = 1.5;
        for (const l of this.speedLines) {
          const lx = (l.x / 1400) * (width + 200) - 80;
          const ly = l.yRatio * groundY;
          ctx.beginPath();
          ctx.moveTo(lx, ly);
          ctx.lineTo(lx + l.len * (0.4 + speedRatio * 0.8), ly);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 8. Futuristic Ground Track & Perspective Neon Grid
      const floorH = height - groundY;
      const trackGrad = ctx.createLinearGradient(0, groundY, 0, height);
      trackGrad.addColorStop(0, '#162048');
      trackGrad.addColorStop(0.25, '#0b1029');
      trackGrad.addColorStop(1, '#050816');
      ctx.fillStyle = trackGrad;
      ctx.fillRect(0, groundY, width, floorH);

      // Perspective horizontal grid lines
      ctx.strokeStyle = 'rgba(66, 133, 244, 0.24)';
      ctx.lineWidth = 1;
      for (let i = 1; i <= 4; i += 1) {
        const y = groundY + (floorH * (i * i)) / 20;
        if (y < height) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(width, y);
          ctx.stroke();
        }
      }

      // Scrolling angled grid ticks
      const gridStep = 64;
      const trackOffset = this.scrollTrack % gridStep;
      ctx.strokeStyle = 'rgba(0, 245, 212, 0.2)';
      ctx.lineWidth = 1.5;
      for (let gx = -trackOffset; gx < width + gridStep; gx += gridStep) {
        ctx.beginPath();
        ctx.moveTo(gx, groundY + 2);
        ctx.lineTo(gx - 38, height);
        ctx.stroke();
      }

      // Glowing Cyan Track Top Rail
      ctx.save();
      ctx.shadowColor = '#00f5d4';
      ctx.shadowBlur = 14;
      ctx.fillStyle = '#00f5d4';
      ctx.fillRect(0, groundY - 2, width, 4);
      ctx.restore();

      // Secondary GDG color accent dash strip right under top rail
      const dashStep = 44;
      const dashOffset = this.scrollTrack % (dashStep * 4);
      const stripColors = ['#4285f4', '#ea4335', '#fbbc05', '#34a853'];
      for (let x = -dashOffset, idx = 0; x < width + dashStep; x += dashStep, idx += 1) {
        ctx.fillStyle = stripColors[idx % 4];
        ctx.globalAlpha = 0.72;
        ctx.fillRect(x, groundY + 5, 22, 3);
      }
      ctx.globalAlpha = 1;
    }

    _drawBuildingLayer(ctx, width, groundY, layer, scrollX, bodyColor, roofColor, drawDetails) {
      const total = layer.totalWidth;
      const offset = scrollX % total;

      for (let repeat = 0; repeat < 2; repeat += 1) {
        for (const b of layer.items) {
          const x = b.x - offset + repeat * total;
          if (x + b.w < -20 || x > width + 20) continue;

          const y = groundY - b.h;
          ctx.fillStyle = bodyColor;
          ctx.fillRect(x, y, b.w, b.h);

          // Roof trim
          ctx.fillStyle = roofColor;
          ctx.fillRect(x, y, b.w, 6);

          if (b.spire) {
            ctx.fillStyle = roofColor;
            ctx.fillRect(x + b.w * 0.5 - 2, y - 22, 4, 22);
            ctx.fillStyle = b.accent;
            ctx.beginPath();
            ctx.arc(x + b.w * 0.5, y - 24, 3, 0, Math.PI * 2);
            ctx.fill();
          } else if (b.dome) {
            ctx.fillStyle = roofColor;
            ctx.beginPath();
            ctx.arc(x + b.w * 0.5, y, b.w * 0.34, Math.PI, 0);
            ctx.fill();
          }

          if (drawDetails) {
            // Top neon edge strip
            ctx.fillStyle = b.accent;
            ctx.globalAlpha = 0.65;
            ctx.fillRect(x + 3, y + 2, b.w - 6, 2.5);
            ctx.globalAlpha = 1;

            // Glowing window grid
            for (let r = 0; r < b.rows; r += 1) {
              for (let c = 0; c < b.cols; c += 1) {
                // Deterministic pseudo-random lit windows
                if ((r * 7 + c * 13 + Math.floor(b.x)) % 3 === 0) continue;
                const wx = x + 9 + c * 14;
                const wy = y + 16 + r * 16;
                ctx.fillStyle = (r + c) % 5 === 0 ? b.accent : 'rgba(147, 197, 253, 0.22)';
                ctx.globalAlpha = (r + c) % 5 === 0 ? 0.45 : 0.7;
                ctx.fillRect(wx, wy, 7, 8);
              }
            }
            ctx.globalAlpha = 1;

            // Occasional holographic rooftop sign
            if (b.sign) {
              ctx.save();
              ctx.fillStyle = 'rgba(8, 12, 30, 0.85)';
              ctx.strokeStyle = b.accent;
              ctx.lineWidth = 1.5;
              const sw = Math.min(b.w - 8, 56);
              const sx = x + (b.w - sw) * 0.5;
              const sy = y - 22;
              ctx.fillRect(sx, sy, sw, 16);
              ctx.strokeRect(sx, sy, sw, 16);
              ctx.fillStyle = b.accent;
              ctx.font = '700 8px "JetBrains Mono", monospace';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(b.sign, sx + sw * 0.5, sy + 8.5);
              ctx.restore();
            }
          }
        }
      }
    }
  }

  /* ==================== ORIGINAL MASCOT ("KORA-BIT") ==================== */
  class Mascot {
    constructor() {
      this.x = 110;
      this.y = 0;
      this.width = 48;
      this.height = 56;
      this.vy = 0;

      this.grounded = true;
      this.jumpsUsed = 0;
      this.maxJumps = 2;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      this.fastDropping = false;

      this.runPhase = 0;
      this.blinkTimer = 2.4;
      this.isBlinking = false;
      this.scaleX = 1;
      this.scaleY = 1;
      this.tilt = 0;
      this.crashed = false;
      this.thrusterTimer = 0;
    }

    reset(groundY) {
      this.y = groundY - this.height;
      this.vy = 0;
      this.grounded = true;
      this.jumpsUsed = 0;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      this.fastDropping = false;
      this.scaleX = 1;
      this.scaleY = 1;
      this.tilt = 0;
      this.crashed = false;
      this.thrusterTimer = 0;
    }

    queueJump() {
      this.jumpBufferTimer = PHYSICS.JUMP_BUFFER;
    }

    triggerFastDrop() {
      if (!this.grounded && !this.fastDropping) {
        this.fastDropping = true;
        this.vy = Math.max(this.vy, PHYSICS.FAST_DROP_VELOCITY);
        this.scaleX = 0.82;
        this.scaleY = 1.2;
        return true;
      }
      return false;
    }

    getHitbox() {
      // Forgiving inset hitbox (~74% of visual silhouette)
      return {
        x: this.x + 8,
        y: this.y + 7,
        w: this.width - 16,
        h: this.height - 11,
      };
    }

    update(dt, groundY, speed, particles, audio, allowAudio = true) {
      this.runPhase += dt * (speed / 36);
      this.thrusterTimer = Math.max(0, this.thrusterTimer - dt);

      // Blinking animation
      this.blinkTimer -= dt;
      if (this.blinkTimer <= 0) {
        if (this.isBlinking) {
          this.isBlinking = false;
          this.blinkTimer = randRange(2.2, 4.6);
        } else {
          this.isBlinking = true;
          this.blinkTimer = 0.11;
        }
      }

      // Recover squash & stretch smoothly
      this.scaleX = lerp(this.scaleX, 1, clamp(dt * 14, 0, 1));
      this.scaleY = lerp(this.scaleY, 1, clamp(dt * 14, 0, 1));

      if (this.grounded) {
        this.coyoteTimer = PHYSICS.COYOTE_TIME;
        this.jumpsUsed = 0;
        this.fastDropping = false;
      } else {
        this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
      }

      // Consume buffered jump
      if (this.jumpBufferTimer > 0) {
        this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
        if (this.grounded || this.coyoteTimer > 0) {
          this._performJump(false, particles, audio, allowAudio);
        } else if (this.jumpsUsed < this.maxJumps) {
          this._performJump(true, particles, audio, allowAudio);
        }
      }

      // Vertical physics
      if (!this.grounded) {
        const nearApex = Math.abs(this.vy) < 160 && !this.fastDropping;
        const grav = PHYSICS.GRAVITY * (nearApex ? PHYSICS.APEX_GRAVITY_MULT : 1);
        this.vy = Math.min(PHYSICS.MAX_FALL_SPEED, this.vy + grav * dt);
        this.y += this.vy * dt;

        // Subtle air lean
        this.tilt = clamp(this.vy * 0.00028, -0.22, 0.24);
      } else {
        this.tilt = lerp(this.tilt, 0.06, clamp(dt * 12, 0, 1));
        // Subtle running dust sparks
        if (Math.random() < dt * 16) {
          particles.emit(this.x + 10, groundY - 2, 1, {
            colors: ['#00f5d4', '#4285f4'],
            speedMin: 20,
            speedMax: 75,
            angleMin: Math.PI * 0.85,
            angleMax: Math.PI * 1.15,
            sizeMin: 1.5,
            sizeMax: 3.2,
            lifeMin: 0.16,
            lifeMax: 0.3,
            gravity: 120,
          });
        }
      }

      // Landing collision with track
      if (this.y + this.height >= groundY) {
        const wasAirborne = !this.grounded && this.vy > 180;
        this.y = groundY - this.height;
        this.vy = 0;
        this.grounded = true;
        this.fastDropping = false;

        if (wasAirborne) {
          this.scaleX = 1.2;
          this.scaleY = 0.82;
          particles.emit(this.x + this.width * 0.5, groundY - 2, 7, {
            colors: ['#00f5d4', '#93c5fd'],
            speedMin: 40,
            speedMax: 135,
            angleMin: Math.PI * 1.05,
            angleMax: Math.PI * 1.95,
            sizeMin: 2,
            sizeMax: 4,
            lifeMin: 0.18,
            lifeMax: 0.34,
            gravity: 340,
          });
        }
      }
    }

    _performJump(isDouble, particles, audio, allowAudio) {
      this.grounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      this.fastDropping = false;
      this.jumpsUsed = isDouble ? 2 : 1;
      this.vy = isDouble ? PHYSICS.DOUBLE_JUMP_VELOCITY : PHYSICS.JUMP_VELOCITY;
      this.scaleX = 0.84;
      this.scaleY = 1.18;
      this.thrusterTimer = 0.24;

      if (allowAudio) {
        audio.playJump(isDouble);
      }

      if (isDouble) {
        particles.emitRing(this.x + this.width * 0.5, this.y + this.height - 4, '#fbbc05', 46);
        particles.emit(this.x + this.width * 0.5, this.y + this.height - 4, 14, {
          colors: ['#00f5d4', '#fbbc05', '#ffffff'],
          speedMin: 70,
          speedMax: 210,
          angleMin: Math.PI * 0.1,
          angleMax: Math.PI * 0.9,
          sizeMin: 2.5,
          sizeMax: 5,
          lifeMin: 0.22,
          lifeMax: 0.44,
          gravity: 260,
        });
      } else {
        particles.emit(this.x + this.width * 0.45, this.y + this.height - 2, 8, {
          colors: ['#00f5d4', '#4285f4'],
          speedMin: 45,
          speedMax: 140,
          angleMin: Math.PI * 1.1,
          angleMax: Math.PI * 1.9,
          sizeMin: 2,
          sizeMax: 4,
          lifeMin: 0.2,
          lifeMax: 0.36,
          gravity: 320,
        });
      }
    }

    draw(ctx, groundY) {
      const cx = this.x + this.width * 0.5;
      const bottomY = this.y + this.height;

      // Ground shadow (shrinks as mascot jumps higher)
      const heightAboveGround = Math.max(0, groundY - bottomY);
      const shadowScale = clamp(1 - heightAboveGround / 220, 0.32, 1);
      ctx.save();
      ctx.fillStyle = `rgba(0, 245, 212, ${0.26 * shadowScale})`;
      ctx.beginPath();
      ctx.ellipse(cx, groundY + 2, 22 * shadowScale, 5.5 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(cx, bottomY);
      ctx.rotate(this.tilt);
      ctx.scale(this.scaleX, this.scaleY);
      ctx.translate(-this.width * 0.5, -this.height);

      // 1. Dynamic Trailing Neon Scarf
      const scarfWave = Math.sin(this.runPhase * 1.4) * 4 + clamp(this.vy * 0.015, -10, 12);
      ctx.save();
      ctx.fillStyle = '#ea4335';
      ctx.shadowColor = 'rgba(234, 67, 53, 0.5)';
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.moveTo(10, 28);
      ctx.quadraticCurveTo(-12, 26 + scarfWave * 0.5, -22, 32 + scarfWave);
      ctx.quadraticCurveTo(-14, 41 + scarfWave * 0.7, 10, 36);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // 2. Thruster flame when boosting
      if (this.thrusterTimer > 0 && !this.grounded) {
        const flameH = 12 + Math.random() * 9;
        const flameGrad = ctx.createLinearGradient(24, 48, 24, 48 + flameH);
        flameGrad.addColorStop(0, '#ffffff');
        flameGrad.addColorStop(0.4, '#00f5d4');
        flameGrad.addColorStop(1, 'rgba(66, 133, 244, 0)');
        ctx.fillStyle = flameGrad;
        ctx.beginPath();
        ctx.moveTo(15, 48);
        ctx.lineTo(24, 48 + flameH);
        ctx.lineTo(33, 48);
        ctx.closePath();
        ctx.fill();
      }

      // 3. Running Feet (Elliptical stride when grounded, tucked when jumping)
      const stride = this.grounded ? Math.sin(this.runPhase * 1.6) : 0.4;
      const liftA = this.grounded ? Math.max(0, -Math.cos(this.runPhase * 1.6)) * 5 : 4;
      const liftB = this.grounded ? Math.max(0, Math.cos(this.runPhase * 1.6)) * 5 : 2;

      // Back foot (Amber)
      this._drawRoundedRect(ctx, 11 - stride * 7, 45 - liftB, 13, 10, 5, '#fbbc05');
      // Front foot (Emerald Green)
      this._drawRoundedRect(ctx, 25 + stride * 7, 45 - liftA, 13, 10, 5, '#34a853');

      // 4. Dual Glowing Antennae
      const antBob = this.grounded ? Math.sin(this.runPhase * 3.2) * 1.6 : -2;
      ctx.strokeStyle = '#00f5d4';
      ctx.lineWidth = 2.8;
      ctx.lineCap = 'round';

      // Left antenna
      ctx.beginPath();
      ctx.moveTo(15, 11);
      ctx.lineTo(10, 2 + antBob);
      ctx.stroke();
      ctx.fillStyle = '#fbbc05';
      ctx.beginPath();
      ctx.arc(9.5, 1.5 + antBob, 3.2, 0, Math.PI * 2);
      ctx.fill();

      // Right antenna
      ctx.beginPath();
      ctx.moveTo(33, 11);
      ctx.lineTo(38, 2 - antBob * 0.6);
      ctx.stroke();
      ctx.fillStyle = '#ea4335';
      ctx.beginPath();
      ctx.arc(38.5, 1.5 - antBob * 0.6, 3.2, 0, Math.PI * 2);
      ctx.fill();

      // 5. Main Chibi Capsule Body
      const bodyGrad = ctx.createLinearGradient(4, 8, 44, 48);
      bodyGrad.addColorStop(0, '#4285f4');
      bodyGrad.addColorStop(0.58, '#2563eb');
      bodyGrad.addColorStop(1, '#00f5d4');
      ctx.save();
      ctx.shadowColor = 'rgba(0, 245, 212, 0.35)';
      ctx.shadowBlur = 12;
      this._drawRoundedRect(ctx, 4, 8, 40, 39, 16, bodyGrad);
      ctx.restore();

      // Specular rim highlight
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(13, 12);
      ctx.lineTo(35, 12);
      ctx.stroke();

      // 6. Cyber Visor
      this._drawRoundedRect(ctx, 10, 17, 30, 18, 8, '#090e1c', '#00f5d4', 1.8);

      // 7. Expressive Visor Eyes
      ctx.strokeStyle = this.crashed ? '#ff3d71' : '#00f5d4';
      ctx.fillStyle = this.crashed ? '#ff3d71' : '#00f5d4';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';

      if (this.crashed) {
        // Dizzy X X eyes
        [18, 31].forEach((ex) => {
          ctx.beginPath();
          ctx.moveTo(ex - 3, 23);
          ctx.lineTo(ex + 3, 29);
          ctx.moveTo(ex + 3, 23);
          ctx.lineTo(ex - 3, 29);
          ctx.stroke();
        });
      } else if (this.isBlinking) {
        ctx.beginPath();
        ctx.moveTo(15, 26);
        ctx.lineTo(21, 26);
        ctx.moveTo(28, 26);
        ctx.lineTo(34, 26);
        ctx.stroke();
      } else if (!this.grounded && this.vy < -100) {
        // Joyful ^ ^ jump eyes
        ctx.beginPath();
        ctx.arc(18, 27, 3.2, Math.PI * 1.1, Math.PI * 1.9);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(31, 27, 3.2, Math.PI * 1.1, Math.PI * 1.9);
        ctx.stroke();
      } else if (this.fastDropping) {
        // Focused drop eyes
        ctx.beginPath();
        ctx.moveTo(15, 24);
        ctx.lineTo(21, 26.5);
        ctx.lineTo(15, 28.5);
        ctx.moveTo(34, 24);
        ctx.lineTo(28, 26.5);
        ctx.lineTo(34, 28.5);
        ctx.stroke();
      } else {
        // Crisp glowing arcade eyes
        this._drawRoundedRect(ctx, 16, 22, 4.5, 7.5, 2.2, '#00f5d4');
        this._drawRoundedRect(ctx, 29, 22, 4.5, 7.5, 2.2, '#00f5d4');
      }

      // Cute cheek LEDs
      ctx.fillStyle = '#fbbc05';
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.arc(13.5, 30.5, 1.6, 0, Math.PI * 2);
      ctx.arc(36, 30.5, 1.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.restore();
    }

    _drawRoundedRect(ctx, x, y, w, h, r, fill, stroke = null, lineWidth = 1) {
      const radius = Math.min(r, w * 0.5, h * 0.5);
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.lineTo(x + w - radius, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
      ctx.lineTo(x + w, y + h - radius);
      ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
      ctx.lineTo(x + radius, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
      ctx.lineTo(x, y + radius);
      ctx.quadraticCurveTo(x, y, x + radius, y);
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      }
    }
  }

  /* ==================== OBSTACLES & COLLECTIBLE COINS ==================== */
  class EntityManager {
    constructor() {
      this.obstacles = [];
      this.coins = [];
      this.spawnTimer = 1.1;
      this.coinPatternTimer = 0.6;
      this.animTime = 0;
    }

    clear() {
      this.obstacles.length = 0;
      this.coins.length = 0;
      this.spawnTimer = 0.95;
      this.coinPatternTimer = 0.5;
    }

    update(dt, speed, worldWidth, groundY, score, mascot) {
      this.animTime += dt;

      // Move obstacles
      for (let i = this.obstacles.length - 1; i >= 0; i -= 1) {
        const ob = this.obstacles[i];
        ob.x -= speed * dt;
        if (ob.type === 'drone') {
          ob.y = ob.baseY + Math.sin(this.animTime * 4.5 + ob.phase) * 7;
        }
        if (ob.x + ob.w < -80) {
          this.obstacles.splice(i, 1);
        }
      }

      // Move & animate coins (with gentle close-range magnet pull)
      const mx = mascot.x + mascot.width * 0.5;
      const my = mascot.y + mascot.height * 0.5;
      for (let i = this.coins.length - 1; i >= 0; i -= 1) {
        const c = this.coins[i];
        c.x -= speed * dt;
        c.phase += dt * 5.2;
        const bobY = c.baseY + Math.sin(c.phase) * 4.5;

        const dx = mx - c.x;
        const dy = my - bobY;
        const dist = Math.hypot(dx, dy);
        if (dist < 62 && dist > 1) {
          c.x += (dx / dist) * 240 * dt;
          c.baseY += (dy / dist) * 240 * dt;
        }
        c.renderY = c.baseY + Math.sin(c.phase) * 4.5;

        if (c.x < -50) {
          this.coins.splice(i, 1);
        }
      }

      // Spawn obstacles & guided coin arcs
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        this._spawnPattern(worldWidth, groundY, speed, score);
      }

      this.coinPatternTimer -= dt;
      if (this.coinPatternTimer <= 0) {
        this._trySpawnStandaloneCoins(worldWidth, groundY, speed);
      }
    }

    _spawnPattern(worldWidth, groundY, speed, score) {
      const spawnX = worldWidth + 50;
      const pool = ['barrier_low', 'spikes'];
      if (score >= 140) pool.push('barrier_tall');
      if (score >= 280) pool.push('drone');
      if (score >= 480) pool.push('double_pylon');

      const type = pool[Math.floor(Math.random() * pool.length)];
      let ob;

      if (type === 'barrier_low') {
        ob = { type, x: spawnX, y: groundY - 50, w: 34, h: 50, color: '#ff3d71' };
      } else if (type === 'barrier_tall') {
        ob = { type, x: spawnX, y: groundY - 76, w: 36, h: 76, color: '#ff3d71' };
      } else if (type === 'spikes') {
        ob = { type, x: spawnX, y: groundY - 36, w: 62, h: 36, color: '#fb923c' };
      } else if (type === 'double_pylon') {
        ob = { type, x: spawnX, y: groundY - 48, w: 68, h: 48, color: '#e879f9' };
      } else {
        const hoverHeight = Math.random() < 0.55 ? 78 : 54;
        const baseY = groundY - hoverHeight - 34;
        ob = {
          type: 'drone',
          x: spawnX,
          y: baseY,
          baseY,
          w: 52,
          h: 34,
          color: '#ff3d71',
          phase: Math.random() * Math.PI * 2,
        };
      }

      this.obstacles.push(ob);

      // 65% chance to spawn a rewarding coin arc over the obstacle
      if (Math.random() < 0.68) {
        const arcPeak = type === 'barrier_tall' || type === 'drone' ? 128 : 96;
        const centerX = ob.x + ob.w * 0.5;
        const count = 3;
        for (let i = 0; i < count; i += 1) {
          const offset = (i - 1) * 34;
          const heightFactor = i === 1 ? 1 : 0.72;
          this.coins.push({
            x: centerX + offset,
            baseY: groundY - arcPeak * heightFactor,
            renderY: groundY - arcPeak * heightFactor,
            r: 12,
            phase: i * 0.6,
          });
        }
      }

      // Compute fair next spawn interval based on current speed
      const speedNorm = clamp((speed - PHYSICS.BASE_SPEED) / (PHYSICS.MAX_SPEED - PHYSICS.BASE_SPEED), 0, 1);
      const minGapTime = lerp(0.95, 0.58, speedNorm);
      const maxGapTime = lerp(1.55, 0.96, speedNorm);
      this.spawnTimer = randRange(minGapTime, maxGapTime) + ob.w / speed;
    }

    _trySpawnStandaloneCoins(worldWidth, groundY, speed) {
      this.coinPatternTimer = randRange(1.4, 2.5);
      const spawnX = worldWidth + 60;
      // Avoid overlapping with any recent obstacle
      for (const ob of this.obstacles) {
        if (Math.abs(ob.x - spawnX) < 120) return;
      }

      const highLine = Math.random() < 0.4;
      const baseY = highLine ? groundY - 122 : groundY - 28;
      const count = Math.floor(randRange(3, 6));
      for (let i = 0; i < count; i += 1) {
        const cx = spawnX + i * 34;
        this.coins.push({
          x: cx,
          baseY,
          renderY: baseY,
          r: 12,
          phase: i * 0.45,
        });
      }
      // Keep minimum spacing before next standalone batch
      this.coinPatternTimer = Math.max(this.coinPatternTimer, (count * 34) / speed + 0.8);
    }

    checkObstacleCollision(mascotBox) {
      for (const ob of this.obstacles) {
        // Forgiving obstacle inset
        const padX = ob.type === 'spikes' ? 8 : 5;
        const padY = ob.type === 'spikes' ? 7 : 5;
        const ox = ob.x + padX;
        const oy = ob.y + padY;
        const ow = Math.max(8, ob.w - padX * 2);
        const oh = Math.max(8, ob.h - padY * 2);

        if (
          mascotBox.x < ox + ow &&
          mascotBox.x + mascotBox.w > ox &&
          mascotBox.y < oy + oh &&
          mascotBox.y + mascotBox.h > oy
        ) {
          return ob;
        }
      }
      return null;
    }

    collectCoins(mascotBox) {
      const collected = [];
      const mcx = mascotBox.x + mascotBox.w * 0.5;
      const mcy = mascotBox.y + mascotBox.h * 0.5;
      const mRadius = Math.max(mascotBox.w, mascotBox.h) * 0.55;

      for (let i = this.coins.length - 1; i >= 0; i -= 1) {
        const c = this.coins[i];
        const cy = c.renderY ?? c.baseY;
        const dist = Math.hypot(mcx - c.x, mcy - cy);
        if (dist <= mRadius + c.r) {
          collected.push({ x: c.x, y: cy });
          this.coins.splice(i, 1);
        }
      }
      return collected;
    }

    draw(ctx, groundY) {
      // Draw Coins
      for (const c of this.coins) {
        const cy = c.renderY ?? c.baseY;
        const spin = Math.abs(Math.cos(c.phase));
        const rx = Math.max(3, c.r * spin);

        ctx.save();
        ctx.translate(c.x, cy);

        // Outer aura
        ctx.fillStyle = 'rgba(251, 188, 5, 0.22)';
        ctx.beginPath();
        ctx.arc(0, 0, c.r + 5, 0, Math.PI * 2);
        ctx.fill();

        // Coin body
        const grad = ctx.createLinearGradient(-rx, -c.r, rx, c.r);
        grad.addColorStop(0, '#fef08a');
        grad.addColorStop(0.5, '#fbbc05');
        grad.addColorStop(1, '#d97706');
        ctx.fillStyle = grad;
        ctx.strokeStyle = '#fef9c3';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, c.r, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Inner emblem glint when facing camera
        if (spin > 0.45) {
          ctx.fillStyle = '#92400e';
          ctx.beginPath();
          ctx.moveTo(0, -5);
          ctx.lineTo(4 * spin, 0);
          ctx.lineTo(0, 5);
          ctx.lineTo(-4 * spin, 0);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // Draw Obstacles
      for (const ob of this.obstacles) {
        if (ob.type === 'spikes') {
          this._drawSpikes(ctx, ob);
        } else if (ob.type === 'drone') {
          this._drawDrone(ctx, ob, groundY);
        } else {
          this._drawBarrier(ctx, ob);
        }
      }
    }

    _drawBarrier(ctx, ob) {
      const pulse = 0.72 + 0.28 * Math.sin(this.animTime * 8);
      ctx.save();

      // Base emitter pad
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(ob.x, ob.y + ob.h - 10, ob.w, 10);
      ctx.fillStyle = ob.color;
      ctx.fillRect(ob.x + 2, ob.y + ob.h - 10, ob.w - 4, 3);

      // Glowing laser body
      ctx.shadowColor = ob.color;
      ctx.shadowBlur = 14 * pulse;
      const grad = ctx.createLinearGradient(ob.x, ob.y, ob.x + ob.w, ob.y);
      grad.addColorStop(0, '#be123c');
      grad.addColorStop(0.5, ob.color);
      grad.addColorStop(1, '#be123c');
      ctx.fillStyle = grad;
      ctx.fillRect(ob.x + 5, ob.y + 6, ob.w - 10, ob.h - 16);

      // Inner plasma core
      ctx.fillStyle = `rgba(255, 255, 255, ${(0.55 * pulse).toFixed(2)})`;
      ctx.fillRect(ob.x + ob.w * 0.5 - 3, ob.y + 8, 6, ob.h - 20);

      // Top cap
      ctx.fillStyle = '#334155';
      ctx.fillRect(ob.x + 2, ob.y, ob.w - 4, 8);
      ctx.fillStyle = '#fde047';
      ctx.fillRect(ob.x + 6, ob.y + 2, ob.w - 12, 3);

      ctx.restore();
    }

    _drawSpikes(ctx, ob) {
      const count = 3;
      const spikeW = ob.w / count;
      ctx.save();
      ctx.shadowColor = '#fb923c';
      ctx.shadowBlur = 10;

      for (let i = 0; i < count; i += 1) {
        const sx = ob.x + i * spikeW;
        const grad = ctx.createLinearGradient(sx, ob.y, sx, ob.y + ob.h);
        grad.addColorStop(0, '#fde047');
        grad.addColorStop(0.35, '#ff3d71');
        grad.addColorStop(1, '#881337');
        ctx.fillStyle = grad;

        ctx.beginPath();
        ctx.moveTo(sx + 2, ob.y + ob.h);
        ctx.lineTo(sx + spikeW * 0.5, ob.y);
        ctx.lineTo(sx + spikeW - 2, ob.y + ob.h);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    _drawDrone(ctx, ob, groundY) {
      const cx = ob.x + ob.w * 0.5;
      const cy = ob.y + ob.h * 0.5;

      ctx.save();

      // Faint scanner beam downward
      const beamGrad = ctx.createLinearGradient(cx, cy, cx, groundY);
      beamGrad.addColorStop(0, 'rgba(255, 61, 113, 0.24)');
      beamGrad.addColorStop(1, 'rgba(255, 61, 113, 0)');
      ctx.fillStyle = beamGrad;
      ctx.beginPath();
      ctx.moveTo(cx - 6, ob.y + ob.h - 4);
      ctx.lineTo(cx + 6, ob.y + ob.h - 4);
      ctx.lineTo(cx + 22, groundY);
      ctx.lineTo(cx - 22, groundY);
      ctx.closePath();
      ctx.fill();

      // Spinning thruster rotors
      const rotorW = 14 + Math.sin(this.animTime * 35) * 4;
      ctx.fillStyle = '#00f5d4';
      ctx.fillRect(ob.x + 2, ob.y + 4, rotorW, 3);
      ctx.fillRect(ob.x + ob.w - rotorW - 2, ob.y + 4, rotorW, 3);

      // Drone chassis
      ctx.shadowColor = '#ff3d71';
      ctx.shadowBlur = 12;
      ctx.fillStyle = '#1e293b';
      ctx.strokeStyle = '#ff3d71';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy + 2, ob.w * 0.46, ob.h * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Glowing scanner eye
      ctx.fillStyle = '#ff3d71';
      ctx.beginPath();
      ctx.arc(cx - 8, cy + 2, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cx - 9, cy + 0.5, 2, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  /* ==================== MAIN GAME ENGINE ==================== */
  class GameEngine {
    constructor() {
      this.canvas = document.getElementById('gameCanvas');
      this.ctx = this.canvas.getContext('2d', { alpha: false });

      this.audio = new AudioManager();
      this.particles = new ParticleSystem();
      this.background = new BackgroundRenderer();
      this.mascot = new Mascot();
      this.entities = new EntityManager();

      this.state = GAME_STATES.LANDING;
      this.rafId = null;
      this.lastTimestamp = 0;

      // Viewport & world scaling
      this.cssWidth = window.innerWidth;
      this.cssHeight = window.innerHeight;
      this.dpr = 1;
      this.worldScale = 1;
      this.worldWidth = 800;
      this.worldHeight = 600;
      this.groundY = 480;

      // Run metrics
      this.score = 0;
      this.distanceScore = 0;
      this.coinScore = 0;
      this.coins = 0;
      this.comboCount = 0;
      this.comboTimer = 0;
      this.speed = PHYSICS.BASE_SPEED;
      this.sector = 1;
      this.bestScore = StorageManager.getInt(STORAGE_KEYS.BEST_SCORE, 0);
      this.bestCoins = StorageManager.getInt(STORAGE_KEYS.BEST_COINS, 0);
      this.announcedNewBest = false;
      this.isTouchDevice = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;

      // Hit / death camera effects
      this.shakeTime = 0;
      this.shakeIntensity = 0;
      this.deathTimer = 0;
      this.gameOverReadyAt = 0;
      this.attractJumpTimer = 2.0;

      this._cacheDom();
      this._bindEvents();
      this._syncSoundButtons();
      this._updateLandingBestUI();
      this._handleResize();
      this.mascot.reset(this.groundY);

      this._startLoop();
    }

    _cacheDom() {
      this.dom = {
        landingScreen: document.getElementById('landingScreen'),
        landingUtilities: document.getElementById('landingUtilities'),
        howToPlayModal: document.getElementById('howToPlayModal'),
        gameplayHud: document.getElementById('gameplayHud'),
        touchControls: document.getElementById('touchControls'),
        pauseScreen: document.getElementById('pauseScreen'),
        gameOverScreen: document.getElementById('gameOverScreen'),

        landingBestScore: document.getElementById('landingBestScore'),
        landingBestCoins: document.getElementById('landingBestCoins'),

        hudScore: document.getElementById('hudScore'),
        hudBestScore: document.getElementById('hudBestScore'),
        hudCoins: document.getElementById('hudCoins'),
        hudSectorLabel: document.getElementById('hudSectorLabel'),
        hudSpeedLabel: document.getElementById('hudSpeedLabel'),
        hudProgressTrack: document.getElementById('hudProgressTrack'),
        hudProgressFill: document.getElementById('hudProgressFill'),
        milestoneToast: document.getElementById('milestoneToast'),

        pauseScore: document.getElementById('pauseScore'),
        pauseCoins: document.getElementById('pauseCoins'),
        pauseSoundBtn: document.getElementById('pauseSoundBtn'),

        newHighScoreBadge: document.getElementById('newHighScoreBadge'),
        finalScore: document.getElementById('finalScore'),
        finalBestScore: document.getElementById('finalBestScore'),
        finalCoins: document.getElementById('finalCoins'),
        finalSpeed: document.getElementById('finalSpeed'),

        playNowBtn: document.getElementById('playNowBtn'),
        howToPlayBtn: document.getElementById('howToPlayBtn'),
        closeHowToPlayBtn: document.getElementById('closeHowToPlayBtn'),
        startFromGuideBtn: document.getElementById('startFromGuideBtn'),

        soundToggleLanding: document.getElementById('soundToggleLanding'),
        soundToggleHud: document.getElementById('soundToggleHud'),
        pauseBtn: document.getElementById('pauseBtn'),
        resumeBtn: document.getElementById('resumeBtn'),
        pauseRestartBtn: document.getElementById('pauseRestartBtn'),
        pauseHomeBtn: document.getElementById('pauseHomeBtn'),

        playAgainBtn: document.getElementById('playAgainBtn'),
        homeBtn: document.getElementById('homeBtn'),

        touchJumpBtn: document.getElementById('touchJumpBtn'),
        touchDropBtn: document.getElementById('touchDropBtn'),
      };
      this.toastTimer = null;
    }

    _bindEvents() {
      window.addEventListener('resize', () => this._handleResize());
      document.addEventListener('visibilitychange', () => {
        if (document.hidden && this.state === GAME_STATES.PLAYING) {
          this.pauseGame();
        }
      });

      // Keyboard controls
      window.addEventListener('keydown', (e) => {
        const code = e.code;

        if (code === 'KeyM') {
          this.toggleMute();
          return;
        }

        if (code === 'Escape' || code === 'KeyP') {
          if (this.dom.howToPlayModal.classList.contains('active')) {
            this.closeHowToPlay();
            return;
          }
          if (this.state === GAME_STATES.PLAYING) {
            e.preventDefault();
            this.pauseGame();
          } else if (this.state === GAME_STATES.PAUSED) {
            e.preventDefault();
            this.resumeGame();
          }
          return;
        }

        if (code === 'Space' || code === 'ArrowUp' || code === 'KeyW') {
          if (this.state === GAME_STATES.PLAYING) {
            e.preventDefault();
            if (!e.repeat) {
              this.audio.ensureContext();
              this.mascot.queueJump();
            }
          } else if (this.state === GAME_STATES.GAME_OVER && performance.now() > this.gameOverReadyAt) {
            e.preventDefault();
            this.startGame();
          }
          return;
        }

        if (code === 'Enter' && this.state === GAME_STATES.GAME_OVER && performance.now() > this.gameOverReadyAt) {
          e.preventDefault();
          this.startGame();
          return;
        }

        if ((code === 'ArrowDown' || code === 'KeyS') && this.state === GAME_STATES.PLAYING) {
          e.preventDefault();
          if (this.mascot.triggerFastDrop()) {
            this.audio.playDrop();
          }
        }
      });

      // Canvas pointer tap-to-jump (works on mobile & desktop mouse click)
      this.canvas.addEventListener('pointerdown', (e) => {
        if (this.state !== GAME_STATES.PLAYING) return;
        e.preventDefault();
        this.isTouchDevice = this.isTouchDevice || e.pointerType === 'touch';
        this.audio.ensureContext();
        this.mascot.queueJump();
      });

      // Dedicated Mobile Touch Buttons
      this.dom.touchJumpBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.state !== GAME_STATES.PLAYING) return;
        this.audio.ensureContext();
        this.mascot.queueJump();
      });

      this.dom.touchDropBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.state !== GAME_STATES.PLAYING) return;
        this.audio.ensureContext();
        if (this.mascot.triggerFastDrop()) {
          this.audio.playDrop();
        }
      });

      // UI Button listeners
      this.dom.playNowBtn.addEventListener('click', () => {
        this.audio.ensureContext();
        this.audio.playClick();
        this.startGame();
      });

      this.dom.howToPlayBtn.addEventListener('click', () => {
        this.audio.ensureContext();
        this.audio.playClick();
        this.dom.howToPlayModal.classList.add('active');
      });

      this.dom.closeHowToPlayBtn.addEventListener('click', () => {
        this.audio.playClick();
        this.closeHowToPlay();
      });

      this.dom.startFromGuideBtn.addEventListener('click', () => {
        this.audio.ensureContext();
        this.audio.playClick();
        this.closeHowToPlay();
        this.startGame();
      });

      this.dom.howToPlayModal.addEventListener('click', (e) => {
        if (e.target === this.dom.howToPlayModal) {
          this.closeHowToPlay();
        }
      });

      this.dom.soundToggleLanding.addEventListener('click', () => this.toggleMute());
      this.dom.soundToggleHud.addEventListener('click', () => this.toggleMute());
      this.dom.pauseSoundBtn.addEventListener('click', () => this.toggleMute());

      this.dom.pauseBtn.addEventListener('click', () => {
        this.audio.playClick();
        this.pauseGame();
      });

      this.dom.resumeBtn.addEventListener('click', () => {
        this.audio.playClick();
        this.resumeGame();
      });

      this.dom.pauseRestartBtn.addEventListener('click', () => {
        this.audio.playClick();
        this.startGame();
      });

      this.dom.pauseHomeBtn.addEventListener('click', () => {
        this.audio.playClick();
        this.goHome();
      });

      this.dom.playAgainBtn.addEventListener('click', () => {
        this.audio.playClick();
        this.startGame();
      });

      this.dom.homeBtn.addEventListener('click', () => {
        this.audio.playClick();
        this.goHome();
      });
    }

    closeHowToPlay() {
      this.dom.howToPlayModal.classList.remove('active');
    }

    toggleMute() {
      this.audio.ensureContext();
      const muted = this.audio.toggleMute();
      this._syncSoundButtons();
      if (!muted && this.state === GAME_STATES.PLAYING) {
        this.audio.startMusic();
      }
    }

    _syncSoundButtons() {
      const muted = this.audio.muted;
      [this.dom.soundToggleLanding, this.dom.soundToggleHud].forEach((btn) => {
        const onIcon = btn.querySelector('.sound-icon-on');
        const offIcon = btn.querySelector('.sound-icon-off');
        if (onIcon && offIcon) {
          onIcon.classList.toggle('hidden', muted);
          offIcon.classList.toggle('hidden', !muted);
        }
        btn.setAttribute('aria-pressed', String(muted));
      });
      this.dom.pauseSoundBtn.textContent = muted ? '🔇 SOUND: OFF' : '🔊 SOUND: ON';
    }

    _handleResize() {
      this.cssWidth = Math.max(300, window.innerWidth);
      this.cssHeight = Math.max(300, window.innerHeight);
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);

      this.canvas.width = Math.round(this.cssWidth * this.dpr);
      this.canvas.height = Math.round(this.cssHeight * this.dpr);

      // Compute responsive virtual world scale so mobile & desktop share fair lookahead
      this.worldScale = clamp(Math.min(this.cssWidth / 600, this.cssHeight / 480), 0.65, 1.22);
      this.worldWidth = this.cssWidth / this.worldScale;
      this.worldHeight = this.cssHeight / this.worldScale;

      const isNarrow = this.cssWidth < 820 || this.isTouchDevice;
      const bottomMarginCss = Math.min(isNarrow ? 112 : 94, this.cssHeight * 0.24);
      this.groundY = (this.cssHeight - bottomMarginCss) / this.worldScale;

      this.mascot.x = clamp(this.worldWidth * 0.14, 54, 150);
      if (this.mascot.grounded || this.mascot.y + this.mascot.height > this.groundY) {
        this.mascot.y = this.groundY - this.mascot.height;
      }

      this._updateTouchControlsVisibility();
    }

    _updateTouchControlsVisibility() {
      const showTouch =
        this.state === GAME_STATES.PLAYING &&
        (this.isTouchDevice || this.cssWidth <= 900);
      this.dom.touchControls.classList.toggle('hidden', !showTouch);
    }

    _updateLandingBestUI() {
      this.dom.landingBestScore.textContent = this.bestScore.toLocaleString();
      this.dom.landingBestCoins.textContent = this.bestCoins.toLocaleString();
    }

    startGame() {
      this.state = GAME_STATES.PLAYING;
      this.score = 0;
      this.distanceScore = 0;
      this.coinScore = 0;
      this.coins = 0;
      this.comboCount = 0;
      this.comboTimer = 0;
      this.speed = PHYSICS.BASE_SPEED;
      this.sector = 1;
      this.announcedNewBest = false;
      this.shakeTime = 0;
      this.deathTimer = 0;

      this.particles.clear();
      this.entities.clear();
      this.mascot.reset(this.groundY);

      this.dom.landingScreen.classList.remove('active');
      this.dom.landingUtilities.classList.add('hidden');
      this.dom.pauseScreen.classList.remove('active');
      this.dom.gameOverScreen.classList.remove('active');
      this.dom.gameplayHud.classList.remove('hidden');

      this._updateTouchControlsVisibility();
      this._updateHudUI();

      this.audio.ensureContext();
      this.audio.startMusic();
    }

    pauseGame() {
      if (this.state !== GAME_STATES.PLAYING) return;
      this.state = GAME_STATES.PAUSED;
      this.audio.stopMusic();

      this.dom.pauseScore.textContent = this.score.toLocaleString();
      this.dom.pauseCoins.textContent = this.coins.toLocaleString();
      this.dom.pauseScreen.classList.add('active');
      this._updateTouchControlsVisibility();
    }

    resumeGame() {
      if (this.state !== GAME_STATES.PAUSED) return;
      this.state = GAME_STATES.PLAYING;
      this.dom.pauseScreen.classList.remove('active');
      this._updateTouchControlsVisibility();
      this.audio.startMusic();
    }

    goHome() {
      this.state = GAME_STATES.LANDING;
      this.audio.stopMusic();
      this.particles.clear();
      this.entities.clear();
      this.speed = PHYSICS.BASE_SPEED;
      this.mascot.reset(this.groundY);

      this.dom.pauseScreen.classList.remove('active');
      this.dom.gameOverScreen.classList.remove('active');
      this.dom.gameplayHud.classList.add('hidden');
      this.dom.touchControls.classList.add('hidden');
      this.dom.landingUtilities.classList.remove('hidden');
      this.dom.landingScreen.classList.add('active');
      this._updateLandingBestUI();
    }

    _triggerCrash() {
      this.state = GAME_STATES.DYING;
      this.mascot.crashed = true;
      this.deathTimer = 0.48;
      this.shakeTime = 0.34;
      this.shakeIntensity = 9;

      this.audio.stopMusic();
      this.audio.playCrash();

      this.particles.emit(
        this.mascot.x + this.mascot.width * 0.5,
        this.mascot.y + this.mascot.height * 0.5,
        28,
        {
          colors: ['#ff3d71', '#fbbc05', '#00f5d4', '#ffffff'],
          speedMin: 80,
          speedMax: 320,
          sizeMin: 3,
          sizeMax: 6.5,
          lifeMin: 0.3,
          lifeMax: 0.7,
          gravity: 480,
        }
      );
      this.particles.emitRing(
        this.mascot.x + this.mascot.width * 0.5,
        this.mascot.y + this.mascot.height * 0.5,
        '#ff3d71',
        64
      );
    }

    _finishGameOver() {
      this.state = GAME_STATES.GAME_OVER;
      this.gameOverReadyAt = performance.now() + 360;
      this._updateTouchControlsVisibility();

      const isNewHigh = this.score > this.bestScore && this.score > 0;
      if (this.score > this.bestScore) {
        this.bestScore = this.score;
        StorageManager.setInt(STORAGE_KEYS.BEST_SCORE, this.bestScore);
      }
      if (this.coins > this.bestCoins) {
        this.bestCoins = this.coins;
        StorageManager.setInt(STORAGE_KEYS.BEST_COINS, this.bestCoins);
      }

      const speedMult = (this.speed / PHYSICS.BASE_SPEED).toFixed(1);
      this.dom.finalScore.textContent = this.score.toLocaleString();
      this.dom.finalBestScore.textContent = this.bestScore.toLocaleString();
      this.dom.finalCoins.textContent = this.coins.toLocaleString();
      this.dom.finalSpeed.textContent = `${speedMult}x`;
      this.dom.newHighScoreBadge.classList.toggle('hidden', !isNewHigh);

      this.dom.gameOverScreen.classList.add('active');
    }

    _showToast(message) {
      this.dom.milestoneToast.textContent = message;
      this.dom.milestoneToast.classList.add('show');
      if (this.toastTimer) {
        clearTimeout(this.toastTimer);
      }
      this.toastTimer = window.setTimeout(() => {
        this.dom.milestoneToast.classList.remove('show');
      }, 1700);
    }

    _updateHudUI() {
      const displayBest = Math.max(this.bestScore, this.score);
      this.dom.hudScore.textContent = this.score.toLocaleString();
      this.dom.hudBestScore.textContent = displayBest.toLocaleString();
      this.dom.hudCoins.textContent = this.coins.toLocaleString();

      const speedMult = (this.speed / PHYSICS.BASE_SPEED).toFixed(1);
      this.dom.hudSectorLabel.textContent = `SECTOR ${String(this.sector).padStart(2, '0')}`;
      this.dom.hudSpeedLabel.textContent = `${speedMult}x`;

      const sectorProgress = ((this.score % SECTOR_SCORE_STEP) / SECTOR_SCORE_STEP) * 100;
      this.dom.hudProgressFill.style.width = `${sectorProgress.toFixed(1)}%`;
      this.dom.hudProgressTrack.setAttribute('aria-valuenow', String(Math.round(sectorProgress)));
    }

    /* ==================== MAIN LOOP ==================== */
    _startLoop() {
      if (this.rafId !== null) return;
      this.lastTimestamp = performance.now();
      const tick = (now) => {
        const rawDt = (now - this.lastTimestamp) / 1000;
        this.lastTimestamp = now;
        const dt = Math.min(rawDt, 0.05); // Prevent physics tunneling on lag/tab switch

        this._update(dt);
        this._render();

        this.rafId = window.requestAnimationFrame(tick);
      };
      this.rafId = window.requestAnimationFrame(tick);
    }

    _update(dt) {
      if (this.state === GAME_STATES.LANDING) {
        // Live attract-mode background & happy running mascot
        this.background.update(dt, PHYSICS.BASE_SPEED * 0.72);
        this.attractJumpTimer -= dt;
        if (this.attractJumpTimer <= 0) {
          this.mascot.queueJump();
          this.attractJumpTimer = randRange(2.2, 4.0);
        }
        this.mascot.update(dt, this.groundY, PHYSICS.BASE_SPEED * 0.72, this.particles, this.audio, false);
        this.particles.update(dt, PHYSICS.BASE_SPEED * 0.72);
        return;
      }

      if (this.state === GAME_STATES.PAUSED || this.state === GAME_STATES.GAME_OVER) {
        return;
      }

      if (this.state === GAME_STATES.DYING) {
        this.shakeTime = Math.max(0, this.shakeTime - dt);
        this.particles.update(dt, 40);
        this.deathTimer -= dt;
        if (this.deathTimer <= 0) {
          this._finishGameOver();
        }
        return;
      }

      // GAME_STATES.PLAYING
      this.speed = Math.min(PHYSICS.MAX_SPEED, this.speed + PHYSICS.SPEED_RAMP_PER_SEC * dt);
      this.background.update(dt, this.speed);
      this.mascot.update(dt, this.groundY, this.speed, this.particles, this.audio, true);
      this.entities.update(dt, this.speed, this.worldWidth, this.groundY, this.score, this.mascot);
      this.particles.update(dt, this.speed);

      // Update combo window
      if (this.comboTimer > 0) {
        this.comboTimer -= dt;
        if (this.comboTimer <= 0) {
          this.comboCount = 0;
        }
      }

      // Distance score accumulation
      this.distanceScore += (this.speed * dt) * 0.055;
      const newTotalScore = Math.floor(this.distanceScore) + this.coinScore;
      if (newTotalScore !== this.score) {
        this.score = newTotalScore;
      }

      // Check high score milestone mid-run
      if (!this.announcedNewBest && this.bestScore > 0 && this.score > this.bestScore) {
        this.announcedNewBest = true;
        this._showToast('★ NEW HIGH SCORE! ★');
      }

      // Check Sector level-up
      const targetSector = Math.floor(this.score / SECTOR_SCORE_STEP) + 1;
      if (targetSector > this.sector) {
        this.sector = targetSector;
        this.audio.playSectorUp();
        this._showToast(`SECTOR ${String(this.sector).padStart(2, '0')} • SPEED UP!`);
      }

      // Coin collection
      const mascotBox = this.mascot.getHitbox();
      const picked = this.entities.collectCoins(mascotBox);
      if (picked.length > 0) {
        for (const pt of picked) {
          this.coins += 1;
          this.comboCount += 1;
          this.comboTimer = 1.15;

          const bonus = this.comboCount >= 3 ? Math.min(25, (this.comboCount - 2) * 5) : 0;
          const pts = COIN_BASE_POINTS + bonus;
          this.coinScore += pts;
          this.score = Math.floor(this.distanceScore) + this.coinScore;

          this.audio.playCoin(this.comboCount);
          this.particles.emit(pt.x, pt.y, 11, {
            colors: ['#fbbc05', '#fef08a', '#00f5d4', '#ffffff'],
            speedMin: 55,
            speedMax: 195,
            sizeMin: 2,
            sizeMax: 4.5,
            lifeMin: 0.22,
            lifeMax: 0.45,
            gravity: 240,
          });
          this.particles.emitPopup(
            pt.x,
            pt.y - 10,
            bonus > 0 ? `+${pts} x${this.comboCount}` : `+${pts}`,
            bonus > 0 ? '#00f5d4' : '#fbbc05'
          );
        }
      }

      // Obstacle collision
      if (this.entities.checkObstacleCollision(mascotBox)) {
        this._triggerCrash();
      }

      this._updateHudUI();
    }

    _render() {
      const ctx = this.ctx;
      ctx.save();
      ctx.scale(this.dpr * this.worldScale, this.dpr * this.worldScale);

      // Camera shake on impact
      if (this.shakeTime > 0) {
        const mag = this.shakeIntensity * (this.shakeTime / 0.34);
        ctx.translate((Math.random() - 0.5) * mag * 2, (Math.random() - 0.5) * mag * 2);
      }

      const speedRatio = clamp(
        (this.speed - PHYSICS.BASE_SPEED) / (PHYSICS.MAX_SPEED - PHYSICS.BASE_SPEED),
        0,
        1
      );

      this.background.draw(ctx, this.worldWidth, this.worldHeight, this.groundY, speedRatio);

      if (this.state !== GAME_STATES.LANDING) {
        this.entities.draw(ctx, this.groundY);
      }

      this.mascot.draw(ctx, this.groundY);
      this.particles.draw(ctx);

      ctx.restore();
    }
  }

  /* ==================== BOOTSTRAP ==================== */
  window.addEventListener('DOMContentLoaded', () => {
    window.__mascotDash = new GameEngine();
  });
})();
