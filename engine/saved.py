"""Saved files (ROADMAP T14.5): every MP3 / MP4 Naqi saved, from the history rows. No UI code: the window gets plain
dicts for its "Saved files" page.

Where they come from:
  - a played item saved from the player (its row's `saved` lines, SPEC R21)
  - Home's saves (several files or a playlist, SPEC R14): the row's cleaned file is the saved file itself
Files that were moved or deleted stay in the list as gone (here = False), so nothing vanishes without a word.
A file's quality (720p, 192 kbps) is read once with ffprobe and remembered while the engine runs.
"""
import datetime
import json
import os
import re
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor

import history
from files import NOWIN

KINDS = (".mp3", ".mp4")
DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")   # Naqi's day folders (old SPEC R10)
KBPS = (128, 192, 320)                     # what Save offers; a probed bit rate is shown as the nearest one
_quality = {}                              # (path, size, mtime) -> "720p" / "192 kbps" / ""
_lock = threading.Lock()


def _probe(path):
    """'720p' for a video, '192 kbps' for a sound, 'Sound only' for an MP4 without a picture, '' when unreadable."""
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,height,bit_rate:format=bit_rate",
                              "-of", "json", path], capture_output=True, text=True, timeout=15,
                             stdin=subprocess.DEVNULL, creationflags=NOWIN)
        data = json.loads(out.stdout or "{}")
    except Exception:
        return ""
    streams = data.get("streams") or []
    pic = next((s for s in streams if s.get("codec_type") == "video" and s.get("height")), None)
    if path.lower().endswith(".mp4"):
        return f"{pic['height']}p" if pic else "Sound only"
    sound = next((s for s in streams if s.get("codec_type") == "audio"), {})
    rate = sound.get("bit_rate") or (data.get("format") or {}).get("bit_rate")
    try:
        kbps = int(rate) / 1000
    except (TypeError, ValueError):
        return ""
    return f"{min(KBPS, key=lambda k: abs(k - kbps))} kbps"


def _quality_of(path, size, mtime):
    key = (os.path.normcase(path), size, mtime)
    with _lock:
        if key in _quality:
            return _quality[key]
    q = _probe(path)
    with _lock:
        _quality[key] = q
    return q


def _day(path, when):
    """The day a file belongs to: its day folder's name, else the date it was written."""
    parent = os.path.basename(os.path.dirname(path))
    return parent if DAY.match(parent) else (when or "")[:10]


def _paths():
    """(path, history row) of every saved MP3 / MP4, each path once."""
    try:
        rows = history.recent_history(10**6)
    except Exception:
        return []
    found, seen = [], set()
    for r in rows:
        paths = [p for p in (r.get("saved") or "").split("\n") if p]
        if r.get("result") and not history.is_cache(r["result"]):
            paths.append(r["result"])   # a Home save: the cleaned file is the saved one
        for p in paths:
            key = os.path.normcase(os.path.normpath(p))
            if key in seen or not key.endswith(KINDS):
                continue
            seen.add(key)
            found.append((p, r))
    return found


def files():
    """Every saved MP3 / MP4, newest first: {path, name, fmt, title, row, here, size, when, day, folder, quality}.
    An unreadable history gives an empty list: the page is a help, never a reason for the window to fail."""
    out = []
    for p, r in _paths():
        try:
            st = os.stat(p)
            here, size = True, st.st_size
            when = datetime.datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")
            mtime = st.st_mtime
        except OSError:
            here, size, when, mtime = False, 0, r.get("added") or "", 0
        out.append({"path": p, "name": os.path.basename(p), "fmt": os.path.splitext(p)[1][1:].upper(),
                    "title": r.get("title") or "", "row": r["id"], "here": here, "size": size, "when": when,
                    "day": _day(p, when), "folder": os.path.dirname(p), "_m": mtime})
    present = [f for f in out if f["here"]]
    with ThreadPoolExecutor(max_workers=6) as pool:
        for f, q in zip(present, pool.map(lambda f: _quality_of(f["path"], f["size"], f["_m"]), present)):
            f["quality"] = q
    for f in out:
        f.setdefault("quality", "")
        del f["_m"]
    # Newest first by the day folder, then by time inside it (a gone file only has its row's time)
    out.sort(key=lambda f: (f["day"], f["when"]), reverse=True)
    return out


def is_saved(path):
    """Is `path` one of the saved files (the window opens only those)?"""
    key = os.path.normcase(os.path.normpath(path or ""))
    return os.path.isfile(path or "") and any(os.path.normcase(os.path.normpath(p)) == key for p, _ in _paths())
