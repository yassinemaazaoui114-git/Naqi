"""Test of Jump anywhere (ROADMAP T13.11, SPEC R53) on clean_to_wav itself (GPU, about 5 min). The 5 min sample is
cleaned once in order (the reference), then with jumps the way the player sends them:
  A: after the first chunk, a jump to 3:30 (far ahead): it is clean after about one piece's time, the rest still cleans;
  B: a jump to 3:30, then back to 1:00 (the part from the start, with the gap after it): the gap is cleaned next;
  C: a jump to 4:50 (near the end), then one 20 s past the clean part (it just goes on);
  D: a jump while the first chunk is still cleaned (to 2:30);
  E: the 41 min sample (samples/long_41min.mp3): a jump to 20:00, then back to 1:00 while the part after 20:00 is
     still cleaned: the gap after the first part goes first, the far part is finished after it (no reference here).
Each one is compared with the reference: same length, every clean part ends up as one, no silent gap where the
reference has sound, no click at the joins (the biggest step between two samples near a join is no bigger than
the sound's own steps), and the sound is nearly the same (the joins move the blocks, so the models see other
neighbours: the difference is measured, and must stay far under the sound).
Run: py -3.12 engine/test_jump.py   (exit code 0 when all checks pass; numbers in test_out/t13.11/jump.json)
"""
import json
import os
import sys
import tempfile
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import speech_only  # noqa: E402

ROOT = os.path.dirname(HERE)
SAMPLE = os.path.join(ROOT, "samples", "narration_over_music.mp3")
LONG = os.path.join(ROOT, "samples", "long_41min.mp3")
OUT = os.path.join(ROOT, "test_out", "t13.11")
SR = speech_only.SR
failed = 0
results = {}


def check(name, ok, detail=""):
    global failed
    failed += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""), flush=True)


def read(path):
    with open(path, "rb") as f:
        f.seek(44)
        return np.frombuffer(f.read(), dtype="<i2").reshape(-1, 2).astype(np.float32) / 32767


def compare_long(name, wav, numbers, st, joins):
    """The long sample, with no reference: length, one part, the GPU, clicks at the joins. Read through a memory map
    a few seconds at a time (the whole 41 min as floats would take 0.9 GB)."""
    x = np.memmap(wav, dtype="<i2", mode="r", offset=44).reshape(-1, 2)
    check(f"{name}: length", abs(len(x) / SR - numbers["duration_s"]) < 0.01, f"{len(x) / SR:.1f} s")
    check(f"{name}: on the GPU", numbers["device"] == "cuda", numbers["device"])
    final = st["log"][-1]["parts"]
    check(f"{name}: all clean at the end, one part", len(final) == 1 and final[0][0] == 0, str(final))
    step = lambda a, b: np.abs(np.diff(x[a:b].astype(np.float32) / 32767, axis=0)).max(axis=1)   # noqa: E731
    own = float(np.percentile(step(0, 300 * SR), 99.99))
    worst = max([float(step(max(0, round((j - 0.05) * SR)), round((j + 0.05) * SR)).max()) for j in joins] or [0.0])
    check(f"{name}: no click at the joins", worst <= max(own, 0.05), f"largest step {worst:.4f}, sound's own 99.99% {own:.4f}")
    results[name] = {"seconds": round(numbers["seconds"], 1), "speed_x": round(numbers["speed_x"], 2),
                     "peak_vram_mb": round(numbers["peak_vram_mb"]), "device": numbers["device"],
                     "join_step": round(worst, 4), "own_step": round(own, 4), "joins_s": joins, "log": st["log"]}
    del x


def clean(name, plan, src=SAMPLE):
    """Cleans the sample; plan(event, state) may ask for jumps: it returns seconds or None after each report."""
    wav = os.path.join(TMP, name + ".wav")
    st = {"jump": None, "n": 0, "log": [], "t0": time.perf_counter(), "parts": [], "front": 0}

    def wanted():
        return (st["n"], st["jump"]) if st["jump"] is not None else None

    def spans(parts, front):
        st["parts"], st["front"] = parts, front
        st["log"].append({"t": round(time.perf_counter() - st["t0"], 2), "parts": [[round(a, 2), round(b, 2)] for a, b in parts],
                          "front": round(front, 2)})

    def ready(seconds, plays):
        at = plan(st)
        if at is not None:
            st["n"] += 1
            st["jump"] = at
            st["log"].append({"t": round(time.perf_counter() - st["t0"], 2), "jump": at})

    numbers = speech_only.clean_to_wav(src, wav, ready=ready, wanted=wanted, spans=spans,
                                       progress=lambda f: plan(st, progress=f) if plan.__code__.co_argcount > 1 else None)
    return wav, numbers, st


