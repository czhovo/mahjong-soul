"""Visible opponent discard origin via fixed perspective hand-slot occupancy.

Physical principle:
- In the calibrated 1368x800 Majsoul layout, every opponent's concealed hand slots
  (slot 0..N-1, where N in {13, 10, 7, 4, 1}) and drawn-tile slot (slot N) sit at
  100% fixed coordinates determined purely by 3D perspective.
- Never dynamically search for hand edges or track drifting row lengths.
- Tsumogiri (摸切): the drawn slot N goes occupied -> empty while all N original
  fixed slots (0..N-1) remain intact.
- Tedashi (手切): exactly ONE fixed original slot k in 0..N-1 drops/vacates while
  the other N-1 original slots remain intact, held stationary for >=2 frames.
- Arm/hand occlusion: >=2 original slots drop simultaneously -> discard the entire
  frame and never use occluded frames as evidence.
"""
import numpy as np
from frame_layout import calibrate
from native_layout import pixel_points
from tile_back_model import sample_tile_back, tile_back_mask
from empty_table_ref import sample_table_palette_lab, table_pixel_mask

REGIONS = {
    'opposite': (430, 31, 965, 105),
    'left': (90, 85, 275, 550),
    'right': (1070, 95, 1310, 630),
}

# Fixed 1D scanlines in calibrated 1368x800 layout coords, ordered ANCHOR END (slot 0) -> DRAW END.
SCAN_LINES = {
    'opposite': ((955.0, 62.0), (445.0, 62.0), (0.0, 1.0), 6),
    'left': ((260.0, 96.0), (140.0, 520.0), (1.0, 0.0), 4),
    'right': ((1252.0, 610.0), (1131.4, 130.0), (1.0, 0.0), 4),
}

VALID_HAND_COUNTS = (13, 10, 7, 4, 1)


def _slot_boundary(position, k):
    """Fixed 3D-perspective boundary s(k) along SCAN_LINES[position] for tile index k."""
    if position == 'right':
        return 44.32 * k / (1.0 + 0.0231 * k)
    if position == 'left':
        return 33.0 + 23.0 * k / (1.0 - 0.0115 * k)
    return 2.0 + 33.3 * k


_DRAW_GAP = {'right': 5.0, 'left': 12.0, 'opposite': 14.0}


def _build_fixed_slots(position, line_len):
    """Precompute fixed (c0, c1) index ranges for the 13 hand slots and 5 draw slots."""
    hand_slots = []
    for k in range(13):
        a = _slot_boundary(position, k)
        b = _slot_boundary(position, k + 1)
        w = b - a
        c0 = max(0, min(line_len - 1, int(round(a + 0.22 * w))))
        c1 = max(c0 + 1, min(line_len, int(round(b - 0.22 * w))))
        hand_slots.append((c0, c1))

    draw_slots = {}
    gap = _DRAW_GAP[position]
    for n in VALID_HAND_COUNTS:
        a = _slot_boundary(position, n)
        b = _slot_boundary(position, n + 1) if n < 13 else a + (a - _slot_boundary(position, 12))
        w = b - a
        da = a + gap
        db = da + w
        c0 = max(0, min(line_len - 1, int(round(da + 0.20 * w))))
        c1 = max(c0 + 1, min(line_len, int(round(db - 0.20 * w))))
        draw_slots[n] = (c0, c1)
    return hand_slots, draw_slots


def _build_scan_coords(image_shape, position):
    (x0, y0), (x1, y1), (nx, ny), half_w = SCAN_LINES[position]
    length = int(round(np.hypot(x1 - x0, y1 - y0)))
    ts = np.linspace(0.0, 1.0, length, dtype=np.float32)
    xs = x0 + (x1 - x0) * ts
    ys = y0 + (y1 - y0) * ts
    offs = np.arange(-half_w, half_w + 1, 2, dtype=np.float32)
    pts = np.stack([xs[:, None] + nx * offs[None, :], ys[:, None] + ny * offs[None, :]], axis=-1)
    dummy = np.empty(image_shape, dtype=np.uint8)
    p = np.rint(pixel_points(pts, dummy)).astype(np.int32)
    p[..., 0] = np.clip(p[..., 0], 0, image_shape[1] - 1)
    p[..., 1] = np.clip(p[..., 1], 0, image_shape[0] - 1)
    return p, length


def sample_hand_profile(image, position, *, table_palette=None, back_model=None, cached_coords=None):
    """Return 1D (back_score, table_score) along the opponent's fixed hand scanline."""
    if back_model is None:
        back_model = sample_tile_back(image)
    if table_palette is None:
        table_palette = sample_table_palette_lab(image)
    coords = cached_coords
    if coords is None:
        coords, _ = _build_scan_coords(image.shape, position)
    pix = image[coords[..., 1], coords[..., 0]]
    tm = table_pixel_mask(pix, image, table_palette_lab=table_palette, lab_tol=20.0)
    bm = tile_back_mask(pix, back_model) & ~tm
    return bm.mean(axis=1), tm.mean(axis=1)


