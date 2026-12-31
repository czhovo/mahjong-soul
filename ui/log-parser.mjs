import {logCategory, firstOpenReasonLabels} from '../terminal-log.mjs';
import {buildActionOffers, analyzeHandProfile, normalizeLiveWaits} from './live-analysis.mjs';

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
const LINE_TIME_RE = /^\[(\d{2}:\d{2}:\d{2})\]\s?(.*)$/;
const ACCOUNT_TAG_RE = /^\[([^\]\r\n]{1,32})\]\s+(.*)$/;

const DIGIT_MAP = {
  '一': '1', '二': '2', '三': '3', '四': '4', '五': '5',
  '六': '6', '七': '7', '八': '8', '九': '9',
};
const SUIT_MAP = {'万': 'W', '筒': 'B', '条': 'T'};
const HONOR_MAP = {'东': 'Z1', '南': 'Z2', '西': 'Z3', '北': 'Z4', '白': 'Z5', '发': 'Z6', '中': 'Z7'};
const REASON_TEXT_SET = new Set(Object.values(firstOpenReasonLabels));

export function stripAnsi(text = '') {
  return String(text ?? '').replace(ANSI_RE, '');
}

export function chineseTileToCode(token = '') {
  const clean = String(token ?? '').replace(/\([^)]*\)/g, '').replace(/（[^）]*）/g, '').trim();
  if (!clean) return null;
  if (/^[WBT][0-9]$|^Z[1-7]$/.test(clean)) return clean;
  if (HONOR_MAP[clean]) return HONOR_MAP[clean];
  const red = /^赤五([万筒条])$/.exec(clean);
  if (red) return `${SUIT_MAP[red[1]]}0`;
  const num = /^([一二三四五六七八九])([万筒条])$/.exec(clean);
  if (num) return `${SUIT_MAP[num[2]]}${DIGIT_MAP[num[1]]}`;
  return null;
}

export function parseTileSequence(text = '') {
  const out = [];
  for (const raw of String(text ?? '').trim().split(/[\s；，、]+/)) {
    const code = chineseTileToCode(raw);
    if (code) out.push(code);
  }
  return out;
}

export function classifyLogLine(text = '', stream = 'stdout') {
  if (stream === 'stderr') {
    if (/^\[UI\]|^收到第二次中断信号/.test(text)) return 'recovery';
    return 'error';
  }
  const cat = logCategory(text);
  if (cat) return cat;
  if (/^.+:\s*(Checking|Ready|Failed)/.test(text) || /^快速接管模式/.test(text)) return 'startup';
  if (/^开局操作已发送|^终局操作已发送|^准备进入开局流程|^已返回大厅|^等待进入对局|^等待雀魂窗口|^发现多个雀魂窗口|^正在恢复雀魂窗口/.test(text)) return 'status';
  if (/^本场结束后不再继续|^已撤销，本场结束后将继续|^听风执牌已停止|^整场对局已结束/.test(text)) return 'status';
  if (/^(听风|听元)\s+v\d+/.test(text)) return 'startup';
  return 'info';
}

export function createInitialLiveState() {
  return {
    phase: 'idle',
    phaseLabel: '待机中',
    statusText: '尚未启动听风执牌',
    headerLine: null,
    account: null,
    windowId: null,
    stopAfterMatch: false,
    startupChecks: {
      skipped: false,
      recognition: {status: 'idle', label: '图像识别', elapsedText: null, detail: null},
      primaryEngine: {status: 'idle', label: '主决策引擎', elapsedText: null, detail: null},
      reducedEngine: {status: 'idle', label: '降档引擎', elapsedText: null, detail: null},
      operation: {status: 'idle', label: '后台操作', elapsedText: null, detail: null},
    },
    round: null,
    scores: [],
    remaining: null,
    riichiSticks: null,
    hand: [],
    lastDraw: null,
    buttons: [],
    actionOffers: [],
    thinking: {
      active: false,
      at: null,
      offerTile: null,
      drawnTile: null,
      monologue: null,
    },
    decision: null,
    analysis: null,
    decisionHistory: [],
    waits: [],
    lastSettlement: null,
    lastOwnWin: null,
    latestTurnDiscards: {},
    callWaitClues: [],
    fakePauseNotice: null,
    beliefActive: false,
    opponentBeliefs: [],
    lastMatchResult: null,
    recentEvents: [],
    runtime: {
      lastEventAt: null,
      lastDecisionMs: null,
      avgDecisionMs: null,
      decisionMsSamples: 0,
      lastRecognitionMs: null,
      lastOperationMs: null,
      lastTotalMs: null,
      lastNodes: null,
      activeBudget: null,
      frozenImage: false,
    },
    stats: {
      decisions: 0,
      hands: 0,
      recoveries: 0,
      errors: 0,
    },
  };
}

function parseMsText(str) {
  const s = String(str ?? '').trim();
  const msM = /^(\d+(?:\.\d+)?)\s*毫秒$/.exec(s);
  if (msM) return Math.round(Number(msM[1]));
  const secM = /^(\d+(?:\.\d+)?)\s*秒$/.exec(s);
  if (secM) return Math.round(Number(secM[1]) * 1000);
  return null;
}

