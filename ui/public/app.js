import {renderTileHtml, renderTileListHtml, formatActionResponse, tileCodeToChinese} from './tiles.js';
import {
  renderPtChart,
  renderRollingRankChart,
  renderRankDistribution,
  renderDailyPtChart,
  renderReplaySparkline,
  renderLiveValueChart,
  renderLiveWinChart,
} from './charts.js';
import {
  soundFx,
  createAmbientCanvas,
  extractPortraitColor,
  triggerCutIn,
  triggerOwnWinCelebration,
  cutInSettings,
} from './fx.js';

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];

const TIER_LABELS = {
  yakuman: '役满',
  sanbaiman: '三倍满',
  baiman: '倍满',
  haneman: '跳满',
  mangan: '满贯',
  normal: '和牌',
};

const COMPANION_LINES = {
  idle: [
    '风起牌山，今天也一起拿下第一位吧！',
    '听风识局，静待绝佳进张～',
    '稳扎稳打，放铳率越低，胜机越明朗。',
    '点一点我，或者去「雀士馆」挑一套新衣服吧！',
    '赤宝牌在手，气势就已经赢了一半呢！',
    '准备好了吗？按下「启动听风执牌」即可开局。',
  ],
  riichi: '立直宣言！一发自摸的命运，就在此刻！',
  yakuman: '惊天大牌降临！全神贯注迎接役满！',
  call: '果断破门清，速攻掌控场上节奏！',
  win: '漂亮的终局和牌！再接再厉！',
  running: '已进入实时护航状态，我会全程为你播报局势。',
};

const BACKDROPS = ['shrine', 'gold', 'sakura', 'midnight', 'minimal'];

function escapeHtml(text = '') {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatLocalDateTime(value) {
  if (!value) return '—';
  const raw = String(value);
  const ts = Date.parse(raw);
  if (Number.isFinite(ts)) {
    const d = new Date(ts);
    const parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const get = type => parts.find(p => p.type === type)?.value ?? '00';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
  }
  return raw.replace('T', ' ').slice(0, 19);
}

function isAnyModalOpen() {
  return $$('.modal-backdrop').some(el => !el.hidden);
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: {'Content-Type': 'application/json', ...(options.headers ?? {})},
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
  }
  return data;
}

function showToast(message, tone = 'info') {
  const stack = $('#toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${tone === 'error' ? 'is-error' : tone === 'warn' ? 'is-warn' : ''}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 180ms ease-out';
    setTimeout(() => el.remove(), 200);
  }, 3000);
}

function syncAccountSelect(selectEl, accounts = [], current = 'all', {includeAll = true} = {}) {
  if (!selectEl) return current;
  const opts = [
    ...(includeAll ? [`<option value="all">全部账号</option>`] : []),
    ...accounts.map(a => `<option value="${escapeHtml(a.key)}">${escapeHtml(a.label)} (${a.count})</option>`),
  ];
  if (!opts.length) {
    selectEl.innerHTML = `<option value="">暂无账号</option>`;
    return '';
  }
  selectEl.innerHTML = opts.join('');
  const valid = (includeAll && current === 'all') || accounts.some(a => a.key === current);
  const chosen = valid ? current : (includeAll ? 'all' : accounts[0].key);
  selectEl.value = chosen;
  return chosen;
}

function loadJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJsonStorage(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}

// =========================================================================
// App State
// =========================================================================
const state = {
  activeView: 'console',
  versions: null,
  launch: {
    players: 4,
    room: null,
    fastStart: false,
    shortOnly: false,
    windowId: null,
  },
  snapshot: null,
  logs: [],
  logCategory: 'all',
  logSearch: '',
  autoScroll: true,
  isProgrammaticScroll: false,
  lastWindowProbe: null,
  lastCutInSig: '',
  liveChartMode: 'value',
  liveRiversExpanded: false,
  liveEmoteCharId: null,

  // Companion & Character Atelier state
  catalog: null,
  companion: loadJsonStorage('tingfeng-ui-companion', {charId: 200001, folder: 'yiji'}),
  accountCompanions: loadJsonStorage('tingfeng-ui-account-companions', {}),
  favorites: new Set(loadJsonStorage('tingfeng-ui-char-favs', [200001, 200029, 200007, 200038])),
  chameleonEnabled: localStorage.getItem('tingfeng-ui-chameleon') !== 'off',
  pulseAccount: '',
  pulseAccounts: [],
  atelierFilter: {tag: 'all', q: ''},
  atelierCharId: null,
  atelierFolder: null,
  atelierPose: 'full',
  atelierBackdropIdx: 0,
  atelierCutInIdx: 0,
  atelierRendered: false,

  // Stats view
  statsFilter: {game: 'yonma', range: 'all', account: ''},
  statsChartMode: 'pt',
  statsData: null,
  statsLoaded: false,
  statsItems: [],

  // Gallery view
  galleryFilter: {game: 'all', tier: 'all', account: 'all', q: '', yaku: ''},
  galleryItems: [],
  galleryTotal: 0,
  galleryLoaded: false,

  // Replay view
  replayFilter: {game: 'all', account: 'all'},
  replayRuns: [],
  replaySelectedRun: null,
  replaySessionData: null,
  replayStepIdx: 0,
  replayLoaded: false,
  replayPlaying: false,
  replayPlayTimer: null,
  replaySpeedMs: 1200,

  // System view
  systemData: null,

  // Lightbox
  lightboxItems: [],
  lightboxIndex: 0,
};

let ambientController = null;

// =========================================================================
// Sensory & Chameleon Palette Controls (Light Washi Shrine Only)
// =========================================================================
function initThemeAndSensory() {
  document.documentElement.setAttribute('data-theme', 'light');

  ambientController = createAmbientCanvas($('#ambient-canvas'));
  $('#ambient-toggle-btn')?.classList.toggle('is-active', ambientController.isEnabled());
  $('#cutin-toggle-btn')?.classList.toggle('is-active', cutInSettings.isEnabled());
  $('#chameleon-toggle-btn')?.classList.toggle('is-active', state.chameleonEnabled);

  $('#cutin-toggle-btn')?.addEventListener('click', () => {
    const next = !cutInSettings.isEnabled();
    cutInSettings.setEnabled(next);
    $('#cutin-toggle-btn').classList.toggle('is-active', next);
    soundFx.uiTick();
    showToast(next ? '已开启对局自动切入特效' : '已关闭对局自动切入特效（手动试演仍可用）');
  });

  const syncSoundBtn = () => {
    const on = soundFx.enabled;
    $('#sound-toggle-btn')?.classList.toggle('is-active', on);
    const ic = $('#sound-icon');
    if (ic) {
      ic.innerHTML = on
        ? '<path d="M3.5 7.2h2.8l3.7-3v9.6l-3.7-3H3.5Z"/><path d="M12.6 6.5a3.5 3.5 0 0 1 0 5M14.5 4.8a6 6 0 0 1 0 8.4"/>'
        : '<path d="M3.5 7.2h2.8l3.7-3v9.6l-3.7-3H3.5Z"/><path d="M12.5 6.8 16 10.3M16 6.8l-3.5 3.5"/>';
    }
  };
  syncSoundBtn();

  $('#ambient-toggle-btn')?.addEventListener('click', () => {
    const next = !ambientController.isEnabled();
    ambientController.setEnabled(next);
    $('#ambient-toggle-btn').classList.toggle('is-active', next);
    showToast(next ? '已开启花瓣流风氛围' : '已关闭花瓣流风氛围');
  });

  $('#sound-toggle-btn')?.addEventListener('click', () => {
    soundFx.setEnabled(!soundFx.enabled);
    syncSoundBtn();
    showToast(soundFx.enabled ? '已开启和风音效' : '已静音');
  });
}

// =========================================================================
// Character Companion System (86 Official Characters · 353 Skins · Emotes)
// =========================================================================
function findCharById(charId) {
  return state.catalog?.characters?.find(c => c.id === Number(charId)) || null;
}

function getActiveCompanionPair() {
  const chars = state.catalog?.characters || [];
  if (!chars.length) return {char: null, skin: null};
  let char = findCharById(state.companion?.charId) || chars[0];
  let skin = char.skins.find(s => s.folder === state.companion?.folder) || char.skins[0];
  return {char, skin};
}

function formatSkinLabel(char, skin) {
  const skinName = skin?.nameChs || '';
  if (!skinName || skinName === char?.nameChs) return '原版';
  return skinName;
}

function getRandomEmote(char) {
  if (!char?.emotes?.length) return '';
  const characterStickers = char.emotes.filter(e => e.category !== 'event');
  const pool = characterStickers.length ? characterStickers : char.emotes;
  return pool[Math.floor(Math.random() * pool.length)].url;
}

function setPortraitImage(imgEl, url, {startOpacity = '0'} = {}) {
  if (!imgEl || !url) return;
  if (imgEl.getAttribute('src') === url) {
    imgEl.style.opacity = '1';
    return;
  }
  imgEl.style.opacity = startOpacity;
  const reveal = () => { imgEl.style.opacity = '1'; };
  imgEl.onload = reveal;
  imgEl.onerror = reveal;
  imgEl.src = url;
  if (imgEl.complete && imgEl.naturalWidth > 0) {
    imgEl.style.opacity = '1';
  }
}

async function applyChameleonAura(skin) {
  const root = document.documentElement;
  $('#chameleon-toggle-btn')?.classList.toggle('is-active', state.chameleonEnabled);
  if (!state.chameleonEnabled || !skin) {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-deep');
    root.style.removeProperty('--accent-hover');
    root.style.removeProperty('--accent-soft');
    root.style.removeProperty('--accent-border');
    root.style.removeProperty('--bg-mesh-1');
    root.style.removeProperty('--tile-edge');
    root.style.setProperty('--companion-rgb', '15, 118, 110');
    return;
  }
  const src = skin.assets?.full || skin.assets?.waitingroom || skin.assets?.bighead || skin.assets?.smallhead;
  const col = await extractPortraitColor(src);
  if (col?.rgb) {
    root.style.setProperty('--companion-rgb', col.rgb);
    root.style.setProperty('--accent', col.accent);
    root.style.setProperty('--accent-deep', col.accentDeep);
    root.style.setProperty('--accent-hover', col.accentHover);
    root.style.setProperty('--accent-soft', col.accentSoft);
    root.style.setProperty('--accent-border', col.accentBorder);
    root.style.setProperty('--bg-mesh-1', col.mesh);
    root.style.setProperty('--tile-edge', col.accent);
  }
}

function setCompanionSpeech(text, emoteUrl = '') {
  const box = $('#companion-speech');
  const txt = $('#companion-speech-text');
  const emo = $('#companion-speech-emote');
  if (!box || !txt) return;
  txt.textContent = text;
  if (emo) {
    if (emoteUrl) {
      emo.src = emoteUrl;
      emo.hidden = false;
    } else {
      emo.hidden = true;
    }
  }
  box.classList.remove('is-pop');
  void box.offsetWidth;
  box.classList.add('is-pop');
}

function popBoardEmote(emoteUrl, {persist = false} = {}) {
  const el = $('#board-companion-emote');
  if (!el || !emoteUrl) return;
  el.src = emoteUrl;
  el.hidden = false;
  clearTimeout(el._hideTimer);
  if (!persist) {
    el.classList.remove('is-pop');
    void el.offsetWidth;
    el.classList.add('is-pop');
  }
}

function renderCompanionUI({animate = false} = {}) {
  const {char, skin} = getActiveCompanionPair();
  if (!char || !skin) return;

  const skinLabel = formatSkinLabel(char, skin);
  $('#companion-name').textContent = char.nameChs;
  $('#companion-skin-name').textContent = skinLabel;
  $('#companion-jp').textContent = [char.nameJp, char.nameEn].filter(Boolean).join(' · ') || skin.folder;

  const liveNameEl = $('#live-companion-name');
  if (liveNameEl) liveNameEl.textContent = char.nameChs;
  const liveSkinEl = $('#live-companion-skin');
  if (liveSkinEl) liveSkinEl.textContent = skinLabel;

  const fullUrl = skin.assets.full || skin.assets.waitingroom || skin.assets.half || skin.assets.bighead || '';
  const avatarUrl = skin.assets.smallhead || skin.assets.bighead || fullUrl;

  const fullImg = $('#companion-full-img');
  setPortraitImage(fullImg, fullUrl, {startOpacity: '0'});
  const shrineAvatar = $('#companion-avatar-img');
  if (shrineAvatar) shrineAvatar.src = avatarUrl;

  // In-game theatre displays the FULL character portrait (not cropped tiny avatar)
  const boardFullImg = $('#board-companion-img');
  setPortraitImage(boardFullImg, fullUrl, {startOpacity: '0'});
  if (state.liveEmoteCharId !== char.id) {
    state.liveEmoteCharId = char.id;
    const emo = getRandomEmote(char);
    if (emo) popBoardEmote(emo, {persist: true});
  }

  const statsAv = $('#stats-hero-avatar');
  if (statsAv) statsAv.src = avatarUrl;

  if (animate) {
    setCompanionSpeech(
      `已切换为 ${char.nameChs}（${skinLabel}）！`,
      getRandomEmote(char),
    );
  }

  applyChameleonAura(skin);
}

function equipCompanion(charId, folder, {silent = false} = {}) {
  const char = findCharById(charId);
  if (!char) return;
  const skin = char.skins.find(s => s.folder === folder) || char.skins[0];
  state.companion = {charId: char.id, folder: skin.folder};
  saveJsonStorage('tingfeng-ui-companion', state.companion);

  const liveAcct = state.snapshot?.live?.account;
  if (liveAcct) {
    state.accountCompanions[liveAcct] = {...state.companion};
    saveJsonStorage('tingfeng-ui-account-companions', state.accountCompanions);
  }
  renderCompanionUI({animate: !silent});
  if (state.atelierRendered) renderCharacterRoster();
}

function patCompanion(event) {
  const {char} = getActiveCompanionPair();
  if (!char) return;
  const stage = $('#shrine-figure-stage');
  if (stage) {
    stage.classList.remove('is-patted');
    void stage.offsetWidth;
    stage.classList.add('is-patted');
  }
  const liveStage = $('#board-companion-cameo');
  if (liveStage) {
    liveStage.classList.remove('is-patted');
    void liveStage.offsetWidth;
    liveStage.classList.add('is-patted');
  }
  soundFx.softChime();

  const line = COMPANION_LINES.idle[Math.floor(Math.random() * COMPANION_LINES.idle.length)];
  const emo = getRandomEmote(char);
  setCompanionSpeech(line, emo);
  popBoardEmote(emo, {persist: true});

  // Subtle sakura petal flourish at click position (gentle, compact)
  if (event?.clientX != null && event?.clientY != null) {
    ambientController?.burstAt?.(event.clientX, event.clientY, 6);
  }
}

function triggerCompanionCutIn(
  kind = 'riichi',
  {title = '', subtitle = '', charOverride = null, skinOverride = null, force = false} = {},
) {
  const pair = charOverride ? {char: charOverride, skin: skinOverride || charOverride.skins[0]} : getActiveCompanionPair();
  const char = pair.char;
  const skin = pair.skin;
  const hasHalf = Boolean(skin?.assets?.half);
  const portraitUrl = skin?.assets?.half || skin?.assets?.full || skin?.assets?.waitingroom || '';
  const emoteUrl = getRandomEmote(char);
  triggerCutIn({
    kind,
    title,
    subtitle,
    portraitUrl,
    isFullFallback: !hasHalf && Boolean(skin?.assets?.full),
    charName: char ? `${char.nameChs} · ${formatSkinLabel(char, skin)}` : '听风执牌',
    emoteUrl,
    force,
  });
}

async function loadCharacterCatalog() {
  try {
    const cat = await apiJson('/api/characters');
    state.catalog = cat;
    if (cat.available) {
      $('#char-catalog-count').textContent = `${cat.totalCharacters} 位雀士 · ${cat.totalSkins} 套立绘`;
      renderCompanionUI({animate: false});
      const {char} = getActiveCompanionPair();
      if (char) {
        setCompanionSpeech(COMPANION_LINES.idle[0], getRandomEmote(char));
      }
      if (state.activeView === 'characters') renderCharacterAtelier();
    }
  } catch (err) {
    console.warn('Character catalog unavailable:', err);
  }
}

// =========================================================================
// Navigation (Console is the permanent primary stage; other views open as expandable sheets)
// =========================================================================
const SUBPAGE_TITLES = Object.freeze({
  stats: '战绩统计',
  gallery: '和牌画廊',
  replay: '牌谱推演',
  characters: '雀士馆',
  system: '系统诊断',
});

function updateTopbarRunActions() {
  const el = $('#topbar-run-actions');
  if (!el) return;
  const running = Boolean(state.snapshot?.running);
  const dockCollapsed = Boolean($('#workspace-grid')?.classList.contains('is-dock-collapsed'));
  el.hidden = !running || (state.activeView === 'console' && !dockCollapsed);
}

function syncConsoleRailHeight() {
  // Full-viewport window layout stretches both columns natively via CSS Grid 100% height
}

