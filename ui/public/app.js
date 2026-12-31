import {renderTileHtml, renderTileListHtml, formatActionResponse, tileCodeToChinese} from './tiles.js';
import {
  renderPtChart,
  renderRollingRankChart,
  renderRankDistribution,
  renderDailyPtChart,
  renderReplaySparkline,
  renderLiveValueChart,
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

const DEFAULT_LAUNCH = Object.freeze({
  players: 4,
  scheduledWinds: 1,
  room: null,
  fastStart: false,
  shortOnly: false,
  singleMatch: false,
  saveAllScreenshots: false,
  naku: true,
  windowId: null,
});

function loadSavedLaunch() {
  const saved = loadJsonStorage('tingfeng-ui-launch-prefs', null);
  if (!saved || typeof saved !== 'object') return {...DEFAULT_LAUNCH};
  return {
    players: Number(saved.players) === 3 ? 3 : 4,
    scheduledWinds: Number(saved.scheduledWinds) === 2 ? 2 : 1,
    room: ['bronze', 'silver', 'gold', 'jade'].includes(saved.room) ? saved.room : null,
    fastStart: Boolean(saved.fastStart),
    shortOnly: Boolean(saved.shortOnly),
    singleMatch: Boolean(saved.singleMatch),
    saveAllScreenshots: Boolean(saved.saveAllScreenshots),
    naku: saved.naku === undefined ? true : Boolean(saved.naku),
    windowId: null,
  };
}

function saveLaunchPrefs(launch) {
  const {windowId, ...persistable} = launch;
  saveJsonStorage('tingfeng-ui-launch-prefs', persistable);
}

function buildLocalCommandPreview(opt) {
  const args = [opt.players === 3 ? '-3' : '-4'];
  if (opt.scheduledWinds === 2) args.push('-h');
  if (opt.room) {
    const map = {bronze: '-b', silver: '-s', gold: '-g', jade: '-t'};
    if (map[opt.room]) args.push(map[opt.room]);
  }
  if (opt.saveAllScreenshots) args.push('-d');
  if (opt.fastStart) args.push('-f');
  if (opt.shortOnly) args.push('-l');
  if (opt.singleMatch) args.push('--single');
  if (opt.naku === false) args.push('--no-naku');
  if (opt.windowId) args.push('--window', String(opt.windowId));
  return `node resident.mjs ${args.join(' ')}`;
}

// =========================================================================
// App State
// =========================================================================
const state = {
  activeView: 'console',
  theme: localStorage.getItem('tingfeng-ui-theme') === 'dark' ? 'dark' : 'light',
  lowPower: localStorage.getItem('tingfeng-ui-lowpower') === 'on',
  versions: null,
  launch: loadSavedLaunch(),
  presets: [],
  selectedPresetId: '',
  snapshot: null,
  demoActive: false,
  demoLive: null,
  logs: [],
  logCategory: 'all',
  logSearch: '',
  autoScroll: true,
  isProgrammaticScroll: false,
  logsDirtyWhileCollapsed: false,
  pendingLogBatch: [],
  logFlushRaf: null,
  pendingSnap: null,
  snapFlushRaf: null,
  uptimeTimer: null,
  uptimeStartedAt: null,
  chameleonReqId: 0,
  renderCache: {
    windowPickerKey: '',
    doraKey: '',
    seatsKey: '',
    cluesKey: '',
    beliefsKey: '',
    riversKey: '',
    handKey: '',
    profileKey: '',
    selfMeldsKey: '',
    offersKey: '',
    candKey: '',
    waitsKey: '',
    chartKey: '',
    searchPerfKey: '',
  },
  lastWindowProbe: null,
  lastCutInSig: '',
  liveChartMode: 'dual',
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
// Sensory, Theme (Light Washi / Dark Tenryu), Low-Power & Chameleon Controls
// =========================================================================
function syncThemeButton() {
  const isDark = state.theme === 'dark';
  const btn = $('#theme-toggle-btn');
  const ic = $('#theme-icon');
  btn?.classList.toggle('is-active', isDark);
  if (btn) btn.title = isDark ? '当前：天守夜幕（点击切换和纸日光 · D）' : '当前：和纸日光（点击切换天守夜幕 · D）';
  if (ic) {
    ic.innerHTML = isDark
      ? '<circle cx="9" cy="9" r="3.4"/><path d="M9 2.3v1.6M9 14.1v1.6M2.3 9h1.6M14.1 9h1.6M4.2 4.2l1.2 1.2M12.6 12.6l1.2 1.2M13.8 4.2l-1.2 1.2M5.4 12.6l-1.2 1.2"/>'
      : '<path d="M13.8 11.4A5.8 5.8 0 0 1 6.6 4.2a6 6 0 1 0 7.2 7.2Z"/>';
  }
}

function applyTheme(nextTheme, {toast = false} = {}) {
  state.theme = nextTheme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', state.theme);
  try { localStorage.setItem('tingfeng-ui-theme', state.theme); } catch {}
  syncThemeButton();
  const {skin} = getActiveCompanionPair();
  applyChameleonAura(skin);
  // Refresh live chart colors immediately if visible
  state.renderCache.chartKey = '';
  if (state.demoActive && state.demoLive) {
    renderLiveBoard(state.demoLive, false);
  } else if (state.snapshot?.live) {
    renderLiveBoard(state.snapshot.live, state.snapshot.running);
  }
  if (toast) {
    showToast(state.theme === 'dark' ? '已切换至「天守夜幕」暗色主题' : '已切换至「和纸日光」亮色主题');
  }
}

function applyLowPower(on, {toast = false} = {}) {
  state.lowPower = Boolean(on);
  document.body.classList.toggle('is-low-power', state.lowPower);
  ambientController?.setLowPower?.(state.lowPower);
  $('#lowpower-toggle-btn')?.classList.toggle('is-active', state.lowPower);
  $('#ambient-toggle-btn')?.classList.toggle('is-active', !state.lowPower && Boolean(ambientController?.isEnabled?.()));
  if (state.lowPower) {
    const layer = $('#figure-parallax-layer');
    if (layer) layer.style.transform = '';
  }
  if (toast) {
    showToast(state.lowPower ? '已开启低耗挂机模式（关闭粒子与动画，降低 CPU/GPU 占用）' : '已关闭低耗挂机模式');
  }
}

function initThemeAndSensory() {
  document.documentElement.setAttribute('data-theme', state.theme);
  syncThemeButton();

  ambientController = createAmbientCanvas($('#ambient-canvas'));
  document.body.classList.toggle('is-low-power', state.lowPower);
  $('#lowpower-toggle-btn')?.classList.toggle('is-active', state.lowPower);
  $('#ambient-toggle-btn')?.classList.toggle('is-active', !state.lowPower && ambientController.isEnabled());
  $('#cutin-toggle-btn')?.classList.toggle('is-active', cutInSettings.isEnabled());
  $('#chameleon-toggle-btn')?.classList.toggle('is-active', state.chameleonEnabled);

  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('is-page-hidden', document.hidden);
  });

  $('#theme-toggle-btn')?.addEventListener('click', () => {
    soundFx.uiTick();
    applyTheme(state.theme === 'dark' ? 'light' : 'dark', {toast: true});
  });

  $('#lowpower-toggle-btn')?.addEventListener('click', () => {
    soundFx.uiTick();
    applyLowPower(!state.lowPower, {toast: true});
  });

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
    if (state.lowPower) applyLowPower(false);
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
  const reqId = ++state.chameleonReqId;
  const root = document.documentElement;
  $('#chameleon-toggle-btn')?.classList.toggle('is-active', state.chameleonEnabled);
  if (!state.chameleonEnabled || !skin) {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--on-accent');
    root.style.removeProperty('--accent-deep');
    root.style.removeProperty('--accent-hover');
    root.style.removeProperty('--accent-soft');
    root.style.removeProperty('--accent-border');
    root.style.removeProperty('--bg-mesh-1');
    root.style.removeProperty('--tile-edge');
    root.style.setProperty('--companion-rgb', state.theme === 'dark' ? '45, 212, 191' : '15, 118, 110');
    return;
  }
  const src = skin.assets?.full || skin.assets?.waitingroom || skin.assets?.bighead || skin.assets?.smallhead;
  const col = await extractPortraitColor(src, state.theme);
  if (reqId !== state.chameleonReqId || !state.chameleonEnabled) return;
  if (col?.rgb) {
    root.style.setProperty('--companion-rgb', col.rgb);
    root.style.setProperty('--accent', col.accent);
    if (col.onAccent) root.style.setProperty('--on-accent', col.onAccent);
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
// Launch Form, Presets & Multi-Window Picker
// =========================================================================
function findMatchingPresetId(launch) {
  for (const p of state.presets) {
    const o = p.options || {};
    if (
      (o.players === 3 ? 3 : 4) === launch.players &&
      (Number(o.scheduledWinds) === 2 ? 2 : 1) === (launch.scheduledWinds === 2 ? 2 : 1) &&
      (o.room || null) === (launch.room || null) &&
      Boolean(o.fastStart) === Boolean(launch.fastStart) &&
      Boolean(o.shortOnly) === Boolean(launch.shortOnly) &&
      Boolean(o.singleMatch) === Boolean(launch.singleMatch) &&
      Boolean(o.saveAllScreenshots) === Boolean(launch.saveAllScreenshots) &&
      (o.naku === undefined ? true : Boolean(o.naku)) === Boolean(launch.naku)
    ) {
      return p.id;
    }
  }
  return '';
}

function renderPresetsSelect() {
  const sel = $('#preset-select');
  const delBtn = $('#preset-delete-btn');
  if (!sel) return;
  const builtin = state.presets.filter(p => p.builtin);
  const custom = state.presets.filter(p => !p.builtin);
  const parts = ['<option value="">自定义配置</option>'];
  if (custom.length) {
    parts.push(`<optgroup label="我的预设">${custom.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('')}</optgroup>`);
  }
  if (builtin.length) {
    parts.push(`<optgroup label="内置预设">${builtin.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('')}</optgroup>`);
  }
  sel.innerHTML = parts.join('');
  const matched = state.selectedPresetId && state.presets.some(p => p.id === state.selectedPresetId)
    ? state.selectedPresetId
    : findMatchingPresetId(state.launch);
  state.selectedPresetId = matched;
  sel.value = matched;
  const activePreset = state.presets.find(p => p.id === matched);
  if (delBtn) delBtn.hidden = !(activePreset && !activePreset.builtin);
}

async function loadPresetsList() {
  try {
    const res = await apiJson('/api/presets');
    state.presets = Array.isArray(res.items) ? res.items : [];
    renderPresetsSelect();
  } catch {}
}

function syncFormFromLaunch({persist = true} = {}) {
  const l = state.launch;
  $$('[data-field="players"]').forEach(b => b.classList.toggle('is-active', Number(b.dataset.value) === l.players));
  $$('[data-field="scheduledWinds"]').forEach(b => b.classList.toggle('is-active', Number(b.dataset.value) === (l.scheduledWinds === 2 ? 2 : 1)));
  $$('[data-field="room"]').forEach(b => b.classList.toggle('is-active', (b.dataset.value || null) === l.room));
  if ($('#opt-naku')) $('#opt-naku').checked = l.naku !== false;
  if ($('#opt-single-match')) $('#opt-single-match').checked = Boolean(l.singleMatch);
  if ($('#opt-fast-start')) $('#opt-fast-start').checked = Boolean(l.fastStart);
  if ($('#opt-short-only')) $('#opt-short-only').checked = Boolean(l.shortOnly);
  if ($('#opt-save-screenshots')) $('#opt-save-screenshots').checked = Boolean(l.saveAllScreenshots);
  const cmdEl = $('#launch-cmd-preview');
  if (cmdEl) cmdEl.textContent = buildLocalCommandPreview(l);
  if (persist) saveLaunchPrefs(l);
  state.selectedPresetId = findMatchingPresetId(l);
  renderPresetsSelect();
  renderWindowPicker();
}

function renderWindowPicker(force = false) {
  const box = $('#window-picker');
  if (!box) return;
  const res = state.lastWindowProbe;
  const disabled = Boolean(state.snapshot?.running);
  const key = JSON.stringify([
    disabled,
    state.launch.windowId,
    res?.ok ?? null,
    res?.hint ?? '',
    (res?.windows || []).map(w => [w.id, w.title, w.minimized, w.foreground]),
  ]);
  if (!force && key === state.renderCache.windowPickerKey) return;
  state.renderCache.windowPickerKey = key;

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
    const cmdEl = $('#launch-cmd-preview');
    if (cmdEl) cmdEl.textContent = buildLocalCommandPreview(state.launch);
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
        const cmdEl = $('#launch-cmd-preview');
        if (cmdEl) cmdEl.textContent = buildLocalCommandPreview(state.launch);
        renderWindowPicker(true);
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

function formatUptimeDuration(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad2 = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

function resetLiveRenderCache() {
  state.renderCache.doraKey = '';
  state.renderCache.seatsKey = '';
  state.renderCache.cluesKey = '';
  state.renderCache.beliefsKey = '';
  state.renderCache.riversKey = '';
  state.renderCache.handKey = '';
  state.renderCache.profileKey = '';
  state.renderCache.selfMeldsKey = '';
  state.renderCache.offersKey = '';
  state.renderCache.candKey = '';
  state.renderCache.waitsKey = '';
  state.renderCache.chartKey = '';
  state.renderCache.searchPerfKey = '';
}

function syncUptimeTimer(running, startedAt) {
  const pill = $('#global-uptime-pill');
  if (!pill) return;
  const stopTimer = () => {
    pill.hidden = true;
    state.uptimeStartedAt = null;
    if (state.uptimeTimer) {
      clearInterval(state.uptimeTimer);
      state.uptimeTimer = null;
    }
  };
  if (!running || !startedAt) {
    stopTimer();
    return;
  }
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) {
    stopTimer();
    return;
  }
  const update = () => {
    pill.textContent = formatUptimeDuration(Date.now() - startMs);
  };
  pill.hidden = false;
  update();
  if (!state.uptimeTimer || state.uptimeStartedAt !== startedAt) {
    if (state.uptimeTimer) clearInterval(state.uptimeTimer);
    state.uptimeStartedAt = startedAt;
    state.uptimeTimer = setInterval(update, 1000);
  }
}

function scheduleRenderSnapshot(snap) {
  state.pendingSnap = snap;
  if (state.snapFlushRaf) return;
  state.snapFlushRaf = requestAnimationFrame(() => {
    state.snapFlushRaf = null;
    const latest = state.pendingSnap;
    state.pendingSnap = null;
    if (latest) renderSnapshot(latest);
  });
}

function renderSnapshot(snap) {
  if (!snap) return;
  const prevAcct = state.snapshot?.live?.account;
  state.snapshot = snap;

  if (snap.versions) {
    state.versions = snap.versions;
    const v = snap.versions;
    const verEl = $('#header-versions');
    if (verEl) {
      verEl.textContent = `${v.interface}`;
      verEl.title = `听风执牌 ${v.interface} · 四麻听风 ${v.tingfeng} · 三麻听元 ${v.tingyuan} · 识别 ${v.recognize} · 执行 ${v.execute}`;
    }
    $('#yonma-engine-tag').textContent = `听风 ${v.tingfeng}`;
    $('#sanma-engine-tag').textContent = `听元 ${v.tingyuan}`;
  }

  const live = snap.live || {};
  const running = Boolean(snap.running);
  if (running && state.demoActive) {
    state.demoActive = false;
    state.demoLive = null;
  }
  syncUptimeTimer(running, snap.startedAt);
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
    const nextWinds = Number(nextCfg.scheduledWinds) === 2 ? 2 : 1;
    const nextNaku = nextCfg.naku === undefined ? true : Boolean(nextCfg.naku);
    const same =
      state.launch.players === nextCfg.players &&
      state.launch.scheduledWinds === nextWinds &&
      state.launch.room === nextCfg.room &&
      state.launch.fastStart === nextCfg.fastStart &&
      state.launch.shortOnly === nextCfg.shortOnly &&
      state.launch.singleMatch === Boolean(nextCfg.singleMatch) &&
      state.launch.saveAllScreenshots === Boolean(nextCfg.saveAllScreenshots) &&
      state.launch.naku === nextNaku &&
      state.launch.windowId === (nextCfg.windowId ?? null);
    if (!same) {
      state.launch = {
        players: nextCfg.players === 3 ? 3 : 4,
        scheduledWinds: nextWinds,
        room: nextCfg.room || null,
        fastStart: Boolean(nextCfg.fastStart),
        shortOnly: Boolean(nextCfg.shortOnly),
        singleMatch: Boolean(nextCfg.singleMatch),
        saveAllScreenshots: Boolean(nextCfg.saveAllScreenshots),
        naku: nextNaku,
        windowId: nextCfg.windowId ?? null,
      };
      syncFormFromLaunch({persist: false});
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
    } else if (live.runtime?.frozenImage) {
      pill.classList.add('is-warning');
      pillText.textContent = '画面暂停';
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
    pillText.textContent = state.demoActive ? '界面演示' : '待机';
  }

  $('#console-action-bar').hidden = running;
  $('#running-action-bar').hidden = !running;
  updateTopbarRunActions();

  $('#stop-after-btn').classList.toggle('is-armed', stopAfter);
  $('#topbar-stop-after-btn').classList.toggle('is-armed', stopAfter);
  $('#stop-after-label').textContent = stopAfter ? '已设打完停' : '打完本场';
  $('#topbar-stop-after-btn').textContent = stopAfter ? '已设打完停' : '打完本场';

  // Allow second click during `stopping` to escalate to force tree-kill cleanly
  const stopBtn = $('#stop-btn');
  if (stopBtn) stopBtn.disabled = false;
  const topStopBtn = $('#topbar-stop-btn');
  if (topStopBtn) topStopBtn.disabled = false;
  $('#stop-btn-label').textContent = snap.stopping ? '强制终止' : '立即停止';
  if (topStopBtn) topStopBtn.textContent = snap.stopping ? '强制终止' : '立即停止';

  $$('#launch-form [data-field], #launch-form input[type="checkbox"], #preset-select, #preset-delete-btn').forEach(el => {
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
        charName: char?.nameChs || '执牌侍者',
        emoteUrl: emote || '',
        ambient: ambientController,
      });
    }
  }
  state.lastOwnWinInitialized = true;

  renderLiveBoard(state.demoActive && !running && state.demoLive ? state.demoLive : live, running);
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

function doraTileFromIndicator(ind = '', sanma = false) {
  const safe = String(ind ?? '').trim();
  if (/^[WBT][0-9]$/.test(safe)) {
    const suit = safe[0];
    const n = safe[1] === '0' ? 5 : Number(safe[1]);
    if (sanma && suit === 'W') return n === 1 ? 'W9' : 'W1';
    return `${suit}${n === 9 ? 1 : n + 1}`;
  }
  if (/^Z[1-7]$/.test(safe)) {
    const n = Number(safe[1]);
    if (n <= 4) return `Z${n === 4 ? 1 : n + 1}`;
    return `Z${n === 7 ? 5 : n + 1}`;
  }
  return null;
}

function describeFoldTendency(pct) {
  if (pct >= 75) return '强兜牌防守';
  if (pct >= 50) return '偏防守';
  if (pct >= 25) return '攻防折衷';
  if (pct >= 8) return '偏进攻';
  return '全力进攻';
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
  const exitDemoBtn = $('#exit-demo-btn');
  if (exitDemoBtn) exitDemoBtn.hidden = !(state.demoActive && !running);

  const stats = effectiveLive?.stats || {};
  const rt = effectiveLive?.runtime || {};
  $('#stat-decisions').textContent = String(stats.decisions ?? 0);
  $('#stat-hands').textContent = String(stats.hands ?? 0);
  $('#stat-recoveries').textContent = String(stats.recoveries ?? 0);
  const errCount = Number(stats.errors ?? 0);
  $('#stat-errors').textContent = String(errCount);
  $('#stat-errors-btn')?.classList.toggle('has-errors', errCount > 0);
  $('#live-status-caption').textContent = effectiveLive?.statusText || (running ? '运行中…' : '听风执牌就绪');

  const avgMsWrap = $('#stat-avg-ms-wrap');
  const avgMsEl = $('#stat-avg-ms');
  if (avgMsWrap && avgMsEl) {
    const msVal = rt.avgDecisionMs ?? rt.lastDecisionMs ?? analysis?.search?.elapsedMs ?? null;
    avgMsWrap.hidden = msVal == null;
    if (msVal != null) {
      avgMsEl.textContent = msVal >= 1000 ? `${(msVal / 1000).toFixed(2)}s` : `${msVal}ms`;
    }
  }
  const engWrap = $('#stat-engine-meta-wrap');
  const engEl = $('#stat-engine-meta');
  if (engWrap && engEl) {
    const budget = rt.activeBudget || analysis?.search?.budgetId || '';
    const nodes = rt.lastNodes ?? analysis?.search?.nodes ?? null;
    const parts = [];
    if (budget) parts.push(budget);
    if (nodes != null) parts.push(`${nodes.toLocaleString('zh-CN')} 节点`);
    engWrap.hidden = parts.length === 0;
    if (parts.length) engEl.textContent = parts.join(' · ');
  }

  const readonlyPill = $('#live-readonly-pill');
  if (readonlyPill) readonlyPill.hidden = !hasBoard;

  if (!hasBoard) {
    $('#live-round-title').textContent = running ? (effectiveLive?.phaseLabel || '等待接入牌局') : '未接入牌局';
    $('#live-round-meta').textContent = running ? (effectiveLive?.statusText || '') : '';
    $('#live-seat-wind').hidden = true;
    $('#live-shanten-badge').hidden = true;
    $('#live-posture-badge').hidden = true;
    $('#live-dora-wrap').hidden = true;
    const wm = $('#live-wall-meter');
    if (wm) wm.hidden = true;
    resetLiveRenderCache();
    return;
  }

  const isSanma = (analysis?.table?.players === 3) || (effectiveLive.scores?.length === 3);

  // Round header & live shanten / posture badges + wall progress meter
  if (effectiveLive.round) {
    $('#live-round-title').textContent = `${effectiveLive.round.wind}${effectiveLive.round.hand}局 · ${effectiveLive.round.honba}本场`;
    const metaParts = [];
    const rem = effectiveLive.remaining ?? analysis?.table?.wallRemaining ?? null;
    if (rem != null) metaParts.push(`余牌 ${rem}`);
    if (effectiveLive.riichiSticks != null) metaParts.push(`供托 ${effectiveLive.riichiSticks}`);
    $('#live-round-meta').textContent = metaParts.join(' · ') || '对局进行中';

    const wallMeter = $('#live-wall-meter');
    const wallFill = $('#live-wall-meter-fill');
    if (wallMeter && wallFill) {
      if (rem != null) {
        const maxWall = isSanma ? 55 : 70;
        const pct = Math.max(0, Math.min(100, Math.round((rem / maxWall) * 100)));
        wallMeter.hidden = false;
        wallMeter.classList.toggle('is-low', rem <= 14);
        wallMeter.title = `剩余牌山 ${rem} / ${maxWall} 张（${pct}%）`;
        wallFill.style.width = `${pct}%`;
      } else {
        wallMeter.hidden = true;
      }
    }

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
      shBadge.className = `seal-tag ${shantenNum === 0 ? 'is-gold' : 'is-jade'}`;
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
    } else if (analysis?.policy === 'defense' || (analysis?.foldProbability != null && analysis.foldProbability > 50)) {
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
  const doraKey = `${isSanma ? '3' : '4'}|${dora.join(',')}`;
  if (doraKey !== state.renderCache.doraKey) {
    state.renderCache.doraKey = doraKey;
    $('#live-dora-tiles').innerHTML = dora.length
      ? dora.map(ind => {
          const actual = doraTileFromIndicator(ind, isSanma);
          const tip = actual
            ? `指示牌 ${tileCodeToChinese(ind)} → 宝牌 ${tileCodeToChinese(actual)}`
            : `宝牌指示 ${tileCodeToChinese(ind)}`;
          return renderTileHtml(ind, {size: 'sm', title: tip});
        }).join('')
      : '';
  }

  // 1. Seats, Scores, Ranks, Point Diff, Opponent Tenpai Rate & Latest Turn Discard
  const tableSeats = analysis?.table?.seats || [];
  const latestMap = effectiveLive.latestTurnDiscards || {};
  const scoreMap = new Map((effectiveLive.scores || []).map(sc => [sc.wind, sc]));
  const seatCount = tableSeats.length || effectiveLive.scores?.length || 4;
  const rawScoreEntries = tableSeats.length
    ? tableSeats.map(s => ({wind: s.windLabel, isSelf: s.isSelf, pts: s.score ?? scoreMap.get(s.windLabel)?.score ?? null}))
    : (effectiveLive.scores || []).map(sc => ({wind: sc.wind, isSelf: sc.isSelf, pts: sc.score}));
  const selfPts = rawScoreEntries.find(x => x.isSelf)?.pts ?? null;
  const rankedByPts = [...rawScoreEntries]
    .filter(x => Number.isFinite(x.pts))
    .sort((a, b) => b.pts - a.pts);
  const rankByWind = new Map();
  rankedByPts.forEach((entry, idx) => rankByWind.set(entry.wind, idx + 1));

  const renderRankTag = wind => {
    const r = rankByWind.get(wind);
    if (!r) return '';
    const cls = r === 1 ? 'is-rank-1' : r === seatCount ? 'is-rank-last' : '';
    return `<span class="seat-rank-badge ${cls}" title="当前第 ${r} 位">${r}</span>`;
  };
  const renderDiffTag = (pts, isSelf) => {
    if (isSelf || !Number.isFinite(pts) || !Number.isFinite(selfPts)) return '';
    const diff = pts - selfPts;
    if (diff === 0) return `<span class="seat-diff-pill">平点</span>`;
    const sign = diff > 0 ? '+' : '';
    return `<span class="seat-diff-pill ${diff > 0 ? 'is-behind' : 'is-ahead'}" title="与自家点差">${sign}${(diff / 1000).toFixed(1)}k</span>`;
  };

  const seatsKey = tableSeats.length
    ? tableSeats.map(s => {
        const scObj = scoreMap.get(s.windLabel);
        const pts = s.score ?? scObj?.score ?? '';
        const latest = latestMap[s.windLabel] || s.latestDiscard || null;
        return `${s.windLabel}:${pts}:${s.dangerLevel}:${s.riichi ? 1 : 0}:${s.melds?.length || 0}:${s.kitas || 0}:${s.readyProb ?? ''}:${s.pRon ?? ''}:${s.meanPoints ?? ''}:${latest?.tile ?? ''}:${latest?.riichi ? 1 : 0}:${latest?.tsumogiri ? 1 : 0}`;
      }).join('|')
    : (effectiveLive.scores || []).map(sc => {
        const latest = latestMap[sc.wind] || null;
        return `s:${sc.wind}:${sc.score}:${sc.isSelf ? 1 : 0}:${latest?.tile ?? ''}:${latest?.riichi ? 1 : 0}:${latest?.tsumogiri ? 1 : 0}`;
      }).join('|');

  if (seatsKey !== state.renderCache.seatsKey) {
    state.renderCache.seatsKey = seatsKey;
    const seatCards = tableSeats.length
      ? tableSeats.map(s => {
          const scObj = scoreMap.get(s.windLabel);
          const pts = s.score ?? scObj?.score ?? null;
          const dangerCls = s.isSelf ? 'is-self' : s.dangerLevel === 'danger' ? 'is-danger' : s.dangerLevel === 'caution' ? 'is-caution' : '';
          const latest = latestMap[s.windLabel] || s.latestDiscard || null;
          const readyChip = !s.isSelf && s.readyProb != null
            ? `<span class="seat-ready-chip ${s.readyProb >= 60 ? 'is-danger' : s.readyProb >= 25 ? 'is-caution' : 'is-safe'}" title="引擎估计对手当前听牌概率：${s.readyProb >= 99.5 ? '100' : s.readyProb.toFixed(0)}%">听${s.readyProb >= 99.5 ? '100' : s.readyProb.toFixed(0)}%</span>`
            : '';
          const riskChip = !s.isSelf && s.pRon != null && s.pRon >= 0.1
            ? `<span class="seat-risk-chip ${s.pRon >= 3.5 ? 'is-danger' : s.pRon >= 1.2 ? 'is-caution' : 'is-safe'}" title="对当前弃牌的放铳估计：${s.pRon.toFixed(1)}%">铳${s.pRon.toFixed(1)}%</span>`
            : '';
          const payoutMeta = !s.isSelf && s.meanPoints != null && s.meanPoints > 0
            ? `<span class="seat-payout-meta tabular-nums" title="对手和牌期望打点：约 ${Math.round(s.meanPoints).toLocaleString('zh-CN')} 点">均${(s.meanPoints / 1000).toFixed(1)}k</span>`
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
                  <span class="seat-w">${renderRankTag(s.windLabel)} ${escapeHtml(s.windLabel)}家${s.isSelf ? '·自' : (s.posLabel ? `·${s.posLabel[0]}` : '')}</span>
                  <div class="live-seat-badges">
                    ${s.riichi ? '<span class="seat-mini-tag is-riichi">立直</span>' : ''}
                    ${s.melds?.length ? `<span class="seat-mini-tag is-meld">副${s.melds.length}</span>` : ''}
                    ${s.kitas > 0 ? `<span class="seat-mini-tag is-kita">北${s.kitas}</span>` : ''}
                  </div>
                </div>
                <div class="live-seat-pts-row tabular-nums">
                  <span class="live-seat-pts">${pts != null ? pts.toLocaleString('zh-CN') : '—'}</span>
                  ${renderDiffTag(pts, s.isSelf)}
                </div>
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
                <div class="live-seat-top"><span class="seat-w">${renderRankTag(sc.wind)} ${escapeHtml(sc.wind)}家${sc.isSelf ? '·自' : ''}</span></div>
                <div class="live-seat-pts-row tabular-nums">
                  <span class="live-seat-pts">${sc.score.toLocaleString('zh-CN')}</span>
                  ${renderDiffTag(sc.score, sc.isSelf)}
                </div>
              </div>
              ${latestHtml}
            </div>
          `;
        }).join('');
    const scoresStripEl = $('#live-scores-strip');
    scoresStripEl.dataset.seats = String(tableSeats.length || effectiveLive.scores?.length || 4);
    scoresStripEl.innerHTML = seatCards;
  }

  // 1b. --naku Call-Wait Clues Bar (v18 live inference & fake-pause counter)
  const cluesBar = $('#live-naku-clues');
  if (cluesBar) {
    const clues = Array.isArray(effectiveLive.callWaitClues) ? effectiveLive.callWaitClues : [];
    const fakePause = effectiveLive.fakePauseNotice;
    const cluesKey = `${fakePause ? `${fakePause.time}|${fakePause.text}` : ''};${clues.map(c => `${c.time}|${c.tile || ''}|${c.status}|${c.text}`).join(';')}`;
    if (cluesKey !== state.renderCache.cluesKey) {
      state.renderCache.cluesKey = cluesKey;
      if (clues.length || fakePause) {
        cluesBar.hidden = false;
        const itemsHtml = [
          ...(fakePause ? [`<span class="naku-clue-chip is-fake" title="${escapeHtml(fakePause.time || '')}">${escapeHtml(fakePause.text)}</span>`] : []),
          ...clues.map(c => `<span class="naku-clue-chip ${c.status === 'locked' ? 'is-locked' : ''}" ${c.tile ? `data-hover-tile="${escapeHtml(c.tile)}"` : ''} title="${escapeHtml(c.time || '')}">${escapeHtml(c.text)}</span>`),
        ].join('');
        cluesBar.innerHTML = `<span class="naku-clues-label">读牌线索</span>${itemsHtml}`;
      } else {
        cluesBar.hidden = true;
        cluesBar.innerHTML = '';
      }
    }
  }

  // 1c. SOHTI-Prod Active Opponent Beliefs Panel (live inference cards)
  const beliefsPanel = $('#live-beliefs-panel');
  if (beliefsPanel) {
    const beliefs = Array.isArray(analysis?.opponentBeliefs) && analysis.opponentBeliefs.length
      ? analysis.opponentBeliefs
      : (Array.isArray(effectiveLive.opponentBeliefs) ? effectiveLive.opponentBeliefs : []);
    const beliefsKey = beliefs.map(b => `${b.seat}:${b.posLabel || ''}:${b.windLabel || ''}:${b.statusLabel}:${b.pTenpai}:${b.pRoncap}:${b.pFold}:${b.meanRonValue ?? ''}:${(b.tendencies || []).map(t => t.label).join(',')}:${(b.topWaits || []).map(w => `${w.tile}:${w.prob}:${w.value ?? ''}`).join(',')}:${(b.topPairs || []).map(p => `${p.tile}:${p.prob}`).join(',')}`).join('|');
    if (beliefsKey !== state.renderCache.beliefsKey) {
      state.renderCache.beliefsKey = beliefsKey;
      if (beliefs.length) {
        beliefsPanel.hidden = false;
        beliefsPanel.innerHTML = renderOpponentBeliefsHtml(beliefs, {compact: true});
      } else {
        beliefsPanel.hidden = true;
        beliefsPanel.innerHTML = '';
      }
    }
  }

  const hasRivers = tableSeats.some(s => (s.river?.length || 0) > 0 || (s.melds?.length || 0) > 0 || (s.kitas || 0) > 0);
  const riverToggleBtn = $('#live-river-toggle');
  const riversDrawer = $('#live-rivers-drawer');
  if (riverToggleBtn && riversDrawer) {
    riverToggleBtn.hidden = !hasRivers;
    riverToggleBtn.setAttribute('aria-expanded', String(state.liveRiversExpanded));
    riverToggleBtn.querySelector('span').textContent = state.liveRiversExpanded ? '收起牌河' : '展开牌河';
    riversDrawer.hidden = !hasRivers || !state.liveRiversExpanded;
    if (hasRivers && state.liveRiversExpanded) {
      const riversKey = tableSeats.map(s => (
        `${s.windLabel}:${s.riichi ? 1 : 0}:${s.kitas || 0}:${(s.river || []).map(t => `${t.tile}${t.riichi ? 'r' : ''}${t.tsumogiri ? 't' : ''}`).join(',')}:${(s.melds || []).map(m => `${m.kind}-${(m.tiles || []).join('')}`).join(',')}`
      )).join('|');
      if (riversKey !== state.renderCache.riversKey) {
        state.renderCache.riversKey = riversKey;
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
  }

  // 2. Read-Only Hand + Static Chosen-Discard Marker (dirty-checked to avoid redundant <img> rebuilds)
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

  const handKey = `${handTiles.join(',')}|${separateLast ? 1 : 0}|${highlightIndex}|${highlightBadge}`;
  if (handKey !== state.renderCache.handKey) {
    state.renderCache.handKey = handKey;
    $('#live-hand-tiles').innerHTML = handTiles.length
      ? renderTileListHtml(handTiles, {
          size: 'lg',
          separateLast,
          highlightIndex,
          highlightBadge,
          highlightBadgeTone,
        })
      : '<span class="section-note">等待识别手牌…</span>';
  }

  const drawTileCode = thinking.active
    ? (thinking.drawnTile || (effectiveLive.lastDraw?.pending ? effectiveLive.lastDraw.tile : null))
    : (effectiveLive.lastDraw?.tile || analysis?.drawnTile || null);
  $('#live-draw-note').textContent = drawTileCode
    ? `摸 ${tileCodeToChinese(drawTileCode)}${effectiveLive.lastDraw?.score ? ` · 置信 ${effectiveLive.lastDraw.score}` : ''} · ${handTiles.length} 张`
    : `${handTiles.length} 张`;

  // Hand profile yaku / dora tags (dirty-checked)
  const profileTags = analysis?.handProfile?.yakuHints || [];
  const profileBox = $('#live-hand-profile-tags');
  if (profileBox) {
    const profileKey = profileTags.map(t => `${t.tone || 'muted'}:${t.label}`).join('|');
    if (profileKey !== state.renderCache.profileKey) {
      state.renderCache.profileKey = profileKey;
      profileBox.innerHTML = profileTags.map(t => {
        const tone = t.tone === 'accent' ? 'positive' : (t.tone || 'muted');
        return `<span class="badge badge-${tone}">${escapeHtml(t.label)}</span>`;
      }).join('');
    }
  }

  // Self melds inline (dirty-checked)
  const selfSeat = tableSeats.find(s => s.isSelf);
  const selfMeldsBox = $('#live-self-melds');
  if (selfMeldsBox) {
    const melds = selfSeat?.melds || [];
    const kitas = selfSeat?.kitas || 0;
    const selfMeldsKey = `${kitas}|${melds.map(m => `${m.kind}:${(m.tiles || []).join(',')}:${m.calledIndex ?? m.calledTile ?? ''}`).join(';')}`;
    if (selfMeldsKey !== state.renderCache.selfMeldsKey) {
      state.renderCache.selfMeldsKey = selfMeldsKey;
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
  }

  // 2b. Official Majsoul In-Game Action Buttons (Read-Only Observation, dirty-checked)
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
  const offerTile = thinking.offerTile || null;
  const offersKey = `${offerTile || ''}|${offers.map(o => `${o.code}:${o.selected ? 1 : 0}:${o.score ?? ''}:${o.winProbability ?? ''}`).join(';')}`;
  if (offersKey !== state.renderCache.offersKey) {
    state.renderCache.offersKey = offersKey;
    const offerTileEl = $('#live-op-offer-tile');
    if (offerTileEl) {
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
  }

  // 3. Latest Decision Highlight Banner + Fold Balance Meter + Deep Insights
  const dec = effectiveLive.decision;
  const showDecCard = Boolean(dec || (analysis && analysis.response));
  const decCardEl = $('#live-decision-card');
  if (decCardEl) {
    decCardEl.hidden = false;
    decCardEl.classList.toggle('is-empty', !showDecCard);
  }
  const foldMeterEl = $('#live-fold-meter');
  if (!showDecCard) {
    $('#live-decision-kicker').textContent = thinking.active ? '推演中' : '等待决断';
    $('#live-decision-action').textContent = '等待下一手决策…';
    $('#live-decision-time').textContent = '';
    $('#live-first-open-badge').hidden = true;
    $('#live-yakuman-badge').hidden = true;
    $('#live-decision-metrics').innerHTML = '';
    if (foldMeterEl) foldMeterEl.hidden = true;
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
    const valDeltaNum = analysis?.offDelta != null
      ? analysis.offDelta
      : (dec?.offDelta != null ? Number.parseFloat(dec.offDelta) : NaN);
    if (Number.isFinite(valDeltaNum)) {
      const dCls = valDeltaNum < 0 ? 'val-neg' : 'val-pos';
      chips.push(`<span>价值变化 <strong class="${dCls}">${valDeltaNum >= 0 ? '+' : ''}${valDeltaNum.toFixed(1)}</strong></span>`);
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

    // Fold probability attack/defense meter (v131 / v34 calibrated fold_probability)
    if (foldMeterEl) {
      const fp = analysis?.foldProbability;
      if (fp != null && Number.isFinite(fp)) {
        const clamped = Math.max(0, Math.min(100, fp));
        foldMeterEl.hidden = false;
        foldMeterEl.innerHTML = `
          <span class="fold-balance-label" title="引擎 v131/v34 标定的弃和防守倾向概率">弃和倾向</span>
          <span class="fold-bar-track"><span class="fold-bar-fill" style="width:${clamped.toFixed(0)}%"></span></span>
          <span class="fold-balance-pct">${clamped.toFixed(0)}% · ${describeFoldTendency(clamped)}</span>
        `;
      } else {
        foldMeterEl.hidden = true;
      }
    }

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
      const compactUnit = v => String(v ?? '').replace(/毫秒/g, 'ms').replace(/秒/g, 's');
      timingEl.hidden = false;
      timingEl.textContent = `识 ${compactUnit(dec.timing.recognition)} · 决 ${compactUnit(dec.timing.decision)} · 总 ${compactUnit(dec.timing.total)}`;
      timingEl.title = `识别 ${dec.timing.recognition} · 决策 ${dec.timing.decision}${dec.timing.searchSummary ? `（${dec.timing.searchSummary}）` : ''} · 总计 ${dec.timing.total}`;
    } else if (analysis?.search?.elapsedMs != null) {
      timingEl.hidden = false;
      const evalCnt = analysis.search.displayEvalCalls ?? analysis.search.nodes;
      const nodesStr = evalCnt != null
        ? (evalCnt >= 10000 ? `${(evalCnt / 1000).toFixed(1)}k` : evalCnt.toLocaleString('zh-CN'))
        : null;
      timingEl.textContent = `推演 ${analysis.search.elapsedMs}ms${nodesStr ? ` · ${nodesStr}节点` : ''}`;
      timingEl.title = `推演 ${analysis.search.elapsedMs}ms${evalCnt != null ? ` · ${evalCnt.toLocaleString('zh-CN')} 评估` : ''}`;
    } else {
      timingEl.hidden = true;
    }

    const searchPerfEl = $('#live-search-perf');
    if (searchPerfEl) {
      const searchObj = analysis?.search || null;
      const perfKey = searchObj?.hasDetails
        ? JSON.stringify([
            searchObj.displayEvalCalls, searchObj.nodes, searchObj.futureCallBranches, searchObj.callLeafResidueEvals,
            searchObj.cpuRealizationPct, searchObj.effectiveParallelism, searchObj.nonSearchOverheadSeconds,
            searchObj.committedWorkRatioPct, searchObj.layers?.length ?? 0, searchObj.yakumanProbs?.length ?? 0,
            searchObj.decisionSeconds, searchObj.elapsedMs,
          ])
        : 'empty';
      if (perfKey !== state.renderCache.searchPerfKey) {
        state.renderCache.searchPerfKey = perfKey;
        if (searchObj?.hasDetails) {
          searchPerfEl.hidden = false;
          searchPerfEl.innerHTML = renderSearchPerfInnerHtml(searchObj);
        } else {
          searchPerfEl.hidden = true;
          searchPerfEl.innerHTML = '';
        }
      }
    }
  }

  // 4a. Candidate Action Evaluation Matrix (Top 5, dirty-checked + hover tile echo)
  const ranked = analysis?.ranked || [];
  const candSummary = $('#live-cand-summary');
  const candList = $('#live-cand-list');
  const candKey = ranked.length
    ? `${analysis?.topGap ?? ''}|${ranked.slice(0, 5).map(r => `${r.response}:${r.score}:${r.isSelected ? 1 : 0}:${r.uke ?? ''}:${r.foldProbability ?? ''}`).join(';')}`
    : `empty:${thinking.active ? 1 : 0}`;
  if (candKey !== state.renderCache.candKey) {
    state.renderCache.candKey = candKey;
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
        const focusTile = r.discardTile || (r.meldTiles?.length ? r.meldTiles[0] : '');
        const tileThumb = focusTile ? renderTileHtml(focusTile, {size: 'sm'}) : '';
        const deltaStr = r.isSelected
          ? '<span class="cand-best-tag">最优</span>'
          : (r.deltaFromBest != null ? `<span class="cand-delta">${r.deltaFromBest >= 0 ? '+' : ''}${r.deltaFromBest.toFixed(1)}</span>` : '');
        const reasonBadges = (r.firstOpenReasons || []).slice(0, 2)
          .map(x => `<span class="cand-reason-chip">${escapeHtml(x.label)}</span>`).join('');
        const shTxt = formatShantenBadge(r.shanten);
        return `
          <div class="cand-row ${r.isSelected ? 'is-chosen' : ''}" ${focusTile ? `data-hover-tile="${escapeHtml(focusTile)}"` : ''}>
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
                ${r.foldProbability != null && r.foldProbability >= 20 ? `<span>弃 ${r.foldProbability.toFixed(0)}%</span>` : ''}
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

  const waitsKey = waits.length
    ? `W|${analysis?.turnWinProb ?? ''}|${analysis?.pWin ?? ''}|${waits.map(w => `${w.tile || w.label}:${w.remaining ?? ''}:${w.furiten ? 1 : 0}:${w.detail || ''}`).join(';')}`
    : `N|${shLabel || ''}|${analysis?.pWin ?? ''}|${analysis?.insights?.selectedUke ?? ''}|${analysis?.policy ?? ''}|${(analysis?.yakumanNames || []).join(',')}|${shantenNum ?? ''}`;

  if (waitsKey !== state.renderCache.waitsKey) {
    state.renderCache.waitsKey = waitsKey;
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
            <div class="wait-chip ${w.furiten ? 'is-furiten' : ''} ${w.remaining === 0 ? 'is-empty' : ''}" ${w.tile ? `data-hover-tile="${escapeHtml(w.tile)}"` : ''}>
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
  }

  // 5. Per-Decision Dual Trajectory Line Chart (Dirty-checked + Dual/Prob Mode Switch)
  const history = effectiveLive.decisionHistory || [];
  const headlineEl = $('#live-val-headline');
  if (headlineEl) {
    const lastH = history.at(-1);
    const prevH = history.length >= 2 ? history.at(-2) : null;
    if (lastH && typeof lastH.value === 'number') {
      const diff = prevH && typeof prevH.value === 'number' ? Number((lastH.value - prevH.value).toFixed(1)) : lastH.offDelta;
      const diffHtml = typeof diff === 'number'
        ? `<span class="${diff >= 0 ? 'val-pos' : 'val-neg'}">${diff >= 0 ? '▲ +' : '▼ '}${diff.toFixed(1)}</span>`
        : '';
      headlineEl.innerHTML = `最新 <strong>${lastH.value >= 0 ? '+' + lastH.value.toFixed(1) : lastH.value.toFixed(1)}</strong> ${diffHtml}`;
    } else {
      headlineEl.textContent = '';
    }
  }
  const lastStepH = history.at(-1);
  const chartKey = `${state.liveChartMode}|${state.theme}|${history.length}|${lastStepH?.step ?? 0}|${lastStepH?.value ?? ''}|${lastStepH?.pWin ?? ''}|${lastStepH?.pRon ?? ''}`;
  if (chartKey !== state.renderCache.chartKey) {
    state.renderCache.chartKey = chartKey;
    renderLiveValueChart($('#live-val-chart'), history, {mode: state.liveChartMode});
  }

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
      const fullParts = [];
      if (sr.nodes != null) {
        parts.push(sr.nodes >= 10000 ? `${(sr.nodes / 1000).toFixed(1)}k节点` : `${sr.nodes}节点`);
        fullParts.push(`${sr.nodes.toLocaleString('zh-CN')} 节点`);
      }
      if (sr.decisionSeconds != null) {
        parts.push(`${sr.decisionSeconds}s`);
        fullParts.push(`${sr.decisionSeconds}s`);
      }
      if (sr.progressLayer?.target) {
        parts.push(`${sr.progressLayer.completed}/${sr.progressLayer.target}`);
        fullParts.push(`深度 ${sr.progressLayer.completed}/${sr.progressLayer.target}`);
      }
      if (sr.budgetId) fullParts.push(`档位 ${sr.budgetId}`);
      computeEl.hidden = false;
      computeEl.textContent = parts.join(' · ');
      computeEl.title = fullParts.join(' · ');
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

function isLogDrawerCollapsed() {
  return Boolean($('#log-card')?.classList.contains('is-collapsed'));
}

function flushPendingLogBatch() {
  state.logFlushRaf = null;
  if (!state.pendingLogBatch.length) return;
  const batch = state.pendingLogBatch;
  state.pendingLogBatch = [];
  if (isLogDrawerCollapsed()) {
    state.logsDirtyWhileCollapsed = true;
    return;
  }
  const linesEl = $('#log-lines');
  if (!linesEl) return;
  const frag = document.createDocumentFragment();
  let added = 0;
  for (const row of batch) {
    if (!matchesLogFilter(row)) continue;
    frag.appendChild(createLogRowElement(row));
    added++;
  }
  if (!added) return;
  $('#log-empty').hidden = true;
  linesEl.appendChild(frag);
  while (linesEl.childElementCount > 1200) linesEl.removeChild(linesEl.firstElementChild);
  if (state.autoScroll) scrollLogToBottom();
}

function appendLogRow(row) {
  state.logs.push(row);
  if (state.logs.length > 2500) state.logs.splice(0, state.logs.length - 2500);
  const badge = $('#log-count-badge');
  if (badge) badge.textContent = `${state.logs.length} 行`;

  if (isLogDrawerCollapsed()) {
    state.logsDirtyWhileCollapsed = true;
    return;
  }
  state.pendingLogBatch.push(row);
  if (!state.logFlushRaf) {
    state.logFlushRaf = requestAnimationFrame(flushPendingLogBatch);
  }
}

function rerenderLogs() {
  state.logsDirtyWhileCollapsed = false;
  state.pendingLogBatch = [];
  if (state.logFlushRaf) {
    cancelAnimationFrame(state.logFlushRaf);
    state.logFlushRaf = null;
  }
  const linesEl = $('#log-lines');
  if (!linesEl) return;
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
    $('#log-count-badge').textContent = `${state.logs.length} 行`;
    if (isLogDrawerCollapsed()) {
      state.logsDirtyWhileCollapsed = true;
    } else {
      rerenderLogs();
    }
  });

  eventSource.addEventListener('state', e => {
    scheduleRenderSnapshot(JSON.parse(e.data));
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
      scheduledWinds: state.launch.scheduledWinds === 2 ? 2 : 1,
      room: state.launch.room,
      fastStart: state.launch.fastStart,
      shortOnly: state.launch.shortOnly,
      singleMatch: state.launch.singleMatch,
      saveAllScreenshots: state.launch.saveAllScreenshots,
      naku: state.launch.naku !== false,
      ...(state.launch.windowId ? {windowId: state.launch.windowId} : {}),
    };
    const snap = await apiJson('/api/control/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.demoActive = false;
    state.demoLive = null;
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
  const escalateForce = Boolean(force || state.snapshot?.stopping);
  try {
    const snap = await apiJson('/api/control/stop', {
      method: 'POST',
      body: JSON.stringify({force: escalateForce}),
    });
    renderSnapshot(snap);
    showToast(escalateForce ? '已发送强制终止指令' : '已发送优雅停止信号（若未响应可再次点击强制终止）', escalateForce ? 'warn' : 'info');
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
  if (!isSanma && st.currentTop2Streak >= 2) streakBadges.push(`<span class="badge badge-positive">⚡ ${st.currentTop2Streak} 连前二</span>`);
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
    const rankCls = m.rank === 1 ? 'badge-positive' : m.rank === m.players ? 'badge-danger' : 'badge-muted';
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

function renderSearchPerfInnerHtml(search) {
  if (!search || !search.hasDetails) return '';
  const fmtInt = v => (Number.isSafeInteger(v) ? v.toLocaleString('zh-CN') : null);
  const evalNum = search.displayEvalCalls ?? search.nodes;
  const cpuWarn = search.cpuRealizationPct != null && search.cpuRealizationPct < 85;
  const overheadWarn = search.nonSearchOverheadSeconds != null && search.nonSearchOverheadSeconds > 0.3;

  const summaryTags = [];
  if (evalNum != null) summaryTags.push(`<span class="perf-chip">评估 <strong>${evalNum.toLocaleString('zh-CN')}</strong></span>`);
  if (search.searchSeconds != null) summaryTags.push(`<span class="perf-chip">搜索 <strong>${search.searchSeconds.toFixed(2)}s</strong></span>`);
  else if (search.elapsedMs != null) summaryTags.push(`<span class="perf-chip">耗时 <strong>${search.elapsedMs}ms</strong></span>`);
  if (cpuWarn) summaryTags.push(`<span class="perf-chip is-warn">CPU受限 ${Math.round(search.cpuRealizationPct)}%</span>`);
  if (overheadWarn) summaryTags.push(`<span class="perf-chip is-warn">非搜索阻塞 ${search.nonSearchOverheadSeconds.toFixed(2)}s</span>`);
  if (Array.isArray(search.yakumanProbs) && search.yakumanProbs.length) {
    const topY = search.yakumanProbs[0];
    summaryTags.push(`<span class="perf-chip is-yakuman">${escapeHtml(topY.label)} ${topY.probPct.toFixed(2)}%</span>`);
  }

  const scaleItems = [];
  if (search.mainEvalCalls != null) scaleItems.push(['主树评估', fmtInt(search.mainEvalCalls)]);
  else if (search.evalCalls != null) scaleItems.push(['总评估局面', fmtInt(search.evalCalls)]);
  if (search.evalCalls != null && search.mainEvalCalls != null && search.evalCalls !== search.mainEvalCalls) {
    scaleItems.push(['含残差总评估', fmtInt(search.evalCalls)]);
  }
  if (search.nodes != null) scaleItems.push(['实际新算节点', fmtInt(search.nodes)]);
  if (search.futureCallBranches != null) scaleItems.push(['未来鸣牌分支', fmtInt(search.futureCallBranches)]);
  if (search.callLeafResidueEvals != null) scaleItems.push(['鸣牌残差叶', fmtInt(search.callLeafResidueEvals)]);

  const healthItems = [];
  if (search.cpuRealizationPct != null) {
    healthItems.push(['CPU 实得率', `${search.cpuRealizationPct.toFixed(1)}%`, cpuWarn ? 'is-warn' : '']);
  }
  if (search.effectiveParallelism != null) {
    healthItems.push(['有效并行度', `${search.effectiveParallelism.toFixed(2)}x`, '']);
  }
  if (search.nonSearchOverheadSeconds != null) {
    healthItems.push(['非搜索开销', `${search.nonSearchOverheadSeconds.toFixed(3)}s`, overheadWarn ? 'is-warn' : '']);
  }
  if (search.committedWorkRatioPct != null) {
    healthItems.push(['有效层耗时占比', `${search.committedWorkRatioPct.toFixed(1)}%`, '']);
  }
  if (search.decisionSeconds != null) {
    healthItems.push(['引擎总耗时', `${search.decisionSeconds.toFixed(3)}s`, '']);
  }

  const statusMeta = {
    committed: {text: '已提交', cls: 'is-committed'},
    partial: {text: '部分发布', cls: 'is-partial'},
    discarded: {text: '未发布作废', cls: 'is-discarded'},
  };
  const layersHtml = Array.isArray(search.layers) && search.layers.length
    ? `<div class="perf-section">
         <div class="perf-section-title">层展开详情</div>
         <div class="perf-layer-list tabular-nums">
           ${search.layers.map(l => {
             const st = statusMeta[l.status] || statusMeta.committed;
             const cov = l.coveragePct != null && l.status !== 'committed' ? ` · 覆盖 ${l.coveragePct}%` : '';
             const pct = l.sharePct != null ? l.sharePct : 0;
             return `
               <div class="perf-layer-row">
                 <span class="perf-layer-name">${escapeHtml(l.label)}</span>
                 <span class="perf-status-tag ${st.cls}">${st.text}${cov}</span>
                 <div class="perf-layer-bar"><div class="perf-layer-fill ${st.cls}" style="width:${Math.max(2, Math.min(100, pct))}%"></div></div>
                 <span class="perf-layer-time">${l.wallSeconds != null ? `${l.wallSeconds.toFixed(3)}s` : '—'}${l.sharePct != null ? ` (${l.sharePct.toFixed(1)}%)` : ''}</span>
               </div>
             `;
           }).join('')}
         </div>
       </div>`
    : '';

  const yakumanHtml = Array.isArray(search.yakumanProbs) && search.yakumanProbs.length
    ? `<div class="perf-section">
         <div class="perf-section-title">役满独立概率</div>
         <div class="perf-yakuman-row tabular-nums">
           ${search.yakumanProbs.map(y => `<span class="perf-yakuman-pill"><strong>${escapeHtml(y.label)}</strong> ${y.probPct.toFixed(2)}%</span>`).join('')}
         </div>
       </div>`
    : '';

  return `
    <summary class="search-perf-summary tabular-nums">
      <span class="perf-summary-title">搜索与性能详情</span>
      <span class="perf-summary-chips">${summaryTags.join('')}</span>
    </summary>
    <div class="search-perf-body tabular-nums">
      ${scaleItems.length ? `
        <div class="perf-section">
          <div class="perf-section-title">搜索规模拆分</div>
          <div class="perf-kv-grid">
            ${scaleItems.map(([k, v]) => `<div class="perf-kv"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`).join('')}
          </div>
        </div>
      ` : ''}
      ${healthItems.length ? `
        <div class="perf-section">
          <div class="perf-section-title">运行健康度</div>
          <div class="perf-kv-grid">
            ${healthItems.map(([k, v, cls]) => `<div class="perf-kv ${cls}"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`).join('')}
          </div>
        </div>
      ` : ''}
      ${layersHtml}
      ${yakumanHtml}
    </div>
  `;
}

function renderSearchPerformanceHtml(search) {
  if (!search || !search.hasDetails) return '';
  return `<details class="search-perf-details">${renderSearchPerfInnerHtml(search)}</details>`;
}

function renderOpponentBeliefsHtml(beliefs = [], {title = '主动推测', compact = false} = {}) {
  if (!Array.isArray(beliefs) || !beliefs.length) return '';
  const fmtPts = val => (val != null && val > 0 ? `${(val / 1000).toFixed(1)}k` : '—');
  const cards = beliefs.map(b => {
    const toneCls = b.statusTone === 'danger' ? 'is-danger' : b.statusTone === 'caution' ? 'is-caution' : b.statusTone === 'safe' ? 'is-safe' : 'is-neutral';
    const tendenciesHtml = Array.isArray(b.tendencies) && b.tendencies.length
      ? `<div class="belief-tendencies">${b.tendencies.map(t => `<span class="belief-tendency-tag is-${escapeHtml(t.kind || 'flush')}">${escapeHtml(t.label)}</span>`).join('')}</div>`
      : '';
    const waitsHtml = Array.isArray(b.topWaits) && b.topWaits.length
      ? `<div class="belief-row">
           <span class="belief-row-label">危险待牌</span>
           <div class="belief-tiles">
             ${b.topWaits.slice(0, 5).map(w => `
               <span class="belief-tile-chip is-wait" data-hover-tile="${escapeHtml(w.tile)}" title="${escapeHtml(w.label)}：条件待牌率 ${w.prob.toFixed(1)}%${w.value ? ` · 估点 ${w.value.toLocaleString('zh-CN')}` : ''}">
                 ${renderTileHtml(w.tile, {size: 'xs'})}
                 <span class="belief-tile-meta tabular-nums">${Math.round(w.prob)}%${w.value ? `<em>${fmtPts(w.value)}</em>` : ''}</span>
               </span>
             `).join('')}
           </div>
         </div>`
      : '';
    const pairsHtml = Array.isArray(b.topPairs) && b.topPairs.length
      ? `<div class="belief-row">
           <span class="belief-row-label">疑似暗对</span>
           <div class="belief-tiles">
             ${b.topPairs.slice(0, 4).map(p => `
               <span class="belief-tile-chip is-pair" data-hover-tile="${escapeHtml(p.tile)}" title="疑似暗手对子/刻子 ${escapeHtml(p.label)}：${p.prob.toFixed(1)}%">
                 ${renderTileHtml(p.tile, {size: 'xs'})}
                 <span class="belief-tile-meta tabular-nums">${Math.round(p.prob)}%</span>
               </span>
             `).join('')}
           </div>
         </div>`
      : '';
    return `
      <div class="belief-card ${toneCls}">
        <div class="belief-card-head">
          <div class="belief-seat-title">
            <span class="belief-pos">${escapeHtml(b.posLabel || '对手')}·${escapeHtml(b.windLabel || '')}</span>
            <span class="belief-status-badge ${toneCls}">${escapeHtml(b.statusLabel || '正常推进')}</span>
          </div>
          <div class="belief-metrics tabular-nums">
            <span class="belief-metric">听 <strong>${b.pTenpai.toFixed(0)}%</strong></span>
            <span class="belief-metric">荣 <strong>${b.pRoncap.toFixed(0)}%</strong></span>
            <span class="belief-metric">弃 <strong>${b.pFold.toFixed(0)}%</strong></span>
            <span class="belief-metric">均 <strong>${fmtPts(b.meanRonValue)}</strong></span>
          </div>
        </div>
        ${tendenciesHtml}
        ${waitsHtml}
        ${pairsHtml}
      </div>
    `;
  }).join('');

  return `
    <div class="belief-section ${compact ? 'is-compact' : ''}">
      <div class="belief-section-head">
        <span class="belief-section-title">${escapeHtml(title)}</span>
        <span class="belief-section-sub">SOHTI-Prod · ${beliefs.length} 家</span>
      </div>
      <div class="belief-grid" data-count="${beliefs.length}">${cards}</div>
    </div>
  `;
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
      const firstReason = d.firstOpenReasons[0];
      const reasonText = typeof firstReason === 'string' ? firstReason : (firstReason?.label || firstReason?.code || '副露');
      points.push({idx: i, label: `#${d.index} 破门清 · ${reasonText}`, cls: 'is-call'});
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
  const reasonLabelOf = r => (typeof r === 'string' ? r : (r?.label || r?.code || ''));
  const visibleHand = Array.isArray(d.visibleHand) ? d.visibleHand : (Array.isArray(d.hand) ? d.hand : []);
  const telemetry = d.telemetry || {};
  const reasonsHtml = (d.firstOpenReasons || []).length
    ? d.firstOpenReasons.map(r => reasonLabelOf(r)).filter(Boolean).map(lbl => `<span class="seal-tag is-jade">${escapeHtml(lbl)}</span>`).join(' ')
    : '';

  const respParts = String(d.response || '').trim().split(/\s+/);
  const chosenDiscard = (respParts[0] === 'PLAY' || respParts[0] === 'LIZHI') ? respParts[1]
    : ((respParts[0] === 'CHI' || respParts[0] === 'PENG') && respParts.length >= 5) ? respParts[4]
      : null;
  let highlightIdx = -1;
  if (chosenDiscard && visibleHand.length) {
    highlightIdx = visibleHand.lastIndexOf(chosenDiscard);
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
            <td>${(r.firstOpenReasons || []).map(x => reasonLabelOf(x)).filter(Boolean).map(lbl => `<span class="badge badge-positive">${escapeHtml(lbl)}</span>`).join(' ') || '—'}</td>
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
          <span>耗时 <strong>${telemetry.elapsedMs != null ? telemetry.elapsedMs + ' ms' : '—'}</strong></span>
          <span>评估 <strong>${(telemetry.displayEvalCalls ?? telemetry.nodes) != null ? (telemetry.displayEvalCalls ?? telemetry.nodes).toLocaleString('zh-CN') : '—'}</strong></span>
        </div>
        <div class="replay-playback-btns">
          <button type="button" class="btn btn-xs ${state.replayPlaying ? 'btn-amber-soft' : 'btn-accent-soft'}" id="replay-play-btn">${state.replayPlaying ? '暂停' : '自动播放'}</button>
          <button type="button" class="btn btn-xs btn-ghost" id="replay-speed-btn">${state.replaySpeedMs <= 700 ? '2x' : '1x'}</button>
          <button type="button" class="btn btn-xs btn-ghost" id="replay-prev-step" ${state.replayStepIdx <= 0 ? 'disabled' : ''}>上一手</button>
          <button type="button" class="btn btn-xs btn-ghost" id="replay-next-step" ${state.replayStepIdx >= decisions.length - 1 ? 'disabled' : ''}>下一手</button>
        </div>
      </div>

      ${renderSearchPerformanceHtml(telemetry.search)}
      ${renderReconstructedTableHtml(d)}
      ${renderOpponentBeliefsHtml(d.opponentBeliefs, {title: '主动推测快照'})}

      <div class="replay-block">
        <span class="section-label">可见手牌（${visibleHand.length} 张${highlightIdx >= 0 ? ' · 已标注所选切牌' : ''}）</span>
        <div class="tile-row hand-row">${visibleHand.length ? renderTileListHtml(visibleHand, {size: 'md', separateLast: visibleHand.length % 3 === 2, highlightIndex: highlightIdx, highlightBadge: highlightIdx >= 0 ? '选定' : ''}) : '<span class="section-note">未记录</span>'}</div>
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

  const uiSrv = data.uiServer || null;
  const uiSrvSummary = uiSrv
    ? `RSS ${uiSrv.rssMB} MB · Heap ${uiSrv.heapUsedMB} MB · ${uiSrv.sseClients} 实时连接 · 运行 ${formatUptimeDuration(uiSrv.uptimeSec * 1000)}`
    : null;

  $('#sys-runtime-diag').innerHTML = `
    <div class="diag-row">
      <span>雀魂窗口探测</span>
      <span class="badge ${wp ? (wp.count === 1 ? 'badge-positive' : wp.count > 1 ? 'badge-warning' : 'badge-muted') : 'badge-muted'}">${escapeHtml(wpSummary)}</span>
    </div>
    <div class="diag-row">
      <span>三麻拔北区域标定 (layout.json)</span>
      <span class="badge ${sl.verified && sl.kitaComplete ? 'badge-positive' : 'badge-danger'}">${sl.verified && sl.kitaComplete ? '已标定完整' : '标定缺失'}</span>
    </div>
    <div class="diag-row">
      <span>四麻运行锁 (resident.lock)</span>
      <span class="badge ${yl.alive ? 'badge-warning' : 'badge-muted'}">${yl.alive ? `活跃 PID ${yl.pid}` : '空闲'}</span>
    </div>
    <div class="diag-row">
      <span>三麻运行锁 (resident.lock)</span>
      <span class="badge ${slk.alive ? 'badge-warning' : 'badge-muted'}">${slk.alive ? `活跃 PID ${slk.pid}` : '空闲'}</span>
    </div>
    ${uiSrvSummary ? `
      <div class="diag-row">
        <span>WebUI 服务进程资源</span>
        <span class="badge badge-info tabular-nums">${escapeHtml(uiSrvSummary)}</span>
      </div>
    ` : ''}
  `;

  const allEngines = [...(data.engines?.yonma || []), ...(data.engines?.sanma || [])];
  $('#sys-engines-body').innerHTML = allEngines.map(e => `
    <tr>
      <td><strong>${e.game === 'sanma' ? '三麻听元' : '四麻听风'}</strong> ${escapeHtml(e.release)}</td>
      <td class="mono">${escapeHtml(e.profile)}</td>
      <td class="num">${e.searchSeconds}s</td>
      <td><span class="badge ${e.verified ? 'badge-positive' : e.exists ? 'badge-warning' : 'badge-danger'}">${e.verified ? '校验通过' : e.exists ? '指纹不符' : '缺失'}</span></td>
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
// Interactive Mouse Parallax, Read-Only Tile Echo Hover & Safe Demo Preview
// =========================================================================
function bindParallaxEffects() {
  const shrine = $('#hero-tabletop-card');
  const layer = $('#figure-parallax-layer');
  if (shrine && layer) {
    shrine.addEventListener('mousemove', e => {
      if (state.lowPower || state.snapshot?.running || state.demoActive) return;
      const rect = shrine.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      layer.style.transform = `translate3d(${(-nx * 12).toFixed(1)}px, ${(-ny * 7).toFixed(1)}px, 0)`;
    });
    shrine.addEventListener('mouseleave', () => {
      layer.style.transform = 'translate3d(0, 0, 0)';
    });
  }

  const atelierWrap = $('#atelier-portrait-wrap');
  const atelierImg = $('#atelier-portrait-img');
  if (atelierWrap && atelierImg) {
    atelierWrap.addEventListener('mousemove', e => {
      if (state.lowPower) return;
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

function bindTileEchoHover() {
  const stage = $('#hero-tabletop-card');
  if (!stage) return;
  let currentNorm = '';
  const normBase = code => String(code ?? '').replace(/^([WBT])0$/, '$15');

  const clearEcho = () => {
    if (!currentNorm) return;
    currentNorm = '';
    stage.querySelectorAll('.mj-tile.is-tile-echo').forEach(el => el.classList.remove('is-tile-echo'));
  };

  stage.addEventListener('pointerover', e => {
    const target = e.target?.closest?.('[data-tile], [data-hover-tile]');
    const raw = target?.dataset?.tile || target?.dataset?.hoverTile || '';
    const norm = normBase(raw);
    if (!norm) {
      clearEcho();
      return;
    }
    if (norm === currentNorm) return;
    clearEcho();
    currentNorm = norm;
    stage.querySelectorAll('.mj-tile[data-tile]').forEach(tileEl => {
      if (normBase(tileEl.dataset.tile) === norm) {
        tileEl.classList.add('is-tile-echo');
      }
    });
  });

  stage.addEventListener('pointerleave', clearEcho);
}

function buildDemoLiveState() {
  return {
    phase: 'in_game',
    phaseLabel: '界面演示',
    statusText: '静态演示数据 · 仅用于预览观战界面与主题效果',
    account: '演示模式',
    round: {wind: '东', hand: '2', honba: '1', label: '东2局 1本场', selfWind: '南', dora: ['B4']},
    scores: [
      {wind: '东', score: 29400, isSelf: false},
      {wind: '南', score: 26800, isSelf: true},
      {wind: '西', score: 21200, isSelf: false},
      {wind: '北', score: 22600, isSelf: false},
    ],
    remaining: 26,
    riichiSticks: 1,
    hand: ['W2', 'W3', 'W4', 'B0', 'B6', 'B7', 'T3', 'T4', 'T5', 'T7', 'T8', 'Z5', 'Z5'],
    lastDraw: {tile: 'W8', score: '99.6', at: '21:14:08', pending: false},
    actionOffers: [
      {code: 'LIZHI', label: '立直', asset: '/assets/majsoul-ui/op_lizhi.png', selected: true, score: 1842.5, winProbability: 46.8},
      {code: 'PASS', label: '跳过', asset: '/assets/majsoul-ui/op_x.png', selected: false, score: 1520.0, winProbability: 44.1},
    ],
    callWaitClues: [
      {time: '21:13:52', tile: 'Z6', kind: 'pair_hold', status: 'locked', text: '推断锁定：下家≥2发（86%）'},
      {time: '21:13:34', tile: 'W5', kind: 'chi_shape', status: 'inferred', text: '停顿推断：上家吃五万形（1.4s 72% 短停）'},
    ],
    fakePauseNotice: {time: '21:13:18', text: '假停顿：1.2s，50s内停顿可信'},
    thinking: {active: false, at: '21:14:09', offerTile: null, drawnTile: 'W8', monologue: null},
    decision: {
      actionText: '立直 八万',
      tiles: ['W8'],
      firstOpenReason: null,
      offDelta: '+412.6',
      winProb: '46.80%',
      ronProb: '1.15%',
      policyNote: null,
      yakuman: null,
      timing: {recognition: '96毫秒', decision: '1.82秒', searchSummary: '搜索完成 48210，3/3，2/2', operation: '42毫秒', total: '1.96秒'},
      at: '21:14:09',
    },
    waits: [
      {tile: 'T6', label: '六条', detail: '立直＋平和＋断幺九＋赤宝牌＋宝牌1；剩余3张', remaining: 3, furiten: false, furitenText: ''},
      {tile: 'T9', label: '九条', detail: '立直＋平和＋赤宝牌＋宝牌1；剩余4张', remaining: 4, furiten: false, furitenText: ''},
    ],
    decisionHistory: [
      {step: 1, time: '21:12:41', actionText: '打出 东', value: 185, offDelta: 0, pWin: 14.2, pRon: 0.1, foldProb: 4, shanten: 3},
      {step: 2, time: '21:12:55', actionText: '打出 北', value: 340, offDelta: 155, pWin: 19.6, pRon: 0.25, foldProb: 5, shanten: 2},
      {step: 3, time: '21:13:10', actionText: '打出 一万', value: 520, offDelta: 180, pWin: 24.4, pRon: 0.45, foldProb: 8, shanten: 2},
      {step: 4, time: '21:13:26', actionText: '打出 九筒', value: 890, offDelta: 370, pWin: 31.8, pRon: 0.72, foldProb: 12, shanten: 1},
      {step: 5, time: '21:13:43', actionText: '打出 中', value: 1180, offDelta: 290, pWin: 36.5, pRon: 1.48, foldProb: 18, shanten: 1},
      {step: 6, time: '21:13:57', actionText: '打出 七万', value: 1430, offDelta: 250, pWin: 41.2, pRon: 1.62, foldProb: 22, shanten: 1},
      {step: 7, time: '21:14:09', actionText: '立直 八万', value: 1842.5, offDelta: 412.5, pWin: 46.8, pRon: 1.15, foldProb: 9, shanten: 0, isRiichi: true},
    ],
    analysis: {
      response: 'LIZHI W8',
      actionMeta: {kind: 'LIZHI', label: '立直 八万', discardTile: 'W8', meldTiles: [], tiles: ['W8']},
      visibleHand: ['W2', 'W3', 'W4', 'B0', 'B6', 'B7', 'T3', 'T4', 'T5', 'T7', 'T8', 'Z5', 'Z5', 'W8'],
      drawnTile: 'W8',
      dora: ['B4'],
      value: 1842.5,
      offDelta: 412.5,
      pWin: 46.8,
      pRon: 1.15,
      foldProbability: 9.0,
      turnWinProb: 18.4,
      topGap: 322.5,
      policy: 'attack',
      shanten: 0,
      expectedLoss: 92,
      insights: {selectedUke: 7, horizon: 6, forecastDealIn: 7.4, foldReference: -480},
      handProfile: {
        shanten: 0,
        yakuHints: [
          {label: '门清听牌', tone: 'positive'},
          {label: '宝牌 ×2（含赤1）', tone: 'gold'},
          {label: '役牌对（白）', tone: 'info'},
        ],
      },
      ranked: [
        {rank: 1, response: 'LIZHI W8', kind: 'LIZHI', label: '立直 八万', discardTile: 'W8', score: 1842.5, deltaFromBest: 0, winProbability: 46.8, pRon: 1.15, foldProbability: 9, uke: 7, shanten: 0, isSelected: true, routeTag: '立直冲锋', firstOpenReasons: []},
        {rank: 2, response: 'PLAY W8', kind: 'PLAY', label: '打出 八万', discardTile: 'W8', score: 1520.0, deltaFromBest: -322.5, winProbability: 44.1, pRon: 1.15, foldProbability: 14, uke: 7, shanten: 0, isSelected: false, routeTag: '默听进攻', firstOpenReasons: []},
        {rank: 3, response: 'PLAY T8', kind: 'PLAY', label: '打出 八条', discardTile: 'T8', score: 610.2, deltaFromBest: -1232.3, winProbability: 21.5, pRon: 0.42, foldProbability: 38, uke: 11, shanten: 1, isSelected: false, routeTag: '门清推进', firstOpenReasons: []},
        {rank: 4, response: 'PLAY Z5', kind: 'PLAY', label: '打出 白', discardTile: 'Z5', score: -425.0, deltaFromBest: -2267.5, winProbability: 6.2, pRon: 0.08, foldProbability: 84, uke: 4, shanten: 2, isSelected: false, routeTag: '安全兜牌', firstOpenReasons: []},
      ],
      table: {
        players: 4,
        wallRemaining: 26,
        seats: [
          {seat: 0, windLabel: '东', posLabel: '上家', isSelf: false, score: 29400, riichi: true, melds: [], kitas: 0, readyProb: 100, pRon: 0.9, meanPoints: 7700, dangerLevel: 'caution', latestDiscard: {tile: 'B9', riichi: true, tsumogiri: false}, river: [{tile: 'Z3', tsumogiri: false}, {tile: 'W9', tsumogiri: true}, {tile: 'B1', tsumogiri: false}, {tile: 'B9', riichi: true, tsumogiri: false}]},
          {seat: 1, windLabel: '南', posLabel: '自家', isSelf: true, score: 26800, riichi: false, melds: [], kitas: 0, readyProb: null, pRon: null, meanPoints: null, dangerLevel: 'self', latestDiscard: {tile: 'W7', riichi: false, tsumogiri: false}, river: [{tile: 'Z1', tsumogiri: false}, {tile: 'Z4', tsumogiri: true}, {tile: 'W1', tsumogiri: false}, {tile: 'B9', tsumogiri: false}, {tile: 'Z7', tsumogiri: true}, {tile: 'W7', tsumogiri: false}]},
          {seat: 2, windLabel: '西', posLabel: '下家', isSelf: false, score: 21200, riichi: false, melds: [{kind: 'PENG', tiles: ['Z6', 'Z6', 'Z6'], calledTile: 'Z6'}], kitas: 0, readyProb: 42, pRon: 0.25, meanPoints: 3900, dangerLevel: 'safe', latestDiscard: {tile: 'T1', riichi: false, tsumogiri: true}, river: [{tile: 'W9', tsumogiri: false}, {tile: 'B1', tsumogiri: true}, {tile: 'T1', tsumogiri: true}]},
          {seat: 3, windLabel: '北', posLabel: '对家', isSelf: false, score: 22600, riichi: false, melds: [], kitas: 0, readyProb: 12, pRon: 0.0, meanPoints: 2600, dangerLevel: 'safe', latestDiscard: {tile: 'Z2', riichi: false, tsumogiri: false}, river: [{tile: 'T9', tsumogiri: false}, {tile: 'Z2', tsumogiri: false}]},
        ],
      },
      search: {nodes: 48210, decisionSeconds: 1.82, elapsedMs: 1820, budgetId: '5p5', progressLayer: {completed: 3, target: 3}},
      monologue: '听牌就绪，宣言立直八万！和牌率 46.8%、放铳仅 1.15%，向全场施加立直压力！',
      at: '21:14:09',
    },
    runtime: {avgDecisionMs: 1640, lastDecisionMs: 1820, lastNodes: 48210, activeBudget: '5p5'},
    stats: {decisions: 7, hands: 2, recoveries: 0, errors: 0},
  };
}

function enterDemoPreview() {
  if (state.snapshot?.running) return;
  state.demoActive = true;
  state.demoLive = buildDemoLiveState();
  resetLiveRenderCache();
  soundFx.softChime();
  renderSnapshot(state.snapshot || {running: false, exitCode: null, live: {}});
  showToast('已进入观战界面演示（纯前端预览，不影响真实游戏）');
}

function exitDemoPreview() {
  if (!state.demoActive) return;
  state.demoActive = false;
  state.demoLive = null;
  resetLiveRenderCache();
  soundFx.uiTick();
  renderSnapshot(state.snapshot || {running: false, exitCode: null, live: {}});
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
  $('#open-system-quick-btn')?.addEventListener('click', () => switchView('system'));
  $('#open-stats-quick-btn')?.addEventListener('click', () => switchView('stats'));
  $('#preview-demo-btn')?.addEventListener('click', enterDemoPreview);
  $('#exit-demo-btn')?.addEventListener('click', exitDemoPreview);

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

  // Live valuation chart mode toggle & live rivers drawer toggle
  $$('#live-chart-mode-tabs [data-live-chart]').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#live-chart-mode-tabs [data-live-chart]').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.liveChartMode = btn.dataset.liveChart;
      state.renderCache.chartKey = '';
      soundFx.uiTick();
      const activeLive = state.demoActive && !state.snapshot?.running ? state.demoLive : state.snapshot?.live;
      if (activeLive) {
        renderLiveValueChart($('#live-val-chart'), activeLive.decisionHistory || [], {mode: state.liveChartMode});
      }
    });
  });

  $('#live-river-toggle')?.addEventListener('click', () => {
    state.liveRiversExpanded = !state.liveRiversExpanded;
    soundFx.uiTick();
    const activeLive = state.demoActive && !state.snapshot?.running ? state.demoLive : state.snapshot?.live;
    if (activeLive) renderLiveBoard(activeLive, Boolean(state.snapshot?.running));
  });

  // Preset select / save / delete
  $('#preset-select')?.addEventListener('change', e => {
    const id = e.target.value;
    state.selectedPresetId = id;
    const preset = state.presets.find(p => p.id === id);
    if (preset?.options) {
      const o = preset.options;
      state.launch = {
        ...state.launch,
        players: o.players === 3 ? 3 : 4,
        scheduledWinds: Number(o.scheduledWinds) === 2 ? 2 : 1,
        room: o.room || null,
        fastStart: Boolean(o.fastStart),
        shortOnly: Boolean(o.shortOnly),
        singleMatch: Boolean(o.singleMatch),
        saveAllScreenshots: Boolean(o.saveAllScreenshots),
        naku: o.naku === undefined ? true : Boolean(o.naku),
      };
      soundFx.uiTick();
      syncFormFromLaunch();
      showToast(`已应用预设「${preset.name}」`);
    } else {
      renderPresetsSelect();
    }
  });

  $('#preset-save-btn')?.addEventListener('click', () => {
    const nameInput = $('#preset-name-input');
    const descInput = $('#preset-desc-input');
    const cmdEl = $('#preset-modal-cmd');
    const {windowId: _ignoredWin, ...cleanLaunch} = state.launch;
    if (cmdEl) cmdEl.textContent = buildLocalCommandPreview(cleanLaunch);
    if (nameInput) nameInput.value = '';
    if (descInput) descInput.value = '';
    openModal('preset-save-modal');
    requestAnimationFrame(() => nameInput?.focus());
  });

  $('#preset-save-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#preset-name-input')?.value?.trim() || '';
    const description = $('#preset-desc-input')?.value?.trim() || '';
    if (!name) return;
    const btn = $('#preset-save-confirm-btn');
    if (btn) btn.disabled = true;
    try {
      const {windowId: _ignoredWin, ...cleanOptions} = state.launch;
      const saved = await apiJson('/api/presets', {
        method: 'POST',
        body: JSON.stringify({name, description, options: cleanOptions}),
      });
      state.selectedPresetId = saved.id;
      closeModal('preset-save-modal');
      await loadPresetsList();
      soundFx.softChime();
      showToast(`已保存自定义预设「${saved.name}」`);
    } catch (err) {
      showToast(`保存预设失败：${err.message}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $('#preset-delete-btn')?.addEventListener('click', async () => {
    const active = state.presets.find(p => p.id === state.selectedPresetId && !p.builtin);
    if (!active) return;
    try {
      await apiJson(`/api/presets/${encodeURIComponent(active.id)}`, {method: 'DELETE'});
      state.selectedPresetId = '';
      await loadPresetsList();
      soundFx.uiTick();
      showToast(`已删除预设「${active.name}」`);
    } catch (err) {
      showToast(`删除预设失败：${err.message}`, 'error');
    }
  });

  // Launch form controls
  $$('#launch-form [data-field="players"]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.launch.players = Number(btn.dataset.value);
      soundFx.uiTick();
      syncFormFromLaunch();
    });
  });

  $$('#launch-form [data-field="scheduledWinds"]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.launch.scheduledWinds = Number(btn.dataset.value) === 2 ? 2 : 1;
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

  $('#opt-naku')?.addEventListener('change', e => {
    state.launch.naku = e.target.checked;
    soundFx.uiTick();
    syncFormFromLaunch();
  });
  $('#opt-single-match')?.addEventListener('change', e => {
    state.launch.singleMatch = e.target.checked;
    soundFx.uiTick();
    syncFormFromLaunch();
  });
  $('#opt-fast-start')?.addEventListener('change', e => {
    state.launch.fastStart = e.target.checked;
    soundFx.uiTick();
    syncFormFromLaunch();
  });
  $('#opt-short-only')?.addEventListener('change', e => {
    state.launch.shortOnly = e.target.checked;
    soundFx.uiTick();
    syncFormFromLaunch();
  });
  $('#opt-save-screenshots')?.addEventListener('change', e => {
    state.launch.saveAllScreenshots = e.target.checked;
    soundFx.uiTick();
    syncFormFromLaunch();
  });

  $('#copy-cmd-btn')?.addEventListener('click', async () => {
    const cmd = $('#launch-cmd-preview')?.textContent || buildLocalCommandPreview(state.launch);
    try {
      await navigator.clipboard.writeText(cmd);
      soundFx.uiTick();
      showToast('已复制启动命令到剪贴板');
    } catch {
      showToast('无法访问剪贴板，请手动复制', 'warn');
    }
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
    if (expanded) {
      if (state.logsDirtyWhileCollapsed) {
        rerenderLogs();
      } else if (state.autoScroll) {
        setTimeout(() => scrollLogToBottom(), 200);
      }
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
  $('#stat-errors-btn')?.addEventListener('click', () => {
    $$('#log-category-tabs .filter-pill').forEach(b => b.classList.toggle('is-active', b.dataset.cat === 'alert'));
    state.logCategory = 'alert';
    setLogExpanded(true);
    rerenderLogs();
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
    try {
      await apiJson('/api/logs/clear', {method: 'POST', body: '{}'});
      showToast('已清空运行日志');
    } catch (err) {
      showToast(`清空日志失败：${err?.message || '未知错误'}`, 'error');
    }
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
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && state.activeView === 'console' && !state.snapshot?.running) {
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
    const lowKey = e.key.toLowerCase();
    if (viewKeys[e.key]) {
      switchView(viewKeys[e.key]);
    } else if (e.key === '?') {
      openModal('shortcuts-modal');
    } else if (lowKey === 'd' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      soundFx.uiTick();
      applyTheme(state.theme === 'dark' ? 'light' : 'dark', {toast: true});
    } else if (lowKey === 'p' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      soundFx.uiTick();
      applyLowPower(!state.lowPower, {toast: true});
    } else if (lowKey === 'l' && state.activeView === 'console' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const collapsed = $('#log-card')?.classList.contains('is-collapsed');
      setLogExpanded(Boolean(collapsed));
    } else if (e.key === '[' && state.activeView === 'console' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const collapsed = $('#workspace-grid')?.classList.contains('is-dock-collapsed');
      setDockCollapsed(!collapsed);
    } else if (lowKey === 'r' && state.activeView === 'console' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const btn = $('#live-river-toggle');
      if (btn && !btn.hidden) btn.click();
    } else if (e.key === '/') {
      e.preventDefault();
      if (state.activeView === 'console') {
        setLogExpanded(true);
        $('#log-search-input')?.focus();
      }
      if (state.activeView === 'gallery') $('#gallery-search-input')?.focus();
      if (state.activeView === 'characters') $('#char-search-input')?.focus();
    }
  });

  bindParallaxEffects();
  bindTileEchoHover();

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
  syncFormFromLaunch({persist: false});
  requestAnimationFrame(() => syncConsoleRailHeight());
  connectEvents();
  loadPresetsList();
  loadCharacterCatalog();
  runWindowProbe({silent: true});
  try {
    const sys = await apiJson('/api/system');
    state.systemData = sys;
    renderExternalBanner(sys);
  } catch {}
}

init();
