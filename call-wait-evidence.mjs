import {GAME, waitPositions} from './game-rules.mjs';
import {newDiscardEvidence} from './current-decision.mjs';
import {roundIdentity} from './round-boundary.mjs';
import {ConstraintHandChanges} from './constraint-hand-changes.mjs';

const WAIT_RELIT_MS = 850;
const FAST_PASS_MAX_MS = 700;
const MIN_PAUSE_FRAMES = 4;
const MAX_FRAME_GAP_MS = 450;
const MAX_PAUSE_MS = 12000;

const COLD_START_MAX_DISCARDS = 8;
const COLD_START_MS = 28000;
const PROBE_MIN_MS = 1050;
const PROBE_MAX_MS = 3500;
const PROBE_COOLDOWN_MS = 50000;
const PROBE_COOLDOWN_DISCARDS = 12;
const SHORT_PAUSE_MAX_MS = 1150;
const LONG_PAUSE_MIN_MS = 3300;

const normalized = tile => (typeof tile === 'string' ? tile.replace(/^([WBT])0$/, (_, s) => s + '5') : null);
const isHonor = tile => typeof tile === 'string' && /^Z[1-7]$/.test(tile);
const meldIdentity = g => JSON.stringify([g.kind, g.tiles, g.calledIndex, g.fromRelative]);

function remainingCopies(frame, tile, {subtractSelfDoubleCount = false} = {}) {
  const target = normalized(tile);
  const count = tiles => (tiles ?? []).filter(t => normalized(typeof t === 'string' ? t : t?.tile) === target).length;
  const handCount = count(frame.hand?.tiles);
  let known = handCount + count(frame.dora?.tiles);
  for (const position of GAME.positions) {
    known += count(frame.rivers?.[position]?.tiles);
    if (GAME.sanma && target === 'Z4' && Number.isInteger(frame.kita?.[position]?.count)) {
      known += frame.kita[position].count;
    }
    const melds = position === 'self' ? frame.own_melds : frame.opponent_melds?.[position];
    for (const group of melds?.groups ?? []) known += count(group.tiles);
  }
  if (
    subtractSelfDoubleCount &&
    handCount > 0 &&
    frame.hand?.complete &&
    frame.own_melds?.complete &&
    frame.hand.tiles.length === 14 - 3 * frame.own_melds.groups.length
  ) {
    known = Math.max(0, known - 1);
  }
  return {known_copies: known, remaining_upper_bound: Math.max(0, 4 - known)};
}

function liveChiAdjacentTiles(frame, tile) {
  const tn = normalized(tile);
  if (!tn || !/^[WBT][1-9]$/.test(tn)) return [];
  const suit = tn[0];
  const rank = Number(tn[1]);
  const pairs = [];
  if (rank >= 3) pairs.push([`${suit}${rank - 2}`, `${suit}${rank - 1}`]);
  if (rank >= 2 && rank <= 8) pairs.push([`${suit}${rank - 1}`, `${suit}${rank + 1}`]);
  if (rank <= 7) pairs.push([`${suit}${rank + 1}`, `${suit}${rank + 2}`]);
  const live = new Set();
  for (const [a, b] of pairs) {
    if (remainingCopies(frame, a).remaining_upper_bound >= 1 && remainingCopies(frame, b).remaining_upper_bound >= 1) {
      live.add(a);
      live.add(b);
    }
  }
  return [-2, -1, 1, 2]
    .map(d => rank + d)
    .filter(r => r >= 1 && r <= 9)
    .map(r => `${suit}${r}`)
    .filter(t => live.has(t));
}

function canFormLiveChi(frame, tile) {
  return liveChiAdjacentTiles(frame, tile).length > 0;
}

function opponentMeldCount(frame, pos) {
  return frame.opponent_melds?.[pos]?.groups?.length ?? 0;
}

function opponentCanCall(frame, pos, oppRiichi) {
  return !oppRiichi[pos] && opponentMeldCount(frame, pos) < 4;
}

function readOpponentRiichi(frame) {
  const out = {};
  for (const pos of GAME.opponents) {
    const tiles = frame.rivers?.[pos]?.tiles ?? [];
    out[pos] = tiles.some(t => t?.sideways === true);
  }
  return out;
}

function checkMeldsStatus(prevMap, frame) {
  const states = Object.entries(prevMap ?? {}).map(([pos, value]) => {
    const m = pos === 'self' ? frame.own_melds : frame.opponent_melds?.[pos];
    if (value === null) return true;
    if (!m?.complete || m.groups.some(g => g.estimated || g.tracking)) return null;
    const current = m.groups
      .map(g => JSON.stringify([g.kind, [...g.tiles].sort(), g.fromRelative, g.tiles[g.calledIndex]]))
      .sort();
    const previous = JSON.parse(value);
    if (previous.some(g => !current.includes(g)) && current.every(g => previous.includes(g))) return null;
    return value === JSON.stringify(current);
  });
  return {
    unchanged: states.every(s => s === true),
    changed: states.some(s => s === false),
  };
}