function switchView(viewName, {toggle = false} = {}) {
  const target = (toggle && state.activeView === viewName) ? 'console' : viewName;
  const isSubpage = Boolean(SUBPAGE_TITLES[target]);
  if (state.activeView !== target) soundFx.uiTick();
  state.activeView = isSubpage ? target : 'console';

  const overlay = $('#subpage-overlay');
  const titleEl = $('#subpage-sheet-title');
  const scrollEl = $('#subpage-sheet-scroll');

  $$('.nav-tab').forEach(btn => {
    const active = isSubpage && btn.dataset.view === target;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-expanded', String(active));
  });

  // Console primary view always remains active underneath
  $('#view-console')?.classList.add('is-active');
  $$('#subpage-overlay .view').forEach(sec => {
    sec.classList.toggle('is-active', isSubpage && sec.id === `view-${target}`);
  });

  if (overlay) {
    overlay.hidden = !isSubpage;
  }
  document.body.classList.toggle('is-subpage-open', isSubpage);
  if (isSubpage) {
    if (titleEl) titleEl.textContent = SUBPAGE_TITLES[target] || '';
    if (scrollEl) scrollEl.scrollTop = 0;
  }
  updateTopbarRunActions();

  if (target !== 'replay') stopReplayPlayback();
  if (target === 'stats' && !state.statsLoaded) loadStats();
  if (target === 'gallery' && !state.galleryLoaded) loadGallery(true);
  if (target === 'replay' && !state.replayLoaded) loadReplayRuns();
  if (target === 'characters') renderCharacterAtelier();
  if (target === 'system') loadSystemDiagnostics();
}

// =========================================================================
// Launch Form & Multi-Window Picker
// =========================================================================
function syncFormFromLaunch() {
  const l = state.launch;
  $$('[data-field="players"]').forEach(b => b.classList.toggle('is-active', Number(b.dataset.value) === l.players));
  $$('[data-field="room"]').forEach(b => b.classList.toggle('is-active', (b.dataset.value || null) === l.room));
  $('#opt-fast-start').checked = l.fastStart;
  $('#opt-short-only').checked = l.shortOnly;
  renderWindowPicker();
}

function renderWindowPicker() {
  const box = $('#window-picker');
  if (!box) return;
  const res = state.lastWindowProbe;
  if (!res) {
    box.innerHTML = `<div class="window-status-line"><span class="win-dot"></span><span>点击刷新检测雀魂窗口</span></div>`;
    return;
  }
  const windows = Array.isArray(res.windows) ? res.windows : [];
  if (!res.ok) {
    box.innerHTML = `<div class="window-status-line is-warn"><span class="win-dot"></span><span>${escapeHtml(res.hint)}</span></div>`;
    return;
  }
  if (windows.length === 0) {
    state.launch.windowId = null;
    box.innerHTML = `<div class="window-status-line"><span class="win-dot"></span><span>未检测到雀魂窗口</span></div>`;
    return;
  }
  if (windows.length === 1) {
    const w = windows[0];
    state.launch.windowId = w.id;
    const tag = w.minimized ? '最小化' : w.foreground ? '前台' : '后台';
    box.innerHTML = `
      <div class="window-status-line is-ready">
        <span class="win-dot"></span>
        <span>${escapeHtml(w.title || '雀魂')} · HWND ${w.id}（${tag}）</span>
      </div>`;
    return;
  }

  if (state.launch.windowId && !windows.some(w => w.id === state.launch.windowId)) {
    state.launch.windowId = null;
  }
  const disabled = Boolean(state.snapshot?.running);
  const note = state.launch.windowId
    ? `已选定 HWND ${state.launch.windowId}（共 ${windows.length} 个窗口）`
    : `检测到 ${windows.length} 个雀魂窗口，请点选目标窗口`;

  box.innerHTML = `
    <div class="window-choice-note">${escapeHtml(note)}</div>
    ${windows.map((w, idx) => {
      const selected = state.launch.windowId === w.id;
      const statusLabel = w.minimized ? '最小化' : w.foreground ? '前台' : '后台';
      return `
        <button type="button" class="window-choice-btn ${selected ? 'is-selected' : ''}" data-window-id="${w.id}" ${disabled ? 'disabled' : ''}>
          <span class="win-choice-main">
            <span class="win-choice-title">窗口 ${idx + 1} · ${escapeHtml(w.title || '雀魂')}</span>
            <span class="win-choice-sub mono">HWND ${w.id}</span>
          </span>
          <span class="win-state-tag">${selected ? '已选' : statusLabel}</span>
        </button>
      `;
    }).join('')}
  `;

  if (!disabled) {
    box.querySelectorAll('.window-choice-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.windowId);
        if (!Number.isSafeInteger(id) || id <= 0) return;
        state.launch.windowId = id;
        renderWindowPicker();
        soundFx.uiTick();
        showToast(`已选定目标窗口 HWND ${id}`);
      });
    });
  }
}

async function runWindowProbe({silent = false} = {}) {
  const btn = $('#probe-window-btn');
  const sysBtn = $('#sys-probe-win-btn');
  if (btn) btn.disabled = true;
  if (sysBtn) sysBtn.disabled = true;
  try {
    const res = await apiJson('/api/windows');
    state.lastWindowProbe = res;
    renderWindowPicker();
    if (state.systemData) renderSystemDiagnostics(state.systemData);
    if (!silent) {
      showToast(res.hint, res.count > 1 ? 'warn' : res.ok ? 'info' : 'error');
    }
  } catch (err) {
    state.lastWindowProbe = {ok: false, count: 0, windows: [], hint: `探测失败：${err.message}`};
    renderWindowPicker();
    if (!silent) showToast(`窗口探测失败：${err.message}`, 'error');
  } finally {
    if (btn) btn.disabled = false;
    if (sysBtn) sysBtn.disabled = false;
  }
}

// =========================================================================
// Live Snapshot, Pipeline & Tabletop Rendering
// =========================================================================
function parsePercentNumber(str) {
  const m = /(\d+(?:\.\d+)?)/.exec(String(str ?? ''));
  return m ? Math.max(0, Math.min(100, Number(m[1]))) : null;
}

function renderSnapshot(snap) {
  if (!snap) return;
  const prevAcct = state.snapshot?.live?.account;
  state.snapshot = snap;

  if (snap.versions) {
    state.versions = snap.versions;
    const v = snap.versions;
    $('#header-versions').textContent = `${v.interface}`;
    $('#yonma-engine-tag').textContent = `听风 ${v.tingfeng}`;
    $('#sanma-engine-tag').textContent = `听元 ${v.tingyuan}`;
  }

  const live = snap.live || {};
  const running = Boolean(snap.running);
  const stopAfter = Boolean(live.stopAfterMatch);

  // Per-account companion auto-switch
  const acct = live.account || null;
  if (acct && acct !== prevAcct) {
    if (state.accountCompanions[acct]) {
      const saved = state.accountCompanions[acct];
      equipCompanion(saved.charId, saved.folder, {silent: true});
    }
  }

  if (running && snap.launchConfig) {
    const nextCfg = snap.launchConfig;
    const same =
      state.launch.players === nextCfg.players &&
      state.launch.room === nextCfg.room &&
      state.launch.fastStart === nextCfg.fastStart &&
      state.launch.shortOnly === nextCfg.shortOnly &&
      state.launch.windowId === (nextCfg.windowId ?? null);
    if (!same) {
      state.launch = {
        players: nextCfg.players === 3 ? 3 : 4,
        room: nextCfg.room || null,
        fastStart: Boolean(nextCfg.fastStart),
        shortOnly: Boolean(nextCfg.shortOnly),
        windowId: nextCfg.windowId ?? null,
      };
      syncFormFromLaunch();
    }
  }

  const acctPill = $('#global-account-pill');
  if (acctPill) {
    acctPill.hidden = !acct;
    if (acct) $('#global-account-name').textContent = acct;
  }
  const liveAcctTag = $('#live-account-tag');
  if (liveAcctTag) {
    liveAcctTag.hidden = !acct;
    if (acct) liveAcctTag.textContent = acct;
  }

  const pill = $('#global-status-pill');
  const pillText = $('#global-status-text');
  pill.className = 'status-pill';
  if (running) {
    if (snap.stopping) {
      pill.classList.add('is-warning');
      pillText.textContent = '停止中';
    } else if (stopAfter) {
      pill.classList.add('is-warning');
      pillText.textContent = '本场后停';
    } else {
      pill.classList.add('is-running');
      pillText.textContent = live.phaseLabel || '运行中';
    }
  } else if (snap.exitCode !== null && snap.exitCode !== 0) {
    pill.classList.add('is-error');
    pillText.textContent = `已退出 (${snap.exitCode})`;
  } else {
    pill.classList.add('is-idle');
    pillText.textContent = '待机';
  }

  $('#console-action-bar').hidden = running;
  $('#running-action-bar').hidden = !running;
  updateTopbarRunActions();

  $('#stop-after-btn').classList.toggle('is-armed', stopAfter);
  $('#topbar-stop-after-btn').classList.toggle('is-armed', stopAfter);
  $('#stop-after-label').textContent = stopAfter ? '已设打完停' : '打完本场';
  $('#topbar-stop-after-btn').textContent = stopAfter ? '已设打完停' : '打完本场';

  const stopBtn = $('#stop-btn');
  if (stopBtn) stopBtn.disabled = Boolean(snap.stopping);
  const topStopBtn = $('#topbar-stop-btn');
  if (topStopBtn) topStopBtn.disabled = Boolean(snap.stopping);
  $('#stop-btn-label').textContent = snap.stopping ? '停止中…' : '立即停止';

  $$('#launch-form [data-field], #launch-form input[type="checkbox"]').forEach(el => {
    el.disabled = running;
  });
  renderWindowPicker();

  renderPipeline(live.startupChecks);

  // Trigger dramatic cut-ins automatically on live game highlights!
  if (running && live.decision) {
    const d = live.decision;
    const sig = `${d.at}|${d.actionText}|${d.yakuman || ''}|${d.firstOpenReason || ''}`;
    if (sig !== state.lastCutInSig) {
      state.lastCutInSig = sig;
      const {char} = getActiveCompanionPair();
      if (d.yakuman) {
        triggerCompanionCutIn('yakuman', {subtitle: `役满机会 · ${d.yakuman}`});
        popBoardEmote(getRandomEmote(char));
      } else if (d.actionText?.startsWith('立直')) {
        triggerCompanionCutIn('riichi', {subtitle: `${d.actionText}${d.winProb ? ` · 和牌率 ${d.winProb}` : ''}`});
        popBoardEmote(getRandomEmote(char));
      } else if (d.firstOpenReason) {
        triggerCompanionCutIn('call', {subtitle: `${d.actionText}（${d.firstOpenReason}）`});
        popBoardEmote(getRandomEmote(char));
      } else if (d.actionText?.startsWith('和牌')) {
        triggerCompanionCutIn('win', {subtitle: d.actionText});
      }
    }
  }

  // Own-win celebration fireworks, gold foil & emotional payoff!
  if (live.lastOwnWin && Number.isInteger(live.lastOwnWin.seq) && live.lastOwnWin.seq > (state.lastOwnWinSeq || 0)) {
    const isInitialHydrate = !state.lastOwnWinInitialized;
    state.lastOwnWinSeq = live.lastOwnWin.seq;
    if (!isInitialHydrate) {
      const {char} = getActiveCompanionPair();
      const emote = getRandomEmote(char);
      popBoardEmote(emote);
      triggerOwnWinCelebration({
        ...live.lastOwnWin,
        charName: char?.name || '执牌侍者',
        emoteUrl: emote?.url || '',
        ambient: ambientFx,
      });
    }
  }
  state.lastOwnWinInitialized = true;

  renderLiveBoard(live, running);
}

function renderPipeline(checks) {
  if (!checks) return;
  const order = ['recognition', 'primaryEngine', 'reducedEngine', 'operation'];
  let passedCount = 0;
  let hasFailed = false;
  let isChecking = false;

  for (const key of order) {
    const info = checks[key];
    const el = $(`#pipeline-list .pipe-row[data-stage="${key}"]`);
    if (!el || !info) continue;
    el.className = `pipe-row is-${info.status || 'idle'}`;
    el.querySelector('.pipe-name').textContent = info.label || key;
    el.querySelector('.pipe-time').textContent = info.elapsedText || '—';
    el.querySelector('.pipe-detail').textContent = info.detail || (
      info.status === 'checking' ? '自检中…'
        : info.status === 'ready' ? '通过'
          : info.status === 'skipped' ? '已跳过'
            : '等待检查'
    );
    if (info.status === 'ready') passedCount++;
    if (info.status === 'failed') hasFailed = true;
    if (info.status === 'checking') isChecking = true;
  }

  const summary = $('#pipeline-summary');
  if (checks.skipped) summary.textContent = '已跳过';
  else if (hasFailed) summary.textContent = '异常';
  else if (passedCount === 4) summary.textContent = '4 / 4 就绪';
  else if (isChecking) summary.textContent = `${passedCount} / 4 自检中`;
  else summary.textContent = '待机';
}

function formatShantenBadge(sh) {
  if (sh === 0) return '听牌';
  if (Number.isInteger(sh) && sh > 0) return `${sh}向听`;
  return null;
}

const FALLBACK_OP_ASSETS = Object.freeze({
  '吃': {code: 'CHI', label: '吃', asset: '/assets/majsoul-ui/op_chi.png'},
  '碰': {code: 'PENG', label: '碰', asset: '/assets/majsoul-ui/op_peng.png'},
  '杠': {code: 'GANG', label: '杠', asset: '/assets/majsoul-ui/op_gang.png'},
  '明杠': {code: 'GANG', label: '杠', asset: '/assets/majsoul-ui/op_gang.png'},
  '暗杠': {code: 'ANGANG', label: '暗杠', subTag: '暗', asset: '/assets/majsoul-ui/op_gang.png'},
  '加杠': {code: 'BUGANG', label: '加杠', subTag: '加', asset: '/assets/majsoul-ui/op_gang.png'},
  '立直': {code: 'LIZHI', label: '立直', asset: '/assets/majsoul-ui/op_lizhi.png'},
  '荣和': {code: 'RONG', label: '荣和', asset: '/assets/majsoul-ui/op_hu.png'},
  '自摸': {code: 'TSUMO', label: '自摸', asset: '/assets/majsoul-ui/op_zimo.png'},
  '和牌': {code: 'HU', label: '和牌', asset: '/assets/majsoul-ui/op_hu.png'},
  '拔北': {code: 'KITA', label: '拔北', asset: '/assets/majsoul-ui/op_babei.png'},
  '九种九牌': {code: 'KYUSHU', label: '流局', subTag: '九种', asset: '/assets/majsoul-ui/op_liuju.png'},
  '跳过': {code: 'PASS', label: '跳过', asset: '/assets/majsoul-ui/op_x.png'},
  '过': {code: 'PASS', label: '跳过', asset: '/assets/majsoul-ui/op_x.png'},
});

const MELD_KIND_LABELS = Object.freeze({
  CHI: '吃',
  PENG: '碰',
  GANG: '明杠',
  ANGANG: '暗杠',
  BUGANG: '加杠',
});

function renderMeldGroupsHtml(melds = [], {size = 'xs', groupClass = 'live-river-meld-group'} = {}) {
  if (!Array.isArray(melds) || !melds.length) return '';
  return melds.map(m => {
    let markedCalled = false;
    const isAnkan = m?.kind === 'ANGANG';
    const kindLabel = MELD_KIND_LABELS[m?.kind] || '副露';
    const tiles = Array.isArray(m?.tiles) ? m.tiles : [];
    const hasCalledIndex = !isAnkan && Number.isInteger(m?.calledIndex) && m.calledIndex >= 0 && m.calledIndex < tiles.length;
    const tilesHtml = tiles.map((t, idx) => {
      let isCalled = false;
      if (!isAnkan) {
        if (hasCalledIndex) {
          isCalled = idx === m.calledIndex;
        } else if (m?.calledTile && !markedCalled && t === m.calledTile) {
          isCalled = true;
          markedCalled = true;
        }
      }
      const isAnkanWing = isAnkan && tiles.length === 4 && (idx === 0 || idx === 3);
      return renderTileHtml(t, {
        size,
        rotated: isCalled,
        riichi: false,
        dimmed: isAnkanWing,
        title: `${kindLabel} · ${tileCodeToChinese(t)}${isCalled ? '（鸣牌）' : ''}`,
      });
    }).join('');
    const ankanTag = isAnkan ? '<span class="meld-kind-tag is-ankan">暗</span>' : '';
    return `<span class="${groupClass}${isAnkan ? ' is-ankan' : ''}" title="${escapeHtml(kindLabel)}">${ankanTag}${tilesHtml}</span>`;
  }).join('');
}

function normalizeUiWaitItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawTile = typeof raw.tile === 'string' ? raw.tile.trim() : '';
  const tile = /^(?:[WBT][0-9]|Z[1-7])$/.test(rawTile) ? rawTile : null;
  const label = typeof raw.label === 'string' && raw.label.trim()
    ? raw.label.trim()
    : (tile ? tileCodeToChinese(tile) : '');
  if (!tile && !label) return null;

  const rawRem = raw.remaining ?? raw.remain;
  const remaining = Number.isInteger(rawRem) && rawRem >= 0 ? rawRem : null;
  const furitenText = typeof raw.furitenText === 'string' && raw.furitenText.trim()
    ? raw.furitenText.trim()
    : (typeof raw.furiten === 'string' ? raw.furiten.trim() : (raw.furiten === true ? '振听' : ''));
  const furiten = Boolean(furitenText || raw.furiten === true);

  let detail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
  if (!detail) {
    const parts = [];
    if (Array.isArray(raw.ron) || Array.isArray(raw.tsumo)) {
      const describe = names => (names.length
        ? names.map(a => (Array.isArray(a) ? a.join('＋') : String(a))).join(' 或 ')
        : '无役');
      const yakuKey = names => JSON.stringify(
        [...new Set(names.map(g => JSON.stringify(Array.isArray(g) ? [...g].sort() : [String(g)])))].sort(),
      );
      const ron = Array.isArray(raw.ron) ? raw.ron : [];
      const tsumo = Array.isArray(raw.tsumo) ? raw.tsumo : [];
      if (Array.isArray(raw.ron) && Array.isArray(raw.tsumo)) {
        parts.push(yakuKey(ron) === yakuKey(tsumo) ? describe(ron) : `荣和：${describe(ron)}；自摸：${describe(tsumo)}`);
      } else {
        parts.push(describe(Array.isArray(raw.ron) ? ron : tsumo));
      }
    } else if (Array.isArray(raw.yaku)) {
      if (raw.yaku.some(Array.isArray)) {
        const describeNested = names => (names.length
          ? names.map(a => (Array.isArray(a) ? a.join('＋') : String(a))).join(' 或 ')
          : '无役');
        parts.push(describeNested(raw.yaku));
      } else {
        const cleanYaku = raw.yaku.filter(Boolean).map(String);
        parts.push(cleanYaku.length ? cleanYaku.join('＋') : '无役');
      }
    } else if (typeof raw.yaku === 'string' && raw.yaku.trim()) {
      parts.push(raw.yaku.trim());
    }
    if (remaining !== null) parts.push(`剩余${remaining}张`);
    if (furitenText) parts.push(furitenText);
    if (raw.windsKnown === false) parts.push('风位待确认');
    detail = parts.join('；');
  }

  return {tile, label, detail, remaining, furiten, furitenText};
}

