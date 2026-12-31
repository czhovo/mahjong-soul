import {computeShanten, doraFromIndicator, isRedFive, normTile, tileIndex} from '../hand-evaluator.mjs';
import {computeSearchHealth, displayEvalCount} from '../decision-telemetry.mjs';

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const HONORS = ['', '东', '南', '西', '北', '白', '发', '中'];
const WIND_NAMES = ['东', '南', '西', '北'];
const TILE_CODE_RE = /^(?:[WBT][0-9]|Z[1-7])$/;

export const FIRST_OPEN_REASON_LABELS = Object.freeze({
  value_honor_pon: '碰役牌',
  red_offer_pon: '碰赤五',
  red_offer_chi: '吃赤五',
  dora_pon: '碰宝牌',
  dora_chi: '吃宝牌',
  tenpai: '进听',
  yakuhai: '役牌刻',
  tanyao: '断幺九',
  one_suit: '一色手',
  honroutou: '混老头',
  ittsu: '一气通贯',
  sanshoku_doujun: '三色同顺',
  sanshoku_doukou: '三色同刻',
  sanankou: '三暗刻',
  toitoi: '对对和',
  sankantsu: '三杠子',
  ryuuiisou: '绿一色',
  tsuuiisou: '字一色',
  chinroutou: '清老头',
  four_winds: '四喜',
  three_dragons: '三元牌',
  two_live_value_pairs: '役牌机会',
  guest_honor_pon: '碰客风',
  // 历史日志只读回放兼容
  three_suit_pon: '三色同刻机会',
  three_suit_chi: '三色同顺机会',
});

export const YAKUMAN_LABELS = Object.freeze({
  kokushi: '国士无双',
  kokushi_13: '国士无双十三面',
  suuankou: '四暗刻',
  suuankou_tanki: '四暗刻单骑',
  daisangen: '大三元',
  shousuushii: '小四喜',
  daisuushii: '大四喜',
  tsuuiisou: '字一色',
  chinroutou: '清老头',
  ryuuiisou: '绿一色',
  chuuren: '九莲宝灯',
  junsei_chuuren: '纯正九莲宝灯',
  suukantsu: '四杠子',
});

export const ACTION_BUTTON_ASSETS = Object.freeze({
  CHI: {code: 'CHI', label: '吃', asset: '/assets/majsoul-ui/op_chi.png'},
  PENG: {code: 'PENG', label: '碰', asset: '/assets/majsoul-ui/op_peng.png'},
  GANG: {code: 'GANG', label: '杠', asset: '/assets/majsoul-ui/op_gang.png'},
  ANGANG: {code: 'ANGANG', label: '暗杠', subTag: '暗', asset: '/assets/majsoul-ui/op_gang.png'},
  BUGANG: {code: 'BUGANG', label: '加杠', subTag: '加', asset: '/assets/majsoul-ui/op_gang.png'},
  LIZHI: {code: 'LIZHI', label: '立直', asset: '/assets/majsoul-ui/op_lizhi.png'},
  RONG: {code: 'RONG', label: '荣和', asset: '/assets/majsoul-ui/op_hu.png'},
  TSUMO: {code: 'TSUMO', label: '自摸', asset: '/assets/majsoul-ui/op_zimo.png'},
  HU: {code: 'HU', label: '和牌', asset: '/assets/majsoul-ui/op_hu.png'},
  KITA: {code: 'KITA', label: '拔北', asset: '/assets/majsoul-ui/op_babei.png'},
  KYUSHU: {code: 'KYUSHU', label: '流局', subTag: '九种', asset: '/assets/majsoul-ui/op_liuju.png'},
  PASS: {code: 'PASS', label: '跳过', asset: '/assets/majsoul-ui/op_x.png'},
});

const ACTION_BUTTON_ORDER = [
  'TSUMO', 'RONG', 'HU', 'LIZHI', 'CHI', 'PENG', 'GANG', 'ANGANG', 'BUGANG', 'KITA', 'KYUSHU', 'PASS',
];

const CN_LABEL_TO_CODE = Object.freeze({
  '吃': 'CHI',
  '碰': 'PENG',
  '杠': 'GANG',
  '明杠': 'GANG',
  '暗杠': 'ANGANG',
  '加杠': 'BUGANG',
  '立直': 'LIZHI',
  '荣和': 'RONG',
  '自摸': 'TSUMO',
  '和牌': 'HU',
  '和': 'HU',
  '拔北': 'KITA',
  '九种九牌': 'KYUSHU',
  '流局': 'KYUSHU',
  '跳过': 'PASS',
  '过': 'PASS',
});

export function tileCodeToCn(code = '') {
  const safe = String(code ?? '').trim();
  if (/^Z[1-7]$/.test(safe)) return HONORS[Number(safe[1])];
  if (/^[WBT][0-9]$/.test(safe)) {
    const suit = {W: '万', B: '筒', T: '条'}[safe[0]];
    return (safe[1] === '0' ? '赤五' : CN_DIGITS[Number(safe[1])]) + suit;
  }
  return safe || '未知';
}

export function parseActionMeta(response = '') {
  const parts = String(response ?? '').trim().split(/\s+/).filter(Boolean);
  const kind = parts[0] ?? '';
  const args = parts.slice(1);
  const tiles = args.filter(t => TILE_CODE_RE.test(t));

  let label = kind || '—';
  let discardTile = null;
  let meldTiles = [];

  if (kind === 'PLAY') {
    discardTile = tiles[0] ?? null;
    label = discardTile ? `打出 ${tileCodeToCn(discardTile)}` : '打出';
  } else if (kind === 'LIZHI') {
    discardTile = tiles[0] ?? null;
    label = discardTile ? `立直 ${tileCodeToCn(discardTile)}` : '立直';
  } else if (kind === 'CHI' || kind === 'PENG') {
    const act = kind === 'CHI' ? '吃' : '碰';
    meldTiles = tiles.slice(0, 3);
    discardTile = tiles[3] ?? null;
    if (meldTiles.length === 3 && discardTile) {
      label = `${act} ${meldTiles.map(tileCodeToCn).join('')} → 打 ${tileCodeToCn(discardTile)}`;
    } else if (meldTiles.length) {
      label = `${act} ${meldTiles.map(tileCodeToCn).join('')}`;
    } else {
      label = act;
    }
  } else if (kind === 'ANGANG') {
    meldTiles = tiles.slice(0, 4);
    label = tiles[0] ? `暗杠 ${tileCodeToCn(tiles[0])}` : '暗杠';
  } else if (kind === 'BUGANG') {
    meldTiles = tiles.slice(0, 1);
    label = tiles[0] ? `加杠 ${tileCodeToCn(tiles[0])}` : '加杠';
  } else if (kind === 'GANG') {
    meldTiles = tiles.slice(0, 4);
    label = tiles[0] ? `明杠 ${tileCodeToCn(tiles[0])}` : '明杠';
  } else if (kind === 'KITA') {
    label = '拔北';
  } else if (kind === 'HU') {
    label = '和牌';
  } else if (kind === 'PASS') {
    label = '跳过';
  }

  return {kind, label, discardTile, meldTiles, tiles};
}

function tileSortRank(tile) {
  if (!tile || tile.length !== 2) return 999;
  const suitOrder = {W: 0, B: 10, T: 20, Z: 30};
  const base = suitOrder[tile[0]] ?? 40;
  const num = tile[1] === '0' ? 5 : Number(tile[1]);
  return base + num;
}

