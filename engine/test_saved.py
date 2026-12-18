"""Test of the saved files list (ROADMAP T14.5, saved.py): files saved from the player and from Home, from several
items, newest first, their quality and size, a deleted file kept as gone, caches and other kinds left out, each path
once, and the check the window's Open goes through. Real MP3 / MP4 files are made with ffmpeg (a few seconds).
Runs in a new temporary data folder (NAQIE_DATA), so the real Naqi-data is never touched.
Run: py -3.12 engine/test_saved.py   (prints each check, exit code 0 when all pass)
"""
import os
import subprocess
import sys
import tempfile
import time

TMP = tempfile.mkdtemp(prefix="naqie-saved-")
os.environ["NAQIE_DATA"] = os.path.join(TMP, "data")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import history   # noqa: E402  (after NAQIE_DATA is set)
import saved     # noqa: E402

failed = 0


def check(name, ok, detail=""):
    global failed
    failed += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))


def make(path, kind, kbps=192, height=720):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if kind == "mp3":
        args = ["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "libmp3lame", "-b:a", f"{kbps}k"]
    else:
        args = ["-f", "lavfi", "-i", f"color=c=green:s={height * 16 // 9 // 2 * 2}x{height}:d=2", "-f", "lavfi", "-i",
                "sine=duration=2", "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac"]
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args, path], check=True, stdin=subprocess.DEVNULL)
    return path


out = os.path.join(TMP, "Naqi Downloads")
day1, day2 = os.path.join(out, "2026-12-17"), os.path.join(out, "2026-12-18")

# A played item (cache) saved as MP4 720p and MP3 192 kbps
folder = history.new_history_folder()
cache = os.path.join(folder, history.CACHE_NAME)
open(cache, "wb").close()
goose = history.add_history("https://www.youtube.com/watch?v=goose", "The bar-headed goose", None, cache)
goose_mp4 = make(os.path.join(day2, "The bar-headed goose.mp4"), "mp4", height=720)
time.sleep(1.1)
goose_mp3 = make(os.path.join(day2, "The bar-headed goose.mp3"), "mp3", kbps=192)
history.add_saved(goose, goose_mp4)
history.add_saved(goose, goose_mp3)
history.add_saved(goose, goose_mp3)   # the same path twice: listed once
# Another played item saved yesterday as MP3 320 kbps, then that file deleted
folder2 = history.new_history_folder()
bunny = history.add_history("https://www.youtube.com/watch?v=bunny", "Big Buck Bunny", None, os.path.join(folder2, history.CACHE_NAME))
bunny_mp3 = make(os.path.join(day1, "Big Buck Bunny.mp3"), "mp3", kbps=320)
history.add_saved(bunny, bunny_mp3)
# Home's saves (several files): the cleaned file is the saved one, MP4 480p
home_mp4 = make(os.path.join(day1, "Friday talk.mp4"), "mp4", height=480)
history.add_history(r"C:\Users\x\Videos\Friday talk.avi", "Friday talk.avi", None, home_mp4)
# Not saved files: a played item never saved, and an old Home result of another kind
folder3 = history.new_history_folder()
history.add_history(r"C:\own.mp3", "own.mp3", None, os.path.join(folder3, history.CACHE_NAME))
odd = os.path.join(day1, "old.wav")
open(odd, "wb").close()
history.add_history(r"C:\old.wav", "old.wav", None, odd)

t0 = time.time()
files = saved.files()
first = time.time() - t0
names = [f["name"] for f in files]
check("every saved MP3 / MP4 from three items, each once", sorted(names) == sorted(
    ["The bar-headed goose.mp4", "The bar-headed goose.mp3", "Big Buck Bunny.mp3", "Friday talk.mp4"]), names)
check("newest first: today's folder, newest file on top", names[:2] == ["The bar-headed goose.mp3", "The bar-headed goose.mp4"], names)
by = {f["name"]: f for f in files}
check("MP4 quality = its height", by["The bar-headed goose.mp4"]["quality"] == "720p" and by["Friday talk.mp4"]["quality"] == "480p",
      f'{by["The bar-headed goose.mp4"]["quality"]}, {by["Friday talk.mp4"]["quality"]}')
check("MP3 quality = its bit rate", by["The bar-headed goose.mp3"]["quality"] == "192 kbps" and by["Big Buck Bunny.mp3"]["quality"] == "320 kbps",
      f'{by["The bar-headed goose.mp3"]["quality"]}, {by["Big Buck Bunny.mp3"]["quality"]}')
check("size, kind, day folder, item", by["Big Buck Bunny.mp3"]["size"] == os.path.getsize(bunny_mp3)
      and by["Big Buck Bunny.mp3"]["fmt"] == "MP3" and by["Big Buck Bunny.mp3"]["day"] == "2026-12-17"
      and by["Big Buck Bunny.mp3"]["row"] == bunny and by["Big Buck Bunny.mp3"]["title"] == "Big Buck Bunny")
check("all there", all(f["here"] for f in files))
check("Open is allowed for a saved file", saved.is_saved(goose_mp4) and saved.is_saved(home_mp4))
check("Open is refused for other files", not saved.is_saved(cache) and not saved.is_saved(odd)
      and not saved.is_saved(os.path.join(os.environ["NAQIE_DATA"], "history.db")) and not saved.is_saved(""))

t0 = time.time()
saved.files()
again = time.time() - t0
check("quality read once (second listing faster)", again < first, f"first {first * 1000:.0f} ms, again {again * 1000:.0f} ms")

os.remove(bunny_mp3)
files = saved.files()
gone = next(f for f in files if f["name"] == "Big Buck Bunny.mp3")
check("a deleted file stays, as gone", not gone["here"] and gone["size"] == 0 and gone["quality"] == "" and len(files) == 4)
check("its day stays its folder's", gone["day"] == "2026-12-17")
check("Open is refused for the gone file", not saved.is_saved(bunny_mp3))

# Remove from the library keeps the files on disk (they then leave the list with their row)
import library   # noqa: E402
library.remove(goose)
check("Remove keeps the saved files on disk", os.path.isfile(goose_mp4) and os.path.isfile(goose_mp3))

print("\nAll passed" if not failed else f"\n{failed} failed")
sys.exit(1 if failed else 0)