def _measure_slots(back_score, hand_slots, draw_slots):
    occ = [float(back_score[c0:c1].mean()) for c0, c1 in hand_slots]
    docc = {n: float(back_score[c0:c1].mean()) for n, (c0, c1) in draw_slots.items()}
    return occ, docc


def _detect_intact_count(occ, docc):
    """Return N in {13, 10, 7, 4, 1} if slots 0..N-1 are all solidly occupied and the boundary
    immediately past N is empty (ignoring far-away slots >= 11 where opponent avatars or
    exposed melds may sit when N <= 7).
    """
    for n in VALID_HAND_COUNTS:
        if not all(occ[k] >= 0.40 for k in range(n)):
            continue
        draw_full = docc[n] >= 0.35
        if draw_full:
            # Drawn tile spans slot n..n+1; check slots n+2 and n+3 (up to slot 10) are empty
            # so neither a mid-hand single-slot gap (e.g. slot 3 empty with slots 4..12 full)
            # nor far-away avatars/melds at slots 11..12 interfere.
            hi = min(11, n + 4)
            if any(occ[k] >= 0.30 for k in range(n + 2, hi)):
                continue
            return n, True
        # No drawn tile: require slots n..n+2 (up to slot 10) immediately past the hand to be empty.
        if n < 13 and occ[n] > 0.18:
            continue
        hi = min(11, n + 3)
        if any(occ[k] >= 0.30 for k in range(n + 1, hi)):
            continue
        return n, False
    return None, False


def _detect_cold_tedashi(occ, docc):
    """Fallback when attaching mid-tedashi before ever seeing an intact frame (e.g. frame 0 has 1 empty slot)."""
    for n in VALID_HAND_COUNTS:
        if docc[n] < 0.35:
            continue
        hi = min(11, n + 4)
        if any(occ[k] >= 0.30 for k in range(n + 2, hi)):
            continue
        empties = [k for k in range(n) if occ[k] <= 0.18]
        fulls = [k for k in range(n) if occ[k] >= 0.35]
        if len(empties) == 1 and len(fulls) == n - 1:
            return n, empties[0]
    return None, None


def tile_backs(image, position, base_count=None, *, table_palette=None, back_model=None):
    """Compatibility helper returning approximate layout centers of visible concealed tile backs."""
    bs, _ = sample_hand_profile(image, position, table_palette=table_palette, back_model=back_model)
    hand_slots, draw_slots = _build_fixed_slots(position, len(bs))
    occ, docc = _measure_slots(bs, hand_slots, draw_slots)
    (x0, y0), (x1, y1), _, _ = SCAN_LINES[position]
    total = max(1.0, float(np.hypot(x1 - x0, y1 - y0)))
    pts = []
    for k, (c0, c1) in enumerate(hand_slots):
        if occ[k] >= 0.30:
            t = 0.5 * (c0 + c1) / total
            pts.append([float(x0 + (x1 - x0) * t), float(y0 + (y1 - y0) * t)])
    n_det, has_draw = _detect_intact_count(occ, docc)
    if n_det is not None and has_draw:
        c0, c1 = draw_slots[n_det]
        t = 0.5 * (c0 + c1) / total
        pts.append([float(x0 + (x1 - x0) * t), float(y0 + (y1 - y0) * t)])
    return sorted(pts, key=lambda c: c[0] if position == 'opposite' else c[1])