export class ResidentLogParser {
  constructor() {
    this.state = createInitialLiveState();
    this.primaryEngineName = null;
    this.reducedEngineName = null;
    this._cumOffFallback = 0;
    this._decisionStepSeq = 0;
    this._decisionMsSum = 0;
    this._dirty = false;
  }

  reset() {
    this.state = createInitialLiveState();
    this.primaryEngineName = null;
    this.reducedEngineName = null;
    this._cumOffFallback = 0;
    this._decisionStepSeq = 0;
    this._decisionMsSum = 0;
    this._dirty = true;
  }

  consumeDirty() {
    const was = this._dirty;
    this._dirty = false;
    return was;
  }

  getState() {
    return structuredClone(this.state);
  }

  feedUiEvent(payload) {
    if (!payload || typeof payload !== 'object' || !payload.type) return false;
    const s = this.state;
    const at = typeof payload.at === 'string' && payload.at
      ? payload.at
      : new Date().toLocaleTimeString('zh-CN', {timeZone: 'Asia/Shanghai', hour12: false});

    if (payload.type === 'frame_buttons') {
      if (Array.isArray(payload.actionOffers)) {
        s.actionOffers = payload.actionOffers;
        s.buttons = payload.actionOffers.map(o => o.label);
        this._dirty = true;
      }
      return true;
    }

    if (payload.type === 'own_win_celebration') {
      const seq = (s.lastOwnWin?.seq ?? 0) + 1;
      s.lastOwnWin = {
        seq,
        at,
        han: Number.isInteger(payload.han) ? payload.han : null,
        fu: Number.isInteger(payload.fu) ? payload.fu : null,
        yaku: Array.isArray(payload.yaku) ? payload.yaku : [],
        yakuman: Boolean(payload.yakuman),
        label: payload.label ?? null,
        delta: Number.isFinite(payload.delta) ? payload.delta : null,
        roundLabel: payload.roundLabel ?? (s.round ? `${s.round.wind}${s.round.hand}局` : null),
      };
      s.runtime.lastEventAt = at;
      this._dirty = true;
      return true;
    }

    if (payload.type === 'thinking_start') {
      s.phase = 'in_game';
      s.phaseLabel = '思考推演中';
      s.runtime.lastEventAt = at;
      s.runtime.frozenImage = false;
      this._dirty = true;
      s.thinking = {
        active: true,
        at,
        offerTile: payload.offerTile ?? null,
        drawnTile: payload.drawnTile ?? null,
        monologue: payload.monologue ?? null,
      };
      let nextVisibleHand = null;
      if (Array.isArray(payload.visibleHand) && payload.visibleHand.length) {
        nextVisibleHand = [...payload.visibleHand];
        if (payload.drawnTile && payload.visibleHand.at(-1) === payload.drawnTile && payload.visibleHand.length % 3 === 2) {
          s.hand = payload.visibleHand.slice(0, -1);
          s.lastDraw = {tile: payload.drawnTile, score: s.lastDraw?.score ?? null, at};
        } else {
          s.hand = [...payload.visibleHand];
          if (!payload.drawnTile) s.lastDraw = null;
        }
      } else if (!payload.drawnTile) {
        s.lastDraw = null;
      }
      if (Array.isArray(payload.actionOffers)) {
        s.actionOffers = payload.actionOffers;
        s.buttons = payload.actionOffers.map(o => o.label);
      } else {
        s.actionOffers = [];
        s.buttons = [];
      }
      if (Number.isInteger(payload.handProfile?.shanten) && payload.handProfile.shanten > 0) {
        s.waits = [];
      }
      s.analysis = {
        ...(s.analysis ?? {}),
        ...(nextVisibleHand ? {visibleHand: nextVisibleHand} : {}),
        drawnTile: payload.drawnTile ?? null,
        actionOffers: s.actionOffers,
        handProfile: payload.handProfile ?? s.analysis?.handProfile ?? null,
        table: payload.table ?? s.analysis?.table ?? null,
        monologue: payload.monologue ?? s.analysis?.monologue ?? null,
        ...(Number.isInteger(payload.handProfile?.shanten) && payload.handProfile.shanten > 0 ? {waits: []} : {}),
      };
      return true;
    }

    if (payload.type === 'decision_rich' && payload.thought) {
      const th = payload.thought;
      s.phase = 'in_game';
      s.phaseLabel = '对局中';
      s.thinking = {active: false, at, offerTile: null, drawnTile: null, monologue: th.monologue ?? null};
      if (s.lastDraw?.pending) s.lastDraw = {...s.lastDraw, pending: false};
      if (Array.isArray(th.actionOffers)) {
        s.actionOffers = th.actionOffers;
        s.buttons = th.actionOffers.map(o => o.label);
      }
      const normalizedWaits = normalizeLiveWaits(th.waits);
      const effectiveShanten = Number.isInteger(th.shanten)
        ? th.shanten
        : (Number.isInteger(th.handProfile?.shanten) ? th.handProfile.shanten : null);
      if (normalizedWaits !== null) {
        s.waits = normalizedWaits;
      } else if (Number.isInteger(effectiveShanten) && effectiveShanten > 0) {
        s.waits = [];
      }
      const prevTable = s.analysis?.table ?? null;
      const prevDora = s.analysis?.dora ?? [];
      s.analysis = {
        ...th,
        waits: normalizedWaits !== null
          ? normalizedWaits
          : (Number.isInteger(effectiveShanten) && effectiveShanten > 0 ? [] : (s.analysis?.waits ?? null)),
        table: th.table ?? prevTable,
        dora: th.dora?.length ? th.dora : prevDora,
        at,
      };
      s.beliefActive = Boolean(th.beliefActive);
      s.opponentBeliefs = Array.isArray(th.opponentBeliefs) ? th.opponentBeliefs : [];
      if (s.analysis.dora?.length && s.round && !s.round.dora?.length) {
        s.round.dora = [...s.analysis.dora];
      }
      if (Number.isFinite(th.off)) {
        this._cumOffFallback = th.off;
      }

      const kind = th.actionMeta?.kind ?? '';
      const entry = {
        step: 0,
        time: at,
        response: th.response ?? '',
        actionText: th.actionMeta?.label ?? s.decision?.actionText ?? th.response ?? '—',
        value: th.value,
        off: th.off,
        offDelta: th.offDelta,
        pWin: th.pWin,
        pRon: th.pRon,
        foldProb: th.foldProbability ?? null,
        shanten: th.shanten,
        policy: th.policy,
        topGap: th.topGap,
        firstOpenReason: th.firstOpenReasons?.[0]?.label ?? null,
        isRiichi: kind === 'LIZHI',
        isCall: kind === 'CHI' || kind === 'PENG' || kind === 'GANG' || kind === 'ANGANG' || kind === 'BUGANG',
        isDefense: th.policy === 'defense' || (th.foldProbability != null && th.foldProbability > 50),
        source: 'rich',
        logBound: false,
      };
      s.runtime.lastEventAt = at;
      s.runtime.frozenImage = false;
      const displayCount = th.search?.displayEvalCalls ?? th.search?.nodes;
      if (Number.isSafeInteger(displayCount)) s.runtime.lastNodes = displayCount;
      if (th.search?.budgetId) s.runtime.activeBudget = th.search.budgetId;
      this._dirty = true;

      // Merge into earliest unbound log-only step so out-of-order stdout/stderr chunks never duplicate steps
      const unboundLogIdx = s.decisionHistory.findIndex(item => item.source === 'log');
      if (unboundLogIdx >= 0) {
        entry.step = s.decisionHistory[unboundLogIdx].step;
        entry.logBound = true;
        s.decisionHistory[unboundLogIdx] = entry;
      } else {
        entry.step = ++this._decisionStepSeq;
        s.decisionHistory.push(entry);
        if (s.decisionHistory.length > 48) s.decisionHistory.shift();
      }
      return true;
    }

    return false;
  }