function renderLiveBoard(live, running) {
  const effectiveLive = live || {};
  const analysis = effectiveLive.analysis || null;
  const thinking = effectiveLive.thinking || {active: false};
  const hasBoard = Boolean(
    effectiveLive.round ||
    (effectiveLive.hand && effectiveLive.hand.length) ||
    effectiveLive.decision ||
    analysis,
  );

  $('#live-empty-state').hidden = hasBoard;
  $('#live-board-content').hidden = !hasBoard;
  const handDockEl = $('#stage-hand-dock');
  if (handDockEl) handDockEl.hidden = !hasBoard;
  const thoughtBubbleEl = $('#live-thought-bubble');
  if (thoughtBubbleEl) thoughtBubbleEl.hidden = !hasBoard;
  const goalHudEl = $('#live-goal-hud');
  if (goalHudEl) goalHudEl.hidden = !hasBoard;
  $('#unified-stage-body')?.classList.toggle('is-live', hasBoard);

  const stats = live?.stats || {};
  $('#stat-decisions').textContent = String(stats.decisions ?? 0);
  $('#stat-hands').textContent = String(stats.hands ?? 0);
  $('#stat-recoveries').textContent = String(stats.recoveries ?? 0);
  $('#stat-errors').textContent = String(stats.errors ?? 0);
  $('#live-status-caption').textContent = live?.statusText || (running ? '运行中…' : '听风执牌就绪');

  const readonlyPill = $('#live-readonly-pill');
  if (readonlyPill) readonlyPill.hidden = !hasBoard;

  if (!hasBoard) {
    $('#live-round-title').textContent = running ? (live?.phaseLabel || '等待接入牌局') : '未接入牌局';
    $('#live-round-meta').textContent = running ? (live?.statusText || '') : '';
    $('#live-seat-wind').hidden = true;
    $('#live-shanten-badge').hidden = true;
    $('#live-posture-badge').hidden = true;
    $('#live-dora-wrap').hidden = true;
    return;
  }

  // Round header & live shanten / posture badges
  if (effectiveLive.round) {
    $('#live-round-title').textContent = `${effectiveLive.round.wind}${effectiveLive.round.hand}局 · ${effectiveLive.round.honba}本场`;
    const metaParts = [];
    const rem = effectiveLive.remaining ?? analysis?.table?.wallRemaining ?? null;
    if (rem != null) metaParts.push(`余牌 ${rem}`);
    if (effectiveLive.riichiSticks != null) metaParts.push(`供托 ${effectiveLive.riichiSticks}`);
    $('#live-round-meta').textContent = metaParts.join(' · ') || '对局进行中';

    const windBadge = $('#live-seat-wind');
    if (effectiveLive.round.selfWind) {
      windBadge.hidden = false;
      windBadge.textContent = `${effectiveLive.round.selfWind}家`;
    } else {
      windBadge.hidden = true;
    }
  }

  const shantenNum = analysis?.shanten ?? analysis?.handProfile?.shanten ?? (effectiveLive.waits?.length ? 0 : null);
  const shBadge = $('#live-shanten-badge');
  const shLabel = formatShantenBadge(shantenNum);
  if (shBadge) {
    shBadge.hidden = !shLabel;
    if (shLabel) {
      shBadge.textContent = shLabel;
      shBadge.className = `seal-tag ${shantenNum === 0 ? 'is-vermilion' : 'is-jade'}`;
    }
  }

  const postureBadge = $('#live-posture-badge');
  if (postureBadge) {
    let postureText = '';
    let postureCls = 'is-jade';
    if (thinking.active) {
      postureText = '深度推演中';
      postureCls = 'is-gold';
    } else if (analysis?.yakumanNames?.length) {
      postureText = `役满冲刺`;
      postureCls = 'is-vermilion';
    } else if (analysis?.policy === 'defense') {
      postureText = '防守避铳';
      postureCls = 'is-info';
    } else if (analysis?.actionMeta?.kind === 'LIZHI' || effectiveLive.decision?.actionText?.startsWith('立直')) {
      postureText = '立直进攻';
      postureCls = 'is-vermilion';
    } else if (analysis?.policy === 'nagashi') {
      postureText = '流局满贯';
      postureCls = 'is-gold';
    } else if (analysis?.policy === 'attack') {
      postureText = '进攻推进';
      postureCls = 'is-jade';
    }
    postureBadge.hidden = !postureText;
    if (postureText) {
      postureBadge.textContent = postureText;
      postureBadge.className = `seal-tag ${postureCls}`;
    }
  }

  const dora = (effectiveLive.round?.dora?.length ? effectiveLive.round.dora : analysis?.dora) || [];
  $('#live-dora-wrap').hidden = dora.length === 0;
  $('#live-dora-tiles').innerHTML = dora.length ? renderTileListHtml(dora, {size: 'sm'}) : '';

  // 1. Seats, Scores, Opponent Tenpai Rate & Latest Turn Discard (+ optional full river drawer)
  const tableSeats = analysis?.table?.seats || [];
  const latestMap = effectiveLive.latestTurnDiscards || {};
  const scoreMap = new Map((effectiveLive.scores || []).map(sc => [sc.wind, sc]));
  const seatCards = tableSeats.length
    ? tableSeats.map(s => {
        const scObj = scoreMap.get(s.windLabel);
        const pts = s.score ?? scObj?.score ?? null;
        const dangerCls = s.isSelf ? 'is-self' : s.dangerLevel === 'danger' ? 'is-danger' : s.dangerLevel === 'caution' ? 'is-caution' : '';
        const latest = latestMap[s.windLabel] || s.latestDiscard || null;
        const readyChip = !s.isSelf && s.readyProb != null
          ? `<span class="seat-ready-chip ${s.readyProb >= 60 ? 'is-danger' : s.readyProb >= 25 ? 'is-caution' : 'is-safe'}" title="引擎估计对手当前听牌概率">听 ${s.readyProb >= 99.5 ? '100' : s.readyProb.toFixed(0)}%</span>`
          : '';
        const riskChip = !s.isSelf && s.pRon != null && s.pRon >= 0.1
          ? `<span class="seat-risk-chip ${s.pRon >= 3.5 ? 'is-danger' : s.pRon >= 1.2 ? 'is-caution' : 'is-safe'}" title="对当前弃牌的放铳估计">铳 ${s.pRon.toFixed(1)}%</span>`
          : '';
        const payoutMeta = !s.isSelf && s.meanPoints != null && s.meanPoints > 0
          ? `<span class="seat-payout-meta tabular-nums" title="对手和牌期望打点">均${(s.meanPoints / 1000).toFixed(1)}k</span>`
          : '';
        const latestHtml = latest?.tile
          ? `<div class="seat-latest-discard" title="本巡最新弃牌：${escapeHtml(tileCodeToChinese(latest.tile))}${latest.riichi ? '（立直）' : latest.tsumogiri ? '（摸切）' : '（手切）'}">
               ${renderTileHtml(latest.tile, {size: 'sm', rotated: Boolean(latest.riichi), riichi: Boolean(latest.riichi), dimmed: Boolean(latest.tsumogiri)})}
               <span class="seat-discard-mode">${latest.riichi ? '立直' : latest.tsumogiri ? '摸切' : '手切'}</span>
             </div>`
          : `<div class="seat-latest-discard is-empty"><span>—</span></div>`;
        return `
          <div class="live-seat-card ${dangerCls}">
            <div class="live-seat-info">
              <div class="live-seat-top">
                <span class="seat-w">${escapeHtml(s.windLabel)}家${s.isSelf ? '·自' : (s.posLabel ? `·${s.posLabel[0]}` : '')}</span>
                <div class="live-seat-badges">
                  ${s.riichi ? '<span class="seat-mini-tag is-riichi">立直</span>' : ''}
                  ${s.melds?.length ? `<span class="seat-mini-tag is-meld">副${s.melds.length}</span>` : ''}
                  ${s.kitas > 0 ? `<span class="seat-mini-tag is-kita">北${s.kitas}</span>` : ''}
                </div>
              </div>
              <div class="live-seat-pts tabular-nums">${pts != null ? pts.toLocaleString('zh-CN') : '—'}</div>
              <div class="live-seat-telemetry tabular-nums">
                ${readyChip}${riskChip}${payoutMeta}
              </div>
            </div>
            ${latestHtml}
          </div>
        `;
      }).join('')
    : (effectiveLive.scores || []).map(sc => {
        const latest = latestMap[sc.wind] || null;
        const latestHtml = latest?.tile
          ? `<div class="seat-latest-discard">${renderTileHtml(latest.tile, {size: 'sm', rotated: Boolean(latest.riichi), riichi: Boolean(latest.riichi), dimmed: Boolean(latest.tsumogiri)})}<span class="seat-discard-mode">${latest.riichi ? '立直' : latest.tsumogiri ? '摸切' : '手切'}</span></div>`
          : `<div class="seat-latest-discard is-empty"><span>—</span></div>`;
        return `
          <div class="live-seat-card ${sc.isSelf ? 'is-self' : ''}">
            <div class="live-seat-info">
              <div class="live-seat-top"><span class="seat-w">${escapeHtml(sc.wind)}家${sc.isSelf ? '·自' : ''}</span></div>
              <div class="live-seat-pts tabular-nums">${sc.score.toLocaleString('zh-CN')}</div>
            </div>
            ${latestHtml}
          </div>
        `;
      }).join('');
  $('#live-scores-strip').innerHTML = seatCards;

  const hasRivers = tableSeats.some(s => (s.river?.length || 0) > 0 || (s.melds?.length || 0) > 0 || (s.kitas || 0) > 0);
  const riverToggleBtn = $('#live-river-toggle');
  const riversDrawer = $('#live-rivers-drawer');
  if (riverToggleBtn && riversDrawer) {
    riverToggleBtn.hidden = !hasRivers;
    riverToggleBtn.setAttribute('aria-expanded', String(state.liveRiversExpanded));
    riverToggleBtn.querySelector('span').textContent = state.liveRiversExpanded ? '收起牌河' : '展开牌河';
    riversDrawer.hidden = !hasRivers || !state.liveRiversExpanded;
    if (hasRivers && state.liveRiversExpanded) {
      riversDrawer.innerHTML = tableSeats.map(s => {
        const riverHtml = s.river?.length
          ? s.river.map(t => renderTileHtml(t.tile, {
              size: 'xs',
              rotated: t.riichi,
              riichi: t.riichi,
              dimmed: t.tsumogiri,
              title: t.riichi ? '立直宣言牌' : t.tsumogiri ? '摸切' : '手切',
            })).join('')
          : '<span class="section-note">尚无舍牌</span>';
        const meldsHtml = renderMeldGroupsHtml(s.melds || [], {size: 'xs', groupClass: 'live-river-meld-group'});
        const kitasCount = Number.isInteger(s.kitas) ? s.kitas : 0;
        const kitaHtml = kitasCount > 0
          ? `<span class="live-river-kita-pill" title="拔北 ${kitasCount} 张">${renderTileHtml('Z4', {size: 'xs', title: '拔北'})}<span class="tabular-nums">拔北 ×${kitasCount}</span></span>`
          : '';
        const hasMeldsOrKita = Boolean(meldsHtml || kitaHtml);
        return `
          <div class="live-river-row ${s.isSelf ? 'is-self' : ''}">
            <div class="live-river-who">
              <strong>${escapeHtml(s.windLabel)}家${s.riichi ? ' <span class="seat-mini-tag is-riichi">立直</span>' : ''}</strong>
              <span>${escapeHtml(s.posLabel || '')}</span>
            </div>
            <div class="live-river-content">
              <div class="live-river-tiles">${riverHtml}</div>
              ${hasMeldsOrKita ? `
                <div class="live-river-melds">
                  ${meldsHtml ? '<span class="live-river-meld-label">副露</span>' : ''}
                  ${meldsHtml}
                  ${kitaHtml}
                </div>
              ` : ''}
            </div>
          </div>
        `;
      }).join('');
    }
  }

  // 2. Read-Only Hand + Static Chosen-Discard Marker + Hand Profile Tags + Self Melds
  // Prefer the exact visibleHand from the engine's current decision/thinking snapshot when no newer pending draw occurred
  const hasNewerDraw = Boolean(
    effectiveLive.lastDraw?.tile && (
      effectiveLive.lastDraw.pending ||
      !analysis?.drawnTile ||
      effectiveLive.lastDraw.tile !== analysis.drawnTile
    ),
  );
  const useDecisionHand = Boolean(
    analysis?.visibleHand?.length && (thinking.active || !hasNewerDraw),
  );
  const handTiles = useDecisionHand
    ? [...analysis.visibleHand]
    : (effectiveLive.lastDraw?.tile ? [...(effectiveLive.hand || []), effectiveLive.lastDraw.tile] : [...(effectiveLive.hand || [])]);
  const separateLast = Boolean(
    (!useDecisionHand && effectiveLive.lastDraw?.tile) ||
    (handTiles.length % 3 === 2 && handTiles.length >= 2),
  );

  // Mark the discard chosen by the character statically (no hover lift)
  let highlightIndex = -1;
  let highlightBadge = '';
  let highlightBadgeTone = 'accent';
  if (!thinking.active && useDecisionHand && analysis?.actionMeta?.discardTile) {
    const targetTile = analysis.actionMeta.discardTile;
    highlightIndex = handTiles.lastIndexOf(targetTile);
    if (highlightIndex >= 0) {
      highlightBadge = analysis.actionMeta.kind === 'LIZHI' ? '立直' : '拟切';
      highlightBadgeTone = analysis.actionMeta.kind === 'LIZHI' ? 'danger' : 'accent';
    }
  }

  $('#live-hand-tiles').innerHTML = handTiles.length
    ? renderTileListHtml(handTiles, {
        size: 'lg',
        separateLast,
        highlightIndex,
        highlightBadge,
        highlightBadgeTone,
      })
    : '<span class="section-note">等待识别手牌…</span>';

  const drawTileCode = thinking.active
    ? (thinking.drawnTile || (effectiveLive.lastDraw?.pending ? effectiveLive.lastDraw.tile : null))
    : (effectiveLive.lastDraw?.tile || analysis?.drawnTile || null);
  $('#live-draw-note').textContent = drawTileCode
    ? `摸 ${tileCodeToChinese(drawTileCode)}${effectiveLive.lastDraw?.score ? ` · 置信 ${effectiveLive.lastDraw.score}` : ''} · ${handTiles.length} 张`
    : `${handTiles.length} 张`;

  // Hand profile yaku / dora tags
  const profileTags = analysis?.handProfile?.yakuHints || [];
  const profileBox = $('#live-hand-profile-tags');
  if (profileBox) {
    profileBox.innerHTML = profileTags.map(t => `<span class="badge badge-${t.tone || 'muted'}">${escapeHtml(t.label)}</span>`).join('');
  }

  // Self melds inline (rotate ONLY ONE called tile per meld!)
  const selfSeat = tableSeats.find(s => s.isSelf);
  const selfMeldsBox = $('#live-self-melds');
  if (selfMeldsBox) {
    const melds = selfSeat?.melds || [];
    const kitas = selfSeat?.kitas || 0;
    if (melds.length || kitas > 0) {
      selfMeldsBox.hidden = false;
      selfMeldsBox.innerHTML = [
        renderMeldGroupsHtml(melds, {size: 'md', groupClass: 'self-meld-group'}),
        ...(kitas > 0 ? [`<span class="badge badge-info">拔北 ×${kitas}</span>`] : []),
      ].filter(Boolean).join('');
    } else {
      selfMeldsBox.hidden = true;
      selfMeldsBox.innerHTML = '';
    }
  }

  // 2b. Official Majsoul In-Game Action Buttons (Read-Only Observation)
  let offers = Array.isArray(effectiveLive.actionOffers) && effectiveLive.actionOffers.length
    ? effectiveLive.actionOffers
    : (!thinking.active && Array.isArray(analysis?.actionOffers) && analysis.actionOffers.length ? analysis.actionOffers : []);
  if (!offers.length && Array.isArray(effectiveLive.buttons) && effectiveLive.buttons.length) {
    offers = effectiveLive.buttons
      .map(b => FALLBACK_OP_ASSETS[b])
      .filter(Boolean)
      .map(spec => ({...spec, selected: false, score: null, winProbability: null}));
  }
  const hasSelectedOffer = offers.some(o => o.selected);
  const opRowEl = $('#live-buttons-row');
  if (opRowEl) {
    opRowEl.hidden = false;
    opRowEl.classList.toggle('is-idle', offers.length === 0);
  }
  const offerTileEl = $('#live-op-offer-tile');
  if (offerTileEl) {
    const offerTile = thinking.offerTile || null;
    offerTileEl.hidden = !offerTile;
    if (offerTile) {
      offerTileEl.innerHTML = `<span>对手切</span>${renderTileHtml(offerTile, {size: 'xs'})}`;
    }
  }
  if (offers.length) {
    $('#live-buttons-pills').innerHTML = offers.map(o => {
      const stateCls = o.selected ? 'is-selected' : (hasSelectedOffer ? 'is-unselected' : 'is-pending');
      const scoreMeta = o.score != null
        ? `<span class="ms-op-score tabular-nums">${o.score >= 0 ? '+' + o.score.toFixed(0) : o.score.toFixed(0)}${o.winProbability != null ? ` · ${o.winProbability.toFixed(0)}%` : ''}</span>`
        : '';
      return `
        <div class="ms-op-item ${stateCls}" title="${escapeHtml(o.label)}（仅观察）">
          ${o.selected ? '<span class="ms-op-chosen-tag">选定</span>' : ''}
          ${o.subTag ? `<span class="ms-op-subtag">${escapeHtml(o.subTag)}</span>` : ''}
          <img class="ms-op-img" src="${escapeHtml(o.asset)}" alt="${escapeHtml(o.label)}" draggable="false" />
          ${scoreMeta}
        </div>
      `;
    }).join('');
  } else {
    $('#live-buttons-pills').innerHTML = '<span class="ms-op-idle-note">当前仅常规切牌</span>';
  }

  // 3. Latest Decision Highlight Banner (Always fixed-height slot to prevent layout shift)
  const dec = effectiveLive.decision;
  const showDecCard = Boolean(dec || (analysis && analysis.response));
  const decCardEl = $('#live-decision-card');
  if (decCardEl) {
    decCardEl.hidden = false;
    decCardEl.classList.toggle('is-empty', !showDecCard);
  }
  if (!showDecCard) {
    $('#live-decision-kicker').textContent = thinking.active ? '推演中' : '等待决断';
    $('#live-decision-action').textContent = '等待下一手决策…';
    $('#live-decision-time').textContent = '';
    $('#live-first-open-badge').hidden = true;
    $('#live-yakuman-badge').hidden = true;
    $('#live-decision-metrics').innerHTML = '';
    const hiddenInsEl = $('#live-hidden-insights');
    if (hiddenInsEl) hiddenInsEl.hidden = true;
    $('#live-decision-timing').hidden = true;
  }
  if (showDecCard) {
    const actionLabel = dec?.actionText || analysis?.actionMeta?.label || formatActionResponse(analysis?.response || '');
    $('#live-decision-kicker').textContent = thinking.active ? '上一手决断' : '当前决断';
    $('#live-decision-action').textContent = actionLabel || '—';
    $('#live-decision-time').textContent = dec?.at || analysis?.at || '';

    const foReason = dec?.firstOpenReason || analysis?.firstOpenReasons?.[0]?.label || '';
    const foBadge = $('#live-first-open-badge');
    foBadge.hidden = !foReason;
    foBadge.textContent = foReason;

    const ykText = dec?.yakuman || (analysis?.yakumanNames?.length ? analysis.yakumanNames.join('、') : '');
    const ykBadge = $('#live-yakuman-badge');
    ykBadge.hidden = !ykText;
    ykBadge.textContent = ykText ? `役满机会 · ${ykText}` : '';

    const chips = [];
    if (analysis?.value != null) {
      const cls = analysis.value < 0 ? 'val-neg' : 'val-pos';
      chips.push(`<span>估值 <strong class="${cls}">${analysis.value >= 0 ? '+' + analysis.value.toFixed(1) : analysis.value.toFixed(1)}</strong></span>`);
    }
    const winPct = analysis?.pWin != null ? analysis.pWin : parsePercentNumber(dec?.winProb);
    const ronPct = analysis?.pRon != null ? analysis.pRon : parsePercentNumber(dec?.ronProb);
    if (winPct !== null) {
      chips.push(`<span>和牌 <strong class="val-pos">${winPct.toFixed(1)}%</strong></span>`);
    }
    if (ronPct !== null) {
      chips.push(`<span>当巡铳 <strong class="${ronPct >= 3.5 ? 'val-neg' : ''}">${ronPct.toFixed(2)}%</strong></span>`);
    }
    if (analysis?.topGap != null && analysis.topGap > 0) {
      chips.push(`<span>领先 <strong class="val-pos">+${analysis.topGap.toFixed(1)}</strong></span>`);
    }
    if (analysis?.expectedLoss != null && analysis.expectedLoss > 0) {
      chips.push(`<span>铳损 <strong class="val-neg">-${analysis.expectedLoss}</strong></span>`);
    }
    if (dec?.policyNote) chips.push(`<span class="badge badge-info">${escapeHtml(dec.policyNote)}</span>`);
    $('#live-decision-metrics').innerHTML = chips.join('');

    // Hidden engine internal insights (never written to terminal/log!)
    const ins = analysis?.insights || null;
    const hiddenInsEl = $('#live-hidden-insights');
    if (hiddenInsEl) {
      const hiddenPills = [];
      if (analysis?.turnWinProb != null) {
        hiddenPills.push(`<span class="insight-pill is-gold" title="听牌后单巡内自摸/荣和概率估计">当巡和牌估 <strong>${analysis.turnWinProb.toFixed(1)}%</strong></span>`);
      }
      if (ins?.selectedUke != null) {
        hiddenPills.push(`<span class="insight-pill" title="引擎计算的有效进张数">进张 <strong>${ins.selectedUke}张</strong></span>`);
      }
      if (ins?.horizon != null) {
        hiddenPills.push(`<span class="insight-pill" title="本局剩余自家有效摸牌巡数">余摸 <strong>${ins.horizon}巡</strong></span>`);
      }
      if (ins?.forecastDealIn != null) {
        hiddenPills.push(`<span class="insight-pill ${ins.forecastDealIn >= 12 ? 'is-danger' : ''}" title="本手后续累计放铳概率预测">后续铳率 <strong>${ins.forecastDealIn.toFixed(1)}%</strong></span>`);
      }
      if (ins?.foldReference != null) {
        hiddenPills.push(`<span class="insight-pill" title="引擎完全兜牌防守基准分">兜牌基准 <strong>${ins.foldReference >= 0 ? '+' : ''}${ins.foldReference.toFixed(0)}</strong></span>`);
      }
      hiddenInsEl.hidden = hiddenPills.length === 0;
      hiddenInsEl.innerHTML = hiddenPills.join('');
    }

    const timingEl = $('#live-decision-timing');
    if (dec?.timing) {
      timingEl.hidden = false;
      timingEl.textContent = `识别 ${dec.timing.recognition} · 决策 ${dec.timing.decision}${dec.timing.searchSummary ? `（${dec.timing.searchSummary}）` : ''} · 总计 ${dec.timing.total}`;
    } else if (analysis?.search?.elapsedMs != null) {
      timingEl.hidden = false;
      timingEl.textContent = `推演 ${analysis.search.elapsedMs}ms${analysis.search.nodes != null ? ` · ${analysis.search.nodes.toLocaleString('zh-CN')} 节点` : ''}`;
    } else {
      timingEl.hidden = true;
    }
  }

  // 4a. Candidate Action Evaluation Matrix (Top 5, larger tiles + hidden ukeire)
  const ranked = analysis?.ranked || [];
  const candSummary = $('#live-cand-summary');
  const candList = $('#live-cand-list');
  if (ranked.length) {
    const topRows = ranked.slice(0, 5);
    const scores = topRows.map(r => r.score).filter(v => typeof v === 'number');
    const maxScore = scores.length ? Math.max(...scores) : 0;
    const minScore = scores.length ? Math.min(...scores) : 0;
    const span = Math.max(1, maxScore - minScore);

    candSummary.textContent = analysis?.topGap != null && analysis.topGap > 0
      ? `${ranked.length} 候选 · 领先 +${analysis.topGap.toFixed(1)}`
      : `${ranked.length} 候选`;

    candList.innerHTML = topRows.map(r => {
      const barPct = typeof r.score === 'number'
        ? (scores.length === 1 ? 100 : Math.max(10, Math.round(((r.score - minScore) / span) * 100)))
        : 0;
      const tileThumb = r.discardTile
        ? renderTileHtml(r.discardTile, {size: 'sm'})
        : (r.meldTiles?.length ? renderTileHtml(r.meldTiles[0], {size: 'sm'}) : '');
      const deltaStr = r.isSelected
        ? '<span class="cand-best-tag">最优</span>'
        : (r.deltaFromBest != null ? `<span class="cand-delta">${r.deltaFromBest >= 0 ? '+' : ''}${r.deltaFromBest.toFixed(1)}</span>` : '');
      const reasonBadges = (r.firstOpenReasons || []).slice(0, 2)
        .map(x => `<span class="cand-reason-chip">${escapeHtml(x.label)}</span>`).join('');
      const shTxt = formatShantenBadge(r.shanten);
      return `
        <div class="cand-row ${r.isSelected ? 'is-chosen' : ''}">
          <span class="cand-rank tabular-nums">${r.rank}</span>
          <div class="cand-act-col">
            <div class="cand-act-head">
              ${tileThumb}
              <strong class="cand-act-name">${escapeHtml(r.label)}</strong>
              ${r.routeTag ? `<span class="cand-route-tag">${escapeHtml(r.routeTag)}</span>` : ''}
              ${reasonBadges}
            </div>
            <div class="cand-bar-wrap">
              <div class="cand-bar-track"><div class="cand-bar-fill" style="width:${barPct}%"></div></div>
            </div>
          </div>
          <div class="cand-stats-col tabular-nums">
            <div class="cand-score-line">
              <strong class="cand-score-val">${r.score != null ? (r.score >= 0 ? '+' + r.score.toFixed(1) : r.score.toFixed(1)) : '—'}</strong>
              ${deltaStr}
            </div>
            <div class="cand-sub-metrics">
              ${r.winProbability != null ? `<span>和 ${r.winProbability.toFixed(1)}%</span>` : ''}
              ${r.pRon != null ? `<span class="${r.pRon >= 3.5 ? 'val-neg' : ''}">铳 ${r.pRon.toFixed(2)}%</span>` : ''}
              ${r.uke != null ? `<span>进${r.uke}张</span>` : ''}
              ${shTxt ? `<span>${shTxt}</span>` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
  } else {
    candSummary.textContent = thinking.active ? '推演中…' : '等待数据';
    candList.innerHTML = `<div class="mind-empty">${thinking.active ? '引擎正在展开多巡树搜索，评估全部合法候选动作…' : '等待下一手引擎推送候选排行'}</div>`;
  }

  // 4b. Companion Right-Side Tenpai & Goal HUD (Replaces redundant Route Comparison!)
  const hasExplicitLiveWaits = Array.isArray(effectiveLive.waits) && effectiveLive.waits.length > 0;
  const rawWaits = hasExplicitLiveWaits
    ? effectiveLive.waits
    : (Array.isArray(analysis?.waits) ? analysis.waits : []);
  const nonTenpaiGuard = Number.isInteger(analysis?.shanten) && analysis.shanten > 0;
  const waits = nonTenpaiGuard ? [] : rawWaits.map(normalizeUiWaitItem).filter(Boolean);
  const goalTitleEl = $('#live-goal-title');
  const goalIconEl = $('#live-goal-tingpai-icon');
  const waitsCountEl = $('#live-waits-count');
  const goalProbsEl = $('#live-goal-probs');
  const waitsListEl = $('#live-waits-list');

  if (waits.length) {
    if (goalIconEl) goalIconEl.hidden = false;
    if (goalTitleEl) goalTitleEl.textContent = '听牌待牌';
    const hasRemCount = waits.some(w => Number.isInteger(w.remaining));
    const totalRem = waits.reduce((acc, w) => acc + (Number.isInteger(w.remaining) ? w.remaining : 0), 0);
    if (waitsCountEl) waitsCountEl.textContent = hasRemCount ? `${waits.length}种 · 余${totalRem}张` : `${waits.length}种待牌`;

    if (goalProbsEl) {
      const probTags = [];
      if (analysis?.turnWinProb != null) {
        probTags.push(`<span class="goal-prob-pill is-turn">当巡和 <strong>${analysis.turnWinProb.toFixed(1)}%</strong></span>`);
      }
      if (analysis?.pWin != null) {
        probTags.push(`<span class="goal-prob-pill is-total">全局和 <strong>${analysis.pWin.toFixed(1)}%</strong></span>`);
      }
      goalProbsEl.innerHTML = probTags.join('');
    }
    if (waitsListEl) {
      waitsListEl.innerHTML = waits.map(w => {
        const hasRem = Number.isInteger(w.remaining);
        const displayDetail = hasRem
          ? String(w.detail || '').replace(/(?:^|；)剩余\d+张(?=；|$)/g, '').replace(/^；+|；+$/g, '').trim()
          : (w.detail || '');
        return `
          <div class="wait-chip ${w.furiten ? 'is-furiten' : ''} ${w.remaining === 0 ? 'is-empty' : ''}">
            ${w.tile ? renderTileHtml(w.tile, {size: 'md'}) : ''}
            <div class="wait-chip-meta">
              <div class="wait-chip-title">
                <strong>${escapeHtml(w.label)}</strong>
                ${hasRem ? `<span class="wait-rem-pill tabular-nums ${w.remaining === 0 ? 'is-zero' : ''}">余${w.remaining}</span>` : ''}
                ${w.furiten ? `<img class="ms-furiten-icon" src="/assets/majsoul-ui/pic_zhengting.png" alt="${escapeHtml(w.furitenText || '振听')}" title="${escapeHtml(w.furitenText || '振听')}" />` : ''}
              </div>
              ${displayDetail ? `<span class="wait-chip-detail">${escapeHtml(displayDetail)}</span>` : ''}
            </div>
          </div>
        `;
      }).join('');
    }
  } else {
    if (goalIconEl) goalIconEl.hidden = true;
    if (goalTitleEl) goalTitleEl.textContent = '当前目标';
    if (waitsCountEl) waitsCountEl.textContent = shLabel || '手牌构筑中';
    if (goalProbsEl) {
      const probTags = [];
      if (analysis?.pWin != null) probTags.push(`<span class="goal-prob-pill is-total">和牌估 <strong>${analysis.pWin.toFixed(1)}%</strong></span>`);
      if (analysis?.insights?.selectedUke != null) probTags.push(`<span class="goal-prob-pill is-turn">进张 <strong>${analysis.insights.selectedUke}张</strong></span>`);
      goalProbsEl.innerHTML = probTags.join('');
    }
    if (waitsListEl) {
      const targetHint = analysis?.yakumanNames?.length
        ? `冲刺役满：${analysis.yakumanNames.join(' · ')}`
        : analysis?.policy === 'defense'
          ? '当前优先安全兜牌，规避对手高打点放铳'
          : analysis?.policy === 'nagashi'
            ? '维持幺九牌河，冲击流局满贯'
            : shantenNum === 1
              ? '一向听冲刺中，等待有效进张立刻进听'
              : '稳步整理面子与搭子，兼顾打点与速度';
      waitsListEl.innerHTML = `<div class="goal-nontenpai-note">${escapeHtml(targetHint)}</div>`;
    }
  }

  // 5. Two Independent Charts: Valuation Curve (left) + Win Probability Curve (right)
  const history = effectiveLive.decisionHistory || [];
  const headlineEl = $('#live-val-headline');
  if (headlineEl) {
    const lastValRow = [...history].reverse().find(h => typeof h.value === 'number' || typeof h.off === 'number');
    const lastVal = lastValRow ? (typeof lastValRow.value === 'number' ? lastValRow.value : lastValRow.off) : null;
    if (typeof lastVal === 'number') {
      const cls = lastVal < 0 ? 'val-neg' : 'val-pos';
      headlineEl.innerHTML = `<strong class="${cls}">${lastVal >= 0 ? '+' : ''}${Math.round(lastVal).toLocaleString('zh-CN')}</strong>`;
    } else {
      headlineEl.textContent = '—';
    }
  }
  const winHeadlineEl = $('#live-win-headline');
  if (winHeadlineEl) {
    const lastWinRow = [...history].reverse().find(h => typeof h.pWin === 'number');
    if (lastWinRow && typeof lastWinRow.pWin === 'number') {
      winHeadlineEl.innerHTML = `<strong class="val-win">${lastWinRow.pWin.toFixed(1)}%</strong>`;
    } else {
      winHeadlineEl.textContent = '—';
    }
  }
  renderLiveValueChart($('#live-val-chart'), history, {mode: 'value'});
  renderLiveWinChart($('#live-win-chart'), history);

  // 6. Right Full-Body Companion Thinking Theatre
  const theatre = $('#live-companion-theatre');
  if (theatre) {
    theatre.classList.toggle('is-thinking', Boolean(thinking.active));
  }
  const thoughtStatus = $('#live-thought-status');
  if (thoughtStatus) {
    thoughtStatus.textContent = thinking.active
      ? '深度思辨中…'
      : analysis?.policy === 'defense'
        ? '审慎防守'
        : analysis?.actionMeta?.kind === 'LIZHI'
          ? '立直宣言'
          : analysis?.yakumanNames?.length
            ? '役满瞩目'
            : '思辨决断';
  }
  const monologueEl = $('#live-thought-monologue');
  if (monologueEl) {
    const text = (thinking.active && thinking.monologue)
      || analysis?.monologue
      || (dec ? `选择 ${dec.actionText}${dec.winProb ? `，和牌率 ${dec.winProb}` : ''}${dec.ronProb ? `，放铳率 ${dec.ronProb}` : ''}。` : '凝视手牌与场况，等待下一手进张…');
    monologueEl.textContent = text;
  }

  const computeEl = $('#live-compute-bar');
  if (computeEl) {
    const sr = analysis?.search;
    if (sr && (sr.nodes != null || sr.decisionSeconds != null || sr.budgetId)) {
      const parts = [];
      if (sr.nodes != null) parts.push(`${sr.nodes.toLocaleString('zh-CN')} 节点`);
      if (sr.decisionSeconds != null) parts.push(`${sr.decisionSeconds}s`);
      if (sr.progressLayer?.target) parts.push(`深度 ${sr.progressLayer.completed}/${sr.progressLayer.target}`);
      if (sr.budgetId) parts.push(sr.budgetId);
      computeEl.hidden = false;
      computeEl.textContent = parts.join(' · ');
    } else {
      computeEl.hidden = true;
    }
  }
}

// =========================================================================
// Light-Background Chronicle Log Stream
// =========================================================================
function matchesLogFilter(row) {
  const cat = state.logCategory;
  if (cat === 'decision' && !['decision', 'tenpai', 'win', 'ptGain', 'ptLoss'].includes(row.category)) return false;
  if (cat === 'table' && !['opening', 'draw', 'opponent', 'settlement'].includes(row.category)) return false;
  if (cat === 'alert' && !['recovery', 'error'].includes(row.category)) return false;
  if (state.logSearch) {
    const q = state.logSearch.toLowerCase();
    const hay = `${row.time} ${row.account || ''} ${row.text}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function createLogRowElement(row) {
  const div = document.createElement('div');
  div.className = `log-row cat-${row.category || 'info'}`;
  div.innerHTML = `<span class="log-time tabular-nums">${escapeHtml(row.time)}</span><span class="log-text">${escapeHtml(row.text)}</span>`;
  return div;
}

function scrollLogToBottom() {
  const vp = $('#log-viewport');
  if (!vp) return;
  state.isProgrammaticScroll = true;
  vp.scrollTop = vp.scrollHeight;
  requestAnimationFrame(() => {
    vp.scrollTop = vp.scrollHeight;
    state.isProgrammaticScroll = false;
  });
}

function appendLogRow(row) {
  state.logs.push(row);
  if (state.logs.length > 2500) state.logs.splice(0, state.logs.length - 2500);
  $('#log-count-badge').textContent = `${state.logs.length} 行`;

  if (!matchesLogFilter(row)) return;
  $('#log-empty').hidden = true;
  const linesEl = $('#log-lines');
  linesEl.appendChild(createLogRowElement(row));
  while (linesEl.childElementCount > 1200) linesEl.removeChild(linesEl.firstElementChild);
  if (state.autoScroll) scrollLogToBottom();
}

function rerenderLogs() {
  const linesEl = $('#log-lines');
  linesEl.innerHTML = '';
  const visible = state.logs.filter(matchesLogFilter).slice(-1200);
  $('#log-count-badge').textContent = `${state.logs.length} 行`;
  $('#log-empty').hidden = visible.length > 0;
  const frag = document.createDocumentFragment();
  for (const row of visible) frag.appendChild(createLogRowElement(row));
  linesEl.appendChild(frag);
  if (state.autoScroll) scrollLogToBottom();
}

// =========================================================================
// SSE Stream
// =========================================================================
let eventSource = null;

function setSseBadge(online) {
  const badge = $('#sse-badge');
  if (!badge) return;
  badge.classList.toggle('is-online', online);
  badge.classList.toggle('is-offline', !online);
  badge.title = online ? '实时事件流已连接' : '连接断开，正在自动重连…';
}

function connectEvents() {
  if (eventSource) {
    try { eventSource.close(); } catch {}
  }
  eventSource = new EventSource('/api/events');
  eventSource.onopen = () => setSseBadge(true);
  eventSource.onerror = () => setSseBadge(false);

  eventSource.addEventListener('init', e => {
    setSseBadge(true);
    const data = JSON.parse(e.data);
    renderSnapshot(data.snapshot);
    state.logs = Array.isArray(data.logs) ? data.logs : [];
    rerenderLogs();
  });

  eventSource.addEventListener('state', e => {
    renderSnapshot(JSON.parse(e.data));
  });

  eventSource.addEventListener('log', e => {
    appendLogRow(JSON.parse(e.data));
  });

  eventSource.addEventListener('logs_cleared', () => {
    state.logs = [];
    rerenderLogs();
  });
}

// =========================================================================
// Controller Commands
// =========================================================================
async function startController() {
  const windows = state.lastWindowProbe?.windows ?? [];
  if (windows.length > 1 && !state.launch.windowId) {
    showToast('检测到多个雀魂窗口，请先在左侧点选目标窗口', 'warn');
    return;
  }
  const btn = $('#start-btn');
  btn.disabled = true;
  try {
    const payload = {
      players: state.launch.players,
      room: state.launch.room,
      fastStart: state.launch.fastStart,
      shortOnly: state.launch.shortOnly,
      ...(state.launch.windowId ? {windowId: state.launch.windowId} : {}),
    };
    const snap = await apiJson('/api/control/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.demoActive = false;
    renderSnapshot(snap);
    soundFx.softChime();
    showToast('已启动听风执牌');
  } catch (err) {
    showToast(`启动失败：${err.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function stopController(force = false) {
  try {
    const snap = await apiJson('/api/control/stop', {
      method: 'POST',
      body: JSON.stringify({force}),
    });
    renderSnapshot(snap);
    showToast(force ? '已发送强制终止指令' : '已发送优雅停止信号', force ? 'warn' : 'info');
  } catch (err) {
    showToast(`停止失败：${err.message}`, 'error');
  }
}

async function toggleStopAfterMatch() {
  try {
    await apiJson('/api/control/stop-after-match', {method: 'POST', body: '{}'});
    showToast('已切换「本场结束后停止」状态');
  } catch (err) {
    showToast(`切换失败：${err.message}`, 'error');
  }
}

// =========================================================================
// VIEW 2: Match Analytics (Strictly Separated Account × 4P/3P)
// =========================================================================
async function loadStats() {
  const {game, range} = state.statsFilter;
  try {
    const reqAccount = state.statsFilter.account || 'all';
    const params = new URLSearchParams({game, range, account: reqAccount, limit: '200'});
    let data = await apiJson(`/api/analytics/matches?${params}`);
    const accounts = data.accounts || [];
    const chosen = syncAccountSelect($('#stats-account-select'), accounts, state.statsFilter.account, {includeAll: false});
    if (chosen && chosen !== reqAccount) {
      state.statsFilter.account = chosen;
      const params2 = new URLSearchParams({game, range, account: chosen, limit: '200'});
      data = await apiJson(`/api/analytics/matches?${params2}`);
      syncAccountSelect($('#stats-account-select'), data.accounts || [], chosen, {includeAll: false});
    } else {
      state.statsFilter.account = chosen;
    }
    state.statsLoaded = true;
    state.statsData = data;
    state.statsItems = data.items || [];
    renderStatsView(data);
  } catch (err) {
    showToast(`加载战绩失败：${err.message}`, 'error');
  }
}

function renderActiveStatsChart(data) {
  if (!data) return;
  const container = $('#pt-chart-container');
  const note = $('#stats-pt-range-note');
  const isSanma = data.game === 'sanma';

  if (state.statsChartMode === 'rolling') {
    note.textContent = data.rollingRankSeries?.length ? `${data.rollingRankSeries.length} 场滚动` : '无数据';
    renderRollingRankChart(container, data.rollingRankSeries || [], isSanma ? 3 : 4);
  } else if (state.statsChartMode === 'daily') {
    note.textContent = data.dailySeries?.length ? `近 ${data.dailySeries.length} 个活跃日` : '无数据';
    renderDailyPtChart(container, data.dailySeries || []);
  } else {
    note.textContent = data.ptSeries?.length ? `${data.ptSeries.length} 场` : '无数据';
    renderPtChart(container, data.ptSeries || []);
  }
}

function renderStatsView(data) {
  const s = data.summary || {};
  const st = data.streaks || {};
  const isSanma = data.game === 'sanma';
  const ptColor = s.totalPt == null ? '' : s.totalPt >= 0 ? 'val-pos' : 'val-neg';
  const totalPtText = s.totalPt == null ? '—' : (s.totalPt >= 0 ? `+${s.totalPt}` : String(s.totalPt));
  const avgPtText = s.avgPt == null ? '—' : (s.avgPt >= 0 ? `+${s.avgPt}` : String(s.avgPt));

  // Honor Banner
  const acctLabel = (data.accounts || []).find(a => a.key === data.account)?.label || data.account || '—';
  $('#stats-hero-account').textContent = acctLabel;
  $('#stats-hero-mode').textContent = isSanma ? '三人场 · 听元' : '四人场 · 听风';

  const streakBadges = [];
  if (st.currentFirstStreak >= 2) streakBadges.push(`<span class="badge badge-gold">🔥 ${st.currentFirstStreak} 连一位</span>`);
  if (!isSanma && st.currentTop2Streak >= 2) streakBadges.push(`<span class="badge badge-accent">⚡ ${st.currentTop2Streak} 连前二</span>`);
  if (st.currentAvoidLastStreak >= 3) streakBadges.push(`<span class="badge badge-info">🛡 避末 ${st.currentAvoidLastStreak} 连</span>`);
  if (st.maxFirstStreak >= 2) streakBadges.push(`<span class="badge badge-muted">最长连一位 ${st.maxFirstStreak}</span>`);
  if (!isSanma && st.maxTop2Streak >= 2) streakBadges.push(`<span class="badge badge-muted">最长连前二 ${st.maxTop2Streak}</span>`);
  $('#stats-streak-pills').innerHTML = streakBadges.join('') || `<span class="section-note">稳步积累对局记录</span>`;

  $('#stats-hero-records').innerHTML = `
    <div class="hero-record-cell"><span>单场最高点</span><strong>${st.bestPoints != null ? st.bestPoints.toLocaleString('zh-CN') : '—'}</strong></div>
    <div class="hero-record-cell"><span>单场最高 PT</span><strong class="val-pos">${st.bestPt != null ? (st.bestPt >= 0 ? '+' + st.bestPt : st.bestPt) : '—'}</strong></div>
    <div class="hero-record-cell"><span>最长避末</span><strong>${st.maxAvoidLastStreak ?? 0} 场</strong></div>
  `;

  $('#stats-kpi-grid').innerHTML = `
    <div class="kpi-tile"><span class="kpi-label">统计场次</span><strong class="kpi-value tabular-nums">${s.total ?? 0}</strong></div>
    <div class="kpi-tile"><span class="kpi-label">平均顺位</span><strong class="kpi-value tabular-nums">${s.avgRank ?? '—'}</strong></div>
    <div class="kpi-tile"><span class="kpi-label">一位率</span><strong class="kpi-value tabular-nums">${s.firstRate != null ? s.firstRate + '%' : '—'}</strong>${!isSanma && s.top2Rate != null ? `<span class="kpi-sub">前二率 ${s.top2Rate}%</span>` : ''}</div>
    <div class="kpi-tile"><span class="kpi-label">避末率</span><strong class="kpi-value tabular-nums">${s.avoidLastRate != null ? s.avoidLastRate + '%' : '—'}</strong><span class="kpi-sub">场均 ${s.avgPoints != null ? s.avgPoints.toLocaleString('zh-CN') + ' 点' : '—'}</span></div>
    <div class="kpi-tile"><span class="kpi-label">累计 PT</span><strong class="kpi-value tabular-nums ${ptColor}">${totalPtText}</strong><span class="kpi-sub">场均 ${avgPtText}</span></div>
  `;

  renderActiveStatsChart(data);
  renderRankDistribution($('#rank-dist-container'), s.rankCounts || [], s.rankValid ?? 0, isSanma ? 3 : 4, s.avgRank ?? null);

  const form = data.recentForm || [];
  const formEl = $('#recent-form-strip');
  formEl.innerHTML = form.length
    ? form.map((f, idx) => {
        const players = f.game === 'sanma' ? 3 : 4;
        const rankCls = !f.rank ? 'ru' : (f.rank === players ? 'r-last' : `r${f.rank}`);
        return `<button type="button" class="form-chip ${rankCls}" data-recent-idx="${idx}" title="${escapeHtml(`${f.time} · ${f.pt != null ? (f.pt >= 0 ? '+' + f.pt : f.pt) + ' PT' : ''}（点击看截图）`)}">${f.rank ?? '?'}</button>`;
      }).join('')
    : '<span class="section-note">暂无记录</span>';

  formEl.querySelectorAll('[data-recent-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.recentIdx);
      const lbItems = [];
      let mappedIdx = 0;
      form.forEach((f, i) => {
        if (!f.mediaUrl) return;
        if (i === idx) mappedIdx = lbItems.length;
        lbItems.push({
          url: f.mediaUrl,
          title: `${f.account ? `[${f.account}] ` : ''}${f.game === 'sanma' ? '三麻' : '四麻'} · ${f.rank != null ? `第 ${f.rank} 名` : '终局'}`,
          sub: `${f.time}${f.points != null ? ` · ${f.points}点` : ''}${f.pt != null ? ` · PT ${f.pt >= 0 ? '+' + f.pt : f.pt}` : ''}`,
        });
      });
      if (lbItems.length) openLightbox(lbItems, mappedIdx);
    });
  });

  const items = data.items || [];
  $('#stats-table-count').textContent = `${items.length} 场`;
  const tbody = $('#stats-table-body');
  if (!items.length) {
    tbody.innerHTML = `<tr><td colspan="5"><div class="empty-block compact"><p class="empty-desc">暂无终局记录</p></div></td></tr>`;
    return;
  }

  tbody.innerHTML = items.map((m, idx) => {
    const ptStr = m.pt == null ? '未识别' : (m.pt >= 0 ? `+${m.pt}` : `${m.pt}`);
    const ptCls = m.pt == null ? '' : m.pt >= 0 ? 'val-pos' : 'val-neg';
    const rankCls = m.rank === 1 ? 'badge-accent' : m.rank === m.players ? 'badge-danger' : 'badge-muted';
    return `
      <tr>
        <td class="mono">${escapeHtml(m.timeDisplay)}</td>
        <td><span class="badge ${rankCls}">${m.rank != null ? `第 ${m.rank} 名` : '未识别'}</span></td>
        <td class="num">${m.points != null ? m.points.toLocaleString('zh-CN') : '未识别'}</td>
        <td class="num"><strong class="${ptCls}">${ptStr}</strong></td>
        <td class="num"><button type="button" class="btn btn-xs btn-ghost" data-match-idx="${idx}">查看</button></td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-match-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.matchIdx);
      openLightbox(
        state.statsItems.map(m => ({
          url: m.mediaUrl,
          title: `${m.account ? `[${m.account}] ` : ''}${m.game === 'sanma' ? '三麻' : '四麻'} · ${m.rank != null ? `第 ${m.rank} 名` : '终局'}`,
          sub: `${m.timeDisplay} · ${m.points != null ? m.points + '点' : ''} · PT ${m.pt != null ? (m.pt >= 0 ? '+' + m.pt : m.pt) : '未识别'}`,
        })),
        idx,
      );
    });
  });
}

// =========================================================================
// VIEW 3: Win Gallery + Yaku Frequency Tag Cloud
// =========================================================================
async function loadGallery(reset = true) {
  const {game, tier, account, q, yaku} = state.galleryFilter;
  const offset = reset ? 0 : state.galleryItems.length;
  try {
    const params = new URLSearchParams({game, tier, account, q, yaku, offset: String(offset), limit: '24'});
    const data = await apiJson(`/api/analytics/wins?${params}`);
    state.galleryLoaded = true;
    state.galleryTotal = data.total ?? 0;
    state.galleryItems = reset ? (data.items || []) : [...state.galleryItems, ...(data.items || [])];
    syncAccountSelect($('#gallery-account-select'), data.accounts || [], data.account || 'all');

    const tc = data.tierCounts || {};
    $('#tier-count-all').textContent = String(tc.all ?? 0);
    $('#tier-count-yakuman').textContent = String(tc.yakuman ?? 0);
    $('#tier-count-baiman').textContent = String(tc.baimanPlus ?? 0);
    $('#tier-count-mangan').textContent = String(tc.manganPlus ?? 0);

    renderYakuCloud(data.yakuTags || []);
    renderGalleryGrid();
  } catch (err) {
    showToast(`加载和牌画廊失败：${err.message}`, 'error');
  }
}

function renderYakuCloud(tags = []) {
  const cloud = $('#gallery-yaku-cloud');
  if (!cloud) return;
  if (!tags.length) {
    cloud.hidden = true;
    return;
  }
  cloud.hidden = false;
  const activeYaku = state.galleryFilter.yaku;
  cloud.innerHTML = tags.map(t => {
    const active = activeYaku && activeYaku === t.name;
    return `
      <button type="button" class="yaku-tag-btn ${active ? 'is-active' : ''}" data-yaku-tag="${escapeHtml(t.name)}">
        <span>${escapeHtml(t.name)}</span>
        <span class="yaku-tag-cnt tabular-nums">${t.count}</span>
      </button>
    `;
  }).join('');

  cloud.querySelectorAll('[data-yaku-tag]').forEach(btn => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.yakuTag;
      state.galleryFilter.yaku = state.galleryFilter.yaku === name ? '' : name;
      soundFx.uiTick();
      loadGallery(true);
    });
  });
}