function snapshotKita(frame) {
  if (!GAME.sanma) return null;
  const out = {};
  for (const pos of GAME.opponents) {
    const c = frame.kita?.[pos]?.count;
    out[pos] = Number.isInteger(c) ? c : 0;
  }
  return out;
}

function scoreCallPause(source, elapsedMs, remUb, goldReason) {
  if (source === 'shimocha_chi_rem2') {
    if (goldReason) return {confidence: 0.70, tier: 'gold'};
    if (elapsedMs < 1800) return {confidence: 0.65, tier: 'mid'};
    return null;
  }
  if (goldReason) return {confidence: 0.90, tier: 'gold'};
  if (source !== 'shimocha_chi_pause' && remUb <= 2) return null;
  if (elapsedMs < 1800) return {confidence: 0.72, tier: 'mid'};
  if (elapsedMs < 2400) return {confidence: 0.62, tier: 'mid'};
  return null;
}

function isAdjacentSuitedTile(tileA, tileB) {
  const a = normalized(tileA);
  const b = normalized(tileB);
  if (!a || !b || !/^[WBT][1-9]$/.test(a) || !/^[WBT][1-9]$/.test(b)) return false;
  if (a[0] !== b[0]) return false;
  const diff = Math.abs(Number(a[1]) - Number(b[1]));
  return diff === 1 || diff === 2;
}

// Deterministic call-pause evidence detector (schema: 3, mode: 'call_pause').
// Requires turn-lamp relit + fixed 850ms threshold, defends against server fake
// delays via gold whitelist + impossible-call probe cooldown + conservative
// tiered confidence, and updates/revokes strictly on real table changes.
export class CallWaitEvidence {
  constructor({onDetected, onFastPass, enabled = true} = {}) {
    this.enabled = enabled;
    this.onDetected = onDetected;
    this.onFastPass = onFastPass;
    this._resetRoundState();
  }

  _resetRoundState() {
    this.key = null;
    this.before = null;
    this.consumedCallMelds = new Set();
    this.meldsInitialized = {};
    this.maxRiverLen = {};
    this.roundStartedAt = null;
    this.totalDiscards = 0;
    this.lastFakeProbe = null;
    this.pending = null;
    this.events = [];
    this.fastPassLog = [];
    this.changes = new ConstraintHandChanges();
  }

  forgetCorrectedDiscard(seat, slot) {
    this.events = this.events.filter(e => e.discard?.seat !== seat || e.discard.river_index !== slot);
    if (this.pending?.round?.seats[this.pending.position] === seat && this.pending.slot === slot) {
      this.pending = null;
    }
  }

  _syncTotalDiscards(frame) {
    let sum = 0;
    for (const pos of GAME.positions) {
      sum += Math.max(frame.rivers?.[pos]?.tiles?.length ?? 0, this.maxRiverLen[pos] ?? 0);
    }
    if (sum > this.totalDiscards) this.totalDiscards = sum;
  }

