"""Dynamic tile-back appearance model sampled from the 5th dora indicator slot.

Replaces hardcoded orange tile-back thresholds across concealed-kong detection,
opponent hand-back tracking, sanma kita base probing, and unrevealed dora-slot
filtering. Supports both solid-color and patterned/multi-color/light tile backs.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
import cv2
import numpy as np
from native_layout import crop_native

# 5th dora indicator slot (index=4) in 1366x768 reference coordinates.
DORA_SLOT_5_BOX = (180, 60, 220, 123)
DORA_SLOT_5_INNER_BOX = (184, 68, 215, 114)
_EMPTY_REF_PATH = Path(__file__).resolve().parent / 'templates' / 'empty-table-ref.png'
_NORM_SIZE = (24, 32)  # (width, height)


@dataclass(frozen=True)
class TileBackModel:
    template_bgr: np.ndarray       # (32, 24, 3) uint8
    template_lab: np.ndarray       # (32, 24, 3) uint8
    template_gray: np.ndarray      # (32, 24) float32 normalized
    slot_ref_bgr: np.ndarray       # (32, 24, 3) uint8 full slot (180..220, 60..123)
    slot_ref_gray: np.ndarray      # (32, 24) float32 normalized
    palette_lab: np.ndarray        # (K, 3) float32 representative Lab colors
    ab_hist: np.ndarray            # (16, 16) float32 normalized Lab a/b histogram
    has_white_pattern: bool        # True if tile back itself contains significant light/white pixels
    source: str = 'slot5'


_cached_model: TileBackModel | None = None
_last_slot_sig: tuple | None = None


def _norm_gray(bgr: np.ndarray) -> np.ndarray:
    g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    std = float(g.std())
    return (g - float(g.mean())) / (std if std > 1e-3 else 1.0)


def _ab_histogram(lab: np.ndarray) -> np.ndarray:
    hist = cv2.calcHist([lab], [1, 2], None, [16, 16], [0, 256, 0, 256]).astype(np.float32)
    total = float(hist.sum())
    if total > 0:
        hist /= total
    return hist


def _extract_palette(lab: np.ndarray, max_colors: int = 16) -> np.ndarray:
    """Quantize Lab pixels into buckets and return top representative Lab colors."""
    flat = lab.reshape(-1, 3).astype(np.float32)
    # Quantize to 12-unit Lab bins so both solid and multi-color patterns keep distinct colors.
    q = np.floor(flat / 12.0).astype(np.int32)
    keys = q[:, 0] * 10000 + q[:, 1] * 100 + q[:, 2]
    uniq, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
    order = np.argsort(-counts)
    min_count = max(2, int(len(flat) * 0.01))
    palette = []
    for idx in order:
        if counts[idx] < min_count and len(palette) >= 3:
            break
        palette.append(flat[inv == idx].mean(axis=0))
        if len(palette) >= max_colors:
            break
    if not palette:
        palette.append(flat.mean(axis=0))
    return np.asarray(palette, dtype=np.float32)


def _looks_like_revealed_aruco_slot(slot_bgr: np.ndarray) -> bool:
    """Return True if the 5th dora slot has been revealed (contains a decoded ArUco marker)."""
    if slot_bgr is None or not slot_bgr.size:
        return True
    try:
        from coded_tiles import decode
        if decode(slot_bgr, min_edge=8):
            return True
    except Exception:
        pass
    return False


def build_tile_back_model(inner_bgr: np.ndarray, slot_bgr: np.ndarray | None = None, source: str = 'slot5') -> TileBackModel:
    tpl_bgr = cv2.resize(inner_bgr, _NORM_SIZE, interpolation=cv2.INTER_AREA)
    tpl_lab = cv2.cvtColor(tpl_bgr, cv2.COLOR_BGR2LAB)
    tpl_gray = _norm_gray(tpl_bgr)
    full_bgr = cv2.resize(slot_bgr if (slot_bgr is not None and slot_bgr.size) else inner_bgr, _NORM_SIZE, interpolation=cv2.INTER_AREA)
    full_gray = _norm_gray(full_bgr)
    hsv = cv2.cvtColor(tpl_bgr, cv2.COLOR_BGR2HSV)
    white_ratio = float(np.mean((hsv[:, :, 1] <= 65) & (hsv[:, :, 2] >= 150)))
    return TileBackModel(
        template_bgr=tpl_bgr,
        template_lab=tpl_lab,
        template_gray=tpl_gray,
        slot_ref_bgr=full_bgr,
        slot_ref_gray=full_gray,
        palette_lab=_extract_palette(tpl_lab),
        ab_hist=_ab_histogram(tpl_lab),
        has_white_pattern=white_ratio >= 0.12,
        source=source,
    )


@lru_cache(maxsize=1)
def _default_ref_model() -> TileBackModel | None:
    if not _EMPTY_REF_PATH.exists():
        return None
    data = np.fromfile(str(_EMPTY_REF_PATH), dtype=np.uint8)
    ref = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if ref is None:
        return None
    inner = crop_native(ref, DORA_SLOT_5_INNER_BOX)
    slot = crop_native(ref, DORA_SLOT_5_BOX)
    if not inner.size:
        return None
    return build_tile_back_model(inner, slot, source='empty-table-ref')


def reset_tile_back_cache() -> None:
    global _cached_model, _last_slot_sig
    _cached_model = None
    _last_slot_sig = None


def sample_tile_back(image: np.ndarray | None, *, allow_fallback: bool = True) -> TileBackModel | None:
    """Dynamically extract (and cache) the current game's tile-back model from the 5th dora slot."""
    global _cached_model, _last_slot_sig
    if image is not None and image.ndim == 3 and image.shape[0] >= 600:
        try:
            slot = crop_native(image, DORA_SLOT_5_BOX)
            inner = crop_native(image, DORA_SLOT_5_INNER_BOX)
        except Exception:
            slot = inner = None
        if inner is not None and inner.size and slot is not None and slot.size:
            # Fast cache check: downsample inner to 4x4 mean signature (~0.02ms).
            thumb = cv2.resize(inner, (4, 4), interpolation=cv2.INTER_AREA)
            sig = (image.shape[:2], tuple(int(v) for v in thumb.reshape(-1)[::4]))
            if _cached_model is not None and _last_slot_sig == sig:
                return _cached_model
            # Reject dark/blank frames or revealed 5th dora indicator (4-kan edge case).
            if float(inner.mean()) > 25.0 and not _looks_like_revealed_aruco_slot(slot):
                _cached_model = build_tile_back_model(inner, slot, source='slot5')
                _last_slot_sig = sig
                return _cached_model
    if _cached_model is not None:
        return _cached_model
    return _default_ref_model() if allow_fallback else None