function renderGalleryGrid() {
  const grid = $('#gallery-grid');
  if (!state.galleryItems.length) {
    grid.innerHTML = `<div class="surface empty-block" style="grid-column:1/-1;"><p class="empty-title">没有匹配的和牌截图</p></div>`;
    $('#gallery-footer').hidden = true;
    return;
  }

  grid.innerHTML = state.galleryItems.map((item, idx) => {
    const tierCls = item.tier === 'yakuman' ? 'badge-danger'
      : ['sanbaiman', 'baiman'].includes(item.tier) ? 'badge-gold'
        : ['haneman', 'mangan'].includes(item.tier) ? 'badge-accent'
          : 'badge-muted';
    const isFoil = ['yakuman', 'sanbaiman', 'baiman'].includes(item.tier);
    return `
      <article class="gallery-card ${item.tier === 'yakuman' ? 'is-yakuman' : ''} ${isFoil ? 'is-foil' : ''}" data-win-idx="${idx}" tabindex="0" role="button">
        <div class="gallery-thumb">
          <img src="${escapeHtml(item.mediaUrl)}?w=440" alt="${escapeHtml(item.summary)}" loading="lazy" decoding="async" />
          <span class="badge ${tierCls} gallery-tier-badge">${TIER_LABELS[item.tier] || '和牌'}</span>
          <span class="badge badge-muted gallery-game-badge">${item.game === 'sanma' ? '三麻' : '四麻'}</span>
        </div>
        <div class="gallery-meta">
          <div class="gallery-summary">${escapeHtml(item.summary)}</div>
          <div class="gallery-yaku" title="${escapeHtml(item.yakuSuffix || item.filename)}">${escapeHtml(item.yakuSuffix || '无役种明细')}</div>
          <div class="gallery-foot-row">
            <span class="mono">${escapeHtml(item.timeDisplay)}</span>
            ${item.account ? `<span class="badge badge-gold">${escapeHtml(item.account)}</span>` : ''}
          </div>
        </div>
      </article>
    `;
  }).join('');

  const openIdx = idx => openLightbox(
    state.galleryItems.map(i => ({
      url: i.mediaUrl,
      title: `${i.account ? `[${i.account}] ` : ''}${i.summary}`,
      sub: `${i.timeDisplay} · ${i.game === 'sanma' ? '三麻' : '四麻'}${i.yakuSuffix ? ` · ${i.yakuSuffix}` : ''}`,
    })),
    idx,
  );

  grid.querySelectorAll('.gallery-card').forEach(card => {
    card.addEventListener('click', () => openIdx(Number(card.dataset.winIdx)));
    card.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openIdx(Number(card.dataset.winIdx));
      }
    });
    if (card.classList.contains('is-foil')) {
      card.addEventListener('mousemove', e => {
        const r = card.getBoundingClientRect();
        const x = ((e.clientX - r.left) / r.width) * 100;
        const y = ((e.clientY - r.top) / r.height) * 100;
        card.style.setProperty('--foil-x', `${x.toFixed(1)}%`);
        card.style.setProperty('--foil-y', `${y.toFixed(1)}%`);
      });
    }
  });

  $('#gallery-footer').hidden = state.galleryItems.length >= state.galleryTotal;
}