  _classifyWatchable(fresh, frame, copies, oppRiichi, {allowProbe = false} = {}) {
    const order = GAME.positions;
    const shimocha = order[(order.indexOf(fresh.position) + 1) % GAME.players];
    const honor = isHonor(fresh.tile);
    const ponCandidates = GAME.opponents.filter(pos => pos !== fresh.position && opponentCanCall(frame, pos, oppRiichi));
    const ponPossible = copies.remaining_upper_bound >= 2 && ponCandidates.length > 0;
    const chiPossible = !GAME.sanma && !honor && fresh.position !== 'left' &&
      opponentCanCall(frame, shimocha, oppRiichi) && canFormLiveChi(frame, fresh.tile);

    if (honor) {
      if (ponPossible) return {kind: 'pair_hold', source: 'honor_pon_pause', candidates: ponCandidates, shimocha};
      return allowProbe ? {kind: 'fake_pause_probe', source: 'impossible_call_probe', candidates: [], shimocha} : null;
    }

    if (GAME.sanma) {
      if (ponPossible) return {kind: 'pair_hold', source: 'sanma_pon_pause', candidates: ponCandidates, shimocha};
      return allowProbe ? {kind: 'fake_pause_probe', source: 'impossible_call_probe', candidates: [], shimocha} : null;
    }

    // Yonma suited tile
    if (fresh.position === 'left') {
      if (ponPossible) return {kind: 'pair_hold', source: 'upstream_pon_pause', candidates: ponCandidates, shimocha};
      return allowProbe ? {kind: 'fake_pause_probe', source: 'impossible_call_probe', candidates: [], shimocha} : null;
    }

    // Yonma non-left suited tile: shimocha is an opponent.
    if (!opponentCanCall(frame, shimocha, oppRiichi)) {
      // Shimocha is in Riichi or already has 4 melds -> cannot CHI; only remaining opponents can PON/KAN.
      if (ponPossible) return {kind: 'pair_hold', source: 'shimocha_locked_pon_pause', candidates: ponCandidates, shimocha};
      return allowProbe ? {kind: 'fake_pause_probe', source: 'impossible_call_probe', candidates: [], shimocha} : null;
    }

    if (chiPossible) {
      if (copies.remaining_upper_bound <= 1) {
        return {kind: 'chi_shape', source: 'shimocha_chi_pause', candidates: [shimocha], shimocha};
      }
      if (copies.remaining_upper_bound === 2) {
        return {kind: 'chi_shape', source: 'shimocha_chi_rem2', candidates: [shimocha], shimocha};
      }
      // rem_ub >= 3 with both CHI and PON possible: ambiguous, skip (not a fake-pause probe).
      return null;
    }

    if (ponPossible) return null;
    return allowProbe ? {kind: 'fake_pause_probe', source: 'impossible_call_probe', candidates: [], shimocha} : null;
  }

  _goldWhitelistReason(tracker, ts, elapsedMs) {
    if (tracker.startDiscards <= COLD_START_MAX_DISCARDS || (tracker.sinceRoundMs !== null && tracker.sinceRoundMs < COLD_START_MS)) {
      return 'cold_start';
    }
    if (
      this.lastFakeProbe !== null &&
      ((Number.isFinite(ts) && ts - this.lastFakeProbe.at < PROBE_COOLDOWN_MS) ||
        this.totalDiscards - this.lastFakeProbe.discards < PROBE_COOLDOWN_DISCARDS)
    ) {
      return 'probe_cooldown';
    }
    if (elapsedMs < SHORT_PAUSE_MAX_MS) return 'short_pause';
    if (elapsedMs >= LONG_PAUSE_MIN_MS) return 'long_pause';
    return null;
  }

  _recordConfirmedEvent(event) {
    if (event.kind === 'pair_hold') {
      const existing = this.events.filter(e => e.kind === 'pair_hold' && e.tile === event.tile);
      if (!existing.length) {
        this.events.push(event);
        this.onDetected?.(event);
        return;
      }
      const prev = existing.at(-1);
      const others = this.events.filter(e => !(e.kind === 'pair_hold' && e.tile === event.tile));
      const prevCands = prev.candidate_positions ?? [];
      const nextCands = event.candidate_positions ?? [];
      const inter = prevCands.filter(p => nextCands.includes(p));
      if (inter.length > 0) {
        const narrowed = inter.length < prevCands.length;
        const lockedSingle = inter.length === 1 && (prevCands.length > 1 || nextCands.length > 1);
        const bothGold = prev.signal?.tier === 'gold' && event.signal?.tier === 'gold';
        const tierRank = {gold: 3, mid: 2, weak: 1};
        const mergedTier = (tierRank[prev.signal?.tier] ?? 0) >= (tierRank[event.signal?.tier] ?? 0)
          ? prev.signal?.tier
          : event.signal?.tier;
        const mergedGoldReason = mergedTier === 'gold'
          ? (event.signal?.gold_reason ?? prev.signal?.gold_reason ?? null)
          : null;
        const mergedConf = Math.min(
          0.90,
          lockedSingle || bothGold
            ? Math.max(prev.confidence, event.confidence, 0.90)
            : Math.max(prev.confidence, event.confidence),
        );
        const improved = narrowed || mergedConf > prev.confidence;
        const merged = {
          ...event,
          candidate_positions: inter,
          confidence: mergedConf,
          signal: {
            ...event.signal,
            ...(mergedTier ? {tier: mergedTier} : {}),
            gold_reason: mergedGoldReason,
            ...(narrowed ? {update_kind: 'intersect'} : {}),
          },
        };
        this.events = [...others, merged];
        if (narrowed) {
          this.onDetected?.({
            ...merged,
            kind: 'pair_narrowed',
            signal: {...merged.signal, reason: 'intersect', update_kind: 'intersect'},
          });
        } else if (improved) {
          this.onDetected?.(merged);
        }
        return;
      }
      // Empty intersection (defensive against extreme double fake-delay collision):
      // keep higher confidence (tie-break newer) and notify only when replaced.
      if (event.confidence >= prev.confidence) {
        this.events = [...others, event];
        this.onDetected?.(event);
      }
      return;
    }

    if (event.kind === 'chi_shape') {
      const idx = this.events.findIndex(
        e => e.kind === 'chi_shape' && e.tile === event.tile && e.shimochaPos === event.shimochaPos,
      );
      if (idx < 0) {
        this.events.push(event);
        this.onDetected?.(event);
        return;
      }
      const prev = this.events[idx];
      if (event.confidence > prev.confidence) {
        this.events[idx] = event;
        this.onDetected?.(event);
      }
      return;
    }

    this.events.push(event);
    this.onDetected?.(event);
  }

