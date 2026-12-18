"""yt-dlp keeps itself up to date (ROADMAP T8.1, SPEC R24). Sites change how they serve their videos now and then,
and only a newer yt-dlp can read them again. The yt-dlp that comes with Naqi (the Python one here, frozen inside the
installed app later) is never changed: a newer copy is downloaded from PyPI (the one pure-Python wheel, checked
against the SHA-256 PyPI lists for it) into `<data folder>\\yt-dlp\\<version>` and put first on the import path.
- use_newest(): before yt_dlp is first imported, the newest good copy there wins if it is newer than Naqi's own.
- daily(idle): at engine start and every hour after (the engine can stay up for days in the tray): add a missing
  solver, look for a newer yt-dlp once a day; used at once if nothing is running (idle()), else at the next call.
- fresh(): a link failed because the site changed (downloads.site_changed): use a newer copy already downloaded, or
  look for one now (at most once every RECHECK_S). True = a newer yt-dlp is now in use, so the link is tried again.
A copy that does not import goes back to the one before and is never used again. Network trouble is silent.
Each copy brings the yt-dlp-ejs it asks for (YouTube's puzzle solver; 2026-12-18: yt-dlp 2026.12.12 wants 0.9.0, and
with the 0.8.0 that came with Naqi YouTube gave a Short only partly), unpacked next to it so it is found first; a copy
downloaded before this, without it, gets it at the next start."""
import hashlib
import importlib
import importlib.util
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile

import files

DIR = os.path.join(files.DATA_DIR, "yt-dlp")
STATE = os.path.join(DIR, "state.json")
PYPI = "https://pypi.org/pypi/yt-dlp/json"
PYPI_AT = "https://pypi.org/pypi/{}/{}/json"   # one version of a package
SOLVER = "yt_dlp_ejs"
DAILY_S = 24 * 3600     # look for a newer yt-dlp once a day...
RECHECK_S = 10 * 60     # ...and after a failure at most this often (several failing links ask PyPI once)
TIMEOUT_S = 20

_lock = threading.RLock()
_info = {"own": None, "active": None, "path": None, "asked": 0.0}   # own = the yt-dlp that comes with Naqi


def _ver(text):
    """'2026.10.26' or '2026.10.26.1' -> a tuple that compares in order."""
    return tuple(int(n) for n in re.findall(r"\d+", text or "0"))


def _read_state():
    try:
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _write_state(**change):
    state = {**_read_state(), **change}
    os.makedirs(DIR, exist_ok=True)
    tmp = STATE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f)
    os.replace(tmp, STATE)


def _own_version():
    """Version of the yt-dlp that comes with Naqi, read from its files without importing it."""
    spec = importlib.util.find_spec("yt_dlp")
    if not spec or not spec.origin:
        return None
    try:
        with open(os.path.join(os.path.dirname(spec.origin), "version.py"), encoding="utf-8") as f:
            m = re.search(r"__version__\s*=\s*['\"]([^'\"]+)", f.read())
        return m.group(1) if m else None
    except OSError:
        return None


def _downloaded():
    """The newest good downloaded copy: (version, folder), or (None, None)."""
    bad = set(_read_state().get("bad", []))
    try:
        names = [n for n in os.listdir(DIR) if re.fullmatch(r"[\d.]+", n) and n not in bad
                 and os.path.isfile(os.path.join(DIR, n, "yt_dlp", "__init__.py"))]
    except OSError:
        return None, None
    if not names:
        return None, None
    best = max(names, key=_ver)
    return best, os.path.join(DIR, best)


def use_newest():
    """Called before yt_dlp is first imported: the newest good downloaded copy goes first on the import path if it
    is newer than Naqi's own. Safe to call more than once."""
    with _lock:
        if _info["own"] is not None or "yt_dlp" in sys.modules:
            return
        _info["own"] = _info["active"] = _own_version() or "0"
        version, folder = _downloaded()
        if version and _ver(version) > _ver(_info["own"]):
            sys.path.insert(0, folder)
            _info.update(active=version, path=folder)


def version():
    """The yt-dlp version in use now."""
    use_newest()
    return _info["active"]


def _check():
    """Download a newer yt-dlp than the newest one there is, if PyPI has one. Returns its version or None."""
    _info["asked"] = time.time()
    meta = _pypi(PYPI)
    latest = meta["info"]["version"]
    have, _ = _downloaded()
    if _ver(latest) <= max(_ver(_info["own"]), _ver(have or "0")) or latest in _read_state().get("bad", []):
        return None
    os.makedirs(DIR, exist_ok=True)
    work = tempfile.mkdtemp(prefix="new-", dir=DIR)
    try:
        unpacked = os.path.join(work, "files")
        _unpack(meta, "yt_dlp", unpacked, work)
        _add_solver(meta, unpacked, work)
        os.replace(unpacked, os.path.join(DIR, latest))
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return latest


def _pypi(url):
    with urllib.request.urlopen(url, timeout=TIMEOUT_S) as r:
        return json.load(r)


def _unpack(meta, package, into, work):
    """Download the pure-Python wheel PyPI lists in meta, check its SHA-256 and unpack only `package`/ into `into`."""
    wheel = next(u for u in meta["urls"] if u["packagetype"] == "bdist_wheel" and u["filename"].endswith(
        "-py3-none-any.whl"))
    path = os.path.join(work, wheel["filename"])
    with urllib.request.urlopen(wheel["url"], timeout=TIMEOUT_S) as r, open(path, "wb") as f:
        shutil.copyfileobj(r, f)
    with open(path, "rb") as f:
        if hashlib.sha256(f.read()).hexdigest() != wheel["digests"]["sha256"]:
            raise ValueError(f"the downloaded {package} does not match PyPI's checksum")
    with zipfile.ZipFile(path) as z:
        z.extractall(into, [n for n in z.namelist() if n.startswith(package + "/")])