// =========================================================================
// VIEW 4: Decision Replay (Full 4-Seat Reconstructed Tabletop + Playback)
// =========================================================================
function stopReplayPlayback() {
  state.replayPlaying = false;
  if (state.replayPlayTimer) {
    clearInterval(state.replayPlayTimer);
    state.replayPlayTimer = null;
  }
  const btn = $('#replay-play-btn');
  if (btn) btn.textContent = '自动播放';
}

function toggleReplayPlayback() {
  const decisions = state.replaySessionData?.decisions || [];
  if (decisions.length < 2) return;
  if (state.replayPlaying) {
    stopReplayPlayback();
    return;
  }
  if (state.replayStepIdx >= decisions.length - 1) {
    state.replayStepIdx = 0;
  }
  state.replayPlaying = true;
  renderReplaySteps();
  state.replayPlayTimer = setInterval(() => {
    if (state.replayStepIdx < decisions.length - 1) {
      state.replayStepIdx++;
      soundFx.tileClack();
      renderReplaySteps();
    } else {
      stopReplayPlayback();
    }
  }, state.replaySpeedMs);
}

async function loadReplayRuns() {
  stopReplayPlayback();
  try {
    const params = new URLSearchParams({
      game: state.replayFilter.game,
      account: state.replayFilter.account,
      limit: '50',
    });
    const data = await apiJson(`/api/replay/runs?${params}`);
    state.replayLoaded = true;
    state.replayRuns = data.items || [];
    syncAccountSelect($('#replay-account-select'), data.accounts || [], data.account || 'all');
    renderReplayRunsList();
  } catch (err) {
    showToast(`加载复盘列表失败：${err.message}`, 'error');
  }
}