  _updatePending(frame, round) {
    const tracker = this.pending;
    if (!tracker) return null;
    const order = GAME.positions;
    const next = order[(order.indexOf(tracker.position) + 1) % GAME.players];
    if (!tracker.triggerChangeSynced && this.changes.sequence > tracker.startChangeSeq) {
      const added = this.changes.journal.filter(e => e.sequence > tracker.startChangeSeq);
      if (
        added.length === 1 &&
        added[0].position === tracker.position &&
        added[0].tile === normalized(tracker.tile) &&
        (this.changes.players[tracker.position]?.river?.length ?? 0) === tracker.slot + 1
      ) {
        tracker.startChangeSeq = this.changes.sequence;
        tracker.triggerChangeSynced = true;
      }
    }
    const ts = frame.capturedAt;
    const dt = Number.isFinite(ts) && Number.isFinite(tracker.lastTs) ? Math.max(0, ts - tracker.lastTs) : 0;
    tracker.lastTs = ts;
    tracker.frames++;
    if (dt > tracker.maxGapMs) tracker.maxGapMs = dt;

    const turn = frame.round?.turn?.position ?? null;
    const curRemaining = Number.isInteger(frame.round?.remaining?.value) ? frame.round.remaining.value : null;
    if (tracker.startRemaining === null && curRemaining !== null && turn !== next) {
      tracker.startRemaining = curRemaining;
    }
    if (turn === null) tracker.sawDark = true;
    else if (turn === tracker.position && tracker.sawDark) tracker.relit = true;

    const elapsedMs = Number.isFinite(ts) && Number.isFinite(tracker.startedAt) ? ts - tracker.startedAt : 0;
    const stallActive = frame.capture_stall?.active === true ||
      (Number.isFinite(frame.capture_stall?.lastAt) && frame.capture_stall.lastAt >= tracker.startedAt);
    if (stallActive && !tracker.relit) tracker.stalled = true;

    const hand = frame.hand;
    const melds = frame.own_melds;
    const drawn = Boolean(hand?.complete && melds?.complete && hand.tiles.length === 14 - 3 * melds.groups.length);
    const river = frame.rivers?.[tracker.position];
    const sameRiver = Boolean(river?.complete && river.tiles.length === tracker.slot + 1 && river.tiles[tracker.slot]?.tile === tracker.tile);
    const calledAway = Boolean(river?.complete && river.tiles.length < tracker.slot + 1);
    const riverSuperseded = Boolean(
      river?.complete &&
      (river.tiles.length > tracker.slot + 1 ||
        (river.tiles.length === tracker.slot + 1 && river.tiles[tracker.slot]?.tile !== tracker.tile)),
    );
    const meldStatus = checkMeldsStatus(tracker.melds, frame);
    // When shimocha actually calls CHI/PENG after pausing, the turn lamp switches
    // to shimocha ~500ms before the river shrinks while round.remaining stays unchanged.
    const wallConfirmedDrop = tracker.startRemaining !== null
      ? (curRemaining !== null && curRemaining < tracker.startRemaining)
      : true;
    const normalAdvance = next === 'self'
      ? drawn && (turn === null || turn === 'self')
      : turn === next && wallConfirmedDrop;
    const nextDiscarded = Boolean(
      next !== 'self' &&
      this.before?.rivers?.[next]?.complete &&
      frame.rivers?.[next]?.complete &&
      frame.rivers[next].tiles.length > this.before.rivers[next].tiles.length,
    );
    const awaitingSelfDraw = next === 'self' && elapsedMs >= WAIT_RELIT_MS && (!hand?.complete || turn === 'self');

    if (
      !drawn &&
      ((frame.controls && Object.keys(frame.controls).length > 0) ||
        frame.selection?.verified ||
        frame.call_choices?.verified ||
        (tracker.position !== 'self' && !awaitingSelfDraw && frame.time_reserve?.countdown_absent === false))
    ) {
      tracker.ownAction = true;
    }

    if (nextDiscarded) return null;

    if (normalAdvance && sameRiver && meldStatus.unchanged && !tracker.ownAction) {
      const laggy = tracker.stalled || tracker.maxGapMs >= MAX_FRAME_GAP_MS;
      const tileNorm = normalized(tracker.tile);
      const discardMeta = {
        seat: round.seats[tracker.position],
        tile: tracker.tile,
        river_index: tracker.slot,
        frame_id: tracker.discardFrameId,
      };
      if (
        !laggy &&
        tracker.relit &&
        elapsedMs >= WAIT_RELIT_MS &&
        tracker.frames >= MIN_PAUSE_FRAMES &&
        hand?.complete &&
        melds?.complete &&
        this.changes.sequence === tracker.startChangeSeq &&
        (melds?.groups?.length ?? 0) === tracker.startOwnMeldCount &&
        tracker.watch.kind !== 'fast_pass_watch'
      ) {
        const copies = remainingCopies(frame, tracker.tile);
        const oppRiichi = readOpponentRiichi(frame);
        const recheck = this._classifyWatchable(tracker, frame, copies, oppRiichi, {
          allowProbe: tracker.watch.kind === 'fake_pause_probe',
        });

        if (recheck && recheck.kind === 'fake_pause_probe' && tracker.watch.kind === 'fake_pause_probe') {
          if (elapsedMs >= PROBE_MIN_MS && elapsedMs <= PROBE_MAX_MS) {
            this.lastFakeProbe = {at: ts, discards: this.totalDiscards};
            this.onDetected?.({
              id: `call-pause:${tracker.discardFrameId}`,
              kind: 'fake_pause_probe',
              tile: tileNorm,
              round: structuredClone(round),
              discard: discardMeta,
              signal: {
                wait_ms: Math.round(elapsedMs),
                lamp_relit: true,
                source: 'impossible_call_probe',
                cooldown_ms: PROBE_COOLDOWN_MS,
                cooldown_discards: PROBE_COOLDOWN_DISCARDS,
              },
            });
          }
          return null;
        }

        if (recheck && recheck.kind === tracker.watch.kind && recheck.candidates.length > 0) {
          const remUb = Number.isInteger(tracker.startRemUb) ? tracker.startRemUb : copies.remaining_upper_bound;
          const goldReason = this._goldWhitelistReason(tracker, ts, elapsedMs);
          const scored = scoreCallPause(recheck.source, elapsedMs, remUb, goldReason);
          if (scored) {
            const event = {
              id: `call-pause:${tracker.discardFrameId}`,
              kind: recheck.kind,
              tile: tileNorm,
              ...(recheck.kind === 'chi_shape' ? {adjacent_tiles: liveChiAdjacentTiles(frame, tileNorm)} : {}),
              confidence: scored.confidence,
              round: structuredClone(round),
              since: tracker.startChangeSeq,
              startKita: tracker.startKita,
              startTotalDiscards: tracker.startDiscards ?? this.totalDiscards,
              shimochaPos: recheck.shimocha,
              shimochaRiverLenAt: frame.rivers?.[recheck.shimocha]?.tiles?.length ?? 0,
              adjacentDiscardDecayed: false,
              candidate_positions: recheck.candidates,
              discard: discardMeta,
              signal: {
                wait_ms: Math.round(elapsedMs),
                lamp_relit: true,
                source: recheck.source,
                tier: scored.tier,
                gold_reason: goldReason,
              },
            };
            this._recordConfirmedEvent(event);
          }
        }
      } else if (!laggy && !tracker.relit && elapsedMs < FAST_PASS_MAX_MS && tracker.frames >= 2 && hand?.complete && melds?.complete) {
        const oppRiichi = readOpponentRiichi(frame);
        const nextEvents = [];
        const notifications = [];
        for (const e of this.events) {
          const sameDiscard = e.discard?.seat === discardMeta.seat && e.discard?.river_index === discardMeta.river_index;
          if (e.tile !== tileNorm || sameDiscard) {
            nextEvents.push(e);
            continue;
          }
          if (e.kind === 'chi_shape') {
            if (next === e.shimochaPos && opponentCanCall(frame, next, oppRiichi)) {
              notifications.push({
                id: `call-revoke:${tracker.discardFrameId}:${e.id}`,
                kind: 'evidence_revoked',
                revoked_kind: 'chi_shape',
                tile: tileNorm,
                candidate_positions: [next],
                round: structuredClone(round),
                discard: discardMeta,
                signal: {reason: 'fast_pass', wait_ms: Math.round(elapsedMs)},
              });
              continue;
            }
            nextEvents.push(e);
          } else if (e.kind === 'pair_hold') {
            const cleared = e.candidate_positions.filter(
              p => p !== tracker.position && opponentCanCall(frame, p, oppRiichi),
            );
            if (!cleared.length) {
              nextEvents.push(e);
              continue;
            }
            const remaining = e.candidate_positions.filter(p => !cleared.includes(p));
            if (!remaining.length) {
              notifications.push({
                id: `call-revoke:${tracker.discardFrameId}:${e.id}`,
                kind: 'evidence_revoked',
                revoked_kind: 'pair_hold',
                tile: tileNorm,
                candidate_positions: [...e.candidate_positions],
                round: structuredClone(round),
                discard: discardMeta,
                signal: {reason: 'fast_pass', wait_ms: Math.round(elapsedMs)},
              });
              continue;
            }
            e.candidate_positions = remaining;
            nextEvents.push(e);
            notifications.push({
              id: `call-narrow:${tracker.discardFrameId}:${e.id}`,
              kind: 'pair_narrowed',
              tile: tileNorm,
              candidate_positions: [...remaining],
              excluded_positions: [...cleared],
              confidence: e.confidence,
              round: structuredClone(round),
              discard: discardMeta,
              signal: {reason: 'fast_pass', wait_ms: Math.round(elapsedMs)},
            });
          } else {
            nextEvents.push(e);
          }
        }
        this.events = nextEvents;
        const revokedCount = notifications.filter(n => n.kind === 'evidence_revoked').length;
        const narrowedCount = notifications.filter(n => n.kind === 'pair_narrowed').length;
        const fpRecord = {
          at: ts,
          tile: tileNorm,
          wait_ms: Math.round(elapsedMs),
          triggered: notifications.length > 0,
          revoked_count: revokedCount,
          narrowed_count: narrowedCount,
        };
        this.fastPassLog.push(fpRecord);
        if (this.fastPassLog.length > 200) this.fastPassLog.shift();
        this.onFastPass?.(fpRecord);
        for (const note of notifications) this.onDetected?.(note);
      }
      return null;
    }

    const turnJumped = turn !== null && turn !== tracker.position && turn !== next;
    const timedOut = Number.isFinite(elapsedMs) && elapsedMs > MAX_PAUSE_MS;
    const unexpectedOwnDraw = !normalAdvance && next !== 'self' && drawn;
    if (calledAway || riverSuperseded || meldStatus.changed || turnJumped || tracker.ownAction || timedOut || unexpectedOwnDraw) {
      return null;
    }
    return tracker;
  }

