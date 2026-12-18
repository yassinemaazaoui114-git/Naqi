"""Test of the "graphics card busy" warning (ROADMAP T14.3) through the real engine server. Starts server.py like
Electron does, then:
1. a free card: the 5 min sample cleans as before (time and peak VRAM printed, SPEC R23: about 7x, 3.1 to 3.5 GB);
2. a test program fills the card's memory: a "sound" job and a "Clean and play" are refused with the plain-words
   warning naming that program, nothing is made (no library row, no file);
3. the same with the filler running as "server.py" (looks like another dev Naqi): the warning says to quit it;
4. the filler gone: the 30 s sample cleans again at once.
Needs samples/narration_over_music.mp3 and samples/narration_30s.mp3 (as engine/test_jobs.py). GPU, about 2 min.
Run: py -3.12 engine/test_gpu_busy.py   (exit code 0 when all checks pass)
"""
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLES = os.path.join(os.path.dirname(HERE), "samples")
SHORT = os.path.join(SAMPLES, "narration_30s.mp3")
LONG = os.path.join(SAMPLES, "narration_over_music.mp3")
TOKEN = secrets.token_hex(32)
TMP = tempfile.mkdtemp(prefix="naqie-t14.3-")
LEAVE_FREE_MB = 1200   # the filler leaves this much of the card free: less than a cleaning needs
FILLER = r'''
import sys, time, torch
keep = []
while torch.cuda.mem_get_info()[0] > %d * 2**20 + 256 * 2**20:
    keep.append(torch.empty(256 * 2**20, dtype=torch.uint8, device="cuda"))
free, total = torch.cuda.mem_get_info()
print(f"{free / 2**20:.0f} {total / 2**20:.0f}", flush=True)
sys.stdin.readline()
''' % LEAVE_FREE_MB
failed = 0
events = []
state = {}


def check(name, ok, detail=""):
    global failed
    failed += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""), flush=True)


def call(path, body=None):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method="POST" if body is not None else "GET",
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, json.load(res)
    except urllib.error.HTTPError as e:
        return e.code, json.load(e)


def listen():
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{port}/events", headers={"Authorization": "Bearer " + TOKEN})
        event = None
        with urllib.request.urlopen(req) as res:
            for line in res:
                line = line.decode().rstrip("\n")
                if line.startswith("event: "):
                    event = line[7:]
                elif line.startswith("data: "):
                    data = json.loads(line[6:])
                    if event == "job":
                        events.append(data)
                    elif event == "state":
                        state.update(data)
    except OSError:
        pass


def wait_end(job_id, limit_s):
    end = time.time() + limit_s
    while time.time() < end:
        last = [e for e in events if e["id"] == job_id]
        if last and last[-1]["state"] != "running":
            return last[-1]
        time.sleep(0.1)
    return {"state": "timeout"}


def numbers(job):
    n = job.get("numbers") or {}
    return (f"{n.get('duration_s', 0):.1f} s of sound in {n.get('seconds', 0):.1f} s = {n.get('speed_x', 0):.1f}x "
            f"realtime, {n.get('device')}, peak VRAM {n.get('peak_vram_mb', 0) / 1024:.2f} GB")


def fill(script_name):
    """Start the filler (a python program holding most of the card) as `script_name`; returns it once it holds."""
    folder = os.path.join(TMP, "filler-" + script_name.split(".")[0])
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, script_name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(FILLER)
    p = subprocess.Popen([sys.executable, path], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    free, total = p.stdout.readline().split()
    print(f"     filler {script_name} holds the card: {free} of {total} MB free", flush=True)
    return p


def unfill(p):
    try:
        p.stdin.write("\n")
        p.stdin.flush()
        p.wait(10)
    except Exception:
        p.kill()


def timed_start(spec):
    t = time.perf_counter()
    code, body = call("/jobs", spec)
    return code, body, (time.perf_counter() - t) * 1000


for f in (SHORT, LONG):
    if not os.path.isfile(f):
        sys.exit(f"Missing sample: {f}")

env = dict(os.environ, NAQI_TOKEN=TOKEN, NAQI_PARENT_PID=str(os.getpid()), NAQIE_DATA=TMP, PYTHONIOENCODING="utf-8")
server = subprocess.Popen([sys.executable, "-u", os.path.join(HERE, "server.py")], cwd=HERE, env=env,
                          stdout=subprocess.PIPE, text=True)
filler = None
try:
    port = json.loads(server.stdout.readline())["port"]
    threading.Thread(target=listen, daemon=True).start()
    t0 = time.time()
    while not state.get("models") and state.get("state") != "error" and time.time() - t0 < 120:
        time.sleep(0.1)
    check("engine ready with the models loaded", state.get("models") is True, f"{time.time() - t0:.1f} s")

    # 1. A free card: nothing changes
    dst = os.path.join(TMP, "long.mp3")
    code, job, ms = timed_start({"kind": "file", "src": LONG, "dst": dst})
    check("free card: the 5 min job starts", code == 200, f"{code}, answered in {ms:.0f} ms")
    end = wait_end(job.get("id"), 300)
    check("free card: the 5 min job finishes", end["state"] == "done", numbers(end))

    # 2. The card filled by another program
    filler = fill("vram_filler.py")
    wav = os.path.join(TMP, "item", "cleaned.wav")
    code, body, ms = timed_start({"kind": "sound", "src": SHORT, "wav": wav})
    text = body.get("error", "")
    print(f"     warning ({ms:.0f} ms): {text}", flush=True)
    check("busy card: the sound job is refused", code == 409 and "Graphics card busy" in text, f"{code}")
    check("busy card: the warning names the program", "python" in text.lower(), text)
    check("busy card: nothing was made", not os.path.exists(os.path.dirname(wav)))
    code, body, _ = timed_start({"kind": "play", "source": SHORT})
    check("busy card: Clean and play is refused the same way", code == 409 and "Graphics card busy" in body.get("error", ""), f"{code}")
    code, lib = call("/library")
    check("busy card: no library row", code == 200 and not lib.get("items"), f"{len(lib.get('items') or [])} items")
    unfill(filler)

    # 3. Filled by something that looks like another (dev) Naqi
    filler = fill("server.py")
    code, body, _ = timed_start({"kind": "sound", "src": SHORT, "wav": wav})
    text = body.get("error", "")
    print(f"     warning: {text}", flush=True)
    check("another Naqi is named and the warning says to quit it",
          code == 409 and "another Naqi" in text and "Quit the other Naqi" in text, f"{code}")
    unfill(filler)
    filler = None

    # 4. The card free again
    time.sleep(1)
    code, job, ms = timed_start({"kind": "sound", "src": SHORT, "wav": wav})
    check("free again: the job starts", code == 200, f"{code} {job.get('error', '')}, answered in {ms:.0f} ms")
    end = wait_end(job.get("id"), 120)
    check("free again: the job finishes", end["state"] == "done", numbers(end))
finally:
    if filler:
        filler.kill()
    try:
        call("/shutdown", {})
    except Exception:
        pass
    try:
        server.wait(10)
    except subprocess.TimeoutExpired:
        server.kill()
    shutil.rmtree(TMP, ignore_errors=True)

print("ALL PASS" if not failed else f"{failed} FAILED")
sys.exit(1 if failed else 0)
