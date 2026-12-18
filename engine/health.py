"""Health check (ROADMAP T14.4, SPEC R58): the parts Naqi needs to open links and clean, each checked on its own and
said in plain words, with what to do when one is wrong. The Settings page asks for them one at a time
(POST /health/check {"part", "save"}), in the order a video goes through Naqi, so its rows tick as they finish.
Each answer: {"part", "state": "ok" | "warn" | "bad", "say": the result, "todo": what to do (only when not ok),
"fix": a button Naqi can act on ("solver": download the YouTube solver again, "keep": keep fewer cleaned sounds)
or None, "facts": short plain lines for Copy details}. "warn" = Naqi still works, but less well; "bad" = something
Naqi needs is broken. A check never raises: an unexpected error becomes a "bad" answer naming it.
"""
import hashlib
import importlib
import os
import shutil
import subprocess
import sys
import time

import files
import ytdlp_update

PARTS = ("ytdlp", "solver", "ffmpeg", "gpu", "models", "space")
INSTALLED = getattr(sys, "frozen", False)
AGAIN = "Install Naqi again from its installer (it installs over this one). Your library, slips and settings stay."

# The two model files as they came (SHA-256 of the files in Naqi-data\models and in the installed app, 2026-12-18)
MODEL_SHA = {"MelBandRoformer.ckpt": "87201f4d31afb5bc79993230fc49446918425574db48c01c405e44f365c7559e",
             "bandit_v2_multi.ckpt": "abcfccf65446752a057f4a302c941479a54b7560ebf8d7bca039d2ea98e64cfc"}
_sums = {}   # path -> (size, mtime, sha): a file checked once is not read again until it changes

# Free space: an hour of video takes about 1 GB while it is cleaned (its cleaned WAV is ~0.64 GB, plus the sound kept
# before cleaning and a picture copy for odd formats)
LOW_GB = 2.0
VERY_LOW_GB = 0.5


def _answer(part, state, say, todo=None, fix=None, facts=()):
    return {"part": part, "state": state, "say": say, "todo": todo, "fix": fix, "facts": list(facts)}


def check(part, save=None, *, gpu=None, models_loaded=False, cpu_chosen=False, free=None):
    """One part. save: the Save to folder (its drive is checked too); gpu: the engine's /gpu facts;
    free(path) -> bytes free (shutil.disk_usage unless given)."""
    try:
        if part == "ytdlp":
            return _ytdlp()
        if part == "solver":
            return _solver()
        if part == "ffmpeg":
            return _ffmpeg()
        if part == "gpu":
            return _gpu(gpu or {}, cpu_chosen)
        if part == "models":
            return _models(models_loaded)
        if part == "space":
            return _space(save, free or (lambda p: shutil.disk_usage(p).free))
        raise ValueError(f"no part named {part!r}")
    except ValueError:
        raise
    except Exception as e:   # never a crash: the row says what went wrong
        return _answer(part, "bad", "Could not be checked.", "Copy details and send them, so it can be looked at.",
                       facts=[f"{type(e).__name__}: {e}"])