  _buildEvidence(frame, round) {
    const raw = [];
    const surviving = [];
    for (const e of this.events) {
      const copies = remainingCopies(frame, e.tile);
      if (e.kind === 'pair_hold') {
        const seats = [];
        const alivePositions = [];
        for (const pos of e.candidate_positions) {
          let loss = this.changes.lossSince(e.since, pos, e.tile);
          if (GAME.sanma && e.tile === 'Z4' && e.startKita && Number.isInteger(frame.kita?.[pos]?.count)) {
            loss += Math.max(0, frame.kita[pos].count - (e.startKita[pos] ?? 0));
          }
          const minCopies = 2 - loss;
          const maxConcealed = Math.max(1, 13 - 3 * opponentMeldCount(frame, pos));
          if (minCopies > 0 && minCopies <= copies.remaining_upper_bound && minCopies <= maxConcealed) {
            seats.push({seat: round.seats[pos], min_copies: minCopies});
            alivePositions.push(pos);
          }
        }
        if (!seats.length) continue;
        e.candidate_positions = alivePositions;
        surviving.push(e);
        let confidence = e.confidence;
        let turnDecayApplied = false;
        if (e.signal?.tier === 'mid' && Number.isInteger(e.startTotalDiscards)) {
          const turnsElapsed = Math.max(0, Math.floor((this.totalDiscards - e.startTotalDiscards) / GAME.players));
          if (turnsElapsed > 0) {
            const decay = Math.max(0.65, 1.0 - 0.04 * turnsElapsed);
            confidence = Math.round(confidence * decay * 1000) / 1000;
            turnDecayApplied = true;
          }
        }
        raw.push({
          id: e.id,
          kind: 'pair_hold',
          tile: e.tile,
          confidence,
          seats,
          discard: structuredClone(e.discard),
          signal: {
            ...structuredClone(e.signal),
            ...(turnDecayApplied ? {turn_decay: true} : {}),
          },
        });
      } else if (e.kind === 'chi_shape') {
        const shPos = e.shimochaPos;
        if (opponentMeldCount(frame, shPos) >= 4) continue;
        const adj = liveChiAdjacentTiles(frame, e.tile);
        if (!adj.length) continue;
        let confidence = e.confidence;
        if (!e.adjacentDiscardDecayed) {
          const shTiles = frame.rivers?.[shPos]?.tiles ?? [];
          const hasRiverAdj = Number.isInteger(e.shimochaRiverLenAt) && shTiles.length > e.shimochaRiverLenAt &&
            shTiles.slice(e.shimochaRiverLenAt).some(t => isAdjacentSuitedTile(e.tile, typeof t === 'string' ? t : t?.tile));
          const hasJournalAdj = Number.isInteger(e.since) &&
            this.changes.journal.some(j => j.sequence > e.since && j.position === shPos && isAdjacentSuitedTile(e.tile, j.tile));
          if (hasRiverAdj || hasJournalAdj) {
            e.adjacentDiscardDecayed = true;
          }
        }
        const adjacentDiscardDecay = e.adjacentDiscardDecayed === true;
        if (adjacentDiscardDecay) {
          confidence = Math.round(confidence * 0.58 * 1000) / 1000;
        }
        surviving.push(e);
        raw.push({
          id: e.id,
          kind: 'chi_shape',
          tile: e.tile,
          adjacent_tiles: adj,
          confidence,
          seats: [{seat: round.seats[shPos]}],
          discard: structuredClone(e.discard),
          signal: {
            ...structuredClone(e.signal),
            ...(adjacentDiscardDecay ? {adjacent_discard_decay: true} : {}),
          },
        });
      }
    }
    this.events = surviving;

    // Deduplicate overlapping evidence: prefer narrower seat set, then higher confidence (tie-break newer).
    const dedup = new Map();
    for (const item of raw) {
      const key = item.kind === 'pair_hold'
        ? `pair_hold:${item.tile}`
        : `chi_shape:${item.seats[0]?.seat}:${item.tile}`;
      const prev = dedup.get(key);
      if (
        !prev ||
        item.seats.length < prev.seats.length ||
        (item.seats.length === prev.seats.length && item.confidence >= prev.confidence)
      ) {
        dedup.set(key, item);
      }
    }
    return [...dedup.values()];
  }