def _add_solver(meta, into, work):
    """Put the yt-dlp-ejs version yt-dlp's metadata pins ("yt-dlp-ejs==0.9.0") into `into`. None pinned: nothing."""
    pinned = next((m.group(1) for d in meta["info"].get("requires_dist") or []
                   if (m := re.match(r"yt-dlp-ejs\s*==\s*([\w.]+)", d))), None)
    if pinned:
        _unpack(_pypi(PYPI_AT.format("yt-dlp-ejs", pinned)), SOLVER, into, work)


def _repair():
    """The newest downloaded copy came without its solver (downloaded before 2026-12-18): add it. True if added."""
    version, folder = _downloaded()
    if not version or os.path.isdir(os.path.join(folder, SOLVER)):
        return False
    work = tempfile.mkdtemp(prefix="new-", dir=DIR)
    try:
        part = os.path.join(work, "files")
        _add_solver(_pypi(PYPI_AT.format("yt-dlp", version)), part, work)
        if not os.path.isdir(os.path.join(part, SOLVER)):
            return False
        os.replace(os.path.join(part, SOLVER), os.path.join(folder, SOLVER))
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return True


def repair_solver(idle=lambda: True):
    """The health check's "Get it again" (T14.4): download the solver the yt-dlp in use pins into its folder again
    (missing or the wrong version) and load them both again. Only for a yt-dlp Naqi downloaded (Naqi's own comes with
    its solver). "ok" = in use now; "later" = in place, used once nothing is cleaned or saved; False = not possible."""
    use_newest()
    with _lock:
        version, folder = _downloaded()
        if not folder or folder != _info["path"]:
            return False
        work = tempfile.mkdtemp(prefix="new-", dir=DIR)
        try:
            part = os.path.join(work, "files")
            _add_solver(_pypi(PYPI_AT.format("yt-dlp", version)), part, work)
            if not os.path.isdir(os.path.join(part, SOLVER)):
                return False
            old = os.path.join(work, "old")
            if os.path.isdir(os.path.join(folder, SOLVER)):
                os.replace(os.path.join(folder, SOLVER), old)
            os.replace(os.path.join(part, SOLVER), os.path.join(folder, SOLVER))
        finally:
            shutil.rmtree(work, ignore_errors=True)
        if not idle():
            return "later"
        return "ok" if _activate(again=True) else False


def _activate(again=False):
    """Use the newest downloaded copy now, in place of the yt-dlp loaded so far. False if there is none newer or
    it does not import (then the one before stays and that copy is marked bad). again: load the one in use once more
    (its solver was just added)."""
    version, folder = _downloaded()
    if not version or _ver(version) < _ver(_info["active"]) or (_ver(version) == _ver(_info["active"]) and not again):
        return False
    before = _info["path"]

    def load(path):
        for name in [n for n in sys.modules if n.split(".")[0] in ("yt_dlp", SOLVER)]:
            del sys.modules[name]
        if _info["path"] in sys.path:
            sys.path.remove(_info["path"])
        if path:
            sys.path.insert(0, path)
        _info["path"] = path
        importlib.invalidate_caches()
        module = importlib.import_module("yt_dlp")
        importlib.import_module("yt_dlp.postprocessor")
        downloads = sys.modules.get("downloads")
        if downloads:   # downloads.py holds yt_dlp at its top
            downloads.yt_dlp = module
            downloads.DownloadCancelled = module.utils.DownloadCancelled
        return module

    try:
        module = load(folder)
        if module.version.__version__ != version:
            raise ImportError(f"found {module.version.__version__}, not {version}")
    except Exception:
        _write_state(bad=sorted(set(_read_state().get("bad", [])) | {version}))
        load(before)
        return False
    _info["active"] = version
    for name in os.listdir(DIR):   # older downloaded copies are not needed any more
        if name != version and re.fullmatch(r"[\d.]+", name):
            shutil.rmtree(os.path.join(DIR, name), ignore_errors=True)
    return True


def fresh():
    """A link failed because the site changed. True when a newer yt-dlp is now in use (try the link again)."""
    use_newest()
    with _lock:
        if _activate():
            return True
        if time.time() - _info["asked"] < RECHECK_S:
            return False
        try:
            if not _check():
                return False
        except Exception:
            return False
        return _activate()


def daily(idle=lambda: True):
    """Called at engine start and then every hour while the engine runs (it can stay up for days in the tray, R44):
    a downloaded copy without its solver gets it, a newer yt-dlp is looked for once a day, and what was downloaded
    while something ran is used as soon as nothing does."""
    use_newest()
    with _lock:
        try:
            if _repair():
                _info["reload"] = True   # the solver is there: yt-dlp is loaded again to pick it up
        except Exception:
            pass
        if time.time() - _read_state().get("checked", 0) >= DAILY_S:
            try:
                _check()
                _write_state(checked=time.time())
            except Exception:
                pass
        if not idle():
            return   # a cleaning or save uses yt-dlp now: swapped at the next call
        if _activate():
            _info["reload"] = False
        elif _info.get("reload"):
            _activate(again=True)
            _info["reload"] = False
