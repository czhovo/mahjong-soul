"""Persistent multi-threaded fast thumbnail generator (PNG/JPG -> WebP) for UI galleries."""
from concurrent.futures import ThreadPoolExecutor
import json
import sys
from pathlib import Path
from threading import Lock
from PIL import Image

RESAMPLE = getattr(Image, 'Resampling', Image).BILINEAR
emit_lock = Lock()
pool = ThreadPoolExecutor(max_workers=4)


def emit(payload):
    line = json.dumps(payload, ensure_ascii=False)
    with emit_lock:
        print(line, flush=True)


def make_thumb(src_path: str, dst_path: str, max_width: int, quality: int):
    src = Path(src_path)
    dst = Path(dst_path)
    tmp = dst.with_name(dst.name + '.tmp')
    dst.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as im:
        has_alpha = im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info)
        work = im.convert('RGBA' if has_alpha else 'RGB')
        if work.width > max_width:
            ratio = max_width / float(work.width)
            new_h = max(1, int(round(work.height * ratio)))
            work = work.resize((max_width, new_h), RESAMPLE)
        # method=0 encodes WebP ~6x faster while keeping compact ~15-25KB thumbnails
        work.save(tmp, format='WEBP', quality=quality, method=0)
    tmp.replace(dst)


def handle_request(req):
    try:
        make_thumb(
            req['src'],
            req['dst'],
            int(req.get('maxWidth', 420)),
            int(req.get('quality', 78)),
        )
        emit({'id': req.get('id'), 'ok': True})
    except Exception as exc:
        emit({'id': req.get('id'), 'ok': False, 'error': str(exc)})


emit({'type': 'ready'})

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except Exception:
        continue
    pool.submit(handle_request, req)

pool.shutdown(wait=True)
