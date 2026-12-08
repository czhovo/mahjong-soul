// =========================================================================
// 听风执牌 · Sensory Craft Engine
// Ambient Sakura/Wind Particle Canvas, Procedural WebAudio Studio,
// Dynamic Portrait Color Extraction (Chameleon Aura), & Anime Cut-In Theater
// =========================================================================

// -------------------------------------------------------------------------
// 1. Procedural WebAudio Japanese Mahjong Sound Studio (Zero External Files)
// -------------------------------------------------------------------------
class SoundStudio {
  constructor() {
    this.enabled = true;
    try {
      const saved = localStorage.getItem('tingfeng-ui-sound');
      if (saved === 'off') this.enabled = false;
    } catch {}
    this.ctx = null;
  }

  _ensureCtx() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    try { localStorage.setItem('tingfeng-ui-sound', this.enabled ? 'on' : 'off'); } catch {}
    if (this.enabled) this.softChime();
  }

  uiTick() {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(720, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.045);
    gain.gain.setValueAtTime(0.032, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  tileClack() {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Crisp ivory click + wood body resonance
    const bufferSize = Math.floor(ctx.sampleRate * 0.035);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      const env = Math.exp(-i / (ctx.sampleRate * 0.0045));
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.Q.setValueAtTime(2.6, now);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.22, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    noise.connect(filter).connect(nGain).connect(ctx.destination);
    noise.start(now);

    const osc = ctx.createOscillator();
    const oGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(980, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.038);
    oGain.gain.setValueAtTime(0.09, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(oGain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.045);
  }

  softChime() {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Japanese Miyako-bushi / Hirajoshi inspired crystalline chime
    const notes = [587.33, 880.0, 1174.66]; // D5, A5, D6
    notes.forEach((freq, idx) => {
      const t = now + idx * 0.055;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.055 / (idx * 0.4 + 1), t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  cutInStrike(kind = 'riichi') {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 1. Hyoshigi wooden clapper crisp double strike
    const clack = (offset, pitch) => {
      const t = now + offset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(pitch, t);
      osc.frequency.exponentialRampToValueAtTime(pitch * 0.55, t + 0.06);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.08);
    };
    clack(0, 1580);
    clack(0.075, 1820);

    // 2. Resonant koto / taiko flourish
    const chord = kind === 'yakuman'
      ? [293.66, 440.0, 587.33, 880.0, 1174.66]
      : kind === 'win'
        ? [329.63, 493.88, 659.25, 987.77]
        : [293.66, 440.0, 659.25];
    chord.forEach((freq, i) => {
      const t = now + 0.05 + i * 0.04;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(kind === 'yakuman' ? 0.07 : 0.05, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + (kind === 'yakuman' ? 0.95 : 0.62));
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 1.0);
    });
  }
}

export const soundFx = new SoundStudio();

// -------------------------------------------------------------------------
// 2. Ambient Sakura Breeze & Official Majsoul Click Petal Burst Canvas
//    Uses official 4x4 16-frame 3D tumbling sakura petal sprite sheet
// -------------------------------------------------------------------------
export function createAmbientCanvas(canvasEl) {
  if (!canvasEl) return {setEnabled() {}, burstAt() {}, destroy() {}};
  const ctx = canvasEl.getContext('2d');
  if (!ctx) return {setEnabled() {}, burstAt() {}, destroy() {}};

  let enabled = true;
  try {
    const saved = localStorage.getItem('tingfeng-ui-ambient');
    if (saved === 'off') enabled = false;
  } catch {}
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
    enabled = false;
  }

  // Load official Majsoul 4x4 (128x128 -> 32x32 per frame) sakura petal sheet
  const petalSheet = new Image();
  let sheetReady = false;
  petalSheet.onload = () => { sheetReady = petalSheet.naturalWidth >= 64; };
  petalSheet.src = '/assets/majsoul-ui/fx_sakura_sheet.png';

  let width = 0;
  let height = 0;
  let dpr = 1;
  let rafId = null;
  let ambientParticles = [];
  let clickPetals = [];
  let clickFlashes = [];
  let winConfetti = [];

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvasEl.width = Math.floor(width * dpr);
    canvasEl.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const spawnAmbient = (initial = false) => ({
    x: initial ? Math.random() * width : -20 + Math.random() * (width + 40),
    y: initial ? Math.random() * height : -20 - Math.random() * 40,
    size: 11 + Math.random() * 10,
    vx: 0.28 + Math.random() * 0.55,
    vy: 0.34 + Math.random() * 0.52,
    swayAmp: 0.35 + Math.random() * 0.65,
    swayFreq: 0.009 + Math.random() * 0.012,
    phase: Math.random() * Math.PI * 2,
    rot: Math.random() * Math.PI * 2,
    vRot: (Math.random() - 0.5) * 0.025,
    frame: Math.random() * 16,
    vFrame: 0.08 + Math.random() * 0.08,
    alpha: 0.34 + Math.random() * 0.32,
  });

  const initAmbient = () => {
    const count = Math.max(14, Math.min(26, Math.floor(width / 58)));
    ambientParticles = Array.from({length: count}, () => spawnAmbient(true));
  };

  const drawPetalSprite = (x, y, size, rot, frameFloat, alpha, glow = false) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    if (glow) {
      ctx.shadowColor = 'rgba(242, 86, 152, 0.78)';
      ctx.shadowBlur = 11;
    }
    if (sheetReady) {
      const fIdx = Math.floor(frameFloat) & 15;
      const col = fIdx % 4;
      const row = Math.floor(fIdx / 4);
      const cellW = petalSheet.naturalWidth / 4;
      const cellH = petalSheet.naturalHeight / 4;
      ctx.drawImage(
        petalSheet,
        col * cellW, row * cellH, cellW, cellH,
        -size * 0.5, -size * 0.5, size, size,
      );
    } else {
      ctx.fillStyle = '#f484b4';
      ctx.beginPath();
      ctx.ellipse(0, 0, size * 0.42, size * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  const ensureRunning = () => {
    if (!rafId && !document.hidden && (enabled || clickPetals.length > 0 || clickFlashes.length > 0 || winConfetti.length > 0)) {
      canvasEl.style.opacity = '1';
      rafId = requestAnimationFrame(render);
    }
  };

  const celebrateWin = (yakuman = false) => {
    const count = yakuman ? 68 : 44;
    const goldPalette = ['#f59e0b', '#fbbf24', '#fde68a', '#f472b6', '#fb7185', '#fef3c7'];
    for (let i = 0; i < count; i++) {
      const fromCenter = i < count * 0.45;
      const startX = fromCenter ? width * (0.38 + Math.random() * 0.32) : Math.random() * width;
      const startY = fromCenter ? height * (0.42 + Math.random() * 0.16) : -16 - Math.random() * 60;
      const angle = fromCenter ? (-Math.PI / 2 + (Math.random() - 0.5) * 1.9) : (Math.PI / 2 + (Math.random() - 0.5) * 0.45);
      const speed = fromCenter ? (2.6 + Math.random() * 5.2) : (1.1 + Math.random() * 2.2);
      winConfetti.push({
        x: startX,
        y: startY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        gravity: fromCenter ? 0.085 : 0.032,
        drag: 0.988,
        size: 6 + Math.random() * 9,
        isPetal: i % 3 === 0,
        color: goldPalette[i % goldPalette.length],
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.14,
        frame: Math.random() * 16,
        vFrame: 0.14 + Math.random() * 0.12,
        life: 0,
        maxLife: 110 + Math.random() * 70,
      });
    }
    if (winConfetti.length > 140) winConfetti.splice(0, winConfetti.length - 140);
    ensureRunning();
  };

  const burstAt = (x, y, count = 10) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    // Soft, compact luminous cherry-blossom flash at click point
    clickFlashes.push({x, y, life: 0, maxLife: 24, radius: 15});
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.55;
      const speed = 0.42 + Math.random() * 1.05;
      clickPetals.push({
        x: x + (Math.random() - 0.5) * 5,
        y: y + (Math.random() - 0.5) * 5,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - (0.26 + Math.random() * 0.44),
        gravity: 0.017 + Math.random() * 0.014,
        drag: 0.968 + Math.random() * 0.012,
        swayAmp: 0.14 + Math.random() * 0.26,
        swayFreq: 0.045 + Math.random() * 0.045,
        phase: Math.random() * Math.PI * 2,
        size: 13 + Math.random() * 10,
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.055,
        frame: Math.random() * 16,
        vFrame: 0.10 + Math.random() * 0.10,
        life: 0,
        maxLife: 58 + Math.floor(Math.random() * 28),
      });
    }
    if (clickPetals.length > 120) {
      clickPetals.splice(0, clickPetals.length - 120);
    }
    ensureRunning();
  };

  let tick = 0;
  const render = () => {
    if (document.hidden || (!enabled && clickPetals.length === 0 && clickFlashes.length === 0)) {
      ctx.clearRect(0, 0, width, height);
      rafId = null;
      return;
    }
    tick++;
    ctx.clearRect(0, 0, width, height);

    if (enabled) {
      for (let i = 0; i < ambientParticles.length; i++) {
        const p = ambientParticles[i];
        p.x += p.vx + Math.sin(tick * p.swayFreq + p.phase) * p.swayAmp;
        p.y += p.vy;
        p.rot += p.vRot;
        p.frame = (p.frame + p.vFrame) % 16;

        if (p.y > height + 28 || p.x > width + 36) {
          ambientParticles[i] = spawnAmbient(false);
          continue;
        }
        drawPetalSprite(p.x, p.y, p.size, p.rot, p.frame, p.alpha, false);
      }
    }

    // Soft pink-white sakura glow flash on click
    for (let i = clickFlashes.length - 1; i >= 0; i--) {
      const f = clickFlashes[i];
      f.life++;
      if (f.life >= f.maxLife) {
        clickFlashes.splice(i, 1);
        continue;
      }
      const t = f.life / f.maxLife;
      const r = f.radius * (0.55 + t * 1.15);
      const a = (1 - t) * 0.55;
      const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
      grad.addColorStop(0, `rgba(255, 232, 244, ${a})`);
      grad.addColorStop(0.45, `rgba(255, 162, 204, ${a * 0.65})`);
      grad.addColorStop(1, 'rgba(255, 162, 204, 0)');
      ctx.save();
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Majsoul-style tumbling sakura petals scattering & falling gracefully
    for (let i = clickPetals.length - 1; i >= 0; i--) {
      const p = clickPetals[i];
      p.life++;
      if (p.life >= p.maxLife) {
        clickPetals.splice(i, 1);
        continue;
      }
      p.vx *= p.drag;
      p.vy = p.vy * p.drag + p.gravity;
      p.x += p.vx + Math.sin(p.life * p.swayFreq + p.phase) * p.swayAmp;
      p.y += p.vy;
      p.rot += p.vRot;
      p.frame = (p.frame + p.vFrame) % 16;

      const t = p.life / p.maxLife;
      const alpha = t < 0.12 ? (t / 0.12) : Math.pow(1 - (t - 0.12) / 0.88, 1.35);
      drawPetalSprite(p.x, p.y, p.size, p.rot, p.frame, alpha * 0.96, true);
    }

    // Celebratory gold foil & sakura shower on own win
    for (let i = winConfetti.length - 1; i >= 0; i--) {
      const c = winConfetti[i];
      c.life++;
      if (c.life >= c.maxLife || c.y > height + 40) {
        winConfetti.splice(i, 1);
        continue;
      }
      c.vx *= c.drag;
      c.vy = c.vy * c.drag + c.gravity;
      c.x += c.vx + Math.sin(c.life * 0.08 + c.rot) * 0.45;
      c.y += c.vy;
      c.rot += c.vRot;
      c.frame = (c.frame + c.vFrame) % 16;
      const t = c.life / c.maxLife;
      const alpha = t < 0.08 ? t / 0.08 : Math.pow(1 - (t - 0.08) / 0.92, 1.2);
      if (c.isPetal) {
        drawPetalSprite(c.x, c.y, c.size * 1.65, c.rot, c.frame, alpha * 0.95, true);
      } else {
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.rot);
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha * 0.92));
        ctx.fillStyle = c.color;
        ctx.shadowColor = 'rgba(245, 158, 11, 0.45)';
        ctx.shadowBlur = 6;
        const flip = Math.cos(c.life * 0.18 + c.rot);
        ctx.fillRect(-c.size * 0.5, -c.size * 0.3 * Math.abs(flip), c.size, Math.max(2, c.size * 0.6 * Math.abs(flip)));
        ctx.restore();
      }
    }

    rafId = requestAnimationFrame(render);
  };

  const onPointerDown = e => {
    if (e.button !== 0) return;
    burstAt(e.clientX, e.clientY, 10);
  };

  resize();
  initAmbient();
  window.addEventListener('resize', () => {
    resize();
    initAmbient();
  });
  window.addEventListener('pointerdown', onPointerDown, {passive: true});
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) ensureRunning();
  });
  if (enabled) ensureRunning();

  return {
    isEnabled: () => enabled,
    celebrateWin,
    burstAt,
    setEnabled(on) {
      enabled = Boolean(on);
      try { localStorage.setItem('tingfeng-ui-ambient', enabled ? 'on' : 'off'); } catch {}
      if (enabled) ensureRunning();
    },
    destroy() {
      window.removeEventListener('pointerdown', onPointerDown);
      if (rafId) cancelAnimationFrame(rafId);
    },
  };
}