export function buildLiveTableSummary(requests = [], {players = 4, pRonBySeat = null, lossBySeat = null, scores = null, opponentInsights = null} = {}) {
  if (!Array.isArray(requests) || !requests.length) return null;
  const initReq = requests.find(r => typeof r?.state === 'string' && r.state.startsWith('0 '));
  const [, seatStr = '0', windStr = '0'] = (initReq?.state ?? '').split(/\s+/);
  const selfSeat = /^\d+$/.test(seatStr) ? Number(seatStr) : 0;
  const roundWind = /^\d+$/.test(windStr) ? Number(windStr) : 0;
  const seatCount = players === 3 ? 3 : 4;

  const seats = Array.from({length: seatCount}, (_, s) => {
    const rawPRon = Array.isArray(pRonBySeat) && Number.isFinite(pRonBySeat[s]) ? pRonBySeat[s] * 100 : null;
    const rawLoss = Array.isArray(lossBySeat) && Number.isFinite(lossBySeat[s]) ? lossBySeat[s] : null;
    const score = Array.isArray(scores) && Number.isFinite(scores[s]) ? scores[s] : null;
    const oppInfo = opponentInsights && typeof opponentInsights === 'object' ? opponentInsights[s] : null;
    const readyProb = oppInfo && Number.isFinite(oppInfo.readyProb) ? Number((oppInfo.readyProb * 100).toFixed(1)) : null;
    const meanPoints = oppInfo && Number.isFinite(oppInfo.meanPoints) ? oppInfo.meanPoints : null;
    const insightLoss = oppInfo && Number.isFinite(oppInfo.expectedLoss) ? oppInfo.expectedLoss : null;
    return {
      seat: s,
      windLabel: WIND_NAMES[s] ?? `${s}`,
      isSelf: s === selfSeat,
      score,
      river: [],
      riichi: false,
      riichiPending: false,
      melds: [],
      kitas: 0,
      pRon: rawPRon != null ? Number(rawPRon.toFixed(2)) : null,
      expectedLoss: rawLoss != null ? Math.round(rawLoss) : insightLoss,
      readyProb,
      meanPoints,
    };
  });

  let totalDraws = 0;
  let lastDiscard = null;
  const consumeCalled = (callerSeat, calledTile) => {
    if (!lastDiscard || lastDiscard.seat === callerSeat) return;
    const victim = seats[lastDiscard.seat];
    const lastEntry = victim?.river?.at(-1);
    if (!lastEntry) return;
    if (!calledTile || normTile(lastEntry.tile) === normTile(calledTile)) {
      const removed = victim.river.pop();
      if (removed?.riichi) victim.riichiPending = true;
      lastDiscard = null;
    }
  };

  for (const req of requests) {
    const st = typeof req?.state === 'string' ? req.state.trim() : '';
    if (!st) continue;
    const parts = st.split(/\s+/);
    if (parts[0] === '2' && TILE_CODE_RE.test(parts[1] ?? '')) {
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
          seat.riichiPending = false;
          isRiichiTile = true;
        } else if (seat.riichiPending) {
          seat.riichiPending = false;
          isRiichiTile = true;
        }
        seat.river.push({tile, riichi: isRiichiTile, tsumogiri: req?.playDrawnTile === true});
        lastDiscard = {seat: seatIdx, tile};
      }
    } else if (act === 'CHI' || act === 'PENG') {
      const tiles = parts.slice(3).filter(t => TILE_CODE_RE.test(t));
      if (tiles.length >= 3) {
        const rawMeld = tiles.slice(0, 3);
        let calledTile = rawMeld[0];
        if (lastDiscard && lastDiscard.seat !== seatIdx && lastDiscard.tile) {
          const exact = rawMeld.find(t => t === lastDiscard.tile);
          const normMatch = exact ?? rawMeld.find(t => normTile(t) === normTile(lastDiscard.tile));
          if (normMatch) calledTile = normMatch;
        }
        consumeCalled(seatIdx, calledTile);
        const meldTiles = act === 'CHI'
          ? [...rawMeld].sort((a, b) => tileSortRank(a) - tileSortRank(b))
          : rawMeld;
        seat.melds.push({kind: act, tiles: meldTiles, calledTile});
      }
      if (tiles.length >= 4) {
        seat.river.push({tile: tiles[3], riichi: false, tsumogiri: false});
        lastDiscard = {seat: seatIdx, tile: tiles[3]};
      }
    } else if (act === 'GANG' || act === 'ANGANG' || act === 'BUGANG') {
      const tiles = parts.slice(3).filter(t => TILE_CODE_RE.test(t));
      if (tiles.length >= 1) {
        const target = tiles[0];
        if (act === 'GANG') {
          consumeCalled(seatIdx, target);
          seat.melds.push({kind: act, tiles: tiles.length >= 4 ? tiles.slice(0, 4) : [target, target, target, target], calledTile: target});
        } else if (act === 'BUGANG') {
          const base = normTile(target);
          const existing = seat.melds.find(m => m.kind === 'PENG' && m.tiles.length === 3 && normTile(m.tiles[0]) === base);
          if (existing) {
            existing.kind = 'BUGANG';
            existing.tiles = [...existing.tiles, target];
          } else {
            seat.melds.push({kind: act, tiles: [target, target, target, target]});
          }
        } else {
          seat.melds.push({kind: act, tiles: tiles.length >= 4 ? tiles.slice(0, 4) : [target, target, target, target]});
        }
      }
    } else if (act === 'KITA') {
      seat.kitas++;
    }
  }

  const relOrder = seatCount === 3 ? ['bottom', 'right', 'left'] : ['bottom', 'right', 'top', 'left'];
  const posLabels = {bottom: '自家', right: '下家', top: '对家', left: '上家'};
  const positioned = seats.map(({riichiPending, ...s}) => {
    const delta = (s.seat - selfSeat + seatCount) % seatCount;
    const position = relOrder[delta] ?? 'bottom';
    const pRon = s.pRon;
    const effectiveReady = s.isSelf ? null : (s.riichi ? 100 : s.readyProb);
    const dangerLevel = s.isSelf ? 'self'
      : (pRon != null && pRon >= 3.5) || (s.riichi && (pRon == null || pRon >= 1.5)) || (effectiveReady != null && effectiveReady >= 60) ? 'danger'
        : (pRon != null && pRon >= 1.2) || s.riichi || s.melds.length >= 2 || (effectiveReady != null && effectiveReady >= 25) ? 'caution'
          : 'safe';
    const latestDiscard = s.river.length ? s.river[s.river.length - 1] : null;
    return {...s, readyProb: effectiveReady, latestDiscard, position, posLabel: posLabels[position] ?? '', dangerLevel};
  });

  const initialWall = seatCount === 3 ? 55 : 70;
  return {
    players: seatCount,
    selfSeat,
    roundWind,
    wallRemaining: Math.max(0, initialWall - totalDraws),
    seats: positioned,
  };
}