# ---------- yt-dlp: reads video links ----------
def _ytdlp():
    ytdlp_update.use_newest()   # as the engine does at start (the test calls the checks directly)
    try:
        version = importlib.import_module("yt_dlp").version.__version__
    except Exception as e:
        return _answer("ytdlp", "bad", "yt-dlp does not load, so links cannot be opened.", AGAIN,
                       facts=[f"import yt_dlp: {type(e).__name__}: {e}"])
    checked = ytdlp_update._read_state().get("checked")
    if not checked:
        when = "not looked for a newer one yet"
    else:
        days = int((time.time() - checked) // 86400)
        when = "looked for a newer one today" if days == 0 else "looked for a newer one yesterday" if days == 1 \
            else f"looked for a newer one {days} days ago"
    where = "downloaded by Naqi" if ytdlp_update._info.get("path") else "the one that came with Naqi"
    return _answer("ytdlp", "ok", f"yt-dlp {version}, {when}", facts=[f"yt-dlp {version} ({where})"])


# ---------- YouTube's puzzle solver: yt-dlp-ejs and a JavaScript runtime (Deno) ----------
def _solver_version():
    """(the yt-dlp-ejs version found, the version the yt-dlp in use asks for); None when not there / not asked."""
    ytdlp_update.use_newest()
    importlib.import_module("yt_dlp")   # the yt-dlp in use decides where its solver is looked for
    try:
        wanted = importlib.import_module("yt_dlp.extractor.youtube.jsc._builtin.vendor").VERSION
    except Exception:
        wanted = None   # an older yt-dlp that has no solver at all
    importlib.invalidate_caches()
    try:
        module = importlib.import_module(ytdlp_update.SOLVER)
    except ImportError:
        return None, wanted
    return getattr(module, "version", None) or "unknown", wanted


def _minor(v):
    return ytdlp_update._ver(v)[:2]


def _solver():
    have, wanted = _solver_version()
    deno = shutil.which("deno")
    facts = [f"yt-dlp-ejs {have or 'missing'}, wanted {wanted or 'none'}", f"Deno {'found' if deno else 'missing'}"]
    can_fix = bool(ytdlp_update._info.get("path"))   # a yt-dlp Naqi downloaded: its solver can be downloaded again
    todo = "Naqi can download it again (about 1 MB)." if can_fix else AGAIN
    if wanted and not have:
        return _answer("solver", "warn", "Missing: YouTube links may not open.", todo, "solver" if can_fix else None, facts)
    if wanted and have != "unknown" and _minor(have) != _minor(wanted):
        return _answer("solver", "warn", f"Version {have}, but yt-dlp wants {wanted}: some YouTube videos may not "
                       "open or play only in part.", todo, "solver" if can_fix else None, facts)
    if not deno:
        return _answer("solver", "warn", "Deno is missing, so YouTube's puzzle cannot be solved: YouTube links may "
                       "not open.", AGAIN if INSTALLED else "Install Deno (winget install DenoLand.Deno), then start "
                       "Naqi again.", facts=facts)
    if not wanted:
        return _answer("solver", "ok", "Not needed by this yt-dlp", facts=facts)
    return _answer("solver", "ok", f"yt-dlp-ejs {have} with Deno: YouTube links open", facts=facts)


def fix_solver(idle=lambda: True):
    """Download the solver the yt-dlp in use asks for again: "ok" (in use now), "later" (after the cleaning or save
    that runs) or False (not possible: Naqi's own yt-dlp, or no internet)."""
    try:
        done = ytdlp_update.repair_solver(idle)
    except Exception:
        done = False   # no internet or PyPI not answering
    importlib.invalidate_caches()
    return done


# ---------- ffmpeg and ffprobe: read, cut and write sound and video ----------
def _ffmpeg():
    found = {name: shutil.which(name) for name in ("ffmpeg", "ffprobe")}
    missing = [name for name, path in found.items() if not path]
    todo = AGAIN if INSTALLED else "Install ffmpeg (winget install Gyan.FFmpeg) or put it back on the PATH, then " \
        "start Naqi again."
    if missing:
        return _answer("ffmpeg", "bad", f"{' and '.join(missing)} not found: Naqi cannot read files, clean or save "
                       "MP3 / MP4.", todo, facts=[f"{n}: {p or 'missing'}" for n, p in found.items()])
    try:
        out = subprocess.run([found["ffmpeg"], "-hide_banner", "-version"], capture_output=True, text=True,
                             timeout=15, creationflags=files.NOWIN)
        first = (out.stdout or "").splitlines()[0] if out.stdout else ""
        if out.returncode != 0 or not first.startswith("ffmpeg version"):
            raise RuntimeError(f"exit code {out.returncode}")
        subprocess.run([found["ffprobe"], "-hide_banner", "-version"], capture_output=True, timeout=15, check=True,
                       creationflags=files.NOWIN)
    except Exception as e:
        return _answer("ffmpeg", "bad", "ffmpeg is there but does not run: Naqi cannot read files, clean or save.",
                       todo, facts=[f"ffmpeg -version: {type(e).__name__}: {e}"])
    version = first.split()[2].split("-")[0]
    return _answer("ffmpeg", "ok", f"ffmpeg {version}, reads and writes MP3 and MP4", facts=[f"ffmpeg {version}"])


# ---------- The graphics card: name, driver, free memory ----------
def _smi():
    """[(name, driver, total MB, free MB)] from nvidia-smi, or [] when it is not there (no NVIDIA card or driver)."""
    exe = shutil.which("nvidia-smi") or os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32",
                                                     "nvidia-smi.exe")
    try:
        out = subprocess.run([exe, "--query-gpu=name,driver_version,memory.total,memory.free",
                              "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=15,
                             creationflags=files.NOWIN)
    except (OSError, subprocess.SubprocessError):
        return []
    cards = []
    for line in out.stdout.splitlines() if out.returncode == 0 else []:
        parts = [p.strip() for p in line.split(",")]
        if len(parts) == 4:
            try:
                cards.append((parts[0], parts[1], int(float(parts[2])), int(float(parts[3]))))
            except ValueError:
                pass
    return cards


def _gpu(gpu, cpu_chosen):
    cards = _smi()
    card = cards[0] if cards else None
    name = (card[0] if card else gpu.get("name") or "").replace("NVIDIA GeForce ", "")
    facts = [f"nvidia-smi: {', '.join(map(str, card)) if card else 'no card'}", f"engine: {gpu.get('device', 'not known')}"]
    if cpu_chosen:
        return _answer("gpu", "ok", f"CPU only, chosen in Settings{f' ({name} not used)' if name else ''}", facts=facts)
    try:
        import torch
        cuda = torch.cuda.is_available()
    except Exception as e:
        return _answer("gpu", "bad", "PyTorch does not load, so nothing can be cleaned.", AGAIN,
                       facts=facts + [f"import torch: {type(e).__name__}: {e}"])
    if not card and not cuda:
        return _answer("gpu", "warn", "No NVIDIA graphics card found: cleaning runs on the CPU, about 20 times slower.",
                       "Nothing to fix if this PC has no NVIDIA card. If it has one, install its driver from "
                       "nvidia.com or the NVIDIA app, then start Naqi again.", facts=facts)
    if not cuda:
        return _answer("gpu", "warn", f"{name} is there but Naqi cannot use it: cleaning runs on the CPU, about 20 "
                       "times slower.", "Update the NVIDIA driver (nvidia.com or the NVIDIA app), restart the PC, "
                       "then start Naqi again.", facts=facts)
    import gpu_busy
    busy = gpu_busy.check()
    driver = f", driver {card[1]}" if card else ""
    room = f", {card[3] / 1024:.1f} of {card[2] / 1024:.0f} GB free" if card else ""
    if busy:
        return _answer("gpu", "warn", busy, "Close the programs it names, then check again.", facts=facts)
    return _answer("gpu", "ok", f"{name}{driver}{room}", facts=facts)


# ---------- The two cleaning models: there and whole ----------
def _sha(path):
    st = os.stat(path)
    kept = _sums.get(path)
    if kept and kept[:2] == (st.st_size, st.st_mtime):
        return kept[2]
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(8 << 20), b""):
            h.update(block)
    _sums[path] = (st.st_size, st.st_mtime, h.hexdigest())
    return h.hexdigest()