// -------------------------------------------------------------------------
// 3. Dynamic Portrait Color Extraction (Chameleon Aura)
// -------------------------------------------------------------------------
const paletteCache = new Map();

function rgbToHsl(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn: h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6; break;
      case gn: h = ((bn - rn) / d + 2) / 6; break;
      case bn: h = ((rn - gn) / d + 4) / 6; break;
    }
  }
  return {h, s, l};
}

function hslToRgb(h, s, l) {
  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  let r, g, b;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255),
  };
}

function buildAccessibleTheme(r, g, b) {
  const {h, s, l} = rgbToHsl(r, g, b);
  // Keep hue faithful to character outfit while guaranteeing crisp, refined contrast
  const sat = Math.max(0.46, Math.min(0.68, s));
  const accentL = Math.max(0.37, Math.min(0.44, l * 0.78 + 0.06));
  const deepL = Math.max(0.26, accentL - 0.11);
  const hoverL = Math.max(0.30, accentL - 0.05);

  const acc = hslToRgb(h, sat, accentL);
  const deep = hslToRgb(h, Math.min(0.74, sat + 0.04), deepL);
  const hover = hslToRgb(h, sat, hoverL);
  const rgb = `${acc.r}, ${acc.g}, ${acc.b}`;
  return {
    r: acc.r,
    g: acc.g,
    b: acc.b,
    rgb,
    css: `rgb(${rgb})`,
    accent: `rgb(${rgb})`,
    accentDeep: `rgb(${deep.r}, ${deep.g}, ${deep.b})`,
    accentHover: `rgb(${hover.r}, ${hover.g}, ${hover.b})`,
    accentSoft: `rgba(${rgb}, 0.12)`,
    accentBorder: `rgba(${rgb}, 0.30)`,
    mesh: `rgba(${rgb}, 0.12)`,
  };
}