export function analyzeHandProfile(hand = [], melds = [], {
  doraIndicators = [],
  selfWind = null,
  roundWind = null,
  sanma = false,
  engineShanten = null,
} = {}) {
  const cleanHand = Array.isArray(hand) ? hand.filter(t => TILE_CODE_RE.test(t)) : [];
  const cleanMelds = Array.isArray(melds) ? melds : [];
  const allTiles = [...cleanHand, ...cleanMelds.flatMap(m => Array.isArray(m?.tiles) ? m.tiles : [])];
  const isClosed = !cleanMelds.some(m => m?.kind && m.kind !== 'ANGANG');

  const shanten = Number.isInteger(engineShanten)
    ? engineShanten
    : (cleanHand.length >= 1 ? computeShanten(cleanHand, cleanMelds, {sanma}) : null);

  const doraTargets = (Array.isArray(doraIndicators) ? doraIndicators : [])
    .map(ind => doraFromIndicator(ind, sanma))
    .filter(Boolean);
  let doraCount = 0;
  let akaCount = 0;
  for (const t of allTiles) {
    if (isRedFive(t)) akaCount++;
    const base = normTile(t);
    for (const target of doraTargets) {
      if (base === target) doraCount++;
    }
  }
  const totalDora = doraCount + akaCount;

  const counts = Array(34).fill(0);
  const suitCounts = {W: 0, B: 0, T: 0, Z: 0};
  let terminalOrHonorCount = 0;
  let uniqueOrphans = new Set();

  for (const t of allTiles) {
    const idx = tileIndex(t);
    if (idx < 0) continue;
    counts[idx]++;
    suitCounts[t[0]] = (suitCounts[t[0]] ?? 0) + 1;
    const isOrphan = idx >= 27 || idx % 9 === 0 || idx % 9 === 8;
    if (isOrphan) {
      terminalOrHonorCount++;
      uniqueOrphans.add(idx);
    }
  }

  const yakuHints = [];
  if (isClosed) {
    yakuHints.push({label: shanten === 0 ? '门清听牌' : '门清立直形', tone: 'accent'});
  } else {
    yakuHints.push({label: `已副露 (${cleanMelds.length})`, tone: 'gold'});
  }

  if (totalDora > 0) {
    const detail = akaCount > 0 ? `宝牌 ×${totalDora}（含赤${akaCount}）` : `宝牌 ×${totalDora}`;
    yakuHints.push({label: detail, tone: 'gold'});
  }

  // Value honor detection (dragons + seat wind + round wind)
  const valueHonorIndices = new Set([31, 32, 33]); // Z5, Z6, Z7
  if (Number.isInteger(selfWind) && selfWind >= 0 && selfWind <= 3) valueHonorIndices.add(27 + selfWind);
  if (Number.isInteger(roundWind) && roundWind >= 0 && roundWind <= 3) valueHonorIndices.add(27 + roundWind);
  const valueTriplets = [];
  const valuePairs = [];
  for (const idx of valueHonorIndices) {
    if (counts[idx] >= 3) valueTriplets.push(HONORS[idx - 26]);
    else if (counts[idx] === 2) valuePairs.push(HONORS[idx - 26]);
  }
  if (valueTriplets.length) {
    yakuHints.push({label: `役牌刻（${valueTriplets.join('·')}）`, tone: 'accent'});
  } else if (valuePairs.length) {
    yakuHints.push({label: `役牌对（${valuePairs.join('·')}）`, tone: 'info'});
  }

  // Tanyao
  if (allTiles.length >= 10 && terminalOrHonorCount <= 1) {
    yakuHints.push({label: terminalOrHonorCount === 0 ? '断幺九成局' : '断幺九倾向', tone: 'accent'});
  }

  // Flush (Chinitsu / Honitsu)
  const suitNames = {W: '万', B: '筒', T: '条'};
  for (const s of ['W', 'B', 'T']) {
    if (suitCounts[s] >= 10 && suitCounts.Z === 0 && allTiles.length - suitCounts[s] <= 2) {
      yakuHints.push({label: `清一色潜力（${suitNames[s]}）`, tone: 'danger'});
      break;
    }
    if (suitCounts[s] + suitCounts.Z >= 10 && suitCounts[s] >= 6 && allTiles.length - (suitCounts[s] + suitCounts.Z) <= 2) {
      yakuHints.push({label: `混一色倾向（${suitNames[s]}）`, tone: 'gold'});
      break;
    }
  }

  // Pairs / Triplets -> Chiitoitsu / Toitoi
  let pairGroups = 0;
  let tripletGroups = 0;
  for (let i = 0; i < 34; i++) {
    if (counts[i] >= 3) tripletGroups++;
    else if (counts[i] === 2) pairGroups++;
  }
  if (isClosed && pairGroups + tripletGroups >= 5 && tripletGroups <= 1) {
    yakuHints.push({label: '七对子形', tone: 'info'});
  } else if (tripletGroups + pairGroups >= 4 && tripletGroups >= 2) {
    yakuHints.push({label: '对对和潜力', tone: 'gold'});
  }

  // Kokushi
  if (isClosed && uniqueOrphans.size >= 9) {
    yakuHints.push({label: `国士无双倾向（${uniqueOrphans.size}种）`, tone: 'danger'});
  }

  // Ittsu
  for (const [sIdx, sName] of ['万', '筒', '条'].entries()) {
    let distinct = 0;
    for (let r = 0; r < 9; r++) {
      if (counts[sIdx * 9 + r] > 0) distinct++;
    }
    if (distinct >= 7) {
      yakuHints.push({label: `一气通贯潜力（${sName}）`, tone: 'info'});
      break;
    }
  }

  return {
    shanten,
    isClosed,
    doraCount,
    akaCount,
    totalDora,
    yakuHints: yakuHints.slice(0, 6),
  };
}

function classifyCandidateRouteTag(cand, {isClosed = true, policy = null, opponentRiichi = false} = {}) {
  const {kind} = parseActionMeta(cand.response);
  if (kind === 'LIZHI') return '立直冲锋';
  if (kind === 'HU') return '和牌制胜';
  if (kind === 'CHI' || kind === 'PENG') return isClosed ? '破门清速攻' : '副露推进';
  if (kind === 'ANGANG' || kind === 'BUGANG' || kind === 'GANG') return '开杠提番';
  if (kind === 'KITA') return '拔北加番';
  if (kind === 'PASS') return isClosed ? '保持门清' : '过牌稳进';
  if (policy === 'defense' && cand.isSelected) return '防守避铳';
  if (policy === 'nagashi' && cand.isSelected) return '流局满贯';
  if (opponentRiichi && cand.pRon != null && cand.pRon <= 0.35 && (cand.shanten == null || cand.shanten >= 2)) {
    return '安全兜牌';
  }
  if (cand.shanten === 0) return isClosed ? '默听进攻' : '听牌进攻';
  return isClosed ? '门清推进' : '进攻切牌';
}

export function buildRankedCandidates(rankedRaw = [], selectedResponse = '', {
  isClosed = true,
  policy = null,
  opponentRiichi = false,
} = {}) {
  if (!Array.isArray(rankedRaw) || !rankedRaw.length) return [];
  const normSelected = String(selectedResponse ?? '').trim();
  const matchesSelected = resp => {
    const r = String(resp ?? '').trim();
    if (!normSelected || !r) return false;
    return r === normSelected || r.startsWith(`${normSelected} `);
  };

  const sliced = rankedRaw.slice(0, 8);
  const topScore = sliced.reduce((best, r) => (Number.isFinite(r?.score) && (best === null || r.score > best) ? r.score : best), null);

  return sliced.map((row, idx) => {
    const response = String(row?.response ?? '').trim();
    const meta = parseActionMeta(response);
    const score = Number.isFinite(row?.score) ? Number(row.score.toFixed(1)) : null;
    const deltaFromBest = score != null && topScore != null ? Number((score - topScore).toFixed(1)) : null;
    const winProbability = Number.isFinite(row?.win_probability) ? Number((row.win_probability * 100).toFixed(2)) : null;
    const pRon = Number.isFinite(row?.current_p_ron) ? Number((row.current_p_ron * 100).toFixed(2)) : null;
    const foldProbability = Number.isFinite(row?.fold_probability) && row.fold_probability >= 0 && row.fold_probability <= 1
      ? Number((row.fold_probability * 100).toFixed(1))
      : null;
    const shanten = Number.isInteger(row?.shanten) ? row.shanten : null;
    const firstOpenReasons = Array.isArray(row?.first_open_reasons)
      ? row.first_open_reasons.map(c => ({code: c, label: FIRST_OPEN_REASON_LABELS[c] ?? c}))
      : [];
    const isSelected = matchesSelected(response);
    const item = {
      rank: idx + 1,
      response,
      kind: meta.kind,
      label: meta.label,
      discardTile: meta.discardTile,
      meldTiles: meta.meldTiles,
      score,
      deltaFromBest,
      winProbability,
      pRon,
      foldProbability,
      shanten,
      firstOpenReasons,
      isSelected,
    };
    item.routeTag = classifyCandidateRouteTag(item, {isClosed, policy, opponentRiichi});
    return item;
  });
}