function renderReplayRunsList() {
  const list = $('#replay-runs-list');
  $('#replay-runs-count').textContent = `${state.replayRuns.length}`;
  if (!state.replayRuns.length) {
    list.innerHTML = `<div class="empty-block compact"><p class="empty-desc">暂无带决策记录的对局</p></div>`;
    return;
  }

  list.innerHTML = state.replayRuns.map(run => {
    const active = state.replaySelectedRun?.id === run.id && state.replaySelectedRun?.game === run.game;
    const totalSteps = Number.isInteger(run.totalDecisions) ? run.totalDecisions : 0;
    const handCount = run.sessions?.length ?? run.handsCompleted ?? 0;
    return `
      <button type="button" class="run-item ${active ? 'is-active' : ''}" data-run-id="${escapeHtml(run.id)}" data-run-game="${escapeHtml(run.game)}">
        <div class="run-item-head">
          <span>${run.game === 'sanma' ? '三麻' : '四麻'} · ${escapeHtml(formatLocalDateTime(run.startedAt))}</span>
          ${run.account ? `<span class="badge badge-gold">${escapeHtml(run.account)}</span>` : ''}
        </div>
        <div class="run-item-sub tabular-nums">
          <span>${handCount} 局 · ${totalSteps} 步</span>
          ${run.engineVersion ? `<span>${escapeHtml(run.engineVersion)}</span>` : ''}
        </div>
      </button>
    `;
  }).join('');

  list.querySelectorAll('.run-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const found = state.replayRuns.find(r => r.id === btn.dataset.runId && r.game === btn.dataset.runGame);
      if (found) selectReplayRun(found);
    });
  });
}

async function selectReplayRun(run, sessionName = null) {
  stopReplayPlayback();
  state.replaySelectedRun = run;
  renderReplayRunsList();

  const chosen = sessionName || run.sessions[0] || 'session';
  $('#replay-empty').hidden = true;
  $('#replay-detail-head').hidden = false;
  $('#replay-body').hidden = false;
  $('#replay-run-title').textContent = `${run.account ? `[${run.account}] ` : ''}${run.game === 'sanma' ? '三麻' : '四麻'} · ${formatLocalDateTime(run.startedAt)}`;
  $('#replay-run-meta').textContent = `${run.sessions.length} 局 · 共 ${run.totalDecisions ?? 0} 步${run.engineVersion ? ` · ${run.engineVersion}` : ''}`;

  const tabsEl = $('#replay-session-tabs');
  tabsEl.innerHTML = run.sessions.map((s, idx) => {
    const cnt = run.sessionStepCounts?.[s];
    const label = cnt != null ? `第 ${idx + 1} 局 (${cnt})` : `第 ${idx + 1} 局`;
    return `<button type="button" class="session-tab ${s === chosen ? 'is-active' : ''}" data-session="${escapeHtml(s)}">${label}</button>`;
  }).join('');

  tabsEl.querySelectorAll('.session-tab').forEach(btn => {
    btn.addEventListener('click', () => selectReplayRun(run, btn.dataset.session));
  });

  $('#replay-step-detail').innerHTML = `<div class="empty-block compact"><p class="empty-desc">正在解析牌谱…</p></div>`;
  try {
    const params = new URLSearchParams({game: run.game, runId: run.id, session: chosen});
    const data = await apiJson(`/api/replay/session?${params}`);
    state.replaySessionData = data;
    state.replayStepIdx = 0;
    renderReplaySteps();
  } catch (err) {
    $('#replay-step-detail').innerHTML = `<div class="empty-block compact"><p class="empty-title">解析失败</p><p class="empty-desc">${escapeHtml(err.message)}</p></div>`;
  }
}

function renderReconstructedTableHtml(d) {
  const table = d.table;
  if (!table || !Array.isArray(table.seats) || !table.seats.length) return '';
  const windNames = ['东', '南', '西', '北'];
  const posLabels = {bottom: '自家', right: '下家', top: '对家', left: '上家'};

  const renderSeatBox = seat => {
    const highDanger = !seat.isSelf && seat.pRon != null && seat.pRon >= 2.5;
    const riverHtml = seat.river.length
      ? seat.river.map(item => renderTileHtml(item.tile, {
          size: 'xs',
          rotated: item.riichi,
          riichi: item.riichi,
          dimmed: item.tsumogiri,
          title: item.riichi ? '立直宣言牌' : item.tsumogiri ? '摸切' : '手切',
        })).join('')
      : '<span class="section-note">尚无舍牌</span>';

    const meldsHtml = seat.melds.length
      ? `<div class="arena-melds">${seat.melds.map(m => {
          let markedCalled = false;
          return `<span class="arena-meld-group">${m.tiles.map(t => {
            const isCalled = Boolean(m.calledTile && !markedCalled && t === m.calledTile);
            if (isCalled) markedCalled = true;
            return renderTileHtml(t, {size: 'xs', rotated: isCalled});
          }).join('')}</span>`;
        }).join('')}</div>`
      : '';

    return `
      <div class="arena-seat pos-${seat.position} ${seat.riichi ? 'is-riichi' : ''} ${highDanger ? 'is-high-danger' : ''}">
        <div class="arena-seat-head">
          <span>${seat.windLabel}家 · ${posLabels[seat.position] || ''}</span>
          <div class="arena-seat-tags">
            ${seat.riichi ? '<span class="badge badge-danger">立直</span>' : ''}
            ${seat.kitas > 0 ? `<span class="badge badge-info">北×${seat.kitas}</span>` : ''}
            ${!seat.isSelf && seat.pRon != null && seat.pRon > 0 ? `<span class="badge ${highDanger ? 'badge-danger' : 'badge-warning'}">铳 ${seat.pRon.toFixed(1)}%</span>` : ''}
          </div>
        </div>
        <div class="arena-river">${riverHtml}</div>
        ${meldsHtml}
      </div>
    `;
  };

  const centerHtml = `
    <div class="arena-center">
      <div class="arena-center-title">${windNames[table.roundWind] ?? '东'}场 · ${table.players === 3 ? '三麻' : '四麻'}</div>
      <div class="arena-center-wall tabular-nums">余牌约 ${table.wallRemaining} 张</div>
      <div class="arena-dora-row">
        ${d.dora.length ? renderTileListHtml(d.dora, {size: 'xs'}) : '<span class="section-note">无宝牌</span>'}
      </div>
    </div>
  `;

  return `
    <div class="replay-table-arena ${table.players === 3 ? 'is-sanma' : ''}">
      ${table.seats.map(renderSeatBox).join('')}
      ${centerHtml}
    </div>
  `;
}

function renderReplayTurningPoints(decisions = []) {
  const box = $('#replay-turning-points');
  if (!box) return;
  if (!Array.isArray(decisions) || decisions.length < 2) {
    box.hidden = true;
    return;
  }
  const points = [];
  const usedIdx = new Set();
  let bestWinIdx = -1, bestWinVal = -1;
  let maxRonIdx = -1, maxRonVal = 0;

  decisions.forEach((d, i) => {
    const resp = String(d.response || '');
    if (resp.startsWith('LIZHI') && !usedIdx.has(i)) {
      points.push({idx: i, label: `#${d.index} 立直`, cls: 'is-riichi'});
      usedIdx.add(i);
    } else if ((d.firstOpenReasons || []).length > 0 && !usedIdx.has(i)) {
      points.push({idx: i, label: `#${d.index} 破门清 · ${d.firstOpenReasons[0].label}`, cls: 'is-call'});
      usedIdx.add(i);
    }
    if (typeof d.metrics?.pWin === 'number' && d.metrics.pWin > bestWinVal) {
      bestWinVal = d.metrics.pWin;
      bestWinIdx = i;
    }
    if (typeof d.metrics?.pRon === 'number' && d.metrics.pRon > maxRonVal) {
      maxRonVal = d.metrics.pRon;
      maxRonIdx = i;
    }
  });

  if (bestWinIdx >= 0 && bestWinVal >= 15 && !usedIdx.has(bestWinIdx)) {
    points.push({idx: bestWinIdx, label: `#${decisions[bestWinIdx].index} 胜率峰值 ${bestWinVal.toFixed(1)}%`, cls: 'is-peak'});
    usedIdx.add(bestWinIdx);
  }
  if (maxRonIdx >= 0 && maxRonVal >= 2.0 && !usedIdx.has(maxRonIdx)) {
    points.push({idx: maxRonIdx, label: `#${decisions[maxRonIdx].index} 最高铳险 ${maxRonVal.toFixed(1)}%`, cls: 'is-danger'});
    usedIdx.add(maxRonIdx);
  }

  if (!points.length) {
    box.hidden = true;
    return;
  }
  points.sort((a, b) => a.idx - b.idx);
  box.hidden = false;
  box.innerHTML = `<span class="tp-label">关键转折</span>` + points.map(p =>
    `<button type="button" class="tp-chip ${p.cls}" data-tp-idx="${p.idx}">${escapeHtml(p.label)}</button>`,
  ).join('');

  box.querySelectorAll('[data-tp-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      stopReplayPlayback();
      state.replayStepIdx = Number(btn.dataset.tpIdx);
      soundFx.tileClack();
      renderReplaySteps();
    });
  });
}