def clean_at(log, at, after):
    """Seconds from the jump at `after` until a part holds `at` (+3 s to play)."""
    for e in log:
        if "parts" in e and e["t"] >= after and any(a <= at and at + 3 <= b for a, b in e["parts"]):
            return round(e["t"] - after, 1)
    return None


def compare(name, wav, ref, numbers, st, joins):
    """ref None: no reference (the long sample): length, one part, clicks only."""
    x = read(wav)
    r = read(ref) if ref else x
    check(f"{name}: same length", len(x) == len(r) and abs(len(x) / SR - numbers["duration_s"]) < 0.01, f"{len(x)} vs {len(r)} samples")
    check(f"{name}: on the GPU", numbers["device"] == "cuda", numbers["device"])
    n = min(len(x), len(r))
    x, r = x[:n], r[:n]
    final = st["log"][-1]["parts"]
    check(f"{name}: all clean at the end, one part", len(final) == 1 and final[0][0] == 0, str(final))
    # No silent gap where the reference has sound (10 ms frames)
    hop = 441
    fx = np.abs(x[: n // hop * hop]).reshape(-1, hop * 2).max(axis=1)
    fr = np.abs(r[: n // hop * hop]).reshape(-1, hop * 2).max(axis=1)
    lost = int(((fx == 0) & (fr > 0.01)).sum())
    if ref:
        check(f"{name}: no silent gap", lost <= 41, f"{lost * 10} ms silent where the reference is not (a mute moved: <= 0.41 s)")
    # Clicks: the biggest step between neighbouring samples within 50 ms of each join, against the sound's own
    d = np.abs(np.diff(x, axis=0)).max(axis=1)
    own = float(np.percentile(d, 99.99))
    worst = 0.0
    for j in joins:
        a, b = max(0, round((j - 0.05) * SR)), min(len(d), round((j + 0.05) * SR))
        worst = max(worst, float(d[a:b].max()), 0.0)
    check(f"{name}: no click at the joins", worst <= max(own, 0.05), f"largest step {worst:.4f}, sound's own 99.99% {own:.4f}")
    diff = x - r
    rms = lambda v: float(np.sqrt(np.mean(v.astype(np.float64) ** 2)))   # noqa: E731
    rel = 20 * np.log10(max(rms(diff), 1e-9) / max(rms(r), 1e-9))
    if ref:
        check(f"{name}: nearly the same sound as cleaned in order", rel < -20, f"difference {rel:.1f} dB under the sound")
    results[name] = {"seconds": round(numbers["seconds"], 1), "speed_x": round(numbers["speed_x"], 2),
                     "peak_vram_mb": round(numbers["peak_vram_mb"]), "muted_fraction": round(numbers["muted_fraction"], 4),
                     "device": numbers["device"], "diff_db": round(rel, 1), "join_step": round(worst, 4), "own_step": round(own, 4),
                     "joins_s": joins, "log": st["log"]}


def after_jump(log, n):
    """The first report after the n-th jump (not one sent at the same moment before it)."""
    jumps = [i for i, e in enumerate(log) if "jump" in e]
    if len(jumps) < n:
        return None
    return next((e for e in log[jumps[n - 1] + 1:] if "parts" in e), None)


def joins_of(st):
    """Where parts met (a part's start that is later merged)."""
    starts = set()
    for e in st["log"]:
        for a, b in e.get("parts", []):
            if a > 0:
                starts.add(round(a, 2))
    return sorted(starts)


def main():
    global TMP
    os.makedirs(OUT, exist_ok=True)
    TMP = tempfile.mkdtemp(prefix="naqie-jump-")
    speech_only.warm_up()

    ref, numbers, st = clean("ref", lambda st: None)
    results["ref"] = {"seconds": round(numbers["seconds"], 1), "speed_x": round(numbers["speed_x"], 2),
                      "peak_vram_mb": round(numbers["peak_vram_mb"]), "first_chunk_s": round(numbers["first_chunk_s"], 1),
                      "muted_fraction": round(numbers["muted_fraction"], 4)}
    print(f"reference: {numbers['seconds']:.1f} s, {numbers['speed_x']:.2f}x, first chunk {numbers['first_chunk_s']:.1f} s, "
          f"VRAM {numbers['peak_vram_mb']:.0f} MB", flush=True)
    piece = numbers["first_chunk_s"]

    # A: a jump far ahead after the first chunk
    def plan_a(st):
        if st["n"] == 0 and st["parts"] and st["parts"][0][1] >= 100:
            st["asked"] = time.perf_counter() - st["t0"]
            return 210.0
        return None
    wav, numbers, st = clean("A", plan_a)
    wait = clean_at(st["log"], 210, st["asked"])
    check("A: the jump spot is clean after about one piece's time", wait is not None and wait <= piece + 5,
          f"{wait} s after the jump; the first piece took {piece:.1f} s")
    order = [e["front"] for e in st["log"] if "front" in e]
    check("A: then the rest is cleaned (the end first, then the gap)", any(f > 290 for f in order), f"fronts {order}")
    compare("A", wav, ref, numbers, st, joins_of(st))

    # B: far ahead, then back to 1:00 once 3:30 is clean: the gap after the first part is cleaned next
    def plan_b(st):
        if st["n"] == 0 and st["parts"] and st["parts"][0][1] >= 100:
            return 210.0
        if st["n"] == 1 and any(a <= 210 < b for a, b in st["parts"]):
            st["back"] = time.perf_counter() - st["t0"]
            return 60.0
        return None
    wav, numbers, st = clean("B", plan_b)
    after = st.get("back")
    gap = None
    if after is not None:
        first = after_jump(st["log"], 2)
        gap = first and first["front"]
    check("B: back to 1:00: the gap after the first part is cleaned next", gap is not None and 100 <= gap <= 140, f"front {gap}")
    compare("B", wav, ref, numbers, st, joins_of(st))

    # C: near the end, then 20 s past the first part (no new place: the cleaning goes on)
    def plan_c(st):
        if st["n"] == 0 and st["parts"] and st["parts"][0][1] >= 100:
            return 290.0
        if st["n"] == 1 and any(a <= 290 < b for a, b in st["parts"]):
            return st["parts"][0][1] + 20
        return None
    wav, numbers, st = clean("C", plan_c)
    compare("C", wav, ref, numbers, st, joins_of(st))

    # D: a jump while the very first chunk is cleaned (its block is dropped)
    started = {}

    def plan_d(st, progress=None):
        if progress is not None:
            if st["n"] == 0 and progress > 0.05 and "at" not in started:
                started["at"] = time.perf_counter() - st["t0"]
                st["n"] = 1
                st["jump"] = 150.0
            return None
        return None
    wav, numbers, st = clean("D", plan_d)
    wait = clean_at(st["log"], 150, started.get("at", 0))
    check("D: a jump during the first chunk", wait is not None and wait <= piece + 8, f"{wait} s after the jump")
    compare("D", wav, ref, numbers, st, joins_of(st))

    # E: 41 min, far ahead, then back while the far part is still cleaned
    def plan_e(st):
        if st["n"] == 0 and st["parts"] and st["parts"][0][1] >= 100:
            st["asked"] = time.perf_counter() - st["t0"]
            return 1200.0
        if st["n"] == 1 and any(a <= 1200 and 1260 < b for a, b in st["parts"]):
            st["back"] = time.perf_counter() - st["t0"]
            return 60.0
        return None
    if os.path.isfile(LONG):
        wav, numbers, st = clean("E", plan_e, LONG)
        wait = clean_at(st["log"], 1200, st["asked"])
        check("E: 20:00 is clean after about one piece's time", wait is not None and wait <= piece + 8, f"{wait} s after the jump")
        after = st.get("back")
        first = after_jump(st["log"], 2)
        check("E: back to 1:00: the gap after the first part goes first", first is not None and 100 <= first["front"] <= 140,
              f"front {first and first['front']}")
        far = [e for e in st["log"] if "parts" in e and after is not None and e["t"] >= after and e["front"] > 1300]
        check("E: the far part is finished after the gap", bool(far), f"{len(far)} reports there")
        compare_long("E", wav, numbers, st, joins_of(st))
    else:
        print(f"SKIP E: {LONG} is missing (PROJECT_CONTEXT, speed self-test, says how to make it)")

    with open(os.path.join(OUT, "jump.json"), "w", encoding="utf-8") as f:
        json.dump(results, f, indent=1)
    print(f"{'ALL PASSED' if not failed else f'{failed} FAILED'}; numbers in test_out/t13.11/jump.json", flush=True)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