export function buildRouteComparison(ranked = [], {
  policy = null,
  selectedResponse = '',
  yakumanNames = [],
  isClosed = true,
  opponentRiichiCount = 0,
} = {}) {
  const routes = [];
  const usedResponses = new Set();

  const bestScore = ranked.reduce((m, r) => (r.score != null && (m === null || r.score > m) ? r.score : m), null);
  const makeRoute = (id, name, tone, cand, note) => {
    if (!cand) return null;
    usedResponses.add(cand.response);
    return {
      id,
      name,
      tone,
      bestResponse: cand.response,
      bestLabel: cand.label,
      discardTile: cand.discardTile,
      score: cand.score,
      deltaFromBest: cand.score != null && bestScore != null ? Number((cand.score - bestScore).toFixed(1)) : null,
      winProbability: cand.winProbability,
      pRon: cand.pRon,
      shanten: cand.shanten,
      isChosen: cand.isSelected,
      note,
    };
  };

  const selectedCand = ranked.find(r => r.isSelected) || ranked[0] || null;

  if (Array.isArray(yakumanNames) && yakumanNames.length && selectedCand) {
    routes.push(makeRoute(
      'yakuman',
      `役满路线 · ${yakumanNames.join(' / ')}`,
      'yakuman',
      selectedCand,
      '检测到高价值役满机会，优先保全役满结构',
    ));
  }

  const bestRiichi = ranked.find(r => r.kind === 'LIZHI');
  if (bestRiichi && !usedResponses.has(bestRiichi.response)) {
    routes.push(makeRoute(
      'riichi',
      '立直强攻路线',
      'riichi',
      bestRiichi,
      bestRiichi.winProbability != null
        ? `宣言立直冲击一发/里宝，和牌率 ${bestRiichi.winProbability.toFixed(1)}%`
        : '立直施压全场，争取高打点',
    ));
  }

  const bestCall = ranked.find(r => r.kind === 'CHI' || r.kind === 'PENG');
  if (bestCall && !usedResponses.has(bestCall.response)) {
    const reason = bestCall.firstOpenReasons?.[0]?.label;
    routes.push(makeRoute(
      'call',
      isClosed ? '破门清速攻路线' : '副露推进路线',
      'call',
      bestCall,
      reason ? `满足「${reason}」，提速掌控本局节奏` : '鸣牌提速进听',
    ));
  }

  const bestPass = ranked.find(r => r.kind === 'PASS');
  if (bestPass && !usedResponses.has(bestPass.response)) {
    routes.push(makeRoute(
      'pass',
      isClosed ? '保留门清路线' : '过牌稳进路线',
      'neutral',
      bestPass,
      isClosed ? '跳过鸣牌，保留立直与高打点门清空间' : '维持当前手型与防守余地',
    ));
  }

  const bestKong = ranked.find(r => r.kind === 'ANGANG' || r.kind === 'BUGANG' || r.kind === 'GANG');
  if (bestKong && !usedResponses.has(bestKong.response)) {
    routes.push(makeRoute(
      'kong',
      '开杠增番路线',
      'gold',
      bestKong,
      '翻新宝牌并补岭上牌，提升上限打点',
    ));
  }

  const bestKita = ranked.find(r => r.kind === 'KITA');
  if (bestKita && !usedResponses.has(bestKita.response)) {
    routes.push(makeRoute(
      'kita',
      '拔北提番路线',
      'gold',
      bestKita,
      '拔北稳定加番并摸岭上进张',
    ));
  }

  const bestPlay = ranked.find(r => r.kind === 'PLAY');
  if (bestPlay && !usedResponses.has(bestPlay.response)) {
    const isDama = bestPlay.shanten === 0 && isClosed;
    const isOpenTenpai = bestPlay.shanten === 0 && !isClosed;
    const isDef = policy === 'defense' && bestPlay.isSelected;
    routes.push(makeRoute(
      isDef ? 'defense-primary' : isDama ? 'dama' : 'play',
      isDef ? '防守避铳路线' : isDama ? '默听进攻路线' : isOpenTenpai ? '副露听牌路线' : (isClosed ? '门清进攻路线' : '速攻切牌路线'),
      isDef ? 'defense' : 'attack',
      bestPlay,
      isDef
        ? `优先压低放铳风险${bestPlay.pRon != null ? `（铳险 ${bestPlay.pRon.toFixed(2)}%）` : ''}`
        : isDama
          ? '保持静默听牌，避免惊动对手并保留转折余地'
          : isOpenTenpai
            ? '副露听牌就绪，全力争取和牌收官'
            : (bestPlay.shanten != null && bestPlay.shanten > 0 ? `维持 ${bestPlay.shanten} 向听最优进张效率` : '兼顾打点与进张速度'),
    ));
  }

  // Add contrasting safety/defense alternative if attack has non-trivial ron risk or opponent is riichi
  const playPool = ranked.filter(r => r.kind === 'PLAY' && !usedResponses.has(r.response));
  const safest = playPool
    .filter(r => r.pRon != null)
    .sort((a, b) => a.pRon - b.pRon || (b.score ?? -Infinity) - (a.score ?? -Infinity))[0];
  const primaryRef = routes[0];
  if (
    safest &&
    primaryRef &&
    (opponentRiichiCount > 0 || (primaryRef.pRon != null && primaryRef.pRon >= 1.2)) &&
    (primaryRef.pRon == null || safest.pRon < primaryRef.pRon - 0.25)
  ) {
    routes.push(makeRoute(
      'safety-alt',
      '避铳稳健备选',
      'defense',
      safest,
      `相对最安全切牌（放铳 ${safest.pRon.toFixed(2)}%），可作兜牌防线`,
    ));
  } else if (routes.length < 2 && playPool.length) {
    const alt = playPool[0];
    routes.push(makeRoute(
      'alt-shape',
      alt.shanten != null && primaryRef?.shanten != null && alt.shanten < primaryRef.shanten ? '提速进听备选' : '次选构型对比',
      'neutral',
      alt,
      alt.deltaFromBest != null ? `与最优方案相差 ${Math.abs(alt.deltaFromBest).toFixed(1)} 分` : '备选切牌路线',
    ));
  }

  routes.sort((a, b) => (b.isChosen ? 1 : 0) - (a.isChosen ? 1 : 0) || (b.score ?? -Infinity) - (a.score ?? -Infinity));
  return routes.slice(0, 4);
}

export function buildActionOffers({
  validact = '',
  controls = null,
  buttonLabels = [],
  ranked = [],
  selectedResponse = '',
} = {}) {
  const codes = new Set();

  // 1. From frame controls object
  if (controls && typeof controls === 'object') {
    for (const key of ACTION_BUTTON_ORDER) {
      if (controls[key]) {
        if (key === 'HU' && (controls.RONG || controls.TSUMO)) continue;
        codes.add(key);
      }
    }
  }

  // 2. From Chinese button labels (fallback from log text)
  for (const lbl of Array.isArray(buttonLabels) ? buttonLabels : []) {
    const code = CN_LABEL_TO_CODE[String(lbl ?? '').trim()];
    if (code) codes.add(code);
  }

  // 3. From engine validact string (e.g. "PLAY,LIZHI,ANGANG" or "CHI,PENG,PASS")
  let hasExplicitOpenGang = false;
  if (typeof validact === 'string' && validact.trim()) {
    for (const raw of validact.split(',')) {
      const head = raw.trim().split(/\s+/)[0];
      if (head === 'GANG') hasExplicitOpenGang = true;
      if (ACTION_BUTTON_ASSETS[head]) {
        if (head === 'HU' && (codes.has('RONG') || codes.has('TSUMO'))) continue;
        codes.add(head);
      }
    }
  }

  // 4. Ensure selected non-PLAY action is represented when decision just finished
  const selectedKind = parseActionMeta(selectedResponse).kind;
  if (selectedKind && ACTION_BUTTON_ASSETS[selectedKind]) {
    if (!(selectedKind === 'HU' && (codes.has('RONG') || codes.has('TSUMO')))) {
      codes.add(selectedKind);
    }
  }

  // Deduplicate generic buttons when more specific buttons exist (e.g. GANG vs ANGANG/BUGANG, HU vs RONG/TSUMO)
  if (codes.has('HU') && (codes.has('RONG') || codes.has('TSUMO'))) {
    codes.delete('HU');
  }
  if (codes.has('GANG') && !hasExplicitOpenGang && (codes.has('ANGANG') || codes.has('BUGANG'))) {
    codes.delete('GANG');
  }

  // If there are only no special buttons (plain discard turn), return empty array
  if (!codes.size) return [];

  // Map best ranked score / win prob per action code
  const bestByKind = new Map();
  for (const r of Array.isArray(ranked) ? ranked : []) {
    const k = r.kind;
    if (!k) continue;
    const prev = bestByKind.get(k);
    if (!prev || (r.score ?? -Infinity) > (prev.score ?? -Infinity)) {
      bestByKind.set(k, r);
    }
  }

  const ordered = ACTION_BUTTON_ORDER.filter(c => codes.has(c));
  return ordered.map(code => {
    const spec = ACTION_BUTTON_ASSETS[code];
    const rankMatch = bestByKind.get(code)
      ?? ((code === 'RONG' || code === 'TSUMO') ? bestByKind.get('HU') : null)
      ?? (code === 'GANG' ? (bestByKind.get('ANGANG') ?? bestByKind.get('BUGANG')) : null);
    const isSelected = Boolean(
      selectedKind && (
        selectedKind === code ||
        (selectedKind === 'HU' && (code === 'RONG' || code === 'TSUMO')) ||
        (code === 'GANG' && ['GANG', 'ANGANG', 'BUGANG'].includes(selectedKind))
      ),
    );
    return {
      code,
      label: spec.label,
      subTag: spec.subTag ?? null,
      asset: spec.asset,
      selected: isSelected,
      score: rankMatch?.score ?? null,
      winProbability: rankMatch?.winProbability ?? null,
      pRon: rankMatch?.pRon ?? null,
    };
  });
}

