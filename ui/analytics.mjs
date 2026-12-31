import {readdir, readFile, stat} from 'node:fs/promises';
import {dirname, join, resolve, extname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseWinScreenshotInfo, extractAccountFromFilename} from '../windows-notify.mjs';
import {firstOpenReasonLabels} from '../terminal-log.mjs';
import {normalizeOpponentBeliefs, normalizeSearchDiagnostics} from './live-analysis.mjs';

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const YONMA_ROOT = resolve(UI_DIR, '..');
const SANMA_ROOT = resolve(UI_DIR, '../sanma');

const MEDIA_DIRS = Object.freeze({
  yonma: Object.freeze({
    matches: join(YONMA_ROOT, 'saved-match-results'),
    wins: join(YONMA_ROOT, 'saved-win-settlements'),
  }),
  sanma: Object.freeze({
    matches: join(SANMA_ROOT, 'saved-match-results'),
    wins: join(SANMA_ROOT, 'saved-win-settlements'),
  }),
});

const EVIDENCE_DIRS = Object.freeze({
  yonma: join(YONMA_ROOT, 'test-evidence', 'resident'),
  sanma: join(SANMA_ROOT, 'test-evidence', 'resident'),
});

const ALLOWED_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);

// Lightweight mtime-keyed cache so repeated API reads stay sub-millisecond
const scanCache = new Map();
const lineCountCache = new Map();

export const UNTAGGED_ACCOUNT_KEY = '__untagged__';

function collectAccountBuckets(items) {
  const counts = new Map();
  let untagged = 0;
  for (const item of items) {
    const acct = item?.account;
    if (acct) counts.set(acct, (counts.get(acct) ?? 0) + 1);
    else untagged++;
  }
  const list = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
    .map(([name, count]) => ({key: name, label: name, count}));
  if (untagged > 0) {
    list.push({key: UNTAGGED_ACCOUNT_KEY, label: '未标记（历史）', count: untagged});
  }
  return list;
}

function filterByAccount(items, account) {
  if (!account || account === 'all') return items;
  if (account === UNTAGGED_ACCOUNT_KEY) return items.filter(i => !i.account);
  return items.filter(i => i.account === account);
}

async function countDecisionLines(filePath) {
  try {
    const st = await stat(filePath);
    const hit = lineCountCache.get(filePath);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.count;
    if (st.size === 0) {
      lineCountCache.set(filePath, {mtimeMs: st.mtimeMs, size: 0, count: 0});
      return 0;
    }
    const buf = await readFile(filePath);
    let count = 0;
    let lineHasNonSpace = false;
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (b === 10) {
        if (lineHasNonSpace) count++;
        lineHasNonSpace = false;
      } else if (b !== 13 && b !== 32 && b !== 9) {
        lineHasNonSpace = true;
      }
    }
    if (lineHasNonSpace) count++;
    lineCountCache.set(filePath, {mtimeMs: st.mtimeMs, size: st.size, count});
    return count;
  } catch {
    return 0;
  }
}

function parseStampPrefix(name) {
  // 2026-11-25_06-44-59-535_...
  const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})(?:-(\d{1,3}))?/.exec(name);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${(m[7] ?? '000').padEnd(3, '0')}+08:00`;
  const ts = Date.parse(iso);
  return {
    iso,
    ts: Number.isFinite(ts) ? ts : null,
    display: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`,
    date: `${m[1]}-${m[2]}-${m[3]}`,
  };
}

export function parseMatchFilename(filename, game = 'yonma') {
  if (typeof filename !== 'string' || !ALLOWED_IMAGE_EXT.has(extname(filename).toLowerCase())) return null;
  const m = /_终局_第(\d+|未识别)名_(-?\d+|未识别)点(?:_PT([+-]?\d+|未识别))?\.png$/i.exec(filename);
  if (!m) return null;
  const stamp = parseStampPrefix(filename);
  const account = extractAccountFromFilename(filename);
  const rank = /^\d+$/.test(m[1]) ? Number(m[1]) : null;
  const points = /^-?\d+$/.test(m[2]) ? Number(m[2]) : null;
  const pt = m[3] && /^[+-]?\d+$/.test(m[3]) ? Number(m[3]) : null;
  return {
    id: `${game}:${filename}`,
    game,
    players: game === 'sanma' ? 3 : 4,
    account,
    filename,
    mediaUrl: `/api/media/${game}/matches/${encodeURIComponent(filename)}`,
    timestamp: stamp?.ts ?? null,
    timeDisplay: stamp?.display ?? filename.slice(0, 19),
    date: stamp?.date ?? null,
    rank,
    points,
    pt,
  };
}