  observe(frame) {
    if (this.enabled === false) {
      this._resetRoundState();
      return {schema: 3, time_scope: 'current', mode: 'disabled', evidence: []};
    }
    const round = roundIdentity(frame);
    if (!round) {
      return {schema: 3, time_scope: 'current', mode: 'call_pause', evidence: []};
    }
    const key = JSON.stringify(round);
    if (key !== this.key) {
      this._resetRoundState();
      this.key = key;
    }
    if (this.roundStartedAt === null && Number.isFinite(frame.capturedAt)) {
      this.roundStartedAt = frame.capturedAt;
    }
    this._syncTotalDiscards(frame);

    const invalid = this.changes.observe(frame);
    if (invalid.size) {
      this.events = this.events.filter(e => !waitPositions(e).some(p => invalid.has(p)));
      if (this.pending) {
        const cands = GAME.opponents.filter(p => p !== this.pending.position);
        if (cands.some(p => invalid.has(p))) this.pending = null;
      }
    }

    // Seed pre-existing melds on initial/takeover frame so they cannot falsely authorize later river shrinks.
    const positions = GAME.positions;
    for (const owner of positions) {
      if (this.meldsInitialized[owner]) continue;
      const m = owner === 'self' ? frame.own_melds : frame.opponent_melds?.[owner];
      if (m?.complete) {
        this.meldsInitialized[owner] = true;
        for (const g of m.groups ?? []) {
          this.consumedCallMelds.add(`${owner}:${meldIdentity(g)}`);
        }
      }
    }

    this.pending = this._updatePending(frame, round);

    // Detect fresh watchable discard only when not already tracked and river strictly grew.
    const fresh = newDiscardEvidence(this.before, frame, {includeSelf: true});
    if (fresh) {
      const samePending = this.pending?.position === fresh.position && this.pending.slot === fresh.slot && this.pending.tile === fresh.tile;
      const monotonic = fresh.slot + 1 > (this.maxRiverLen[fresh.position] ?? 0);
      if (!samePending && monotonic && fresh.sideways !== true && frame.round?.remaining?.value !== 0) {
        const next = positions[(positions.indexOf(fresh.position) + 1) % GAME.players];
        const turn = frame.round?.turn?.position ?? null;
        const beforeRem = this.before?.round?.remaining?.value;
        const curRem = frame.round?.remaining?.value;
        const remDropped = Number.isInteger(beforeRem) && Number.isInteger(curRem) && curRem < beforeRem;
        const selfDrawn = Boolean(
          frame.hand?.complete &&
          frame.own_melds?.complete &&
          frame.hand.tiles.length === 14 - 3 * frame.own_melds.groups.length,
        );
        const alreadyRotated = next === 'self'
          ? (selfDrawn || remDropped)
          : (turn === next || remDropped);
        if (alreadyRotated) {
          this.pending = null;
        } else {
          const ts = frame.capturedAt;
          const sinceRoundMs = Number.isFinite(ts) && Number.isFinite(this.roundStartedAt)
            ? Math.max(0, ts - this.roundStartedAt)
            : null;
          const allowProbe = this.totalDiscards > COLD_START_MAX_DISCARDS &&
            sinceRoundMs !== null &&
            sinceRoundMs >= COLD_START_MS;
          const copies = remainingCopies(frame, fresh.tile, {subtractSelfDoubleCount: fresh.position === 'self'});
          const oppRiichi = readOpponentRiichi(frame);
          let watch = this._classifyWatchable(fresh, frame, copies, oppRiichi, {allowProbe});
          if (!watch) {
            const freshNorm = normalized(fresh.tile);
            if (this.events.some(e => e.tile === freshNorm && (e.kind === 'pair_hold' || e.kind === 'chi_shape'))) {
              watch = {kind: 'fast_pass_watch', source: 'fast_pass_watch', candidates: [], shimocha: next};
            }
          }
          if (watch) {
            const startRemaining = Number.isInteger(curRem) ? curRem : null;
            this.pending = {
              ...fresh,
              discardFrameId: frame.id,
              startedAt: ts,
              lastTs: ts,
              frames: 1,
              maxGapMs: 0,
              sawDark: turn === null,
              relit: false,
              stalled: false,
              ownAction: false,
              startRemaining,
              startRemUb: copies.remaining_upper_bound,
              startDiscards: this.totalDiscards,
              sinceRoundMs,
              startChangeSeq: this.changes.sequence,
              triggerChangeSynced:
                fresh.position === 'self' ||
                (this.changes.players[fresh.position]?.river?.length ?? 0) >= fresh.slot + 1,
              startOwnMeldCount: frame.own_melds?.groups?.length ?? 0,
              startKita: snapshotKita(frame),
              watch,
            };
          } else {
            this.pending = null;
          }
        }
      }
    }

    // Update monotonic river snapshot and latest round/remaining (only shrink river on verified exposed meld).
    if (!this.before) {
      this.before = {round: structuredClone(frame.round), rivers: {}};
    } else {
      const prevRem = this.before.round?.remaining;
      this.before.round = structuredClone(frame.round);
      if (!Number.isInteger(this.before.round?.remaining?.value) && Number.isInteger(prevRem?.value)) {
        this.before.round.remaining = structuredClone(prevRem);
      }
    }
    for (const pos of positions) {
      const next = frame.rivers?.[pos];
      if (!next?.complete) continue;
      const old = this.before.rivers[pos];
      if (old && next.tiles.length < old.tiles.length) {
        const removed = old.tiles.at(-1);
        const source = positions.indexOf(pos);
        let matchedMeldKey = null;
        if (next.tiles.length === old.tiles.length - 1 && next.tiles.every((t, i) => t.tile === old.tiles[i].tile)) {
          for (let index = 0; index < positions.length && !matchedMeldKey; index++) {
            const owner = positions[index];
            const m = owner === 'self' ? frame.own_melds : frame.opponent_melds?.[owner];
            if (!m?.complete) continue;
            for (const g of m.groups ?? []) {
              if (
                ['CHI', 'PENG', 'GANG'].includes(g.kind) &&
                GAME.opponents.includes(g.fromRelative) &&
                Number.isInteger(g.calledIndex) &&
                (index + GAME.relativeOffset[g.fromRelative]) % GAME.players === source &&
                normalized(g.tiles[g.calledIndex]) === normalized(removed.tile)
              ) {
                const mKey = `${owner}:${meldIdentity(g)}`;
                if (!this.consumedCallMelds.has(mKey)) {
                  matchedMeldKey = mKey;
                  break;
                }
              }
            }
          }
        }
        if (!matchedMeldKey) continue;
        this.consumedCallMelds.add(matchedMeldKey);
        this.maxRiverLen[pos] = next.tiles.length;
      } else {
        this.maxRiverLen[pos] = Math.max(this.maxRiverLen[pos] ?? 0, next.tiles.length);
      }
      this.before.rivers[pos] = structuredClone(next);
    }
    this._syncTotalDiscards(frame);

    return {
      schema: 3,
      time_scope: 'current',
      mode: 'call_pause',
      round: structuredClone(round),
      as_of_frame_id: frame.id,
      evidence: this._buildEvidence(frame, round),
    };
  }
}
