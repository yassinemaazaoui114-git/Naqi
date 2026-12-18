"""Health check test (ROADMAP T14.4): every part on this PC as it is (each should be ok), then broken on purpose:
ffmpeg off the PATH, the YouTube solver removed and an old one, a nearly full and a full disk, a damaged and a missing
model file, CPU only. Prints each answer and its time. The solver part runs in a temporary data folder with a copy of
the downloaded yt-dlp (needs internet for "Get it again").
Run: py -3.12 -u engine/test_health.py"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
fails = []


def show(title, a, want=None, fix=None):
    ok = (want is None or a["state"] == want) and (fix is None or a["fix"] == fix)
    if not ok:
        fails.append(f"{title}: wanted {want}/{fix}, got {a['state']}/{a['fix']}")
    print(f"{'ok  ' if ok else 'FAIL'} {title:<34} {a['state']:<4} {a['say']}" + (f"\n{'':40}todo: {a['todo']}" if a["todo"] else ""))


def solver_child():
    """In a temporary data folder: the downloaded yt-dlp without its solver ('missing' when nothing else has one),
    then with an old one, then Get it again."""
    import importlib.abc
    import ytdlp_update
    import health
    hide = os.environ.get("NAQI_TEST_HIDE_SOLVER") == "1"
    if hide:   # stands for the installed app with its solver deleted: no yt_dlp_ejs anywhere
        class Block(importlib.abc.MetaPathFinder):
            def find_spec(self, name, path=None, target=None):
                if name.split(".")[0] == ytdlp_update.SOLVER and "yt-dlp" not in str(path or ""):
                    folder = ytdlp_update._info.get("path")
                    if not (folder and os.path.isdir(os.path.join(folder, ytdlp_update.SOLVER))):
                        raise ModuleNotFoundError(name)
                return None
        sys.meta_path.insert(0, Block())
    ytdlp_update.use_newest()
    out = {"before": health.check("solver")}
    if os.environ.get("NAQI_TEST_FIX") == "1":
        t = time.time()
        out["fixed"] = health.fix_solver()
        out["fix_s"] = round(time.time() - t, 1)
        out["after"] = health.check("solver")
    print("JSON" + json.dumps(out))


def child(env, extra=()):
    r = subprocess.run([sys.executable, "-u", __file__, "--solver", *extra], env={**os.environ, **env},
                       capture_output=True, text=True, timeout=180)
    line = next((l for l in r.stdout.splitlines() if l.startswith("JSON")), None)
    if not line:
        raise RuntimeError(r.stdout + r.stderr)
    return json.loads(line[4:])


def main():
    import health
    import speech_only

    print("== This PC, as it is ==")
    save = os.path.join(os.path.expanduser("~"), "Videos", "Naqi Downloads")
    for part in health.PARTS:
        t = time.time()
        a = health.check(part, save, gpu={"device": "cuda"}, models_loaded=False)
        show(f"{part} ({time.time() - t:.2f} s)", a)
    t = time.time()
    health.check("models")
    print(f"     models again (kept sums)           {time.time() - t:.2f} s")

    print("== Broken on purpose ==")
    path = os.environ["PATH"]
    os.environ["PATH"] = os.pathsep.join(p for p in path.split(os.pathsep)
                                         if not os.path.isfile(os.path.join(p, "ffmpeg.exe")))
    show("ffmpeg off the PATH", health.check("ffmpeg"), "bad")
    os.environ["PATH"] = path

    gb = 2**30
    show("1.2 GB free on the data drive", health.check("space", free=lambda p: 1.2 * gb), "warn", "keep")
    show("0.3 GB free on the data drive", health.check("space", free=lambda p: 0.3 * gb), "bad", "keep")
    other = "D:\\" if os.path.splitdrive(health.files.DATA_DIR)[0].upper() == "C:" else "C:\\"
    if os.path.isdir(other):
        show("saves on a full other drive", health.check("space", other, free=lambda p: (0.4 if p.upper().startswith(other[:2]) else 50) * gb), "bad", None)

    models = tempfile.mkdtemp(prefix="naqi-health-")
    kept = speech_only.MODELS_DIR, speech_only.DATA_MODELS_DIR
    try:
        speech_only.MODELS_DIR = speech_only.DATA_MODELS_DIR = models
        show("both models missing", health.check("models"), "bad")
        for name in speech_only.MODEL_FILES.values():
            with open(os.path.join(models, name), "wb") as f:
                f.write(b"not a model" * 1000)
        show("both models damaged", health.check("models"), "bad")
    finally:
        speech_only.MODELS_DIR, speech_only.DATA_MODELS_DIR = kept
        shutil.rmtree(models, ignore_errors=True)
    show("CPU only chosen", health.check("gpu", cpu_chosen=True), "ok")
    try:
        health.check("nothing")
        fails.append("an unknown part was not refused")
    except ValueError:
        print("ok   an unknown part is refused")

    print("== YouTube solver (temporary data folder) ==")
    import ytdlp_update
    version, folder = ytdlp_update._downloaded()
    data = tempfile.mkdtemp(prefix="naqie-health-")
    try:
        if not folder:
            print("     no downloaded yt-dlp on this PC: the solver part is skipped")
        else:
            copy = os.path.join(data, "yt-dlp", version)
            shutil.copytree(os.path.join(folder, "yt_dlp"), os.path.join(copy, "yt_dlp"))
            env = {"NAQIE_DATA": data}
            r = child({**env, "NAQI_TEST_HIDE_SOLVER": "1"})
            show("solver removed (none anywhere)", r["before"], "warn", "solver")
            r = child({**env, "NAQI_TEST_HIDE_SOLVER": "0", "NAQI_TEST_FIX": "1"})
            print(f"     (without hiding: {r['before']['say']})")
            print(f"     Get it again: {r['fixed']} in {r['fix_s']} s")
            show("after Get it again", r["after"], "ok")
            if not r["fixed"]:
                fails.append("Get it again did not work")
    finally:
        shutil.rmtree(data, ignore_errors=True)

    print("\n" + ("ALL PASSED" if not fails else "FAILED:\n  " + "\n  ".join(fails)))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    if "--solver" in sys.argv:
        solver_child()
    else:
        main()