export function parseWinFilename(filename, game = 'yonma') {
  if (typeof filename !== 'string' || !ALLOWED_IMAGE_EXT.has(extname(filename).toLowerCase())) return null;
  const stamp = parseStampPrefix(filename);
  const info = parseWinScreenshotInfo(filename);
  if (!info && !stamp) return null;
  const points = info?.points ?? null;
  const han = info?.han ?? null;
  const fu = info?.fu ?? null;
  const isYakuman = Boolean(info?.yakuman || info?.yakumanLabel || (han !== null && han >= 13));
  let tier = 'normal';
  if (isYakuman) {
    tier = 'yakuman';
  } else if (han !== null) {
    // Riichi Mahjong (Mahjong Soul, no kiriage mangan): when han is known, tier is determined by han (+ fu for 3/4 han),
    // avoiding misclassification of dealer 12000/18000/24000 wins or sanma child tsumo 6000 mangan.
    if (han >= 11) tier = 'sanbaiman';
    else if (han >= 8) tier = 'baiman';
    else if (han >= 6) tier = 'haneman';
    else if (
      han === 5 ||
      (han === 4 && fu !== null && fu >= 40) ||
      (han === 3 && fu !== null && fu >= 70) ||
      (han === 4 && fu === null && points !== null && points >= 8000)
    ) {
      tier = 'mangan';
    }
  } else if (points !== null) {
    if (points >= 32000) tier = 'yakuman';
    else if (points >= 24000) tier = 'sanbaiman';
    else if (points >= 16000) tier = 'baiman';
    else if (points >= 12000) tier = 'haneman';
    else if (points >= 8000) tier = 'mangan';
  }

  const summary = isYakuman
    ? `${info?.yakumanLabel ?? (han !== null && han >= 13 ? `累计役满 (${han}番)` : '役满')}${points ? ` · ${points}点` : ''}`
    : han !== null
      ? `${han}番${fu !== null ? `${fu}符` : ''}${points !== null ? ` · ${points}点` : ''}`
      : '和牌结算';

  return {
    id: `${game}:${filename}`,
    game,
    players: game === 'sanma' ? 3 : 4,
    account: info?.account ?? extractAccountFromFilename(filename),
    filename,
    mediaUrl: `/api/media/${game}/wins/${encodeURIComponent(filename)}`,
    timestamp: stamp?.ts ?? null,
    timeDisplay: stamp?.display ?? filename,
    date: stamp?.date ?? null,
    han,
    fu,
    points,
    isYakuman,
    yakumanLabel: info?.yakumanLabel ?? null,
    yakuSuffix: info?.yakuSuffix ?? '',
    tier,
    summary,
  };
}

async function cachedDirScan(dirPath, mapper) {
  try {
    const st = await stat(dirPath);
    const key = dirPath;
    const hit = scanCache.get(key);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.items;
    const entries = await readdir(dirPath);
    const items = [];
    for (const name of entries) {
      const parsed = mapper(name);
      if (parsed) items.push(parsed);
    }
    items.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0) || b.filename.localeCompare(a.filename));
    scanCache.set(key, {mtimeMs: st.mtimeMs, items});
    return items;
  } catch {
    return [];
  }
}