function renderReplaySteps() {
  const data = state.replaySessionData;
  const decisions = data?.decisions || [];
  const strip = $('#replay-step-strip');
  const detail = $('#replay-step-detail');
  const sparkBox = $('#replay-sparkline');

  if (!decisions.length) {
    sparkBox.innerHTML = '';
    const tpBox = $('#replay-turning-points');
    if (tpBox) tpBox.hidden = true;
    strip.innerHTML = '';
    detail.innerHTML = `<div class="empty-block compact"><p class="empty-desc">该局目录内没有已记录的决策数据</p></div>`;
    return;
  }

  renderReplaySparkline(sparkBox, decisions, state.replayStepIdx, idx => {
    stopReplayPlayback();
    state.replayStepIdx = idx;
    soundFx.tileClack();
    renderReplaySteps();
  });
  renderReplayTurningPoints(decisions);

  strip.innerHTML = decisions.map((d, idx) => `
    <button type="button" class="step-pill ${idx === state.replayStepIdx ? 'is-active' : ''}" data-step="${idx}">
      #${d.index} ${escapeHtml(formatActionResponse(d.response))}
    </button>
  `).join('');

  strip.querySelectorAll('.step-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      stopReplayPlayback();
      state.replayStepIdx = Number(btn.dataset.step);
      soundFx.tileClack();
      renderReplaySteps();
    });
  });

  const d = decisions[state.replayStepIdx] || decisions[0];
  const windNames = ['东', '南', '西', '北'];
  const reasonsHtml = (d.firstOpenReasons || []).length
    ? d.firstOpenReasons.map(r => `<span class="seal-tag is-jade">${escapeHtml(r.label)}</span>`).join(' ')
    : '';

  const respParts = String(d.response || '').trim().split(/\s+/);
  const chosenDiscard = (respParts[0] === 'PLAY' || respParts[0] === 'LIZHI') ? respParts[1]
    : ((respParts[0] === 'CHI' || respParts[0] === 'PENG') && respParts.length >= 5) ? respParts[4]
      : null;
  let highlightIdx = -1;
  if (chosenDiscard && Array.isArray(d.visibleHand)) {
    highlightIdx = d.visibleHand.lastIndexOf(chosenDiscard);
  }

  const normalizedResp = String(d.response || '').trim();
  const isSelectedCandidate = candResp => {
    const c = String(candResp || '').trim();
    if (!normalizedResp || !c) return false;
    return c === normalizedResp || c.startsWith(`${normalizedResp} `);
  };

  const scores = (d.ranked || []).map(r => r.score).filter(v => typeof v === 'number');
  const maxScore = scores.length ? Math.max(...scores) : 0;
  const minScore = scores.length ? Math.min(...scores) : 0;
  const scoreSpan = Math.max(1, maxScore - minScore);

  const rankedRows = (d.ranked || []).length
    ? d.ranked.map(r => {
        const pct = typeof r.score === 'number'
          ? (scores.length === 1 ? 100 : Math.max(8, Math.round(((r.score - minScore) / scoreSpan) * 100)))
          : 0;
        return `
          <tr class="${isSelectedCandidate(r.response) ? 'candidate-row-top' : ''}">
            <td class="num">${r.rank}</td>
            <td><strong>${escapeHtml(formatActionResponse(r.response))}</strong> <span class="section-note mono">${escapeHtml(r.response)}</span></td>
            <td class="num">
              <div class="ev-bar-cell">
                <div class="ev-mini-bar"><div class="ev-mini-fill" style="width:${pct}%"></div></div>
                <span>${r.score != null ? r.score.toFixed(1) : '—'}</span>
              </div>
            </td>
            <td class="num">${r.winProbability != null ? r.winProbability.toFixed(2) + '%' : '—'}</td>
            <td class="num">${r.pRon != null ? r.pRon.toFixed(2) + '%' : '—'}</td>
            <td class="num">${r.shanten != null ? r.shanten : '—'}</td>
            <td>${(r.firstOpenReasons || []).map(x => `<span class="badge badge-accent">${escapeHtml(x.label)}</span>`).join(' ') || '—'}</td>
          </tr>
        `;
      }).join('')
    : `<tr><td colspan="7"><div class="empty-block compact"><p class="empty-desc">该手无排位候选明细</p></div></td></tr>`;

  detail.innerHTML = `
    <div class="replay-step-card">
      <div class="replay-meta-bar tabular-nums">
        <div class="replay-meta-chips">
          <span>第 <strong>${d.index}</strong> / ${decisions.length} 步</span>
          <span>场风 <strong>${windNames[d.wind] ?? '—'}</strong> · 自风 <strong>${windNames[d.seat] ?? '—'}</strong></span>
          <span>执行 <strong>${escapeHtml(formatActionResponse(d.response))}</strong></span>
          ${reasonsHtml}
          <span>耗时 <strong>${d.telemetry.elapsedMs != null ? d.telemetry.elapsedMs + ' ms' : '—'}</strong></span>
          <span>节点 <strong>${d.telemetry.nodes != null ? d.telemetry.nodes.toLocaleString('zh-CN') : '—'}</strong></span>
        </div>
        <div class="replay-playback-btns">
          <button type="button" class="btn btn-xs ${state.replayPlaying ? 'btn-amber-soft' : 'btn-accent-soft'}" id="replay-play-btn">${state.replayPlaying ? '暂停' : '自动播放'}</button>
          <button type="button" class="btn btn-xs btn-ghost" id="replay-speed-btn">${state.replaySpeedMs <= 700 ? '2x' : '1x'}</button>
          <button type="button" class="btn btn-xs btn-ghost" id="replay-prev-step" ${state.replayStepIdx <= 0 ? 'disabled' : ''}>上一手</button>
          <button type="button" class="btn btn-xs btn-ghost" id="replay-next-step" ${state.replayStepIdx >= decisions.length - 1 ? 'disabled' : ''}>下一手</button>
        </div>
      </div>

      ${renderReconstructedTableHtml(d)}

      <div class="replay-block">
        <span class="section-label">可见手牌（${d.visibleHand.length} 张${highlightIdx >= 0 ? ' · 已标注所选切牌' : ''}）</span>
        <div class="tile-row hand-row">${d.visibleHand.length ? renderTileListHtml(d.visibleHand, {size: 'md', separateLast: d.visibleHand.length % 3 === 2, highlightIndex: highlightIdx, highlightBadge: highlightIdx >= 0 ? '选定' : ''}) : '<span class="section-note">未记录</span>'}</div>
      </div>

      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th class="num">#</th>
              <th>候选动作</th>
              <th class="num">评分</th>
              <th class="num">和牌率</th>
              <th class="num">放铳率</th>
              <th class="num">向听</th>
              <th>破门清理由</th>
            </tr>
          </thead>
          <tbody>${rankedRows}</tbody>
        </table>
      </div>
    </div>
  `;

  $('#replay-play-btn')?.addEventListener('click', toggleReplayPlayback);
  $('#replay-speed-btn')?.addEventListener('click', () => {
    state.replaySpeedMs = state.replaySpeedMs <= 700 ? 1200 : 600;
    if (state.replayPlaying) {
      stopReplayPlayback();
      toggleReplayPlayback();
    } else {
      renderReplaySteps();
    }
  });
  $('#replay-prev-step')?.addEventListener('click', () => {
    stopReplayPlayback();
    if (state.replayStepIdx > 0) {
      state.replayStepIdx--;
      soundFx.tileClack();
      renderReplaySteps();
    }
  });
  $('#replay-next-step')?.addEventListener('click', () => {
    stopReplayPlayback();
    if (state.replayStepIdx < decisions.length - 1) {
      state.replayStepIdx++;
      soundFx.tileClack();
      renderReplaySteps();
    }
  });
}

