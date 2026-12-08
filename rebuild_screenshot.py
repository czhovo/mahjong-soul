"""Permanent standalone pixels and recognition evidence for a rebuild trigger."""
from pathlib import Path
from screenshot_names import screenshot_time, rebuild_filename
import re
import cv2

DIRECTORY = Path(__file__).resolve().parent / 'saved-rebuild-screenshots'
MISSED_DIRECTORY = Path(__file__).resolve().parent / 'saved-missed-recognition-screenshots'

def save_rebuild(image, observation, captured_at, evidence, *, directory=None, account=None):
    if not re.fullmatch(r'[A-Za-z0-9_-]+', observation):
        raise ValueError('Invalid observation id')
    directory = DIRECTORY if directory is None else Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    destination = directory / rebuild_filename(screenshot_time(captured_at), account=account)
    if not destination.exists():
        ok, data = cv2.imencode('.png', image, [cv2.IMWRITE_PNG_COMPRESSION, 1])
        if not ok:
            raise ValueError('PNG encoding failed')
        temporary = destination.with_suffix('.png.tmp')
        temporary.write_bytes(data.tobytes())
        temporary.replace(destination)
    return str(destination)


def save_missed_recognition(image, observation, captured_at, tag='missed', *, directory=None, account=None):
    if not re.fullmatch(r'[A-Za-z0-9_-]+', observation):
        raise ValueError('Invalid observation id')
    safe_tag = re.sub(r'[^A-Za-z0-9_-]+', '_', str(tag or 'missed')).strip('_') or 'missed'
    directory = MISSED_DIRECTORY if directory is None else Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    base = rebuild_filename(screenshot_time(captured_at), account=account)
    name = re.sub(r'_局面重建\.png$', f'_{safe_tag}.png', base)
    if name == base:
        name = f'{Path(base).stem}_{safe_tag}.png'
    destination = directory / name
    if not destination.exists():
        ok, data = cv2.imencode('.png', image, [cv2.IMWRITE_PNG_COMPRESSION, 1])
        if not ok:
            raise ValueError('PNG encoding failed')
        temporary = destination.with_suffix('.png.tmp')
        temporary.write_bytes(data.tobytes())
        temporary.replace(destination)
    return str(destination)