export async function getMatchAnalytics({game = 'all', range = 'all', account = 'all', limit = 120} = {}) {
  const scopes = game === 'yonma' ? ['yonma'] : game === 'sanma' ? ['sanma'] : ['yonma', 'sanma'];
  const all = [];
  for (const g of scopes) {
    const rows = await cachedDirScan(MEDIA_DIRS[g].matches, name => parseMatchFilename(name, g));
    all.push(...rows);
  }
  all.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0) || b.filename.localeCompare(a.filename));
  const accounts = collectAccountBuckets(all);
  const byAccount = filterByAccount(all, account);

  const now = Date.now();
  let filtered = byAccount;
  if (range === '7d') {
    const cutoff = now - 7 * 86400 * 1000;
    filtered = byAccount.filter(r => r.timestamp !== null && r.timestamp >= cutoff);
  } else if (range === '30d') {
    const cutoff = now - 30 * 86400 * 1000;
    filtered = byAccount.filter(r => r.timestamp !== null && r.timestamp >= cutoff);
  } else if (range === 'last20') {
    filtered = byAccount.slice(0, 20);
  } else if (range === 'last50') {
    filtered = byAccount.slice(0, 50);
  }

  const total = filtered.length;
  const maxRank = game === 'sanma' ? 3 : 4;
  const rankCounts = game === 'sanma' ? [0, 0, 0] : [0, 0, 0, 0];
  let rankSum = 0;
  let rankValid = 0;
  let ptSum = 0;
  let ptValid = 0;
  let pointSum = 0;
  let pointValid = 0;
  let avoidLastCount = 0;
  let top2Count = 0;
  let firstCount = 0;

  for (const item of filtered) {
    if (Number.isInteger(item.rank) && item.rank >= 1 && item.rank <= item.players) {
      rankSum += item.rank;
      rankValid++;
      if (item.rank <= rankCounts.length) rankCounts[item.rank - 1]++;
      if (item.rank === 1) firstCount++;
      if (item.rank <= 2) top2Count++;
      if (item.rank < item.players) avoidLastCount++;
    }
    if (Number.isInteger(item.pt)) {
      ptSum += item.pt;
      ptValid++;
    }
    if (Number.isInteger(item.points)) {
      pointSum += item.points;
      pointValid++;
    }
  }

  // Build chronological cumulative PT curve, rolling average rank, streaks & daily rhythm (oldest -> newest)
  const chrono = [...filtered].reverse();
  let runningPt = 0;
  const ptSeries = [];
  const rollingRankSeries = [];
  const rollingWin = [];
  const dailyMap = new Map();

  let bestPoints = null;
  let bestPt = null;
  let worstPt = null;
  let curTop2 = 0;
  let maxTop2 = 0;
  let curFirst = 0;
  let maxFirst = 0;
  let curAvoidLast = 0;
  let maxAvoidLast = 0;

  for (let i = 0; i < chrono.length; i++) {
    const r = chrono[i];
    if (Number.isInteger(r.pt)) {
      runningPt += r.pt;
      if (bestPt === null || r.pt > bestPt) bestPt = r.pt;
      if (worstPt === null || r.pt < worstPt) worstPt = r.pt;
    }
    if (Number.isInteger(r.points)) {
      if (bestPoints === null || r.points > bestPoints) bestPoints = r.points;
    }
    if (Number.isInteger(r.rank) && r.rank >= 1 && r.rank <= r.players) {
      rollingWin.push(r.rank);
      if (rollingWin.length > 10) rollingWin.shift();
      const rollAvg = rollingWin.reduce((a, b) => a + b, 0) / rollingWin.length;
      rollingRankSeries.push({
        index: i + 1,
        time: r.timeDisplay,
        rank: r.rank,
        rollingAvg: Number(rollAvg.toFixed(2)),
        game: r.game,
      });

      if (r.rank === 1) {
        curFirst++;
        if (curFirst > maxFirst) maxFirst = curFirst;
      } else {
        curFirst = 0;
      }
      if (r.rank <= 2) {
        curTop2++;
        if (curTop2 > maxTop2) maxTop2 = curTop2;
      } else {
        curTop2 = 0;
      }
      if (r.rank < r.players) {
        curAvoidLast++;
        if (curAvoidLast > maxAvoidLast) maxAvoidLast = curAvoidLast;
      } else {
        curAvoidLast = 0;
      }
    }

    if (r.date) {
      const bucket = dailyMap.get(r.date) ?? {date: r.date, count: 0, pt: 0, firsts: 0};
      bucket.count++;
      if (Number.isInteger(r.pt)) bucket.pt += r.pt;
      if (r.rank === 1) bucket.firsts++;
      dailyMap.set(r.date, bucket);
    }

    ptSeries.push({
      index: i + 1,
      time: r.timeDisplay,
      rank: r.rank,
      pt: r.pt ?? 0,
      cumPt: runningPt,
      game: r.game,
      points: r.points,
    });
  }

  const dailySeries = [...dailyMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-21);

  // Recent form (latest 24 ranks, with mediaUrl so clicking a chip opens its screenshot)
  const recentForm = filtered.slice(0, 24).map(r => ({
    rank: r.rank,
    pt: r.pt,
    points: r.points,
    game: r.game,
    account: r.account,
    time: r.timeDisplay,
    mediaUrl: r.mediaUrl,
  }));

  return {
    game,
    range,
    account,
    accounts,
    totalAll: all.length,
    summary: {
      total,
      rankValid,
      avgRank: rankValid ? Number((rankSum / rankValid).toFixed(2)) : null,
      firstRate: rankValid ? Number(((firstCount / rankValid) * 100).toFixed(1)) : null,
      top2Rate: rankValid ? Number(((top2Count / rankValid) * 100).toFixed(1)) : null,
      avoidLastRate: rankValid ? Number(((avoidLastCount / rankValid) * 100).toFixed(1)) : null,
      totalPt: ptValid ? ptSum : null,
      avgPt: ptValid ? Number((ptSum / ptValid).toFixed(1)) : null,
      avgPoints: pointValid ? Math.round(pointSum / pointValid) : null,
      maxRank,
      rankCounts,
    },
    streaks: {
      currentFirstStreak: curFirst,
      maxFirstStreak: maxFirst,
      currentTop2Streak: curTop2,
      maxTop2Streak: maxTop2,
      currentAvoidLastStreak: curAvoidLast,
      maxAvoidLastStreak: maxAvoidLast,
      bestPoints,
      bestPt,
      worstPt,
    },
    ptSeries,
    rollingRankSeries,
    dailySeries,
    recentForm,
    items: filtered.slice(0, Math.max(1, Math.min(Number(limit) || 120, 500))),
  };
}