export function extractPortraitColor(imgUrl) {
  if (!imgUrl) return Promise.resolve(null);
  if (paletteCache.has(imgUrl)) return Promise.resolve(paletteCache.get(imgUrl));

  return new Promise(resolveColor => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const size = 64;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', {willReadFrequently: true});
        ctx.drawImage(img, 0, 0, size, size);
        const {data} = ctx.getImageData(0, 0, size, size);

        // Dominant hue histogram (24 buckets of 15 deg) so opposite hues don't muddy into brown
        const BINS = 24;
        const bins = Array.from({length: BINS}, () => ({w: 0, r: 0, g: 0, b: 0}));

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 180) continue;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const {h, s, l} = rgbToHsl(r, g, b);
          if (s < 0.20 || l < 0.14 || l > 0.86) continue;

          const deg = h * 360;
          // Downweight light peach skin tones (12°-38° with high luminance) so outfit color wins
          let skinPenalty = 1.0;
          if (deg >= 12 && deg <= 38 && l > 0.62 && s < 0.65) skinPenalty = 0.18;

          const w = (0.35 + s * s) * (1 - Math.abs(l - 0.48)) * skinPenalty;
          const idx = Math.floor(h * BINS) % BINS;
          bins[idx].w += w;
          bins[idx].r += r * w;
          bins[idx].g += g * w;
          bins[idx].b += b * w;
        }

        // Pick dominant hue cluster (bin + its two neighbors)
        let bestScore = 0;
        let bestIdx = -1;
        for (let i = 0; i < BINS; i++) {
          const prev = bins[(i + BINS - 1) % BINS];
          const curr = bins[i];
          const next = bins[(i + 1) % BINS];
          const clusterW = curr.w + 0.5 * prev.w + 0.5 * next.w;
          if (clusterW > bestScore) {
            bestScore = clusterW;
            bestIdx = i;
          }
        }

        let bestR = 15, bestG = 118, bestB = 110;
        if (bestIdx >= 0 && bins[bestIdx].w > 0.5) {
          const b0 = bins[bestIdx];
          bestR = Math.round(b0.r / b0.w);
          bestG = Math.round(b0.g / b0.w);
          bestB = Math.round(b0.b / b0.w);
        }
        const color = buildAccessibleTheme(bestR, bestG, bestB);
        paletteCache.set(imgUrl, color);
        resolveColor(color);
      } catch {
        resolveColor(null);
      }
    };
    img.onerror = () => resolveColor(null);
    img.src = imgUrl;
  });
}