class DiscardMotion:
    """Tracks opponent concealed hand rows via fixed perspective slot occupancy."""

    def __init__(self):
        self.players = {}
        self.events = []
        self.serial = 0
        self.last_time = None
        self.shape = None
        self._coords_cache = {}
        self._slots_cache = {}
        self._palette_cache = None
        self._back_cache = None
        self._model_frame_count = 0

    def _emit(self, position, mode, at, draw_at, source, **extra):
        self.serial += 1
        ev = {
            'id': self.serial,
            'position': position,
            'mode': mode,
            'drawAt': draw_at,
            'at': at,
            'source': source,
        }
        ev.update(extra)
        self.events.append(ev)
        return ev

    def _refresh_models(self, image):
        if self._palette_cache is None or self._back_cache is None or (self._model_frame_count % 25 == 0):
            self._palette_cache = sample_table_palette_lab(image)
            self._back_cache = sample_tile_back(image)
        self._model_frame_count += 1
        return self._palette_cache, self._back_cache

    def update(self, image, at):
        image, _ = calibrate(image)
        if self.shape != image.shape:
            self.players = {}
            self.events = []
            self.shape = image.shape
            self._coords_cache = {}
            self._slots_cache = {}
            for pos in SCAN_LINES:
                coords, length = _build_scan_coords(image.shape, pos)
                self._coords_cache[pos] = coords
                self._slots_cache[pos] = _build_fixed_slots(pos, length)
            self._palette_cache = None
            self._back_cache = None
            self._model_frame_count = 0
        if self.last_time is not None and at < self.last_time:
            self.players = {}
        self.last_time = at

        table_palette, back_model = self._refresh_models(image)

        for position in SCAN_LINES:
            st = self.players.setdefault(
                position,
                {
                    'hand_n': None,
                    'base_occ': None,
                    'n_cand': None,
                    'n_streak': 0,
                    'draw_at': None,
                    'draw_had_gap': False,
                    'gap_active': False,
                    'gap_clear_streak': 0,
                    'gap_slot': None,
                    'gap_streak': 0,
                    'max_gap_streak': 0,
                    'req_gap_streak': 2,
                    'tsumo_streak': 0,
                    'last_tedashi_at': -1e12,
                    'last_tsumogiri_at': -1e12,
                    'last_intact_at': None,
                },
            )
            bs, _ = sample_hand_profile(
                image,
                position,
                table_palette=table_palette,
                back_model=back_model,
                cached_coords=self._coords_cache[position],
            )
            hand_slots, draw_slots = self._slots_cache[position]
            occ, docc = _measure_slots(bs, hand_slots, draw_slots)

            # 1) Check if the hand is in a clean intact state for a valid count N in {13,10,7,4,1}.
            det_n, det_has_draw = _detect_intact_count(occ, docc)
            if det_n is not None:
                if st['hand_n'] is None:
                    st['hand_n'] = det_n
                    st['base_occ'] = occ[:det_n]
                    st['n_cand'] = None
                    st['n_streak'] = 0
                elif det_n != st['hand_n']:
                    # Shrinking hand_n (after a call: 13->10->7->4->1) must only occur on a clean
                    # non-draw consolidated hand held for >=4 frames, so a 2-frame arm occlusion
                    # over upper slots can NEVER shrink hand_n or corrupt base_occ!
                    # Growing hand_n (new round: e.g. 7->13) confirms in 2 clean intact frames.
                    can_switch = (det_n > st['hand_n']) or (not det_has_draw)
                    req_streak = 2 if det_n > st['hand_n'] else 4
                    if can_switch:
                        if st['n_cand'] == det_n:
                            st['n_streak'] += 1
                            if st['n_streak'] >= req_streak:
                                st.update(
                                    hand_n=det_n,
                                    base_occ=occ[:det_n],
                                    n_cand=None,
                                    n_streak=0,
                                    draw_at=at if det_has_draw else None,
                                    draw_had_gap=False,
                                    gap_active=False,
                                    gap_clear_streak=0,
                                    gap_slot=None,
                                    gap_streak=0,
                                    max_gap_streak=0,
                                    req_gap_streak=2,
                                    tsumo_streak=0,
                                    last_intact_at=at,
                                )
                                continue
                        else:
                            st['n_cand'] = det_n
                            st['n_streak'] = 1
                    else:
                        st['n_cand'] = None
                        st['n_streak'] = 0
                else:
                    st['n_cand'] = None
                    st['n_streak'] = 0
            else:
                st['n_cand'] = None
                st['n_streak'] = 0

            n = st['hand_n']
            if n is None:
                # Cold-start mid-tedashi fallback (e.g. burst starts on an already-vacated slot).
                cold_n, cold_slot = _detect_cold_tedashi(occ, docc)
                if cold_n is not None:
                    if st['gap_slot'] == cold_slot:
                        st['gap_streak'] += 1
                    else:
                        st['gap_slot'] = cold_slot
                        st['gap_streak'] = 1
                    if st['gap_streak'] >= 2 and not st['gap_active'] and (at - st['last_tedashi_at']) >= 900:
                        self._emit(position, 'tedashi', at, at - 400, f'slot-{cold_slot}-vacated')
                        st['gap_active'] = True
                        st['last_tedashi_at'] = at
                continue

            base_occ = st['base_occ']
            draw_occ = docc[n]
            has_draw = draw_occ >= 0.22

            # Track draw start when the fixed draw slot N is occupied.
            if has_draw:
                if st['draw_at'] is None or (at - st['draw_at']) > 60000:
                    st['draw_at'] = at
                    st['draw_had_gap'] = False
                    st['max_gap_streak'] = 0
                    st['req_gap_streak'] = 2
                st['tsumo_streak'] = 0

            # Evaluate occupancy drop on the N fixed original hand slots (0..N-1).
            dropped = []
            for k in range(n):
                bval = base_occ[k] if base_occ is not None and k < len(base_occ) else 0.70
                if position == 'left' and k in (0, 1):
                    # Far-end left slots are smallest in perspective; require a deeper drop.
                    if occ[k] <= 0.15 or (bval - occ[k] >= 0.40 and occ[k] <= 0.55):
                        dropped.append(k)
                elif occ[k] <= 0.18 or (bval - occ[k] >= 0.32 and occ[k] <= 0.65):
                    dropped.append(k)

            # ARM / HAND OCCLUSION GUARD: >=2 original slots dropped -> occluded frame, discard completely!
            if len(dropped) >= 2:
                st['tsumo_streak'] = 0
                continue

            # --- Tedashi Detection: exactly ONE fixed original slot vacated WHILE drawn tile sits in draw slot ---
            # Physical rule: after a normal draw, a real tedashi leaves the drawn tile sitting in draw_slot[N]
            # (`has_draw == True`) during the 400-600ms consolidation gap. When `has_draw == False` (draw slot
            # already emptied by a tsumogiri), a single darkened outer slot is just a thumb/finger passing over
            # the edge of the hand during tsumogiri! (Post-CHI/PENG discards with no draw are deterministically
            # marked as tedashi by game rules in terminal-log.mjs / discard-evidence.mjs.)
            if len(dropped) == 1:
                if not has_draw:
                    st['gap_slot'] = None
                    st['gap_streak'] = 0
                    st['tsumo_streak'] = 0
                    continue
                slot = dropped[0]
                st['gap_clear_streak'] = 0
                st['tsumo_streak'] = 0
                if st['gap_slot'] == slot:
                    st['gap_streak'] += 1
                else:
                    st['gap_slot'] = slot
                    st['gap_streak'] = 1
                req_gap_streak = 3 if (position == 'left' and slot in (0, 1)) else 2
                if st['gap_streak'] > st['max_gap_streak']:
                    st['max_gap_streak'] = st['gap_streak']
                if req_gap_streak > st['req_gap_streak']:
                    st['req_gap_streak'] = req_gap_streak
                if st['gap_streak'] >= req_gap_streak:
                    if st['draw_at'] is not None:
                        st['draw_had_gap'] = True
                    if not st['gap_active'] and (at - st['last_tedashi_at']) >= 900:
                        last_intact = st['last_intact_at']
                        if st['draw_at'] is not None:
                            draw_at = st['draw_at']
                        elif last_intact is not None and 0 <= (at - last_intact) <= 2500:
                            draw_at = last_intact
                        else:
                            draw_at = at - 400
                        self._emit(position, 'tedashi', at, draw_at, f'slot-{slot}-vacated')
                        st['gap_active'] = True
                        st['last_tedashi_at'] = at
                continue

            # --- All N original slots intact (len(dropped) == 0) ---
            st['gap_slot'] = None
            st['gap_streak'] = 0
            st['gap_clear_streak'] += 1
            if st['gap_clear_streak'] >= 2:
                st['gap_active'] = False

            # Explicit tsumogiri: draw slot N returned to empty while all N original slots stayed intact
            # for >=2 consecutive frames and NO slot vacancy (not even sub-threshold gray-zone) occurred.
            if not has_draw and draw_occ <= 0.18 and st['draw_at'] is not None:
                in_gray_zone = (not st['draw_had_gap']) and (0 < st['max_gap_streak'] < st['req_gap_streak'])
                if not st['draw_had_gap'] and not in_gray_zone:
                    st['tsumo_streak'] += 1
                    if st['tsumo_streak'] >= 2:
                        if (at - st['last_tedashi_at']) >= 900 and (at - st['last_tsumogiri_at']) >= 900:
                            self._emit(position, 'tsumogiri', at, st['draw_at'], 'draw-slot-cleared')
                            st['last_tsumogiri_at'] = at
                        st['draw_at'] = None
                        st['draw_had_gap'] = False
                        st['max_gap_streak'] = 0
                        st['req_gap_streak'] = 2
                        st['tsumo_streak'] = 0
                else:
                    # Either tedashi already emitted or gray-zone vacancy seen: never mislabel as tsumogiri.
                    st['draw_at'] = None
                    st['draw_had_gap'] = False
                    st['max_gap_streak'] = 0
                    st['req_gap_streak'] = 2
                    st['tsumo_streak'] = 0

            # Gentle baseline EMA when completely intact and not occluded.
            if not has_draw and draw_occ <= 0.18 and not st['gap_active']:
                st['last_intact_at'] = at
                if st['base_occ'] is None or len(st['base_occ']) != n:
                    st['base_occ'] = occ[:n]
                else:
                    st['base_occ'] = [0.85 * b + 0.15 * o for b, o in zip(st['base_occ'], occ[:n])]

        self.events = [e for e in self.events if at - e['at'] < 10000][-24:]
        return list(self.events)