const YAKU_TOKEN_RE = /([^\d\s+＋_·,，、]+?)(?:\d+|$)/g;

function extractYakuTokens(rawYaku) {
  const text = String(rawYaku ?? '').trim();
  if (!text) return [];
  const names = [];
  for (const m of text.matchAll(YAKU_TOKEN_RE)) {
    const name = (m[1] || '').trim();
    if (name.length >= 1 && name.length <= 8 && !/^[\d_.-]+$/.test(name)) {
      names.push(name);
    }
  }
  return names;
}

export async function getWinGallery({game = 'all', tier = 'all', account = 'all', query = '', yaku = '', offset = 0, limit = 48} = {}) {
  const scopes = game === 'yonma' ? ['yonma'] : game === 'sanma' ? ['sanma'] : ['yonma', 'sanma'];
  const all = [];
  for (const g of scopes) {
    const rows = await cachedDirScan(MEDIA_DIRS[g].wins, name => parseWinFilename(name, g));
    all.push(...rows);
  }
  all.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0) || b.filename.localeCompare(a.filename));
  const accounts = collectAccountBuckets(all);
  const byAccount = filterByAccount(all, account);

  const tierCounts = {
    all: byAccount.length,
    yakuman: 0,
    baimanPlus: 0,
    manganPlus: 0,
  };
  const yakuCounts = new Map();
  for (const item of byAccount) {
    if (item.tier === 'yakuman') tierCounts.yakuman++;
    if (['yakuman', 'sanbaiman', 'baiman'].includes(item.tier)) tierCounts.baimanPlus++;
    if (['yakuman', 'sanbaiman', 'baiman', 'haneman', 'mangan'].includes(item.tier)) tierCounts.manganPlus++;

    const seenInItem = new Set(extractYakuTokens(item.yakuSuffix));
    for (const name of seenInItem) {
      yakuCounts.set(name, (yakuCounts.get(name) ?? 0) + 1);
    }
  }
  const yakuTags = [...yakuCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
    .slice(0, 18)
    .map(([name, count]) => ({name, count}));

  let filtered = byAccount;
  if (tier === 'yakuman') {
    filtered = filtered.filter(i => i.tier === 'yakuman');
  } else if (tier === 'baimanPlus') {
    filtered = filtered.filter(i => ['yakuman', 'sanbaiman', 'baiman'].includes(i.tier));
  } else if (tier === 'manganPlus') {
    filtered = filtered.filter(i => ['yakuman', 'sanbaiman', 'baiman', 'haneman', 'mangan'].includes(i.tier));
  }

  const exactYaku = String(yaku ?? '').trim();
  if (exactYaku) {
    filtered = filtered.filter(i => extractYakuTokens(i.yakuSuffix).includes(exactYaku));
  }

  const q = String(query ?? '').trim().toLowerCase();
  if (q) {
    filtered = filtered.filter(i =>
      i.filename.toLowerCase().includes(q) ||
      i.yakuSuffix.toLowerCase().includes(q) ||
      i.summary.toLowerCase().includes(q) ||
      (i.account && i.account.toLowerCase().includes(q)),
    );
  }

  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(1, Math.min(Number(limit) || 48, 120));

  return {
    total: filtered.length,
    account,
    accounts,
    tierCounts,
    yakuTags,
    offset: safeOffset,
    limit: safeLimit,
    items: filtered.slice(safeOffset, safeOffset + safeLimit),
  };
}