// -------------------------------------------------------------------------
// 4. Mahjong Soul Cinematic Anime Cut-In Theater
// -------------------------------------------------------------------------
const CUTIN_THEMES = Object.freeze({
  riichi: {
    kanji: '立直',
    sub: 'RIICHI · 一发逆转',
    tone: 'vermilion',
  },
  yakuman: {
    kanji: '役満',
    sub: 'YAKUMAN · 命运降临',
    tone: 'gold',
  },
  call: {
    kanji: '鳴き',
    sub: 'FIRST OPEN · 破门清起势',
    tone: 'jade',
  },
  win: {
    kanji: '和了',
    sub: 'TSUMO / RON · 胜券在握',
    tone: 'crimson',
  },
  kita: {
    kanji: '抜北',
    sub: 'KITA · 宝牌加护',
    tone: 'indigo',
  },
});

let cutInTimer = null;
let cutInHideTimer = null;
let autoCutInEnabled = true;
try {
  if (localStorage.getItem('tingfeng-ui-cutin') === 'off') autoCutInEnabled = false;
} catch {}

export const cutInSettings = {
  isEnabled: () => autoCutInEnabled,
  setEnabled(on) {
    autoCutInEnabled = Boolean(on);
    try { localStorage.setItem('tingfeng-ui-cutin', autoCutInEnabled ? 'on' : 'off'); } catch {}
  },
};