def _models(loaded):
    import speech_only
    todo = AGAIN if INSTALLED else f"Copy the model files into {speech_only.DATA_MODELS_DIR}, then start Naqi again."
    size, facts, wrong, missing = 0, [], [], []
    for name in speech_only.MODEL_FILES.values():
        try:
            path = speech_only._model_file(name)
        except RuntimeError:
            missing.append(name)
            facts.append(f"{name}: missing")
            continue
        size += os.path.getsize(path)
        good = _sha(path) == MODEL_SHA.get(name)
        facts.append(f"{name}: {'whole' if good else 'changed or damaged'}")
        if not good:
            wrong.append(name)
    if missing:
        return _answer("models", "bad", f"{' and '.join(missing)} not found: nothing can be cleaned.", todo, facts=facts)
    if wrong:
        return _answer("models", "bad", f"{' and '.join(wrong)} {'is' if len(wrong) == 1 else 'are'} damaged: "
                       "cleaning may fail or sound wrong.", todo, facts=facts)
    return _answer("models", "ok", f"Both found and whole, {size / 2**30:.1f} GB{', loaded' if loaded else ''}",
                   facts=facts)


# ---------- Free space where Naqi keeps its sounds, and where it saves ----------
def _drive(path):
    return os.path.splitdrive(os.path.abspath(path))[0].upper() or path


def _space(save, free):
    places = [("its sounds", files.DATA_DIR)]
    if save:
        folder = save
        while folder and not os.path.isdir(folder):   # the folder may not exist yet: its drive still counts
            up = os.path.dirname(folder)
            folder = None if up == folder else up
        if folder and _drive(folder) != _drive(files.DATA_DIR):
            places.append(("your saves", folder))
    rows = [(what, _drive(path), free(path) / 2**30) for what, path in places]
    facts = [f"{d} {gb:.1f} GB free ({what})" for what, d, gb in rows]
    low = min(rows, key=lambda r: r[2])
    what, drive, gb = low
    if gb < LOW_GB:
        state = "bad" if gb < VERY_LOW_GB else "warn"
        keep = what == "its sounds"
        return _answer("space", state, f"Only {gb:.1f} GB free on {drive}{' (where Naqi keeps its sounds)' if keep else ' (where your saves go)'}"
                       ". An hour of video takes about 1 GB while it is cleaned.",
                       f"Free some space on {drive}" + (", or keep fewer cleaned sounds." if keep else
                                                         ", or choose another Save to folder."),
                       "keep" if keep else None, facts)
    if len(rows) == 1:
        where = "where Naqi keeps its sounds and your saves go" if save else "where Naqi keeps its sounds"
        return _answer("space", "ok", f"{rows[0][2]:.0f} GB free on {rows[0][1]}, {where}", facts=facts)
    return _answer("space", "ok", f"{rows[0][2]:.0f} GB free on {rows[0][1]} (its sounds), {rows[1][2]:.0f} GB on "
                   f"{rows[1][1]} (your saves)", facts=facts)