export function buildThoughtMonologue({
  thinking = false,
  selectedResponse = '',
  ranked = [],
  policy = null,
  firstOpenReasons = [],
  yakumanNames = [],
  shanten = null,
  isClosed = true,
  opponentRiichiCount = 0,
  offerTile = null,
  actionOffers = [],
} = {}) {
  if (thinking) {
    const offerStr = offerTile ? `对手切出 ${tileCodeToCn(offerTile)}，` : '';
    const nonPass = actionOffers.filter(o => o.code !== 'PASS').map(o => o.label);
    if (nonPass.length) {
      return `${offerStr}场上出现「${nonPass.join(' / ')}」机会，正在权衡各路线期望价值与放铳风险…`;
    }
    if (opponentRiichiCount > 0) {
      return `已有 ${opponentRiichiCount} 家立直施压，正在计算每一张牌的放铳率与进听收益…`;
    }
    if (shanten === 0) {
      return '手牌已听牌，正在评估各切牌/立直方案的和牌率与打点期望…';
    }
    return '正在展开多巡进张推演，对比各候选切牌的期望价值…';
  }

  const meta = parseActionMeta(selectedResponse);
  const top = ranked.find(r => r.isSelected) || ranked[0] || null;
  const second = ranked.find(r => !r.isSelected && r.response !== top?.response) || ranked[1] || null;
  const gap = top?.score != null && second?.score != null ? Number((top.score - second.score).toFixed(1)) : null;

  if (yakumanNames.length) {
    return `役满「${yakumanNames.join('·')}」就在眼前！果断选择 ${meta.label}，全力冲刺！`;
  }
  if (meta.kind === 'HU') {
    return '和牌机会到手！稳稳拿下这一局的点数。';
  }
  if (meta.kind === 'LIZHI') {
    const winStr = top?.winProbability != null ? `和牌率 ${top.winProbability.toFixed(1)}%` : '';
    const ronStr = top?.pRon != null ? `放铳仅 ${top.pRon.toFixed(2)}%` : '';
    const metrics = [winStr, ronStr].filter(Boolean).join('、');
    return `听牌就绪，宣言 ${meta.label}！${metrics ? `${metrics}，` : ''}向全场施加立直压力！`;
  }
  if (meta.kind === 'CHI' || meta.kind === 'PENG') {
    const reason = firstOpenReasons?.[0]?.label;
    return `${meta.label}${reason ? `（${reason}）` : ''}！${gap != null && gap > 0 ? `比次选高出 +${gap.toFixed(1)} 分，` : ''}果断提速掌控局面。`;
  }
  if (meta.kind === 'PASS') {
    return `对比鸣牌与保留门清后选择跳过${gap != null && gap > 0 ? `（领先 +${gap.toFixed(1)} 分）` : ''}，耐心等待更好的进张。`;
  }
  if (meta.kind === 'ANGANG' || meta.kind === 'BUGANG' || meta.kind === 'GANG') {
    return `选择 ${meta.label} 翻新宝牌并博岭上进张，放大本手收益！`;
  }
  if (meta.kind === 'KITA') {
    return '果断拔北加番并补摸岭上牌，稳步拉升手牌打点。';
  }
  if (policy === 'defense') {
    const ronStr = top?.pRon != null ? `放铳率压至 ${top.pRon.toFixed(2)}%` : '优先规避放铳';
    return `场况凶险，转入防守路线切出 ${tileCodeToCn(meta.discardTile)}（${ronStr}），保住点棒等待下一局。`;
  }
  if (policy === 'nagashi') {
    return `走流局满贯路线，切出 ${tileCodeToCn(meta.discardTile)} 稳住幺九牌河。`;
  }

  const bits = [];
  if (top?.winProbability != null) bits.push(`和牌率 ${top.winProbability.toFixed(1)}%`);
  if (top?.pRon != null) bits.push(`放铳 ${top.pRon.toFixed(2)}%`);
  if (gap != null && gap > 0 && second) bits.push(`领先次选「${second.label}」+${gap.toFixed(1)} 分`);
  if (shanten === 0) {
    return `${isClosed ? '保持默听' : '副露听牌'}，选择 ${meta.label}${bits.length ? `（${bits.join(' · ')}）` : ''}。`;
  }
  return `推演选定 ${meta.label}${bits.length ? `，${bits.join('，')}` : ''}。`;
}