export function resolveSafeMediaPath(game, bucket, filename) {
  const dir = MEDIA_DIRS[game]?.[bucket];
  if (!dir) return null;
  if (!filename || typeof filename !== 'string') return null;
  if (filename.includes('/') || filename.includes('\\') || filename.includes('..') || filename.includes('\0')) {
    return null;
  }
  const ext = extname(filename).toLowerCase();
  if (!ALLOWED_IMAGE_EXT.has(ext)) return null;
  const full = resolve(dir, filename);
  const baseWithSep = dir.endsWith(sep) ? dir : dir + sep;
  if (!full.startsWith(baseWithSep)) return null;
  return full;
}

const RUN_DIR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-\d+$/;
const SESSION_DIR_RE = /^session(?:-\d+)?$/;

export async function listReplayRuns({game = 'all', account = 'all', limit = 40} = {}) {
  const scopes = game === 'yonma' ? ['yonma'] : game === 'sanma' ? ['sanma'] : ['yonma', 'sanma'];
  const maxItems = Math.max(1, Math.min(Number(limit) || 40, 100));
  const candidates = [];

  for (const g of scopes) {
    const root = EVIDENCE_DIRS[g];
    let entries = [];
    try {
      entries = await readdir(root, {withFileTypes: true});
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory() && RUN_DIR_RE.test(e.name)) {
        candidates.push({game: g, root, runId: e.name});
      }
    }
  }

  candidates.sort((a, b) => b.runId.localeCompare(a.runId));
  const scanSlice = candidates.slice(0, Math.max(maxItems * 2, 50));

  const resolved = await Promise.all(scanSlice.map(async ({game: g, root, runId}) => {
    const runPath = join(root, runId);
    let sessions = [];
    try {
      const sub = await readdir(runPath, {withFileTypes: true});
      sessions = sub
        .filter(e => e.isDirectory() && SESSION_DIR_RE.test(e.name))
        .map(e => e.name)
        .sort((a, b) => {
          const na = a === 'session' ? 1 : Number(a.slice(8));
          const nb = b === 'session' ? 1 : Number(b.slice(8));
          return na - nb;
        });
    } catch {
      return null;
    }
    if (!sessions.length) return null;

    const [statusRaw, configRaw, counts] = await Promise.all([
      readFile(join(runPath, 'status.json'), 'utf8').catch(() => null),
      readFile(join(runPath, 'config.json'), 'utf8').catch(() => null),
      Promise.all(sessions.map(s => countDecisionLines(join(runPath, s, 'decisions.jsonl')))),
    ]);

    let statusJson = null;
    let configJson = null;
    if (statusRaw) { try { statusJson = JSON.parse(statusRaw); } catch {} }
    if (configRaw) { try { configJson = JSON.parse(configRaw); } catch {} }

    const sessionStepCounts = {};
    let totalDecisions = 0;
    for (let i = 0; i < sessions.length; i++) {
      sessionStepCounts[sessions[i]] = counts[i];
      totalDecisions += counts[i];
    }
    const runAccount = (typeof statusJson?.account === 'string' && statusJson.account.trim())
      ? statusJson.account.trim()
      : (typeof configJson?.account === 'string' && configJson.account.trim() ? configJson.account.trim() : null);

    return {
      id: runId,
      game: g,
      players: g === 'sanma' ? 3 : 4,
      account: runAccount,
      startedAt: statusJson?.startedAt ?? runId.slice(0, 19).replace('T', ' '),
      updatedAt: statusJson?.updatedAt ?? null,
      status: statusJson?.status ?? 'unknown',
      resultStatus: statusJson?.result?.status ?? null,
      engineVersion: statusJson?.engine?.version ?? null,
      handsCompleted: sessions.length,
      totalDecisions,
      actions: totalDecisions,
      sessionStepCounts,
      naku: configJson?.naku === true,
      sessions,
    };
  }));

  const runs = resolved.filter(Boolean);
  const accounts = collectAccountBuckets(runs);
  const filtered = filterByAccount(runs, account);
  return {
    items: filtered.slice(0, maxItems),
    accounts,
    account,
  };
}

const TILE_CODE_RE = /^(?:[WBT][0-9]|Z[1-7])$/;