  feed(rawLine, stream = 'stdout') {
    const clean = stripAnsi(rawLine).replace(/\r+$/, '');
    if (!clean.trim()) return null;

    let time = null;
    let text = clean;
    let account = null;
    const match = LINE_TIME_RE.exec(clean);
    if (match) {
      time = match[1];
      text = match[2];
    } else {
      time = new Date().toLocaleTimeString('zh-CN', {timeZone: 'Asia/Shanghai', hour12: false});
    }

    const acctPrefix = ACCOUNT_TAG_RE.exec(text);
    if (acctPrefix && acctPrefix[1] !== 'UI') {
      account = acctPrefix[1].trim();
      text = acctPrefix[2];
      if (account) this.state.account = account;
    }

    const recognizedAcct = /^已识别账号：(.+)$/.exec(text);
    if (recognizedAcct && recognizedAcct[1].trim()) {
      account = recognizedAcct[1].trim();
      this.state.account = account;
    }
    const pickedWin = /^已选择目标雀魂窗口：HWND\s+(\d+)$/.exec(text);
    if (pickedWin) {
      this.state.windowId = Number(pickedWin[1]);
    }

    const category = classifyLogLine(text, stream);
    const changed = this._applyText(text, time, category, stream);
    if (changed !== false) {
      this.state.runtime.lastEventAt = time;
      this._dirty = true;
    }

    return {
      time,
      account: account ?? this.state.account ?? null,
      text,
      category,
      stream,
    };
  }

  _pushEvent(time, text, category) {
    this.state.recentEvents.push({time, text, category});
    if (this.state.recentEvents.length > 40) {
      this.state.recentEvents.shift();
    }
  }