def tile_back_mask(
    bgr_roi: np.ndarray,
    model: TileBackModel | None,
    *,
    lab_tol: float = 26.0,
    exclude_table_bgr: np.ndarray | None = None,
) -> np.ndarray:
    """Return boolean mask of pixels matching the dynamic tile-back palette (supports patterned backs)."""
    if bgr_roi is None or not bgr_roi.size:
        return np.zeros((0, 0), dtype=bool)
    if model is None:
        # Ultra-safe fallback if no reference exists at all.
        b, g, r = [bgr_roi[:, :, i].astype(np.int16) for i in range(3)]
        return (r > 140) & (g > 75) & (g < 210) & (b < 100) & (r > g * 1.12)

    lab = cv2.cvtColor(bgr_roi, cv2.COLOR_BGR2LAB).astype(np.float32)
    # Vectorized minimum Lab Euclidean distance to any color in the tile-back palette.
    # palette_lab: (K, 3); compute squared distance efficiently.
    pal = model.palette_lab
    min_d2 = np.full(lab.shape[:2], np.inf, dtype=np.float32)
    l_ch, a_ch, b_ch = lab[:, :, 0], lab[:, :, 1], lab[:, :, 2]
    # Weight L slightly lower (0.65) than chroma (a, b) to stay robust across table shadows/perspective lighting.
    for pl, pa, pb in pal:
        d2 = ((l_ch - pl) * 0.65) ** 2 + (a_ch - pa) ** 2 + (b_ch - pb) ** 2
        np.minimum(min_d2, d2, out=min_d2)
    mask = min_d2 <= (lab_tol * lab_tol)

    if not model.has_white_pattern:
        hsv = cv2.cvtColor(bgr_roi, cv2.COLOR_BGR2HSV)
        white_face = (hsv[:, :, 1] <= 55) & (hsv[:, :, 2] >= 175)
        mask &= ~white_face

    if exclude_table_bgr is not None and exclude_table_bgr.shape == bgr_roi.shape:
        diff = np.max(cv2.absdiff(bgr_roi, exclude_table_bgr), axis=2)
        mask &= diff >= 24

    return mask


def is_tile_back_patch(bgr_patch: np.ndarray, model: TileBackModel | None) -> bool:
    """Verify whether a perspective-warped patch (e.g. concealed kong side tile) matches the tile back."""
    if bgr_patch is None or not bgr_patch.size:
        return False
    if model is None:
        hsv = cv2.cvtColor(bgr_patch, cv2.COLOR_BGR2HSV)
        orange = (hsv[:, :, 0] >= 8) & (hsv[:, :, 0] <= 30) & (hsv[:, :, 1] > 130) & (hsv[:, :, 2] > 140)
        return float(orange.mean()) >= 0.85

    mask = tile_back_mask(bgr_patch, model, lab_tol=28.0)
    coverage = float(mask.mean())
    if coverage < 0.58:
        return False

    # Reject exposed blue/green table background unless the tile back itself has matching chroma.
    lab = cv2.cvtColor(bgr_patch, cv2.COLOR_BGR2LAB)
    hist = _ab_histogram(lab)
    corr = float(cv2.compareHist(hist, model.ab_hist, cv2.HISTCMP_CORREL))
    if coverage >= 0.72:
        return corr >= 0.25
    return corr >= 0.45


def is_unrevealed_dora_slot(slot_bgr: np.ndarray, model: TileBackModel | None) -> bool:
    """Return True if a dora indicator slot still matches the unrevealed 5th dora tile back.

    Works even when the tile back has white/light patterns that would fool a white-pixel counter.
    """
    if slot_bgr is None or not slot_bgr.size or model is None:
        return False
    norm = cv2.resize(slot_bgr, _NORM_SIZE, interpolation=cv2.INTER_AREA)
    mean_diff = float(np.mean(cv2.absdiff(norm, model.slot_ref_bgr)))
    if mean_diff < 18.0:
        return True
    if mean_diff < 30.0:
        gray = _norm_gray(norm)
        ncc = float(np.mean(gray * model.slot_ref_gray))
        if ncc >= 0.78:
            return True
    return False