export function normalizeLiveWaits(waits) {
  if (!Array.isArray(waits)) return null;
  const describe = names => (names.length
    ? names.map(a => (Array.isArray(a) ? a.join('＋') : String(a))).join(' 或 ')
    : '无役');
  const yakuKey = names => JSON.stringify(
    [...new Set(names.map(g => JSON.stringify(Array.isArray(g) ? [...g].sort() : [String(g)])))].sort(),
  );

  const out = [];
  for (const raw of waits) {
    if (!raw || typeof raw !== 'object') continue;
    const rawTile = typeof raw.tile === 'string' ? raw.tile.trim() : '';
    const tile = TILE_CODE_RE.test(rawTile) ? rawTile : null;
    const label = typeof raw.label === 'string' && raw.label.trim()
      ? raw.label.trim()
      : (tile ? tileCodeToCn(tile) : '');
    if (!tile && !label) continue;

    const rawRem = raw.remaining ?? raw.remain;
    const remaining = Number.isInteger(rawRem) && rawRem >= 0 ? rawRem : null;
    const furitenText = typeof raw.furitenText === 'string' && raw.furitenText.trim()
      ? raw.furitenText.trim()
      : (typeof raw.furiten === 'string'
        ? raw.furiten.trim()
        : (raw.furiten === true ? '振听' : ''));
    const furiten = Boolean(furitenText || raw.furiten === true);

    let detail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
    if (!detail) {
      const parts = [];
      if (Array.isArray(raw.ron) || Array.isArray(raw.tsumo)) {
        const ron = Array.isArray(raw.ron) ? raw.ron : [];
        const tsumo = Array.isArray(raw.tsumo) ? raw.tsumo : [];
        if (Array.isArray(raw.ron) && Array.isArray(raw.tsumo)) {
          parts.push(yakuKey(ron) === yakuKey(tsumo) ? describe(ron) : `荣和：${describe(ron)}；自摸：${describe(tsumo)}`);
        } else {
          parts.push(describe(Array.isArray(raw.ron) ? ron : tsumo));
        }
      } else if (Array.isArray(raw.yaku)) {
        if (raw.yaku.some(Array.isArray)) {
          parts.push(describe(raw.yaku));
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

    out.push({
      tile,
      label,
      detail,
      remaining,
      furiten,
      furitenText,
    });
  }
  return out;
}

export function normalizeOpponentBeliefs(telemetry = null, {selfSeat = 0, players = 4} = {}) {
  const t = telemetry && typeof telemetry === 'object' ? telemetry : {};
  const rawList = Array.isArray(t.opponent_beliefs) ? t.opponent_beliefs : [];
  const beliefActive = t?.conditional_draw_exposure?.belief_mode === 1
    || t?.passive_defense_work?.belief_mode === 1
    || Array.isArray(t.opponent_beliefs);
  if (!rawList.length) {
    return {beliefActive, beliefs: []};
  }
  const seatCount = players === 3 ? 3 : 4;
  const normSelf = Number.isInteger(selfSeat) && selfSeat >= 0 && selfSeat < seatCount ? selfSeat : 0;
  const relOrder = seatCount === 3 ? ['bottom', 'right', 'left'] : ['bottom', 'right', 'top', 'left'];
  const posLabels = {bottom: '自家', right: '下家', top: '对家', left: '上家'};
  const suitLabels = {W: '万子', B: '筒子', T: '条子'};

  const beliefs = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const seat = Number(raw.seat);
    if (!Number.isInteger(seat) || seat < 0 || seat >= seatCount) continue;
    const delta = (seat - normSelf + seatCount) % seatCount;
    if (delta === 0) continue;
    const position = relOrder[delta] ?? 'right';
    const posLabel = posLabels[position] ?? '对手';

    const pTenpaiRaw = Number.isFinite(raw.p_tenpai) ? Math.max(0, Math.min(1, raw.p_tenpai)) : 0;
    const pRoncapRaw = Number.isFinite(raw.p_roncap) ? Math.max(0, Math.min(1, raw.p_roncap)) : 0;
    const pFoldRaw = Number.isFinite(raw.p_fold) ? Math.max(0, Math.min(1, raw.p_fold)) : 0;
    const riichi = Boolean(raw.riichi);
    const meanRonValue = Number.isFinite(raw.mean_ron_value) && raw.mean_ron_value > 0
      ? Math.round(raw.mean_ron_value)
      : null;

    let statusLabel = '正常推进';
    let statusTone = 'neutral';
    if (riichi) {
      statusLabel = '立直中';
      statusTone = 'danger';
    } else if (pTenpaiRaw >= 0.40) {
      statusLabel = '高听牌威胁';
      statusTone = 'danger';
    } else if (pFoldRaw >= 0.35) {
      statusLabel = '弃和中';
      statusTone = 'safe';
    } else if (pTenpaiRaw >= 0.15) {
      statusLabel = '疑似听牌';
      statusTone = 'caution';
    }

    const tendencies = [];
    const flushProbRaw = Number.isFinite(raw.flush_prob) ? raw.flush_prob : 0;
    if (flushProbRaw >= 0.30 && suitLabels[raw.flush_suit]) {
      const pct = Math.round(flushProbRaw * 100);
      tendencies.push({kind: 'flush', suit: raw.flush_suit, label: `${suitLabels[raw.flush_suit]}染手 ${pct}%`, pct});
    }
    const toitoiRaw = Number.isFinite(raw.toitoi_signal) ? raw.toitoi_signal : 0;
    if (toitoiRaw >= 0.35) {
      tendencies.push({kind: 'toitoi', label: '对对倾向', pct: Math.round(toitoiRaw * 100)});
    }
    const tanyaoRaw = Number.isFinite(raw.tanyao_signal) ? raw.tanyao_signal : 0;
    if (tanyaoRaw >= 0.45) {
      tendencies.push({kind: 'tanyao', label: '断幺倾向', pct: Math.round(tanyaoRaw * 100)});
    }

    const topWaits = (Array.isArray(raw.top_waits) ? raw.top_waits : [])
      .filter(w => w && TILE_CODE_RE.test(String(w.tile ?? '')))
      .slice(0, 5)
      .map(w => ({
        tile: String(w.tile),
        label: tileCodeToCn(w.tile),
        prob: Number.isFinite(w.prob) ? Number((w.prob * 100).toFixed(1)) : 0,
        value: Number.isFinite(w.value) && w.value > 0 ? Math.round(w.value) : null,
      }));

    const topPairs = (Array.isArray(raw.top_pairs) ? raw.top_pairs : [])
      .filter(p => p && TILE_CODE_RE.test(String(p.tile ?? '')))
      .slice(0, 4)
      .map(p => ({
        tile: String(p.tile),
        label: tileCodeToCn(p.tile),
        prob: Number.isFinite(p.prob) ? Number((p.prob * 100).toFixed(1)) : 0,
      }));

    beliefs.push({
      seat,
      windLabel: WIND_NAMES[seat] ?? `${seat}`,
      position,
      posLabel,
      riichi,
      pTenpai: Number((pTenpaiRaw * 100).toFixed(1)),
      pRoncap: Number((pRoncapRaw * 100).toFixed(1)),
      pFold: Number((pFoldRaw * 100).toFixed(1)),
      meanRonValue,
      statusLabel,
      statusTone,
      tendencies,
      topWaits,
      topPairs,
    });
  }

  beliefs.sort((a, b) => relOrder.indexOf(a.position) - relOrder.indexOf(b.position));
  return {beliefActive, beliefs};
}

export function normalizeYakumanProbs(raw) {
  if (!raw) return [];
  const entries = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const code = String(item.code ?? item.name ?? item.yakuman ?? '').trim();
      const p = Number(item.prob ?? item.probability ?? item.p);
      if (code && Number.isFinite(p) && p > 0) entries.push({code, p});
    }
  } else if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      const code = String(k ?? '').trim();
      const p = Number(v);
      if (code && Number.isFinite(p) && p > 0) entries.push({code, p});
    }
  }
  return entries
    .sort((a, b) => b.p - a.p || a.code.localeCompare(b.code))
    .map(({code, p}) => ({
      code,
      label: YAKUMAN_LABELS[code] ?? code,
      probPct: Number((p <= 1 ? p * 100 : p).toFixed(2)),
    }));
}

function bitCountSafe(mask) {
  if (!Number.isSafeInteger(mask) || mask < 0 || mask >= 2 ** 34) return null;
  return mask.toString(2).replaceAll('0', '').length;
}