export function triggerCutIn({
  kind = 'riichi',
  title = '',
  subtitle = '',
  portraitUrl = '',
  isFullFallback = false,
  charName = '',
  emoteUrl = '',
  force = false,
} = {}) {
  if (!force && !autoCutInEnabled) return;
  const overlay = document.getElementById('cutin-overlay');
  if (!overlay) return;
  const preset = CUTIN_THEMES[kind] || CUTIN_THEMES.riichi;

  if (cutInTimer) {
    clearTimeout(cutInTimer);
    cutInTimer = null;
  }
  if (cutInHideTimer) {
    clearTimeout(cutInHideTimer);
    cutInHideTimer = null;
  }

  overlay.dataset.tone = preset.tone;
  const kanjiEl = overlay.querySelector('#cutin-kanji');
  const subEl = overlay.querySelector('#cutin-sub');
  const detailEl = overlay.querySelector('#cutin-detail');
  const charEl = overlay.querySelector('#cutin-char-name');
  const imgEl = overlay.querySelector('#cutin-portrait');
  const emoteEl = overlay.querySelector('#cutin-emote');

  if (kanjiEl) kanjiEl.textContent = title || preset.kanji;
  if (subEl) subEl.textContent = preset.sub;
  if (detailEl) {
    detailEl.textContent = subtitle || '';
    detailEl.hidden = !subtitle;
  }
  if (charEl) charEl.textContent = charName || '听风执牌';
  if (imgEl) {
    imgEl.classList.toggle('is-full-crop', Boolean(isFullFallback));
    if (portraitUrl) {
      imgEl.src = portraitUrl;
      imgEl.hidden = false;
    } else {
      imgEl.hidden = true;
    }
  }
  if (emoteEl) {
    if (emoteUrl) {
      emoteEl.src = emoteUrl;
      emoteEl.hidden = false;
    } else {
      emoteEl.hidden = true;
    }
  }

  overlay.classList.remove('is-leaving', 'is-playing');
  overlay.hidden = false;
  // Force reflow to replay CSS animations cleanly
  void overlay.offsetWidth;
  overlay.classList.add('is-playing');

  soundFx.cutInStrike(kind);

  const dismiss = () => {
    if (cutInTimer) {
      clearTimeout(cutInTimer);
      cutInTimer = null;
    }
    if (cutInHideTimer) {
      clearTimeout(cutInHideTimer);
      cutInHideTimer = null;
    }
    overlay.classList.add('is-leaving');
    cutInHideTimer = setTimeout(() => {
      cutInHideTimer = null;
      overlay.hidden = true;
      overlay.classList.remove('is-playing', 'is-leaving');
    }, 260);
  };

  overlay.onclick = dismiss;
  cutInTimer = setTimeout(dismiss, kind === 'yakuman' ? 2400 : 1850);
}