// =========================================================================
// VIEW 5: CHARACTER ATELIER (86 Official Characters · 353 Skins · Emotes)
// =========================================================================
function getFilteredCharacters() {
  const chars = state.catalog?.characters || [];
  const {tag, q} = state.atelierFilter;
  const query = q.toLowerCase();
  return chars.filter(c => {
    if (tag === 'fav' && !state.favorites.has(c.id)) return false;
    if (tag === 'spine' && !c.hasSpine) return false;
    if (['summer', 'festival', 'party'].includes(tag)) {
      if (!c.skins.some(s => s.tags.includes(tag))) return false;
    }
    if (query) {
      const hay = `${c.nameChs} ${c.nameJp} ${c.nameEn} ${c.skins.map(s => s.nameChs).join(' ')}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function renderCharacterAtelier() {
  if (!state.catalog?.available) {
    $('#char-roster-grid').innerHTML = `<div class="empty-block" style="grid-column:1/-1;"><p class="empty-title">未加载到雀士素材</p></div>`;
    return;
  }
  state.atelierRendered = true;
  if (!state.atelierCharId) {
    const active = getActiveCompanionPair();
    state.atelierCharId = active.char?.id ?? state.catalog.characters[0].id;
    state.atelierFolder = active.skin?.folder ?? state.catalog.characters[0].skins[0].folder;
  }
  renderCharacterRoster();
  renderAtelierStage();
}

function renderCharacterRoster() {
  const grid = $('#char-roster-grid');
  if (!grid) return;
  const list = getFilteredCharacters();
  const equippedId = getActiveCompanionPair().char?.id;

  if (!list.length) {
    grid.innerHTML = `<div class="empty-block" style="grid-column:1/-1;"><p class="empty-title">没有匹配的雀士</p></div>`;
    return;
  }

  grid.innerHTML = list.map((c, idx) => {
    const thumb = c.skins[0]?.assets?.bighead || c.skins[0]?.assets?.smallhead || '';
    const isSel = c.id === state.atelierCharId;
    const isEq = c.id === equippedId;
    const isFav = state.favorites.has(c.id);
    const loadMode = idx < 24 ? 'eager' : 'lazy';
    return `
      <button type="button" class="char-card ${isSel ? 'is-selected' : ''} ${isEq ? 'is-equipped' : ''}" data-char-id="${c.id}">
        ${isFav ? '<span class="char-card-fav" aria-hidden="true">★</span>' : ''}
        <div class="char-card-thumb">
          <img src="${escapeHtml(thumb)}?w=180" alt="${escapeHtml(c.nameChs)}" loading="${loadMode}" decoding="async" />
        </div>
        <div class="char-card-foot">
          <span class="char-card-name">${escapeHtml(c.nameChs)}</span>
          <span class="char-card-meta"><span>${c.skinCount} 套</span>${c.hasSpine ? '<span class="badge badge-gold">Spine</span>' : ''}</span>
        </div>
      </button>
    `;
  }).join('');

  grid.querySelectorAll('[data-char-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const char = findCharById(Number(btn.dataset.charId));
      if (!char) return;
      state.atelierCharId = char.id;
      const preferredTag = state.atelierFilter.tag;
      const matchingSkin = ['spine', 'summer', 'festival', 'party'].includes(preferredTag)
        ? char.skins.find(s => s.tags.includes(preferredTag))
        : null;
      state.atelierFolder = (matchingSkin || char.skins[0]).folder;
      soundFx.uiTick();
      renderCharacterRoster();
      renderAtelierStage();
    });
  });
}

function renderAtelierStage() {
  const char = findCharById(state.atelierCharId) || state.catalog?.characters?.[0];
  if (!char) return;
  const skin = char.skins.find(s => s.folder === state.atelierFolder) || char.skins[0];
  state.atelierFolder = skin.folder;

  const isOriginalNamedSkin = !skin.nameChs || skin.nameChs === char.nameChs;
  $('#atelier-char-name').textContent = char.nameChs;
  $('#atelier-char-sub').textContent = isOriginalNamedSkin
    ? `原版${char.nameJp ? ` · ${char.nameJp}` : ''}${char.nameEn ? ` · ${char.nameEn}` : ''}${skin.hasSpine ? ' · Spine' : ''}`
    : `${skin.nameChs}${char.nameJp ? ` · ${char.nameJp}` : ''}${skin.hasSpine ? ' · Spine' : ''}`;

  const isFav = state.favorites.has(char.id);
  const favBtn = $('#atelier-fav-btn');
  favBtn.classList.toggle('is-active', isFav);
  favBtn.textContent = isFav ? '★' : '☆';

  const poseLabels = {full: '全身', half: '半身', waitingroom: '名片'};
  const availablePoses = ['full', 'half', 'waitingroom'].filter(k => Boolean(skin.assets?.[k]));
  if (availablePoses.length && !availablePoses.includes(state.atelierPose)) {
    state.atelierPose = availablePoses[0];
  }
  const poseBtn = $('#atelier-pose-btn');
  if (poseBtn) {
    poseBtn.textContent = poseLabels[state.atelierPose] || '全身';
    poseBtn.disabled = availablePoses.length <= 1;
  }

  const fullUrl = skin.assets[state.atelierPose] || skin.assets.full || skin.assets.waitingroom || skin.assets.half || skin.assets.bighead || '';
  const img = $('#atelier-portrait-img');
  img.classList.toggle('is-waitingroom', state.atelierPose === 'waitingroom');
  setPortraitImage(img, fullUrl, {startOpacity: '0.2'});

  const skinsList = $('#atelier-skins-list');
  const charChanged = skinsList.dataset.charId !== String(char.id);
  skinsList.dataset.charId = String(char.id);
  skinsList.innerHTML = char.skins.map(s => {
    const av = s.assets.smallhead || s.assets.bighead || '';
    const active = s.folder === skin.folder;
    return `
      <button type="button" class="skin-chip ${active ? 'is-active' : ''}" data-skin-folder="${escapeHtml(s.folder)}">
        ${av ? `<img src="${escapeHtml(av)}?w=96" alt="" loading="eager" decoding="async" />` : ''}
        <span>${escapeHtml(s.nameChs)}${s.hasSpine ? ' ✦' : ''}</span>
      </button>
    `;
  }).join('');

  if (charChanged) {
    skinsList.scrollLeft = 0;
  }
  const activeChip = skinsList.querySelector('.skin-chip.is-active');
  if (activeChip && skinsList.scrollWidth > skinsList.clientWidth) {
    const listRect = skinsList.getBoundingClientRect();
    const chipRect = activeChip.getBoundingClientRect();
    if (chipRect.left < listRect.left) {
      skinsList.scrollLeft += chipRect.left - listRect.left;
    } else if (chipRect.right > listRect.right) {
      skinsList.scrollLeft += chipRect.right - listRect.right;
    }
  }

  skinsList.querySelectorAll('[data-skin-folder]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.atelierFolder = btn.dataset.skinFolder;
      soundFx.tileClack();
      renderAtelierStage();
    });
  });

  // Official Emote Sticker Wall
  const emotes = char.emotes || [];
  $('#atelier-emote-count').textContent = `${emotes.length} 枚`;
  const wall = $('#atelier-emote-wall');
  wall.innerHTML = emotes.length
    ? emotes.map(e => `
        <button type="button" class="emote-tile-btn" data-emote-url="${escapeHtml(e.url)}" title="点击试演表情">
          <img src="${escapeHtml(e.url)}" alt="${escapeHtml(e.name)}" loading="lazy" />
        </button>
      `).join('')
    : `<div class="section-note">暂无表情包</div>`;

  wall.querySelectorAll('[data-emote-url]').forEach(btn => {
    btn.addEventListener('click', () => {
      const burst = $('#atelier-emote-burst');
      burst.src = btn.dataset.emoteUrl;
      burst.hidden = false;
      soundFx.softChime();
      clearTimeout(burst._t);
      burst._t = setTimeout(() => { burst.hidden = true; }, 2200);
    });
  });
}

// =========================================================================
// VIEW 6: System Diagnostics
// =========================================================================
async function loadSystemDiagnostics() {
  try {
    const data = await apiJson('/api/system');
    state.systemData = data;
    renderExternalBanner(data);
    renderSystemDiagnostics(data);
  } catch (err) {
    showToast(`系统诊断失败：${err.message}`, 'error');
  }
}

function renderExternalBanner(data) {
  const ext = data.externalRunning || [];
  const banner = $('#external-banner');
  if (!ext.length) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  const first = ext[0];
  $('#external-banner-text').textContent =
    `检测到外部终端正在运行${first.game === 'sanma' ? '三麻' : '四麻'}控制器（PID ${first.pid}）${first.latestStatus?.message ? ` · ${first.latestStatus.message}` : ''}`;
}

function renderSystemDiagnostics(data) {
  $('#sys-checked-at').textContent = new Date(data.checkedAt).toLocaleTimeString('zh-CN', {hour12: false});
  const v = data.versions || {};
  $('#sys-version-cards').innerHTML = [
    ['听风执牌', v.interface],
    ['四麻听风', v.tingfeng],
    ['三麻听元', v.tingyuan],
    ['图像识别', v.recognize],
    ['后台执行', v.execute],
    ['Node.js', data.nodeVersion],
  ].map(([label, val]) => `
    <div class="ver-tile">
      <span class="ver-name">${escapeHtml(label)}</span>
      <span class="ver-val tabular-nums">${escapeHtml(val || '—')}</span>
    </div>
  `).join('');

  const sl = data.sanmaLayout || {};
  const yl = data.locks?.yonma?.resident || {};
  const slk = data.locks?.sanma?.resident || {};
  const wp = state.lastWindowProbe;
  const wpSummary = wp
    ? (wp.count > 0
      ? wp.windows.map(w => `HWND ${w.id}${w.minimized ? '(最小化)' : w.foreground ? '(前台)' : '(后台)'}`).join(' / ')
      : wp.hint)
    : '尚未探测';

  $('#sys-runtime-diag').innerHTML = `
    <div class="diag-row">
      <span>雀魂窗口探测</span>
      <span class="badge ${wp ? (wp.count === 1 ? 'badge-accent' : wp.count > 1 ? 'badge-warning' : 'badge-muted') : 'badge-muted'}">${escapeHtml(wpSummary)}</span>
    </div>
    <div class="diag-row">
      <span>三麻拔北区域标定 (layout.json)</span>
      <span class="badge ${sl.verified && sl.kitaComplete ? 'badge-accent' : 'badge-danger'}">${sl.verified && sl.kitaComplete ? '已标定完整' : '标定缺失'}</span>
    </div>
    <div class="diag-row">
      <span>四麻运行锁 (resident.lock)</span>
      <span class="badge ${yl.alive ? 'badge-warning' : 'badge-muted'}">${yl.alive ? `活跃 PID ${yl.pid}` : '空闲'}</span>
    </div>
    <div class="diag-row">
      <span>三麻运行锁 (resident.lock)</span>
      <span class="badge ${slk.alive ? 'badge-warning' : 'badge-muted'}">${slk.alive ? `活跃 PID ${slk.pid}` : '空闲'}</span>
    </div>
  `;

  const allEngines = [...(data.engines?.yonma || []), ...(data.engines?.sanma || [])];
  $('#sys-engines-body').innerHTML = allEngines.map(e => `
    <tr>
      <td><strong>${e.game === 'sanma' ? '三麻听元' : '四麻听风'}</strong> ${escapeHtml(e.release)}</td>
      <td class="mono">${escapeHtml(e.profile)}</td>
      <td class="num">${e.searchSeconds}s</td>
      <td><span class="badge ${e.verified ? 'badge-accent' : e.exists ? 'badge-warning' : 'badge-danger'}">${e.verified ? '校验通过' : e.exists ? '指纹不符' : '缺失'}</span></td>
      <td class="num">${e.sizeMB != null ? e.sizeMB.toFixed(2) + ' MB' : '—'}</td>
      <td class="mono">${escapeHtml(e.sha256Short || '—')}</td>
      <td class="mono path-cell" title="${escapeHtml(e.path)}">${escapeHtml(e.path)}</td>
    </tr>
  `).join('');
}

// =========================================================================
// Lightbox & Modal
// =========================================================================
function openLightbox(items, index = 0) {
  if (!items.length) return;
  state.lightboxItems = items;
  state.lightboxIndex = Math.max(0, Math.min(index, items.length - 1));
  renderLightbox();
  $('#lightbox').hidden = false;
}

function renderLightbox() {
  const item = state.lightboxItems[state.lightboxIndex];
  if (!item) return;
  $('#lightbox-img').src = item.url;
  $('#lightbox-title').textContent = item.title || '截图预览';
  $('#lightbox-sub').textContent = `${item.sub || ''}（${state.lightboxIndex + 1} / ${state.lightboxItems.length}）`;
  $('#lightbox-prev').disabled = state.lightboxIndex <= 0;
  $('#lightbox-next').disabled = state.lightboxIndex >= state.lightboxItems.length - 1;
}

function closeLightbox() {
  $('#lightbox').hidden = true;
  $('#lightbox-img').removeAttribute('src');
}

function openModal(id) {
  const el = $(`#${id}`);
  if (el) el.hidden = false;
}

function closeModal(id) {
  const el = $(`#${id}`);
  if (el) el.hidden = true;
}

// =========================================================================
// Interactive Mouse Parallax on Shrine Stage & Atelier Stage
// =========================================================================
function bindParallaxEffects() {
  const shrine = $('#hero-tabletop-card');
  const layer = $('#figure-parallax-layer');
  if (shrine && layer) {
    shrine.addEventListener('mousemove', e => {
      if (state.snapshot?.running) return;
      const rect = shrine.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      layer.style.transform = `translate3d(${(-nx * 14).toFixed(1)}px, ${(-ny * 8).toFixed(1)}px, 0)`;
    });
    shrine.addEventListener('mouseleave', () => {
      layer.style.transform = 'translate3d(0, 0, 0)';
    });
  }

  const atelierWrap = $('#atelier-portrait-wrap');
  const atelierImg = $('#atelier-portrait-img');
  if (atelierWrap && atelierImg) {
    atelierWrap.addEventListener('mousemove', e => {
      const rect = atelierWrap.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      atelierImg.style.transform = `rotateY(${(nx * 10).toFixed(1)}deg) rotateX(${(-ny * 7).toFixed(1)}deg) scale(1.02)`;
    });
    atelierWrap.addEventListener('mouseleave', () => {
      atelierImg.style.transform = '';
    });
  }
}

// =========================================================================
// Event Binding & Bootstrap
// =========================================================================
function bindEvents() {
  $('#brand-home-btn')?.addEventListener('click', () => switchView('console'));
  $$('.nav-tab').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view, {toggle: true}));
  });
  $('#subpage-back-btn')?.addEventListener('click', () => switchView('console'));
  $('#subpage-close-btn')?.addEventListener('click', () => switchView('console'));
  $('#subpage-backdrop')?.addEventListener('click', () => switchView('console'));
  $('#open-atelier-quick-btn')?.addEventListener('click', () => switchView('characters'));

  $('#chameleon-toggle-btn')?.addEventListener('click', () => {
    state.chameleonEnabled = !state.chameleonEnabled;
    try { localStorage.setItem('tingfeng-ui-chameleon', state.chameleonEnabled ? 'on' : 'off'); } catch {}
    const {char, skin} = getActiveCompanionPair();
    applyChameleonAura(skin);
    soundFx.uiTick();
    showToast(
      state.chameleonEnabled
        ? `已开启配色联动（随「${char?.nameChs || '当前雀士'}」立绘主色同步主题）`
        : '已关闭配色联动（恢复默认竹青主题）',
    );
  });

  $('#shortcuts-btn').addEventListener('click', () => openModal('shortcuts-modal'));
  $('#refresh-external-btn').addEventListener('click', loadSystemDiagnostics);

  // Companion Shrine Interactions
  $('#shrine-figure-stage')?.addEventListener('click', e => patCompanion(e));
  $('#board-companion-cameo')?.addEventListener('click', e => patCompanion(e));

  // Live valuation chart mode toggle & live rivers drawer toggle
  $$('#live-chart-mode-tabs [data-live-chart]').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#live-chart-mode-tabs [data-live-chart]').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.liveChartMode = btn.dataset.liveChart;
      soundFx.uiTick();
      if (state.snapshot?.live) {
        renderLiveValueChart($('#live-val-chart'), state.snapshot.live.decisionHistory || [], {mode: state.liveChartMode});
      }
    });
  });

  $('#live-river-toggle')?.addEventListener('click', () => {
    state.liveRiversExpanded = !state.liveRiversExpanded;
    soundFx.uiTick();
    if (state.snapshot) renderLiveBoard(state.snapshot.live, state.snapshot.running);
  });

  // Launch form controls
  $$('#launch-form [data-field="players"]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.launch.players = Number(btn.dataset.value);
      soundFx.uiTick();
      syncFormFromLaunch();
    });
  });

  $$('#launch-form [data-field="room"]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.launch.room = btn.dataset.value || null;
      soundFx.uiTick();
      syncFormFromLaunch();
    });
  });

  $('#opt-fast-start').addEventListener('change', e => {
    state.launch.fastStart = e.target.checked;
    soundFx.uiTick();
    syncFormFromLaunch();
  });
  $('#opt-short-only').addEventListener('change', e => {
    state.launch.shortOnly = e.target.checked;
    soundFx.uiTick();
    syncFormFromLaunch();
  });

  $('#launch-form').addEventListener('submit', e => {
    e.preventDefault();
    startController();
  });

  $('#probe-window-btn').addEventListener('click', () => runWindowProbe({silent: false}));
  $('#sys-probe-win-btn').addEventListener('click', () => runWindowProbe({silent: false}));

  $('#stop-btn').addEventListener('click', () => stopController(false));
  $('#topbar-stop-btn').addEventListener('click', () => stopController(false));
  $('#stop-after-btn').addEventListener('click', toggleStopAfterMatch);
  $('#topbar-stop-after-btn').addEventListener('click', toggleStopAfterMatch);

  // Collapsible embedded control dock for full-window stage immersion
  const setDockCollapsed = collapsed => {
    const grid = $('#workspace-grid');
    const reopen = $('#dock-reopen-btn');
    if (!grid) return;
    grid.classList.toggle('is-dock-collapsed', Boolean(collapsed));
    if (reopen) reopen.hidden = !collapsed;
    updateTopbarRunActions();
    soundFx.uiTick();
  };
  $('#dock-collapse-btn')?.addEventListener('click', () => setDockCollapsed(true));
  $('#dock-reopen-btn')?.addEventListener('click', () => setDockCollapsed(false));

  // Embedded upward floating log drawer toggle (zero compression to stage!)
  const setLogExpanded = expanded => {
    const card = $('#log-card');
    const btn = $('#log-toggle-btn');
    const hint = $('#log-toggle-hint');
    if (!card) return;
    card.classList.toggle('is-collapsed', !expanded);
    if (btn) btn.setAttribute('aria-expanded', String(expanded));
    if (hint) hint.textContent = expanded ? '收起' : '点击展开';
    if (expanded && state.autoScroll) {
      setTimeout(() => scrollLogToBottom(), 230);
    }
  };
  $('#log-toggle-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    const collapsed = $('#log-card')?.classList.contains('is-collapsed');
    setLogExpanded(Boolean(collapsed));
  });
  $('#log-head-close-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    setLogExpanded(false);
  });

  // Log toolbar
  $$('#log-category-tabs .filter-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#log-category-tabs .filter-pill').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.logCategory = btn.dataset.cat;
      rerenderLogs();
    });
  });

  $('#log-search-input').addEventListener('input', e => {
    state.logSearch = e.target.value.trim();
    rerenderLogs();
  });

  $('#log-autoscroll-btn').addEventListener('click', () => {
    state.autoScroll = !state.autoScroll;
    $('#log-autoscroll-btn').classList.toggle('is-active', state.autoScroll);
    if (state.autoScroll) scrollLogToBottom();
  });

  $('#log-viewport').addEventListener('scroll', e => {
    if (state.isProgrammaticScroll) return;
    const vp = e.target;
    const atBottom = vp.scrollHeight - vp.scrollTop - vp.clientHeight < 28;
    if (atBottom !== state.autoScroll) {
      state.autoScroll = atBottom;
      $('#log-autoscroll-btn').classList.toggle('is-active', atBottom);
    }
  });

  $('#log-export-btn').addEventListener('click', () => {
    window.location.href = '/api/logs/export';
  });

  $('#log-clear-btn').addEventListener('click', async () => {
    await apiJson('/api/logs/clear', {method: 'POST', body: '{}'});
    showToast('已清空运行日志');
  });

  // Stats filters & chart modes
  $$('#stats-game-filter .seg-item').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#stats-game-filter .seg-item').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.statsFilter.game = btn.dataset.value;
      soundFx.uiTick();
      loadStats();
    });
  });
  $$('#stats-chart-mode .filter-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#stats-chart-mode .filter-pill').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.statsChartMode = btn.dataset.mode;
      soundFx.uiTick();
      renderActiveStatsChart(state.statsData);
    });
  });
  $('#stats-range-select').addEventListener('change', e => {
    state.statsFilter.range = e.target.value;
    loadStats();
  });
  $('#stats-account-select').addEventListener('change', e => {
    state.statsFilter.account = e.target.value;
    loadStats();
  });
  $('#stats-refresh-btn').addEventListener('click', loadStats);

  // Gallery filters
  $$('#gallery-game-filter .seg-item').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#gallery-game-filter .seg-item').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.galleryFilter.game = btn.dataset.value;
      loadGallery(true);
    });
  });
  $$('#gallery-tier-filter .seg-item').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#gallery-tier-filter .seg-item').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.galleryFilter.tier = btn.dataset.value;
      loadGallery(true);
    });
  });
  $('#gallery-account-select').addEventListener('change', e => {
    state.galleryFilter.account = e.target.value;
    loadGallery(true);
  });
  let gallerySearchTimer = null;
  $('#gallery-search-input').addEventListener('input', e => {
    state.galleryFilter.q = e.target.value.trim();
    clearTimeout(gallerySearchTimer);
    gallerySearchTimer = setTimeout(() => loadGallery(true), 200);
  });
  $('#gallery-load-more-btn').addEventListener('click', () => loadGallery(false));

  // Replay filters
  $$('#replay-game-filter .seg-item').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#replay-game-filter .seg-item').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.replayFilter.game = btn.dataset.value;
      loadReplayRuns();
    });
  });
  $('#replay-account-select').addEventListener('change', e => {
    state.replayFilter.account = e.target.value;
    loadReplayRuns();
  });
  $('#replay-refresh-btn').addEventListener('click', loadReplayRuns);

  // Character Atelier controls
  $$('#char-tag-filter .seg-item').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#char-tag-filter .seg-item').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.atelierFilter.tag = btn.dataset.tag;
      soundFx.uiTick();
      renderCharacterRoster();
    });
  });
  $('#char-search-input')?.addEventListener('input', e => {
    state.atelierFilter.q = e.target.value.trim();
    renderCharacterRoster();
  });
  $('#atelier-fav-btn')?.addEventListener('click', () => {
    if (!state.atelierCharId) return;
    if (state.favorites.has(state.atelierCharId)) state.favorites.delete(state.atelierCharId);
    else state.favorites.add(state.atelierCharId);
    saveJsonStorage('tingfeng-ui-char-favs', [...state.favorites]);
    soundFx.softChime();
    renderAtelierStage();
    renderCharacterRoster();
  });
  $('#atelier-pose-btn')?.addEventListener('click', () => {
    const char = findCharById(state.atelierCharId);
    const skin = char?.skins.find(s => s.folder === state.atelierFolder) || char?.skins?.[0];
    if (!skin) return;
    const poses = ['full', 'half', 'waitingroom'].filter(k => Boolean(skin.assets?.[k]));
    if (poses.length <= 1) return;
    const idx = poses.indexOf(state.atelierPose);
    state.atelierPose = poses[(idx + 1) % poses.length];
    soundFx.uiTick();
    renderAtelierStage();
  });
  $('#atelier-portrait-wrap')?.addEventListener('click', () => {
    const char = findCharById(state.atelierCharId);
    const skin = char?.skins.find(s => s.folder === state.atelierFolder) || char?.skins?.[0];
    if (!char || !skin) return;
    const items = [];
    const labels = {full: '全身立绘', half: '半身特写', waitingroom: '待机名片'};
    for (const k of ['full', 'half', 'waitingroom']) {
      if (skin.assets?.[k]) {
        items.push({
          url: skin.assets[k],
          title: `${char.nameChs} · ${formatSkinLabel(char, skin)}`,
          sub: `${labels[k]}${char.nameJp ? ` · ${char.nameJp}` : ''}`,
        });
      }
    }
    const startIdx = Math.max(0, items.findIndex(x => x.url === skin.assets?.[state.atelierPose]));
    if (items.length) openLightbox(items, startIdx);
  });
  $('#atelier-backdrop-btn')?.addEventListener('click', () => {
    state.atelierBackdropIdx = (state.atelierBackdropIdx + 1) % BACKDROPS.length;
    $('#atelier-stage-canvas').dataset.backdrop = BACKDROPS[state.atelierBackdropIdx];
    soundFx.uiTick();
  });
  $('#atelier-cutin-btn')?.addEventListener('click', () => {
    const char = findCharById(state.atelierCharId);
    const skin = char?.skins.find(s => s.folder === state.atelierFolder) || char?.skins?.[0];
    if (!char) return;
    const modes = [
      {kind: 'riichi', title: '立直', btn: '役满切入'},
      {kind: 'yakuman', title: '役満', btn: '鸣牌切入'},
      {kind: 'call', title: '鳴き', btn: '和了切入'},
      {kind: 'win', title: '和了', btn: '立直切入'},
    ];
    const m = modes[state.atelierCutInIdx++ % modes.length];
    $('#atelier-cutin-btn').textContent = m.btn;
    triggerCompanionCutIn(m.kind, {
      title: m.title,
      subtitle: `${char.nameChs}（${formatSkinLabel(char, skin)}）· 切入试演`,
      charOverride: char,
      skinOverride: skin,
      force: true,
    });
  });
  $('#atelier-equip-btn')?.addEventListener('click', () => {
    if (!state.atelierCharId || !state.atelierFolder) return;
    equipCompanion(state.atelierCharId, state.atelierFolder);
    soundFx.softChime();
    const char = findCharById(state.atelierCharId);
    showToast(`已将 ${char?.nameChs || ''} 设为执牌侍者`);
  });

  const skinsListEl = $('#atelier-skins-list');
  skinsListEl?.addEventListener('wheel', e => {
    if (e.ctrlKey || skinsListEl.scrollWidth <= skinsListEl.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      const delta = e.deltaMode === 1
        ? e.deltaY * 32
        : e.deltaMode === 2
          ? e.deltaY * skinsListEl.clientWidth
          : e.deltaY;
      skinsListEl.scrollLeft += delta;
    }
  }, {passive: false});

  // System diagnostics
  $('#sys-refresh-btn').addEventListener('click', loadSystemDiagnostics);

  // Lightbox & modals
  $('#lightbox-close').addEventListener('click', closeLightbox);
  $('#lightbox-prev').addEventListener('click', () => {
    if (state.lightboxIndex > 0) {
      state.lightboxIndex--;
      renderLightbox();
    }
  });
  $('#lightbox-next').addEventListener('click', () => {
    if (state.lightboxIndex < state.lightboxItems.length - 1) {
      state.lightboxIndex++;
      renderLightbox();
    }
  });
  $('#lightbox').addEventListener('click', e => {
    if (e.target === $('#lightbox') || e.target === $('.lightbox-stage')) closeLightbox();
  });

  $$('[data-close-modal]').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  $$('.modal-backdrop').forEach(bg => {
    bg.addEventListener('click', e => {
      if (e.target === bg) closeModal(bg.id);
    });
  });

  // Global keyboard shortcuts
  document.addEventListener('keydown', e => {
    if (!$('#lightbox').hidden) {
      if (e.key === 'Escape') closeLightbox();
      if (e.key === 'ArrowLeft' && state.lightboxIndex > 0) { state.lightboxIndex--; renderLightbox(); }
      if (e.key === 'ArrowRight' && state.lightboxIndex < state.lightboxItems.length - 1) { state.lightboxIndex++; renderLightbox(); }
      return;
    }
    if (e.key === 'Escape') {
      const openModalEl = $$('.modal-backdrop').find(el => !el.hidden);
      if (openModalEl) {
        $$('.modal-backdrop').forEach(el => { el.hidden = true; });
      } else if (state.activeView !== 'console') {
        switchView('console');
      } else if ($('#log-card') && !$('#log-card').classList.contains('is-collapsed')) {
        $('#log-toggle-btn')?.click();
      }
      return;
    }
    if (isAnyModalOpen()) return;

    const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (e.ctrlKey && e.key === 'Enter' && state.activeView === 'console' && !state.snapshot?.running) {
      e.preventDefault();
      startController();
      return;
    }
    if (e.altKey && e.key.toLowerCase() === 's' && state.snapshot?.running) {
      e.preventDefault();
      toggleStopAfterMatch();
      return;
    }
    if (inInput) return;

    if (state.activeView === 'replay' && state.replaySessionData?.decisions?.length) {
      if (e.key === ' ') {
        e.preventDefault();
        toggleReplayPlayback();
        return;
      }
      if (e.key === 'ArrowLeft' && state.replayStepIdx > 0) {
        e.preventDefault();
        stopReplayPlayback();
        state.replayStepIdx--;
        soundFx.tileClack();
        renderReplaySteps();
        return;
      }
      if (e.key === 'ArrowRight' && state.replayStepIdx < state.replaySessionData.decisions.length - 1) {
        e.preventDefault();
        stopReplayPlayback();
        state.replayStepIdx++;
        soundFx.tileClack();
        renderReplaySteps();
        return;
      }
    }

    const viewKeys = {'1': 'console', '2': 'stats', '3': 'gallery', '4': 'replay', '5': 'characters', '6': 'system'};
    if (viewKeys[e.key]) {
      switchView(viewKeys[e.key]);
    } else if (e.key === '?') {
      openModal('shortcuts-modal');
    } else if (e.key === '/') {
      e.preventDefault();
      if (state.activeView === 'console') $('#log-search-input')?.focus();
      if (state.activeView === 'gallery') $('#gallery-search-input')?.focus();
      if (state.activeView === 'characters') $('#char-search-input')?.focus();
    }
  });

  bindParallaxEffects();

  // Keep right tabletop aligned with left dock when log is collapsed, without shrinking when log expands
  const dockEl = $('.control-dock');
  if (dockEl && typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => syncConsoleRailHeight());
    ro.observe(dockEl);
  }
  window.addEventListener('resize', () => syncConsoleRailHeight(), {passive: true});
}

async function init() {
  initThemeAndSensory();
  bindEvents();
  syncFormFromLaunch();
  requestAnimationFrame(() => syncConsoleRailHeight());
  connectEvents();
  loadCharacterCatalog();
  runWindowProbe({silent: true});
  try {
    const sys = await apiJson('/api/system');
    state.systemData = sys;
    renderExternalBanner(sys);
  } catch {}
}

init();