export function normalizeSearchDiagnostics(telemetry, {elapsedMs = null, searchSeconds = null} = {}) {
  const t = telemetry && typeof telemetry === 'object' ? telemetry : {};
  const mainEvalCalls = Number.isSafeInteger(t.main_eval_calls) && t.main_eval_calls >= 0 ? t.main_eval_calls : null;
  const evalCalls = Number.isSafeInteger(t.eval_calls) && t.eval_calls >= 0 ? t.eval_calls : null;
  const nodes = Number.isSafeInteger(t.nodes) && t.nodes >= 0 ? t.nodes : null;
  const displayEvalCalls = displayEvalCount(t);
  const futureCallBranches = Number.isSafeInteger(t.future_call_branches) && t.future_call_branches >= 0
    ? t.future_call_branches
    : null;
  const callLeafResidueEvals = Number.isSafeInteger(t.call_leaf_residue_evals) && t.call_leaf_residue_evals >= 0
    ? t.call_leaf_residue_evals
    : (Number.isSafeInteger(t.future_call_curve_band?.completed_leaf_curves) && t.future_call_curve_band.completed_leaf_curves >= 0
      ? t.future_call_curve_band.completed_leaf_curves
      : null);

  const health = computeSearchHealth(t);
  const rawSearchSec = Number.isFinite(t.search_seconds) && t.search_seconds >= 0
    ? t.search_seconds
    : (Number.isFinite(searchSeconds) && searchSeconds >= 0 ? searchSeconds : null);
  const rawDecisionSec = Number.isFinite(t.decision_seconds) && t.decision_seconds >= 0 ? t.decision_seconds : null;

  const rawLayers = Array.isArray(t.parallel?.layers) ? t.parallel.layers : [];
  const totalLayerWall = rawLayers.reduce((acc, l) => (
    Number.isFinite(l?.batch_wall_seconds) && l.batch_wall_seconds > 0 ? acc + l.batch_wall_seconds : acc
  ), 0);
  const denomWall = rawSearchSec && rawSearchSec > 0 ? rawSearchSec : (totalLayerWall > 0 ? totalLayerWall : null);

  const layers = [];
  let effectiveLayerWall = 0;
  for (const l of rawLayers) {
    if (!l || typeof l !== 'object') continue;
    const sp = l.shared_progress_policy;
    const ss = l.shared_shape_policy;
    const isProgress = Boolean(sp) || /progress/i.test(String(l.kind ?? ''));
    const isShape = Boolean(ss) || /shape/i.test(String(l.kind ?? ''));
    if (!sp && !ss && !(Number.isFinite(l.batch_wall_seconds) && l.batch_wall_seconds >= 0.005)) continue;

    const kind = sp ? 'progress' : (ss ? 'shape' : (isShape ? 'shape' : (isProgress ? 'progress' : 'other')));
    const depth = sp?.target_progress_depth ?? ss?.target_shape_depth
      ?? (kind === 'shape' ? l.shape_depth : l.progress_depth);
    const published = sp?.policy_published_at_exit === true || ss?.policy_published_at_exit === true;
    const status = l.committed === true ? 'committed' : (published ? 'partial' : 'discarded');
    const wall = Number.isFinite(l.batch_wall_seconds) && l.batch_wall_seconds >= 0 ? l.batch_wall_seconds : null;
    if (wall !== null && (status === 'committed' || status === 'partial')) effectiveLayerWall += wall;

    let coveragePct = null;
    if (sp && Array.isArray(sp.required_units) && Array.isArray(sp.coverage_units)) {
      const typed = sp.required_units.filter(x => /^(own|offer):/.test(x));
      const req = new Set(typed.length ? typed : sp.required_units);
      if (req.size > 0) {
        const done = new Set(sp.coverage_units.filter(x => req.has(x))).size;
        coveragePct = Math.round((done / req.size) * 100);
      }
    } else if (ss && Number.isSafeInteger(ss.required_draw_mask) && Number.isSafeInteger(ss.coverage_mask)) {
      const tot = bitCountSafe(ss.required_draw_mask);
      if (tot && tot > 0 && ss.coverage_mask >= 0 && ss.coverage_mask < 2 ** 34) {
        const done = (BigInt(ss.coverage_mask) & BigInt(ss.required_draw_mask)).toString(2).replaceAll('0', '').length;
        coveragePct = Math.round((done / tot) * 100);
      }
    }

    const prefix = kind === 'progress' ? '进张' : (kind === 'shape' ? '形变' : String(l.kind ?? '层'));
    const label = Number.isInteger(depth) ? `${prefix} D${depth}` : prefix;
    layers.push({
      kind,
      label,
      depth: Number.isInteger(depth) ? depth : null,
      status,
      wallSeconds: wall !== null ? Number(wall.toFixed(3)) : null,
      sharePct: wall !== null && denomWall ? Number(Math.min(100, (wall / denomWall) * 100).toFixed(1)) : null,
      coveragePct,
    });
  }

  let committedWorkRatioPct = Number.isFinite(t.committed_work_ratio) && t.committed_work_ratio >= 0
    ? Number(Math.min(100, (t.committed_work_ratio <= 1 ? t.committed_work_ratio * 100 : t.committed_work_ratio)).toFixed(1))
    : null;
  if (committedWorkRatioPct === null && totalLayerWall > 0) {
    committedWorkRatioPct = Number(Math.min(100, (effectiveLayerWall / totalLayerWall) * 100).toFixed(1));
  }

  const yakumanProbs = normalizeYakumanProbs(t.selected_yakuman_probs);
  const cpuRealizationPct = health.cpuRealization !== null
    ? Number((health.cpuRealization * 100).toFixed(1))
    : null;
  const effectiveParallelism = health.effectiveParallelism !== null
    ? Number(health.effectiveParallelism.toFixed(2))
    : null;
  const nonSearchOverheadSeconds = health.nonSearchOverheadSeconds !== null
    ? Number(health.nonSearchOverheadSeconds.toFixed(3))
    : null;

  const hasDetails = Boolean(
    displayEvalCalls !== null || nodes !== null || futureCallBranches !== null || callLeafResidueEvals !== null
    || layers.length > 0 || cpuRealizationPct !== null || effectiveParallelism !== null
    || nonSearchOverheadSeconds !== null || yakumanProbs.length > 0,
  );

  return {
    displayEvalCalls,
    mainEvalCalls,
    evalCalls,
    nodes,
    futureCallBranches,
    callLeafResidueEvals,
    decisionSeconds: rawDecisionSec !== null ? Number(rawDecisionSec.toFixed(3)) : null,
    searchSeconds: rawSearchSec !== null ? Number(rawSearchSec.toFixed(3)) : null,
    elapsedMs: Number.isFinite(elapsedMs) ? Math.round(elapsedMs) : null,
    exitReason: t.exit_reason ?? null,
    budgetId: t.budget_id ?? null,
    version: t.version ?? null,
    progressLayer: t.layer_completion?.progress ?? null,
    shapeLayer: t.layer_completion?.shape ?? null,
    layers,
    committedWorkRatioPct,
    cpuRealizationPct,
    effectiveParallelism,
    nonSearchOverheadSeconds,
    yakumanProbs,
    hasDetails,
  };
}