let winCelTimer = null;
let winCelHideTimer = null;

export function triggerOwnWinCelebration({
  han = null,
  fu = null,
  yaku = [],
  yakuman = false,
  label = null,
  delta = null,
  roundLabel = '',
  charName = '执牌侍者',
  emoteUrl = '',
  ambient = null,
} = {}) {
  const overlay = document.getElementById('win-celebration-overlay');
  if (!overlay) return;
  if (winCelTimer) { clearTimeout(winCelTimer); winCelTimer = null; }
  if (winCelHideTimer) { clearTimeout(winCelHideTimer); winCelHideTimer = null; }

  const isYakuman = Boolean(yakuman || (Number.isInteger(han) && han >= 13));
  const stampText = isYakuman ? '役満' : (label || (Number.isInteger(han) && han >= 11 ? '三倍满' : Number.isInteger(han) && han >= 8 ? '倍满' : Number.isInteger(han) && han >= 6 ? '跳满' : Number.isInteger(han) && han >= 4 ? '满贯' : '和了'));
  const stampEl = document.getElementById('win-cel-stamp');
  const roundEl = document.getElementById('win-cel-round');
  const hanfuEl = document.getElementById('win-cel-hanfu');
  const deltaEl = document.getElementById('win-cel-delta');
  const yakuEl = document.getElementById('win-cel-yaku');
  const quoteEl = document.getElementById('win-cel-quote');
  const emoteEl = document.getElementById('win-cel-emote');

  if (stampEl) stampEl.textContent = stampText;
  if (roundEl) roundEl.textContent = roundLabel || '本局和牌';
  if (hanfuEl) {
    hanfuEl.textContent = isYakuman
      ? '役满成就'
      : (Number.isInteger(han) ? `${han}番${Number.isInteger(fu) ? ` ${fu}符` : ''}` : '');
  }
  if (deltaEl) {
    deltaEl.textContent = Number.isFinite(delta) && delta > 0 ? `+${delta.toLocaleString('zh-CN')} 点` : '漂亮的和牌！';
  }
  if (yakuEl) {
    const cleanYaku = (Array.isArray(yaku) ? yaku : []).filter(Boolean).slice(0, 6);
    yakuEl.innerHTML = cleanYaku.map(y => `<span class="win-cel-yaku-chip">${String(y).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</span>`).join('');
  }
  if (quoteEl) {
    const quotes = isYakuman
      ? [`${charName}：「奇迹降临！这就是役满的辉光！」`]
      : [
          `${charName}：「漂亮！稳稳收入囊中！」`,
          `${charName}：「这一手算尽了风向，和了！」`,
          `${charName}：「太棒了，继续保持这股势头！」`,
        ];
    quoteEl.textContent = quotes[Math.floor(Math.random() * quotes.length)];
  }
  if (emoteEl) {
    if (emoteUrl) {
      emoteEl.src = emoteUrl;
      emoteEl.hidden = false;
    } else {
      emoteEl.hidden = true;
    }
  }

  overlay.dataset.tier = isYakuman ? 'yakuman' : (Number.isFinite(delta) && delta >= 8000 ? 'mangan' : 'normal');
  overlay.classList.remove('is-leaving', 'is-playing');
  overlay.hidden = false;
  void overlay.offsetWidth;
  overlay.classList.add('is-playing');

  ambient?.celebrateWin?.(isYakuman);
  soundFx.cutInStrike(isYakuman ? 'yakuman' : 'win');

  const dismiss = () => {
    if (winCelTimer) { clearTimeout(winCelTimer); winCelTimer = null; }
    if (winCelHideTimer) { clearTimeout(winCelHideTimer); winCelHideTimer = null; }
    overlay.classList.add('is-leaving');
    winCelHideTimer = setTimeout(() => {
      winCelHideTimer = null;
      overlay.hidden = true;
      overlay.classList.remove('is-playing', 'is-leaving');
    }, 320);
  };
  overlay.onclick = dismiss;
  winCelTimer = setTimeout(dismiss, isYakuman ? 4200 : 3200);
}