function normalizeBaseTile(tile) {
  if (!tile || tile.length !== 2) return tile;
  return tile[1] === '0' ? `${tile[0]}5` : tile;
}

function tileSortRank(tile) {
  if (!tile || tile.length !== 2) return 999;
  const suitOrder = {W: 0, B: 10, T: 20, Z: 30};
  const base = suitOrder[tile[0]] ?? 40;
  const num = tile[1] === '0' ? 5 : Number(tile[1]);
  return base + num;
}

export function reconstructTableFromRequests(requests, players = 4, pRonBySeat = null) {
  const windNames = ['东', '南', '西', '北'];
  const initReq = requests.find(r => typeof r?.state === 'string' && r.state.startsWith('0 '));
  const [, seatStr = '0', windStr = '0'] = (initReq?.state ?? '').split(/\s+/);
  const selfSeat = /^\d+$/.test(seatStr) ? Number(seatStr) : 0;
  const roundWind = /^\d+$/.test(windStr) ? Number(windStr) : 0;

  const seatCount = players === 3 ? 3 : 4;
  const seats = Array.from({length: seatCount}, (_, s) => ({
    seat: s,
    windLabel: windNames[s] ?? `${s}`,
    isSelf: s === selfSeat,
    river: [],
    riichiIndex: -1,
    riichiPending: false,
    riichi: false,
    melds: [],
    kitas: 0,
    pRon: Array.isArray(pRonBySeat) && Number.isFinite(pRonBySeat[s])
      ? Number((pRonBySeat[s] * 100).toFixed(2))
      : null,
  }));

  let drawnTile = null;
  let totalDraws = 0;
  let lastDiscard = null;

  const consumeCalledDiscard = (callerSeatIdx, calledTile) => {
    if (!lastDiscard || lastDiscard.seatIdx === callerSeatIdx) return;
    const victim = seats[lastDiscard.seatIdx];
    const lastEntry = victim?.river?.at(-1);
    if (!lastEntry) return;
    if (!calledTile || normalizeBaseTile(lastEntry.tile) === normalizeBaseTile(calledTile)) {
      const removed = victim.river.pop();
      if (removed?.riichi) {
        victim.riichiPending = true;
        victim.riichiIndex = -1;
      }
      lastDiscard = null;
    }
  };

  for (const req of requests) {
    const st = typeof req?.state === 'string' ? req.state.trim() : '';
    if (!st) continue;
    const parts = st.split(/\s+/);
    if (parts[0] === '2' && TILE_CODE_RE.test(parts[1] ?? '')) {
      drawnTile = parts[1];
      totalDraws++;
      continue;
    }
    if (parts[0] !== '3') continue;
    const seatIdx = Number(parts[1]);
    if (!Number.isInteger(seatIdx) || seatIdx < 0 || seatIdx >= seatCount) continue;
    const seat = seats[seatIdx];
    const act = parts[2];

    if (act === 'DRAW') {
      totalDraws++;
    } else if (act === 'PLAY' || act === 'LIZHI') {
      const tile = parts[3];
      if (TILE_CODE_RE.test(tile ?? '')) {
        let isRiichiTile = false;
        if (act === 'LIZHI' && !seat.riichi) {
          seat.riichi = true;
          seat.riichiIndex = seat.river.length;
          seat.riichiPending = false;
          isRiichiTile = true;
        } else if (seat.riichiPending) {
          seat.riichiIndex = seat.river.length;
          seat.riichiPending = false;
          isRiichiTile = true;
        }
        seat.river.push({
          tile,
          riichi: isRiichiTile,
          tsumogiri: req?.playDrawnTile === true,
        });
        lastDiscard = {seatIdx, tile, wasRiichi: isRiichiTile};
      }
      if (seatIdx === selfSeat) drawnTile = null;
    } else if (act === 'CHI' || act === 'PENG') {
      const tiles = parts.slice(3).filter(t => TILE_CODE_RE.test(t));
      if (tiles.length >= 3) {
        const rawMeld = tiles.slice(0, 3);
        let calledTile = rawMeld[0];
        if (lastDiscard && lastDiscard.seatIdx !== seatIdx && lastDiscard.tile) {
          const exact = rawMeld.find(t => t === lastDiscard.tile);
          const normMatch = exact ?? rawMeld.find(t => normalizeBaseTile(t) === normalizeBaseTile(lastDiscard.tile));
          if (normMatch) calledTile = normMatch;
        }
        consumeCalledDiscard(seatIdx, calledTile);
        const meldTiles = act === 'CHI'
          ? [...rawMeld].sort((a, b) => tileSortRank(a) - tileSortRank(b))
          : rawMeld;
        seat.melds.push({kind: act, tiles: meldTiles, calledTile});
      }
      if (tiles.length >= 4) {
        seat.river.push({tile: tiles[3], riichi: false, tsumogiri: false});
        lastDiscard = {seatIdx, tile: tiles[3], wasRiichi: false};
      }
      if (seatIdx === selfSeat) drawnTile = null;
    } else if (act === 'GANG' || act === 'ANGANG' || act === 'BUGANG') {
      const tiles = parts.slice(3).filter(t => TILE_CODE_RE.test(t));
      if (tiles.length >= 1) {
        const targetTile = tiles[0];
        if (act === 'GANG') {
          consumeCalledDiscard(seatIdx, targetTile);
          const meldTiles = tiles.length >= 4
            ? tiles.slice(0, 4)
            : [targetTile, targetTile, targetTile, targetTile];
          seat.melds.push({kind: act, tiles: meldTiles, calledTile: targetTile});
        } else if (act === 'BUGANG') {
          const base = normalizeBaseTile(targetTile);
          const existingPeng = seat.melds.find(
            m => m.kind === 'PENG' && m.tiles.length === 3 && normalizeBaseTile(m.tiles[0]) === base,
          );
          if (existingPeng) {
            existingPeng.kind = 'BUGANG';
            existingPeng.tiles = [...existingPeng.tiles, targetTile];
          } else {
            const meldTiles = tiles.length >= 4
              ? tiles.slice(0, 4)
              : [targetTile, targetTile, targetTile, targetTile];
            seat.melds.push({kind: act, tiles: meldTiles});
          }
        } else {
          const meldTiles = tiles.length >= 4
            ? tiles.slice(0, 4)
            : [targetTile, targetTile, targetTile, targetTile];
          seat.melds.push({kind: act, tiles: meldTiles});
        }
      }
      if (seatIdx === selfSeat) drawnTile = null;
    } else if (act === 'KITA') {
      seat.kitas++;
      if (seatIdx === selfSeat) drawnTile = null;
    }
  }

  // Compute relative table positions from self's perspective
  const relNames4 = ['bottom', 'right', 'top', 'left'];
  const relNames3 = ['bottom', 'right', 'left'];
  const relOrder = seatCount === 3 ? relNames3 : relNames4;
  const positioned = seats.map(({riichiPending, ...s}) => {
    const delta = (s.seat - selfSeat + seatCount) % seatCount;
    return {...s, position: relOrder[delta] ?? 'bottom'};
  });

  const initialWall = seatCount === 3 ? 55 : 70;
  const wallRemaining = Math.max(0, initialWall - totalDraws);

  return {
    players: seatCount,
    selfSeat,
    roundWind,
    drawnTile,
    wallRemaining,
    seats: positioned,
  };
}