  _applyText(text, time, category, stream) {
    const s = this.state;

    if (category === 'recovery') s.stats.recoveries++;
    if (category === 'error') s.stats.errors++;

    // Header line: "听风 v111 听风执牌v15 ..."
    if (/^(听风|听元)\s+v\d+/.test(text)) {
      s.headerLine = text;
      s.phase = 'starting';
      s.phaseLabel = '启动中';
      s.statusText = text;
      return;
    }

    // Fast takeover skipped checks
    if (text.startsWith('快速接管模式：')) {
      s.startupChecks.skipped = true;
      for (const k of ['recognition', 'primaryEngine', 'reducedEngine', 'operation']) {
        s.startupChecks[k].status = 'skipped';
        s.startupChecks[k].detail = '快速接管已跳过';
      }
      s.phase = 'waiting_match';
      s.phaseLabel = '快速接管中';
      s.statusText = text;
      return;
    }

    // Stop after match toggle
    if (text === '本场结束后不再继续') {
      s.stopAfterMatch = true;
      s.statusText = text;
      return;
    }
    if (text === '已撤销，本场结束后将继续') {
      s.stopAfterMatch = false;
      s.statusText = text;
      return;
    }

    // Startup check stages: "<name>: Checking|Ready ...|Failed — ..."
    const checkMatch = /^([^:：]+):\s*(Checking|Ready|Failed)(.*)$/.exec(text);
    if (checkMatch) {
      const stageName = checkMatch[1].trim();
      const stageState = checkMatch[2];
      const rest = checkMatch[3].trim();
      let targetKey = null;
      if (/^recognize\b/i.test(stageName)) targetKey = 'recognition';
      else if (/^execute\b/i.test(stageName)) targetKey = 'operation';
      else {
        if (!this.primaryEngineName || this.primaryEngineName === stageName) {
          this.primaryEngineName = stageName;
          targetKey = 'primaryEngine';
        } else {
          this.reducedEngineName = stageName;
          targetKey = 'reducedEngine';
        }
      }
      if (targetKey) {
        const slot = s.startupChecks[targetKey];
        slot.label = stageName;
        slot.status = stageState === 'Checking' ? 'checking' : stageState === 'Ready' ? 'ready' : 'failed';
        const sec = /^(\d+(?:\.\d+)?秒)/.exec(rest);
        let detail = rest;
        if (sec) {
          slot.elapsedText = sec[1];
          detail = rest.slice(sec[1].length).trim();
        }
        detail = detail.replace(/^—\s*/, '').replace(/^（(.+)）$/, '$1').trim();
        slot.detail = detail || null;
        s.phase = stageState === 'Failed' ? 'error' : 'starting';
        s.phaseLabel = stageState === 'Failed' ? '自检失败' : '启动自检';
        s.statusText = text;
      }
      return;
    }

    // Window / lobby / startflow / postmatch statuses
    if (text === '等待雀魂窗口' || text.startsWith('发现多个雀魂窗口') || text.startsWith('正在恢复雀魂窗口')) {
      s.phase = 'waiting_window';
      s.phaseLabel = '等待窗口';
      s.statusText = text;
      return;
    }
    if (text === '准备进入开局流程' || text.startsWith('开局操作已发送：') || text.includes('重新进入开局流程')) {
      s.phase = 'starting_match';
      s.phaseLabel = '自动开局中';
      s.statusText = text;
      return;
    }
    if (text === '等待进入对局' || text.includes('等待进入对局')) {
      s.phase = 'waiting_match';
      s.phaseLabel = '等待进局';
      s.statusText = text;
      return;
    }
    if (text.startsWith('终局操作已发送：') || text.startsWith('整场对局结束')) {
      s.phase = 'post_match';
      s.phaseLabel = '终局结算';
      s.statusText = text;
      s.beliefActive = false;
      s.opponentBeliefs = [];
      if (s.analysis) s.analysis.opponentBeliefs = [];
      return;
    }
    if (text.includes('听风执牌已停止')) {
      s.phase = 'stopped';
      s.phaseLabel = '已停止';
      s.statusText = text;
      s.buttons = [];
      s.actionOffers = [];
      s.thinking = {active: false, at: time, offerTile: null, drawnTile: null, monologue: null};
      s.beliefActive = false;
      s.opponentBeliefs = [];
      if (s.analysis) s.analysis.opponentBeliefs = [];
      return;
    }

    // Round header: "东1局 0本场 自风：南 宝牌指示牌：四万"
    const roundMatch = /^([东南西北])(\d+|\?)局\s+(\d+|\?)本场\s+自风：([东南西北])\s+宝牌指示牌：(.+)$/.exec(text);
    if (roundMatch) {
      s.phase = 'in_game';
      s.phaseLabel = '对局中';
      s.stats.hands++;
      const doraText = roundMatch[5].trim();
      s.round = {
        wind: roundMatch[1],
        hand: roundMatch[2],
        honba: roundMatch[3],
        label: `${roundMatch[1]}${roundMatch[2]}局 ${roundMatch[3]}本场`,
        selfWind: roundMatch[4],
        dora: doraText === '未识别' ? [] : parseTileSequence(doraText),
      };
      s.hand = [];
      s.lastDraw = null;
      s.waits = [];
      s.buttons = [];
      s.actionOffers = [];
      s.thinking = {active: false, at: null, offerTile: null, drawnTile: null, monologue: null};
      s.decision = null;
      s.analysis = null;
      s.decisionHistory = [];
      s.latestTurnDiscards = {};
      s.callWaitClues = [];
      s.fakePauseNotice = null;
      s.beliefActive = false;
      s.opponentBeliefs = [];
      s.runtime.frozenImage = false;
      this._cumOffFallback = 0;
      this._decisionStepSeq = 0;
      s.statusText = `${s.round.label}（自风${s.round.selfWind}）`;
      this._pushEvent(time, text, 'opening');
      return;
    }

    // New dora indicator
    const doraAdd = /^新增宝牌指示牌：(.+)$/.exec(text);
    if (doraAdd) {
      const added = parseTileSequence(doraAdd[1]);
      if (s.round && added.length) {
        s.round.dora = [...s.round.dora, ...added];
      }
      this._pushEvent(time, text, 'opponent');
      return;
    }

    // Points / wall / sticks line: "(估计)点数：东家 25000 / 南家 25000 ...；牌山 69 张；供托 0 根"
    if (/^(?:估计)?点数：/.test(text)) {
      const estimated = text.startsWith('估计');
      const segments = text.split('；');
      const scoreSeg = segments[0].replace(/^(?:估计)?点数：/, '');
      const parsedScores = [];
      for (const part of scoreSeg.split('/').map(p => p.trim()).filter(Boolean)) {
        const sm = /^([东南西北])家\s+(-?\d+)$/.exec(part);
        if (sm) {
          parsedScores.push({
            wind: sm[1],
            score: Number(sm[2]),
            isSelf: s.round?.selfWind === sm[1],
            estimated,
          });
        }
      }
      if (parsedScores.length) s.scores = parsedScores;
      for (const seg of segments.slice(1)) {
        const wall = /^牌山\s+(\d+)\s*张$/.exec(seg.trim());
        if (wall) s.remaining = Number(wall[1]);
        const sticks = /^供托\s+(\d+)\s*根$/.exec(seg.trim());
        if (sticks) s.riichiSticks = Number(sticks[1]);
      }
      return;
    }

    // Opening / takeover hand
    const handMatch = /^(?:接管)?手牌：(.+)$/.exec(text);
    if (handMatch) {
      s.phase = 'in_game';
      s.phaseLabel = '对局中';
      const tiles = parseTileSequence(handMatch[1]);
      if (tiles.length) s.hand = tiles;
      s.lastDraw = null;
      return;
    }

    // Hand correction: "已纠正手牌（...）：... → ..."
    const handCorr = /^(?:已纠正手牌|强制重识手牌已纠偏)[^：]*：.+→\s*(.+?)(?:，恢复正常决策)?$/.exec(text);
    if (handCorr) {
      const tiles = parseTileSequence(handCorr[1]);
      if (tiles.length) s.hand = tiles;
      this._pushEvent(time, text, 'recovery');
      return;
    }

    // Own draw: "摸牌 三万(99.8)"
    const drawMatch = /^摸牌\s+([^\s(（]+)(?:\(([^)]+)\))?/.exec(text);
    if (drawMatch) {
      const tile = chineseTileToCode(drawMatch[1]);
      if (tile) {
        s.lastDraw = {tile, score: drawMatch[2] ?? null, at: time, pending: true};
        if (s.remaining !== null && s.remaining > 0) s.remaining = Math.max(0, s.remaining - 1);
      }
      s.runtime.frozenImage = false;
      s.phase = 'in_game';
      s.phaseLabel = '对局中';
      this._pushEvent(time, text, 'draw');
      return;
    }

    // Button waiting notice: "等待决策：碰 / 跳过"
    const waitBtn = /^等待决策：(.+)$/.exec(text);
    if (waitBtn) {
      s.buttons = waitBtn[1].split('/').map(v => v.trim()).filter(Boolean);
      s.actionOffers = buildActionOffers({buttonLabels: s.buttons});
      s.statusText = text;
      return;
    }

    // Decision line: "决策 打出 五条；预期价值提升：+12.3；和牌率：24.50%；放铳率：1.20%"
    // or first-open: "决策 碰 二条 二条 二条；碰役牌；预期价值提升：..."
    if (text.startsWith('决策 ')) {
      s.phase = 'in_game';
      s.phaseLabel = '对局中';
      s.runtime.frozenImage = false;
      s.stats.decisions++;
      s.buttons = [];
      const body = text.slice(3);
      const parts = body.split('；').map(p => p.trim()).filter(Boolean);
      let actionText = parts[0] ?? '';
      let idx = 1;
      if (parts[1]?.startsWith('随后打出 ')) {
        actionText += '；' + parts[1];
        idx = 2;
      }
      let firstOpenReason = null;
      let offDelta = null;
      let winProb = null;
      let ronProb = null;
      let policyNote = null;
      let yakuman = null;

      for (const seg of parts.slice(idx)) {
        if (!firstOpenReason && REASON_TEXT_SET.has(seg)) {
          firstOpenReason = seg;
        } else if (seg.startsWith('预期价值提升：')) {
          offDelta = seg.slice('预期价值提升：'.length).trim();
        } else if (seg.startsWith('和牌率：')) {
          winProb = seg.slice('和牌率：'.length).trim();
        } else if (seg.startsWith('放铳率：')) {
          ronProb = seg.slice('放铳率：'.length).trim();
        } else if (seg.startsWith('役满机会：')) {
          yakuman = seg.slice('役满机会：'.length).trim();
        } else if (seg === '防守路线' || seg === '流局满贯路线' || seg.includes('路线无和牌率估计')) {
          policyNote = seg;
        }
      }

      const actionTiles = parseTileSequence(actionText);
      const normalTile = t => String(t ?? '').replace(/^([WBT])0$/, '$15');
      // Maintain approximate live hand when discarding, calling, kong, or kita
      if (actionText.startsWith('打出 ') || actionText.startsWith('立直 ')) {
        const discardTile = actionTiles[0];
        if (s.lastDraw?.tile) {
          s.hand = [...s.hand, s.lastDraw.tile];
          s.lastDraw = null;
        }
        if (discardTile && s.hand.length) {
          const i = s.hand.lastIndexOf(discardTile);
          if (i >= 0) {
            const copy = [...s.hand];
            copy.splice(i, 1);
            s.hand = copy;
          }
        }
      } else if (actionText.startsWith('拔北')) {
        if (s.lastDraw?.tile === 'Z4') {
          s.lastDraw = null;
        } else {
          const copy = s.lastDraw?.tile ? [...s.hand, s.lastDraw.tile] : [...s.hand];
          s.lastDraw = null;
          const i = copy.lastIndexOf('Z4');
          if (i >= 0) copy.splice(i, 1);
          s.hand = copy;
        }
      } else if (actionText.startsWith('暗杠') && actionTiles.length >= 1) {
        const target = normalTile(actionTiles[0]);
        const copy = s.lastDraw?.tile ? [...s.hand, s.lastDraw.tile] : [...s.hand];
        s.lastDraw = null;
        let removed = 0;
        for (let i = copy.length - 1; i >= 0 && removed < 4; i--) {
          if (normalTile(copy[i]) === target) {
            copy.splice(i, 1);
            removed++;
          }
        }
        s.hand = copy;
      } else if (actionText.startsWith('加杠') && actionTiles.length >= 1) {
        const exact = actionTiles[0];
        const target = normalTile(exact);
        const copy = s.lastDraw?.tile ? [...s.hand, s.lastDraw.tile] : [...s.hand];
        s.lastDraw = null;
        let idx = copy.lastIndexOf(exact);
        if (idx < 0) idx = copy.findLastIndex(t => normalTile(t) === target);
        if (idx >= 0) copy.splice(idx, 1);
        s.hand = copy;
      } else if ((actionText.startsWith('吃 ') || actionText.startsWith('碰 ')) && actionTiles.length >= 3) {
        // Consume 2 own tiles from the 3-tile meld (supports both two-phase call and bundled call+discard)
        const copy = [...s.hand];
        let removedFromMeld = 0;
        for (const t of actionTiles.slice(0, 3)) {
          if (removedFromMeld >= 2) break;
          const idx = copy.lastIndexOf(t);
          if (idx >= 0) {
            copy.splice(idx, 1);
            removedFromMeld++;
          }
        }
        if (actionTiles.length >= 4) {
          const postDiscard = actionTiles[3];
          const dIdx = copy.lastIndexOf(postDiscard);
          if (dIdx >= 0) copy.splice(dIdx, 1);
        }
        s.hand = copy;
        s.lastDraw = null;
      }

      s.decision = {
        actionText,
        tiles: actionTiles,
        firstOpenReason,
        offDelta,
        winProb,
        ronProb,
        policyNote,
        yakuman,
        timing: null,
        at: time,
      };
      s.thinking = {active: false, at: time, offerTile: null, drawnTile: null, monologue: s.thinking?.monologue ?? null};
      const numDelta = offDelta != null ? Number.parseFloat(offDelta) : NaN;
      if (Number.isFinite(numDelta)) this._cumOffFallback = Number((this._cumOffFallback + numDelta).toFixed(1));
      const numWin = winProb != null ? Number.parseFloat(winProb) : NaN;
      const numRon = ronProb != null ? Number.parseFloat(ronProb) : NaN;
      const isDefense = Boolean(policyNote && policyNote.includes('防守'));
      const unboundRichIdx = s.decisionHistory.findIndex(item => item.source === 'rich' && !item.logBound);
      if (unboundRichIdx >= 0) {
        s.decisionHistory[unboundRichIdx].logBound = true;
        if (Number.isFinite(numDelta) && s.decisionHistory[unboundRichIdx].offDelta == null) {
          s.decisionHistory[unboundRichIdx].offDelta = numDelta;
        }
      } else {
        s.decisionHistory.push({
          step: ++this._decisionStepSeq,
          time,
          response: '',
          actionText,
          value: Number.isFinite(numDelta) ? this._cumOffFallback : null,
          off: Number.isFinite(numDelta) ? this._cumOffFallback : null,
          offDelta: Number.isFinite(numDelta) ? numDelta : null,
          pWin: Number.isFinite(numWin) ? numWin : null,
          pRon: Number.isFinite(numRon) ? numRon : null,
          shanten: s.analysis?.shanten ?? null,
          policy: isDefense ? 'defense' : null,
          topGap: null,
          firstOpenReason,
          isRiichi: actionText.startsWith('立直'),
          isCall: /^(吃|碰|暗杠|加杠|明杠)/.test(actionText),
          isDefense,
          source: 'log',
          logBound: true,
        });
        if (s.decisionHistory.length > 48) s.decisionHistory.shift();
      }
      if (!s.analysis?.handProfile && s.hand.length) {
        const hp = analyzeHandProfile(s.hand, [], {
          doraIndicators: s.round?.dora ?? [],
          sanma: s.scores?.length === 3,
        });
        s.analysis = {...(s.analysis ?? {}), handProfile: hp};
      }
      s.statusText = `决策：${actionText}`;
      this._pushEvent(time, text, 'decision');
      return;
    }

    // Operation sent timing line: "操作已发送；识别 120毫秒 / 决策 2100毫秒（搜索完成 12345，3/3，2/2） / 操作 45毫秒 / 总计 2265毫秒"
    if (text.startsWith('操作已发送；')) {
      s.runtime.frozenImage = false;
      const m = /识别\s+([^/]+?)\s*\/\s*决策\s+([^（/]+?)(（[^）]*）)?\s*\/\s*操作\s+([^/]+?)\s*\/\s*总计\s+(.+)$/.exec(text);
      if (m) {
        const recStr = m[1].trim();
        const decStr = m[2].trim();
        const searchSum = m[3] ? m[3].slice(1, -1).trim() : null;
        const opStr = m[4].trim();
        const totStr = m[5].trim();
        if (s.decision) {
          s.decision.timing = {
            recognition: recStr,
            decision: decStr,
            searchSummary: searchSum,
            operation: opStr,
            total: totStr,
          };
        }
        const recMs = parseMsText(recStr);
        const decMs = parseMsText(decStr);
        const opMs = parseMsText(opStr);
        const totMs = parseMsText(totStr);
        if (recMs !== null) s.runtime.lastRecognitionMs = recMs;
        if (opMs !== null) s.runtime.lastOperationMs = opMs;
        if (totMs !== null) s.runtime.lastTotalMs = totMs;
        if (decMs !== null) {
          s.runtime.lastDecisionMs = decMs;
          this._decisionMsSum += decMs;
          s.runtime.decisionMsSamples++;
          s.runtime.avgDecisionMs = Math.round(this._decisionMsSum / s.runtime.decisionMsSamples);
        }
        const nodesM = /^(?:搜索完成|时间用尽|内存用尽|其他)\s+(\d+)\b/.exec(searchSum ?? '');
        if (nodesM) s.runtime.lastNodes = Number(nodesM[1]);
      }
      return;
    }

    // Call-wait / --naku inference notices (v18)
    if (text.startsWith('假停顿：')) {
      s.fakePauseNotice = {time, text};
      this._pushEvent(time, text, 'opponent');
      return;
    }
    if (/^(?:停顿推断|推断锁定|推断收窄|推断撤销)：/.test(text)) {
      const isRevoked = text.startsWith('推断撤销：');
      const isLocked = text.startsWith('推断锁定：');
      const isNarrowed = text.startsWith('推断收窄：');
      const clueTileM = /(?:≥2|吃)(赤五[万筒条]|[一二三四五六七八九][万筒条]|[东南西北白发中])/.exec(text);
      const tile = clueTileM ? chineseTileToCode(clueTileM[1]) : null;
      const clueKind = text.includes('吃') ? 'chi_shape' : 'pair_hold';
      const normBase = t => String(t ?? '').replace(/^([WBT])0$/, '$15');
      if (isRevoked) {
        if (tile) {
          const exactHit = s.callWaitClues.some(c => c.tile === tile && c.kind === clueKind);
          s.callWaitClues = s.callWaitClues.filter(c => !(
            c.kind === clueKind && (exactHit ? c.tile === tile : normBase(c.tile) === normBase(tile))
          ));
        }
      } else {
        const clue = {
          time,
          tile,
          kind: clueKind,
          status: isLocked ? 'locked' : isNarrowed ? 'narrowed' : 'inferred',
          text,
        };
        const next = tile
          ? s.callWaitClues.filter(c => !(c.tile === tile && c.kind === clueKind))
          : [...s.callWaitClues];
        next.unshift(clue);
        s.callWaitClues = next.slice(0, 6);
      }
      this._pushEvent(time, text, 'opponent');
      return;
    }

    // Frozen game image recovery notice
    if (text.includes('游戏画面连续60秒无变化')) {
      s.runtime.frozenImage = true;
      s.statusText = text;
      this._pushEvent(time, text, 'recovery');
      return;
    }

    // Tenpai waits: "听牌：三万（立直＋平和；剩余3张），六万（立直＋平和；剩余4张）"
    if (text.startsWith('听牌：')) {
      const body = text.slice(3).trim();
      if (body === '未听牌' || body === '暂无法确认') {
        s.waits = [];
        if (s.analysis) s.analysis.waits = [];
      } else {
        const items = body.split('，').map(chunk => {
          const wm = /^([^（]+)(?:（(.+)）)?$/.exec(chunk.trim());
          if (!wm) return null;
          const tile = chineseTileToCode(wm[1]);
          const detail = wm[2] ?? '';
          const rem = /剩余(\d+)张/.exec(detail);
          const furitenMatch = /(舍牌振听|立直振听|临时振听|振听)/.exec(detail);
          const furiten = Boolean(furitenMatch);
          return {
            tile,
            label: wm[1].trim(),
            detail,
            remaining: rem ? Number(rem[1]) : null,
            furiten,
            furitenText: furitenMatch ? furitenMatch[1] : '',
          };
        }).filter(Boolean);
        const latestStep = s.decisionHistory.at(-1);
        const toSec = t => {
          const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(String(t ?? ''));
          return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
        };
        const lineSec = toSec(time);
        const analysisSec = toSec(s.analysis?.at);
        const notNewerThanAnalysis = lineSec !== null && analysisSec !== null
          ? (lineSec === analysisSec || ((lineSec - analysisSec + 86400) % 86400) > 43200)
          : false;
        const staleAgainstRichNonTenpai = Number.isInteger(s.analysis?.shanten)
          && s.analysis.shanten > 0
          && latestStep?.source === 'rich'
          && !latestStep.logBound
          && notNewerThanAnalysis;
        if (!staleAgainstRichNonTenpai) {
          s.waits = items;
          if (s.analysis) {
            s.analysis.waits = items;
            if (items.length && Number.isInteger(s.analysis.shanten) && s.analysis.shanten > 0) {
              s.analysis.shanten = 0;
            }
          }
        }
      }
      this._pushEvent(time, text, 'tenpai');
      return;
    }

    // Hand settlement: "本局结算：自己 29000（+4000） / 下家 ..."
    if (text.startsWith('本局结算：')) {
      s.lastSettlement = {time, text};
      s.runtime.frozenImage = false;
      s.buttons = [];
      s.actionOffers = [];
      s.thinking = {active: false, at: time, offerTile: null, drawnTile: null, monologue: null};
      s.waits = [];
      s.beliefActive = false;
      s.opponentBeliefs = [];
      if (s.analysis) {
        s.analysis.waits = [];
        s.analysis.opponentBeliefs = [];
      }
      // Detect own win from positive settlement delta (excluding small noten/tenpai draw payouts <= 3000 with multiple negatives? Actually >= 1000 and not exhaustive tenpai split)
      const selfDeltaM = /自己\s+(-?\d+)（([+-]\d+)）/.exec(text);
      if (selfDeltaM) {
        const delta = Number(selfDeltaM[2]);
        const otherDeltas = [...text.matchAll(/(?:下家|对家|上家)\s+-?\d+（([+-]\d+)）/g)].map(m => Number(m[1]));
        const isDrawTenpai = delta > 0 && delta <= 3000 && otherDeltas.every(d => d % 500 === 0 && Math.abs(d) <= 3000) && otherDeltas.some(d => d === 0 || d === 1500 || d === 1000 || d === -1500 || d === -1000);
        if (delta > 0 && !isDrawTenpai) {
          const prevSeq = s.lastOwnWin?.seq ?? 0;
          if (!s.lastOwnWin || s.lastOwnWin.at !== time) {
            s.lastOwnWin = {
              seq: prevSeq + 1,
              at: time,
              han: s.lastOwnWin?.han ?? null,
              fu: s.lastOwnWin?.fu ?? null,
              yaku: s.lastOwnWin?.yaku ?? [],
              yakuman: delta >= 32000 || Boolean(s.lastOwnWin?.yakuman),
              label: delta >= 32000 ? '役满' : delta >= 24000 ? '三倍满' : delta >= 16000 ? '倍满' : delta >= 12000 ? '跳满' : delta >= 8000 ? '满贯' : '和了',
              delta,
              roundLabel: s.round ? `${s.round.wind}${s.round.hand}局` : null,
            };
          } else if (s.lastOwnWin.delta == null) {
            s.lastOwnWin = {...s.lastOwnWin, delta};
          }
        }
      }
      this._pushEvent(time, text, 'settlement');
      return;
    }

    // Match result: "终局结算，..." or "终局结果：..."
    if (/^终局结算，|^终局结果：/.test(text)) {
      s.lastMatchResult = {time, text, category};
      s.statusText = text;
      this._pushEvent(time, text, category);
      return;
    }

    // Opponent / public events & win / recovery
    if (category === 'opponent') {
      const oppMatch = /^([东南西北])家\s+(打出|立直|暗杠|明杠|加杠|拔北)(?:\s+([^\s（(]+))?/.exec(text);
      if (oppMatch) {
        const [, w, act, rawTile] = oppMatch;
        s.runtime.frozenImage = false;
        if (w !== s.round?.selfWind && s.remaining !== null && s.remaining > 0) {
          s.remaining = Math.max(0, s.remaining - 1);
        }
        if ((act === '打出' || act === '立直') && rawTile) {
          const code = chineseTileToCode(rawTile);
          if (code) {
            s.latestTurnDiscards = {
              ...(s.latestTurnDiscards ?? {}),
              [w]: {
                tile: code,
                riichi: act === '立直',
                tsumogiri: text.includes('摸切'),
                at: time,
              },
            };
          }
        }
      }
    }
    if (['opponent', 'win', 'recovery', 'error'].includes(category) || stream === 'stderr') {
      this._pushEvent(time, text, category);
      return true;
    }
    return false;
  }
}