export function buildLiveThoughtPayload({
  decision,
  frame = null,
  request = null,
  offDelta = null,
  waits = null,
  sanma = false,
} = {}) {
  const output = decision?.output ?? {};
  const metrics = decision?.metrics ?? {};
  const telemetry = decision?.telemetry ?? {};
  const insights = decision?.insights ?? null;
  const input = decision?.input ?? {};
  const requests = Array.isArray(input.requests) ? input.requests : [];
  // Prefer policy-filtered engine request (`input.requests.at(-1)`) over raw pre-policy `request`
  // so phantom LIZHI buttons from optimistic visibleActions never leak into UI.
  const engineLastReq = requests.at(-1) ?? null;
  const lastReq = engineLastReq ?? request ?? {};
  const effectiveValidact = typeof engineLastReq?.validact === 'string'
    ? engineLastReq.validact
    : (request?.validact ?? '');
  const response = String(output.response ?? '').trim();

  const players = sanma ? 3 : 4;
  const table = buildLiveTableSummary(requests, {
    players,
    pRonBySeat: telemetry.selected_current_p_ron_by_seat,
    lossBySeat: telemetry.selected_current_loss_by_seat,
    scores: input.match_context?.scores,
    opponentInsights: insights?.opponents ?? null,
  });

  const selfSeatObj = table?.seats?.find(s => s.isSelf) ?? null;
  const selfMelds = selfSeatObj?.melds ?? frame?.own_melds?.groups ?? [];
  const isClosed = !selfMelds.some(m => m?.kind && m.kind !== 'ANGANG');
  const opponentRiichiCount = (table?.seats ?? []).filter(s => !s.isSelf && s.riichi).length;

  const rankedRaw = Array.isArray(output?.decision_options?.ranked) ? output.decision_options.ranked : [];
  const normSelectedResp = response;
  const rawSelectedRow = rankedRaw.find(r => {
    const rr = String(r?.response ?? '').trim();
    return normSelectedResp && rr && (rr === normSelectedResp || rr.startsWith(`${normSelectedResp} `));
  }) || rankedRaw[0] || null;
  const rawFold = Number.isFinite(metrics.foldProbability)
    ? metrics.foldProbability
    : (Number.isFinite(telemetry.selected_fold_probability)
      ? telemetry.selected_fold_probability
      : (Number.isFinite(rawSelectedRow?.fold_probability) ? rawSelectedRow.fold_probability : null));
  const foldProbability = rawFold !== null && rawFold >= 0 && rawFold <= 1
    ? Number((rawFold * 100).toFixed(1))
    : null;
  const effectivePolicy = metrics.policy
    ?? (foldProbability !== null && foldProbability > 50 ? 'defense' : null);

  const ranked = buildRankedCandidates(rankedRaw, response, {
    isClosed,
    policy: effectivePolicy,
    opponentRiichi: opponentRiichiCount > 0,
  }).map(r => {
    const uke = insights?.candidateUke && Number.isInteger(insights.candidateUke[r.response])
      ? insights.candidateUke[r.response]
      : null;
    return uke !== null ? {...r, uke} : r;
  });

  const rawReasons = Array.isArray(output.first_open_reasons)
    ? output.first_open_reasons
    : (ranked.find(r => r.isSelected)?.firstOpenReasons?.map(x => x.code) ?? []);
  const firstOpenReasons = [...new Set(rawReasons)].map(code => ({
    code,
    label: FIRST_OPEN_REASON_LABELS[code] ?? code,
  }));

  const yakumanNames = telemetry.selected_yakuman_preference === true && Array.isArray(telemetry.selected_yakuman_names)
    ? telemetry.selected_yakuman_names.map(k => YAKUMAN_LABELS[k] ?? k)
    : [];

  const visibleHand = Array.isArray(decision?.visibleHand)
    ? decision.visibleHand.filter(t => TILE_CODE_RE.test(t))
    : [];

  const handReq = requests.find(r => typeof r?.handTiles === 'string');
  const doraIndicators = [];
  if (handReq?.doraIndicators) {
    doraIndicators.push(...handReq.doraIndicators.trim().split(/\s+/).filter(t => TILE_CODE_RE.test(t)));
  }
  for (const r of requests) {
    if (typeof r?.state === 'string') {
      const m = /^DORA\s+([WBTZ][0-9])/.exec(r.state.trim());
      if (m) doraIndicators.push(m[1]);
    }
  }
  if (!doraIndicators.length && Array.isArray(frame?.dora?.tiles)) {
    for (const t of frame.dora.tiles) {
      if (TILE_CODE_RE.test(t?.tile ?? '')) doraIndicators.push(t.tile);
    }
  }

  const selectedCand = ranked.find(r => r.isSelected) || ranked[0] || null;
  const handProfile = analyzeHandProfile(visibleHand, selfMelds, {
    doraIndicators,
    selfWind: table?.selfSeat ?? null,
    roundWind: table?.roundWind ?? null,
    sanma,
    engineShanten: selectedCand?.shanten ?? null,
  });

  const routes = buildRouteComparison(ranked, {
    policy: effectivePolicy,
    selectedResponse: response,
    yakumanNames,
    isClosed,
    opponentRiichiCount,
  });

  const actionOffers = buildActionOffers({
    validact: effectiveValidact,
    controls: frame?.controls ?? null,
    ranked,
    selectedResponse: response,
  });

  const normalizedWaits = normalizeLiveWaits(waits);
  // Estimate single-turn win probability when tenpai (own next draw + opponent discards within one cycle)
  let turnWinProb = null;
  if (handProfile.shanten === 0 && Array.isArray(normalizedWaits) && normalizedWaits.length) {
    const liveWaits = normalizedWaits.filter(w => Number.isInteger(w.remaining) && w.remaining > 0);
    const totalRem = liveWaits.reduce((acc, w) => acc + w.remaining, 0);
    const anyFuriten = normalizedWaits.some(w => w.furiten);
    const wallRem = Number.isInteger(table?.wallRemaining) ? table.wallRemaining : 24;
    const oppConcealed = (players - 1) * 13;
    const unseenPool = Math.max(totalRem + 1, wallRem + oppConcealed + 14);
    const drawProb = Math.min(0.95, totalRem / unseenPool);
    if (anyFuriten) {
      turnWinProb = Number((drawProb * 100).toFixed(1));
    } else {
      const checks = Math.min(players, Math.max(1, wallRem));
      const oneTurn = 1 - Math.pow(Math.max(0, 1 - drawProb), checks);
      turnWinProb = Number((Math.min(0.98, oneTurn) * 100).toFixed(1));
    }
  }

  const value = Number.isFinite(metrics.value)
    ? Number(metrics.value.toFixed(1))
    : (selectedCand?.score ?? null);
  const off = Number.isFinite(metrics.off) ? Number(metrics.off.toFixed(1)) : null;
  const normOffDelta = Number.isFinite(offDelta) ? Number(offDelta.toFixed(1)) : null;
  const pWin = Number.isFinite(metrics.pWin)
    ? Number((metrics.pWin * 100).toFixed(2))
    : (selectedCand?.winProbability ?? null);
  const pRon = Number.isFinite(metrics.pRon)
    ? Number((metrics.pRon * 100).toFixed(2))
    : (selectedCand?.pRon ?? null);
  const finalFoldProbability = foldProbability ?? selectedCand?.foldProbability ?? null;
  const finalEffectivePolicy = effectivePolicy
    ?? (finalFoldProbability !== null && finalFoldProbability > 50 ? 'defense' : null);

  const drawnTile = typeof lastReq?.state === 'string' && lastReq.state.startsWith('2 ')
    ? lastReq.state.trim().split(/\s+/)[1] ?? null
    : null;

  const secondCand = ranked.find(r => !r.isSelected && r.response !== selectedCand?.response) || ranked[1] || null;
  const topGap = selectedCand?.score != null && secondCand?.score != null
    ? Number((selectedCand.score - secondCand.score).toFixed(1))
    : null;

  const monologue = buildThoughtMonologue({
    thinking: false,
    selectedResponse: response,
    ranked,
    policy: finalEffectivePolicy,
    firstOpenReasons,
    yakumanNames,
    shanten: handProfile.shanten,
    isClosed,
    opponentRiichiCount,
    actionOffers,
  });

  const {beliefActive, beliefs: opponentBeliefs} = normalizeOpponentBeliefs(telemetry, {
    selfSeat: table?.selfSeat ?? 0,
    players,
  });

  const search = normalizeSearchDiagnostics(telemetry, {
    elapsedMs: decision?.elapsedMs ?? null,
    searchSeconds: decision?.searchSeconds ?? null,
  });

  return {
    response,
    actionMeta: parseActionMeta(response),
    visibleHand,
    drawnTile,
    dora: doraIndicators,
    validact: effectiveValidact,
    value,
    off,
    offDelta: normOffDelta,
    pWin,
    pRon,
    foldProbability: finalFoldProbability,
    turnWinProb,
    topGap,
    policy: finalEffectivePolicy,
    basis: metrics.basis ?? '未听流局基准评分',
    shanten: handProfile.shanten,
    firstOpenReasons,
    yakumanNames,
    yakumanProbs: search.yakumanProbs,
    beliefActive,
    opponentBeliefs,
    expectedLoss: Number.isFinite(telemetry.selected_current_expected_loss)
      ? Math.round(telemetry.selected_current_expected_loss)
      : null,
    insights: insights ? {
      foldReference: insights.foldReference ?? null,
      notenDrawValue: insights.notenDrawValue ?? null,
      readyReward: insights.readyReward ?? null,
      horizon: insights.horizon ?? null,
      selectedUke: insights.selectedUke ?? null,
      forecastDealIn: insights.forecastDealIn != null ? Number((insights.forecastDealIn * 100).toFixed(2)) : null,
      winAfterRisk: insights.winAfterRisk != null ? Number((insights.winAfterRisk * 100).toFixed(2)) : null,
      winCompletionUtility: insights.winCompletionUtility ?? null,
    } : null,
    ranked,
    routes,
    handProfile,
    actionOffers,
    table,
    search,
    monologue,
    waits: normalizedWaits,
  };
}