function summarizeDecisionRecord(rec, idx, game = 'yonma') {
  const requests = Array.isArray(rec?.input?.requests) ? rec.input.requests : [];
  const initReq = requests.find(r => typeof r?.state === 'string' && r.state.startsWith('0 '));
  const handReq = requests.find(r => typeof r?.handTiles === 'string');
  const lastReq = requests.at(-1);

  const [, seatStr = '', windStr = ''] = (initReq?.state ?? '').split(/\s+/);
  const initialDora = (handReq?.doraIndicators ?? '').trim().split(/\s+/).filter(Boolean);
  const extraDora = [];
  for (const r of requests) {
    if (typeof r?.state !== 'string') continue;
    const dm = /^DORA\s+([WBTZ][0-9])/.exec(r.state.trim());
    if (dm) extraDora.push(dm[1]);
  }
  const dora = [...initialDora, ...extraDora];
  const visibleHand = Array.isArray(rec?.visibleHand)
    ? rec.visibleHand
    : (handReq?.handTiles ?? '').replace(/^1\s+/, '').trim().split(/\s+/).filter(Boolean);

  const rankedRaw = Array.isArray(rec?.output?.decision_options?.ranked)
    ? rec.output.decision_options.ranked
    : [];
  const ranked = rankedRaw.slice(0, 8).map((row, rankIdx) => ({
    rank: rankIdx + 1,
    response: row.response ?? '',
    score: Number.isFinite(row.score) ? Number(row.score.toFixed(1)) : null,
    winProbability: Number.isFinite(row.win_probability) ? Number((row.win_probability * 100).toFixed(2)) : null,
    pRon: Number.isFinite(row.current_p_ron) ? Number((row.current_p_ron * 100).toFixed(2)) : null,
    shanten: Number.isInteger(row.shanten) ? row.shanten : null,
    firstOpenReasons: Array.isArray(row.first_open_reasons)
      ? row.first_open_reasons.map(c => ({code: c, label: firstOpenReasonLabels[c] ?? c}))
      : [],
  }));

  const topReasons = Array.isArray(rec?.output?.first_open_reasons)
    ? rec.output.first_open_reasons.map(c => ({code: c, label: firstOpenReasonLabels[c] ?? c}))
    : (ranked.find(r => r.response === rec?.output?.response)?.firstOpenReasons ?? []);

  const t = rec?.telemetry ?? {};
  const players = game === 'sanma' ? 3 : 4;
  const table = reconstructTableFromRequests(requests, players, t.selected_current_p_ron_by_seat);
  const {beliefActive, beliefs: opponentBeliefs} = normalizeOpponentBeliefs(t, {
    selfSeat: table?.selfSeat ?? 0,
    players,
  });

  const search = normalizeSearchDiagnostics(t, {
    elapsedMs: rec?.elapsedMs ?? null,
    searchSeconds: rec?.searchSeconds ?? null,
  });

  return {
    index: idx + 1,
    observedAt: rec?.observedAt ?? null,
    seat: /^\d+$/.test(seatStr) ? Number(seatStr) : null,
    wind: /^\d+$/.test(windStr) ? Number(windStr) : null,
    dora,
    visibleHand,
    promptState: lastReq?.state ?? '',
    validact: lastReq?.validact ?? '',
    response: rec?.output?.response ?? '',
    firstOpenReasons: topReasons,
    beliefActive,
    opponentBeliefs,
    metrics: {
      value: Number.isFinite(rec?.metrics?.value) ? Number(rec.metrics.value.toFixed(1)) : null,
      off: Number.isFinite(rec?.metrics?.off) ? Number(rec.metrics.off.toFixed(1)) : null,
      pWin: Number.isFinite(rec?.metrics?.pWin) ? Number((rec.metrics.pWin * 100).toFixed(2)) : null,
      pRon: Number.isFinite(rec?.metrics?.pRon) ? Number((rec.metrics.pRon * 100).toFixed(2)) : null,
      policy: rec?.metrics?.policy ?? null,
    },
    telemetry: {
      nodes: Number.isSafeInteger(t.nodes) ? t.nodes : null,
      displayEvalCalls: search.displayEvalCalls,
      evalCalls: search.evalCalls,
      mainEvalCalls: search.mainEvalCalls,
      exitReason: t.exit_reason ?? null,
      decisionSeconds: Number.isFinite(t.decision_seconds) ? Number(t.decision_seconds.toFixed(3)) : null,
      elapsedMs: Number.isFinite(rec?.elapsedMs) ? Math.round(rec.elapsedMs) : null,
      searchSeconds: Number.isFinite(rec?.searchSeconds) ? rec.searchSeconds : null,
      version: t.version ?? null,
      pRonBySeat: Array.isArray(t.selected_current_p_ron_by_seat)
        ? t.selected_current_p_ron_by_seat.map(v => (Number.isFinite(v) ? Number((v * 100).toFixed(2)) : 0))
        : null,
      search,
    },
    table,
    ranked,
  };
}

export async function getReplaySession(game, runId, sessionName = 'session') {
  const root = EVIDENCE_DIRS[game];
  if (!root || !RUN_DIR_RE.test(runId) || !SESSION_DIR_RE.test(sessionName)) {
    throw new Error('无效的复盘记录标识');
  }
  const runPath = resolve(root, runId);
  const sessionPath = resolve(runPath, sessionName);
  const baseWithSep = root.endsWith(sep) ? root : root + sep;
  if (!sessionPath.startsWith(baseWithSep)) {
    throw new Error('非法路径访问');
  }

  const decisionsPath = join(sessionPath, 'decisions.jsonl');
  let raw;
  try {
    raw = await readFile(decisionsPath, 'utf8');
  } catch {
    return {game, runId, session: sessionName, decisions: []};
  }
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const decisions = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      const rec = JSON.parse(lines[i]);
      decisions.push(summarizeDecisionRecord(rec, i, game));
    } catch {}
  }
  return {game, runId, session: sessionName, total: decisions.length, decisions};
}
