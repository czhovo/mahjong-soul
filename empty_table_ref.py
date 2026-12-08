"""Shared empty-table reference & automatic non-default tabletop discovery.

Provides ROI-aligned empty-table pixel differencing for both `incremental_rivers.py`
and `recognize_coded_frame.py`, replacing fragile HSV white-area contour checks.
Automatically discovers and caches non-default (light/patterned) tabletop skins
on opening frames without chicken-and-egg deadlock.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
import threading
import cv2
import numpy as np
from native_layout import crop_native, pixel_box, scale_of

_STATIC_REF_PATH = Path(__file__).resolve().parent / 'templates' / 'empty-table-ref.png'
DIFF_PIXEL_THRESH = 28

_lock = threading.Lock()
# Maps image.shape[:2] -> full BGR frame captured when table rivers were verified empty (0 tiles, 0 rejected).
_dynamic_full_refs: dict[tuple[int, int], np.ndarray] = {}
# Maps (image.shape[:2], box) -> cropped BGR ROI override for individual seats.
_dynamic_roi_refs: dict[tuple[tuple[int, int], tuple[int, int, int, int]], np.ndarray] = {}


@lru_cache(maxsize=1)
def load_static_ref() -> np.ndarray | None:
    if not _STATIC_REF_PATH.exists():
        return None
    data = np.fromfile(str(_STATIC_REF_PATH), dtype=np.uint8)
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


@lru_cache(maxsize=256)
def static_empty_roi(image_shape: tuple[int, int], box: tuple[int, int, int, int]) -> np.ndarray | None:
    ref = load_static_ref()
    if ref is None:
        return None
    h, w = image_shape[:2]
    sx = (w - 2) / 1366.0
    sy = (h - 32) / 768.0
    px = max(0, int(round((box[0] - 1) * sx + 1)))
    py = max(0, int(round((box[1] - 31) * sy + 31)))
    px1 = min(w, int(round((box[2] - 1) * sx + 1)))
    py1 = min(h, int(round((box[3] - 31) * sy + 31)))
    tw, th = max(0, px1 - px), max(0, py1 - py)
    if tw <= 0 or th <= 0:
        return None
    ref_crop = crop_native(ref, box)
    if not ref_crop.size:
        return None
    if ref_crop.shape[:2] == (th, tw):
        return ref_crop
    return cv2.resize(ref_crop, (tw, th), interpolation=cv2.INTER_AREA)


def reset_dynamic_empty_ref() -> None:
    with _lock:
        _dynamic_full_refs.clear()
        _dynamic_roi_refs.clear()
    _frame_meta_cache.update(id=None, shape=None, sig=None, palette=None, is_default=None)


def set_dynamic_empty_roi(image_shape: tuple[int, int], box: tuple[int, int, int, int], crop: np.ndarray) -> None:
    if crop is None or not crop.size:
        return
    with _lock:
        _dynamic_roi_refs[(image_shape[:2], tuple(box))] = crop.copy()


def set_dynamic_empty_frame(image: np.ndarray) -> None:
    if image is None or not image.size:
        return
    shape = image.shape[:2]
    with _lock:
        _dynamic_full_refs[shape] = image.copy()
        # Clear stale per-ROI entries for this shape so fresh full-frame crops take effect.
        for k in [k for k in _dynamic_roi_refs if k[0] == shape]:
            del _dynamic_roi_refs[k]


def get_empty_roi(
    image: np.ndarray,
    box: tuple[int, int, int, int],
    override_map: dict | None = None,
) -> np.ndarray | None:
    shape = image.shape[:2]
    box_t = tuple(box)
    key = (shape, box_t)
    if override_map is not None and key in override_map:
        return override_map[key]
    with _lock:
        if key in _dynamic_roi_refs:
            return _dynamic_roi_refs[key]
        # Sub-ROI lookup inside any cached per-seat dynamic ROI that fully covers `box_t`.
        sub_match = None
        for (c_shape, c_box), c_crop in _dynamic_roi_refs.items():
            if c_shape == shape and c_box[0] <= box_t[0] and c_box[1] <= box_t[1] and c_box[2] >= box_t[2] and c_box[3] >= box_t[3]:
                sub_match = (c_box, c_crop)
                break
        dyn = _dynamic_full_refs.get(shape)
    if sub_match is not None:
        c_box, c_crop = sub_match
        cx0, cy0, _, _ = pixel_box(image, c_box)
        qx0, qy0, qx1, qy1 = pixel_box(image, box_t)
        rx0, ry0 = qx0 - cx0, qy0 - cy0
        rx1, ry1 = qx1 - cx0, qy1 - cy0
        if rx0 >= 0 and ry0 >= 0 and rx1 <= c_crop.shape[1] and ry1 <= c_crop.shape[0] and rx1 > rx0 and ry1 > ry0:
            return c_crop[ry0:ry1, rx0:rx1]
    if dyn is not None:
        crop = crop_native(dyn, box_t)
        if crop.size:
            return crop
    return static_empty_roi(shape, box_t)


def non_table_mask(
    crop: np.ndarray,
    ref_crop: np.ndarray,
    sx: float,
    sy: float,
    *,
    thresh: int = DIFF_PIXEL_THRESH,
    open_size: int = 2,
) -> np.ndarray:
    diff = np.max(cv2.absdiff(crop, ref_crop), axis=2)
    mask = (diff >= thresh).astype(np.uint8) * 255
    if open_size > 1:
        kw = max(1, round(open_size * sx))
        kh = max(1, round(open_size * sy))
        if kw > 1 or kh > 1:
            mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((kh, kw), np.uint8))
    return mask


def is_divergent_from_ref(crop: np.ndarray, ref_crop: np.ndarray | None) -> bool:
    if crop is None or not crop.size:
        return False
    if ref_crop is None or ref_crop.shape != crop.shape:
        return True
    diff = np.max(cv2.absdiff(crop, ref_crop), axis=2)
    return float(np.mean(diff)) > 16.0 or float(np.mean(diff >= DIFF_PIXEL_THRESH)) > 0.12


def is_clean_empty_crop(
    crop: np.ndarray,
    image: np.ndarray,
    *,
    max_non_table_ratio: float = 0.03,
) -> bool:
    """Reject empty-table candidates contaminated by an animated arm, sleeve, effect, or unread tile."""
    if crop is None or not crop.size or image is None or not image.size:
        return False
    return float(np.mean(~table_pixel_mask(crop, image))) < max_non_table_ratio


def maybe_discover_non_default_tabletop(
    image: np.ndarray,
    empty_seat_boxes: dict[str, tuple[int, int, int, int]],
) -> bool:
    """Detect a non-default tabletop skin on opening frames without polluting occupied seats.

    `empty_seat_boxes` maps each seat whose ArUco decode found 0 tiles and 0 rejected tiles
    to its reference ROI box. Every candidate crop must pass `is_clean_empty_crop` so an
    animated hand/arm reaching across an empty river can never poison the empty-table ref.
    Never mixes static-ref vs dynamic-ref divergence to overwrite an existing clean ref.
    """
    if image is None or not image.size or not empty_seat_boxes:
        return False
    shape = image.shape[:2]
    clean_crops: dict[tuple[int, int, int, int], np.ndarray] = {}
    divergent_static: list[tuple[int, int, int, int]] = []
    divergent_dynamic: list[tuple[int, int, int, int]] = []
    has_any_dyn = False
    with _lock:
        has_any_dyn = shape in _dynamic_full_refs or any(k[0] == shape for k in _dynamic_roi_refs)
    for box in empty_seat_boxes.values():
        box_t = tuple(box)
        crop = crop_native(image, box_t)
        if not crop.size or not is_clean_empty_crop(crop, image):
            continue
        clean_crops[box_t] = crop
        cur_ref = get_empty_roi(image, box_t)
        if is_divergent_from_ref(crop, cur_ref):
            if has_dynamic_empty_roi(image, box_t):
                divergent_dynamic.append(box_t)
            else:
                divergent_static.append(box_t)
    # Case 1: Genuine skin switch across >=2 seats that already had dynamic refs, or initial
    # non-default tabletop discovery across >=2 clean empty seats without dynamic refs.
    if len(divergent_dynamic) >= 2 or len(divergent_static) >= 2:
        if len(clean_crops) >= 4:
            set_dynamic_empty_frame(image)
        else:
            targets = clean_crops.keys() if len(divergent_dynamic) >= 2 else divergent_static
            for box_t in targets:
                set_dynamic_empty_roi(shape, box_t, clean_crops[box_t])
        return True
    # Case 2: Non-default tabletop already active on other seats; adopt newly empty clean seat(s)
    # without touching or overwriting any already-registered dynamic seat ref.
    if has_any_dyn and divergent_static:
        for box_t in divergent_static:
            set_dynamic_empty_roi(shape, box_t, clean_crops[box_t])
        return True
    return False


# Safe tabletop sample patches (outside opponent hands/avatars/nameplates/dora/center) used as fallback
# when no dynamic empty river ROI has been registered yet.
_TABLE_SAMPLE_BOXES = (
    (360, 125, 455, 200),
    (820, 130, 900, 195),
    (385, 470, 475, 545),
    (950, 430, 1045, 495),
)


def _extract_table_palette_lab(samples_bgr: list[np.ndarray], max_colors: int = 12) -> np.ndarray | None:
    flats = []
    for s in samples_bgr:
        if s is None or not s.size:
            continue
        h, w = s.shape[:2]
        step_y = max(1, h // 24)
        step_x = max(1, w // 24)
        sub = s[::step_y, ::step_x]
        if sub.size:
            lab = cv2.cvtColor(sub, cv2.COLOR_BGR2LAB).reshape(-1, 3).astype(np.float32)
            flats.append(lab)
    if not flats:
        return None
    # Reject outlier patches covered by an animated arm/sleeve/effect when >=3 patches exist.
    if len(flats) >= 3:
        means = np.asarray([f.mean(axis=0) for f in flats], dtype=np.float32)
        med = np.median(means, axis=0)
        dists = np.linalg.norm(means - med, axis=1)
        clean = [f for f, d in zip(flats, dists) if d <= 18.0]
        if clean:
            flats = clean
    flat = np.concatenate(flats, axis=0)
    if len(flat) == 0:
        return None
    q = np.floor(flat / 12.0).astype(np.int32)
    keys = q[:, 0] * 10000 + q[:, 1] * 100 + q[:, 2]
    _, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
    order = np.argsort(-counts)
    min_count = max(2, int(len(flat) * 0.015))
    palette = []
    for idx in order:
        if counts[idx] < min_count and len(palette) >= 2:
            break
        palette.append(flat[inv == idx].mean(axis=0))
        if len(palette) >= max_colors:
            break
    if not palette:
        palette.append(flat.mean(axis=0))
    return np.asarray(palette, dtype=np.float32)


_frame_meta_cache: dict = {'id': None, 'shape': None, 'sig': None, 'palette': None, 'is_default': None}


def _image_sig(image: np.ndarray) -> bytes:
    """Ultra-fast (<0.01ms) pixel signature to prevent Python id(image) reuse false cache hits."""
    h, w = image.shape[:2]
    return bytes((
        int(image[h // 4, w // 4, 0]), int(image[h // 4, w // 4, 1]), int(image[h // 4, w // 4, 2]),
        int(image[h // 4, 3 * w // 4, 0]), int(image[h // 4, 3 * w // 4, 1]), int(image[h // 4, 3 * w // 4, 2]),
        int(image[3 * h // 4, w // 4, 0]), int(image[3 * h // 4, w // 4, 1]), int(image[3 * h // 4, w // 4, 2]),
        int(image[3 * h // 4, 3 * w // 4, 0]), int(image[3 * h // 4, 3 * w // 4, 1]), int(image[3 * h // 4, 3 * w // 4, 2]),
    ))


def sample_table_palette_lab(image: np.ndarray | None) -> np.ndarray | None:
    """Return representative Lab colors for the current tabletop (supports any table skin)."""
    img_sig = None
    if image is not None and image.size:
        img_id = id(image)
        img_sig = _image_sig(image)
        if _frame_meta_cache['id'] == img_id and _frame_meta_cache['shape'] == image.shape and _frame_meta_cache['sig'] == img_sig and _frame_meta_cache['palette'] is not None:
            return _frame_meta_cache['palette']
    samples: list[np.ndarray] = []
    shape = image.shape[:2] if (image is not None and image.size) else None
    if shape is not None:
        with _lock:
            for (c_shape, _), c_crop in _dynamic_roi_refs.items():
                if c_shape == shape and c_crop.size:
                    samples.append(c_crop)
            dyn = _dynamic_full_refs.get(shape)
        if not samples and dyn is not None:
            for box in _TABLE_SAMPLE_BOXES:
                c = crop_native(dyn, box)
                if c.size:
                    samples.append(c)
        if not samples:
            # No dynamic empty ref yet: sample safe tabletop patches directly from current frame.
            for box in _TABLE_SAMPLE_BOXES:
                c = crop_native(image, box)
                if c.size:
                    samples.append(c)
    if not samples:
        ref = load_static_ref()
        if ref is not None:
            for box in _TABLE_SAMPLE_BOXES:
                c = crop_native(ref, box)
                if c.size:
                    samples.append(c)
    pal = _extract_table_palette_lab(samples)
    if image is not None and image.size:
        img_id = id(image)
        if _frame_meta_cache['id'] != img_id or _frame_meta_cache['shape'] != image.shape or _frame_meta_cache['sig'] != img_sig:
            _frame_meta_cache.update(id=img_id, shape=image.shape, sig=img_sig, palette=pal, is_default=None)
        else:
            _frame_meta_cache['palette'] = pal
    return pal


def table_pixel_mask(
    bgr_pixels: np.ndarray,
    image: np.ndarray | None = None,
    *,
    table_palette_lab: np.ndarray | None = None,
    lab_tol: float = 24.0,
) -> np.ndarray:
    """Return boolean mask of pixels matching the current tabletop color palette.

    Works on default blue, grey, green, light, and patterned tabletops without
    hardcoded blue-table BGR formulas.
    """
    if bgr_pixels is None or not bgr_pixels.size:
        return np.zeros((0, 0), dtype=bool)
    pal = table_palette_lab if table_palette_lab is not None else sample_table_palette_lab(image)
    if pal is None or len(pal) == 0:
        # Ultra-safe fallback if neither current frame nor static ref is available.
        f = bgr_pixels.astype(np.float32)
        b, g, r = f[:, :, 0], f[:, :, 1], f[:, :, 2]
        return (b > r * 1.3) & (b > g * 1.08) & (g > r * 1.05) & (b > 35)
    lab = cv2.cvtColor(bgr_pixels, cv2.COLOR_BGR2LAB)
    # Full native resolution (no downsampling): vectorized int16 distance is ~3x faster than float32 loop.
    l_ch = lab[:, :, 0].astype(np.int16)
    a_ch = lab[:, :, 1].astype(np.int16)
    b_ch = lab[:, :, 2].astype(np.int16)
    tol2 = int(round(lab_tol * lab_tol))
    out = np.zeros(lab.shape[:2], dtype=bool)
    for pl, pa, pb in pal:
        dl = ((l_ch - int(round(pl))) * 11) >> 4  # ~0.6875 / 0.55 weighting in integer math
        da = a_ch - int(round(pa))
        db = b_ch - int(round(pb))
        out |= (dl * dl + da * da + db * db) <= tol2
    return out


def has_dynamic_empty_roi(image: np.ndarray, box: tuple[int, int, int, int]) -> bool:
    shape = image.shape[:2]
    box_t = tuple(box)
    with _lock:
        if (shape, box_t) in _dynamic_roi_refs or shape in _dynamic_full_refs:
            return True
        bx0, by0, bx1, by1 = box_t
        for (c_shape, c_box) in _dynamic_roi_refs:
            if c_shape == shape and c_box[0] <= bx0 and c_box[1] <= by0 and c_box[2] >= bx1 and c_box[3] >= by1:
                return True
    return False


def is_default_tabletop(image: np.ndarray) -> bool:
    """Return True if the current frame's safe tabletop patches match the static blue reference."""
    if image is None or not image.size:
        return True
    img_id = id(image)
    img_sig = _image_sig(image)
    if _frame_meta_cache['id'] == img_id and _frame_meta_cache['shape'] == image.shape and _frame_meta_cache['sig'] == img_sig and _frame_meta_cache['is_default'] is not None:
        return _frame_meta_cache['is_default']
    ref = load_static_ref()
    if ref is None:
        return False
    diffs = []
    for box in _TABLE_SAMPLE_BOXES:
        c = crop_native(image, box)
        r = static_empty_roi(image.shape[:2], box)
        if c.size and r is not None and c.shape == r.shape:
            diffs.append(float(np.mean(np.max(cv2.absdiff(c, r), axis=2))))
    res = True if not diffs else (float(np.median(diffs)) <= 22.0)
    if _frame_meta_cache['id'] != img_id or _frame_meta_cache['shape'] != image.shape or _frame_meta_cache['sig'] != img_sig:
        _frame_meta_cache.update(id=img_id, shape=image.shape, sig=img_sig, palette=None, is_default=res)
    else:
        _frame_meta_cache['is_default'] = res
    return res
