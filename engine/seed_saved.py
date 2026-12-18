"""Adds saved files to a test data folder (NAQIE_DATA, never the real one) for the Saved files self-test
(NAQI_SELFTEST=saved, ROADMAP T14.5): two played items saved from the player today (MP4 720p + MP3 192 kbps, and an
MP3 320 kbps) and a Home save from yesterday (MP4 480p), as real files made by ffmpeg in "<out>\\YYYY-MM-DD".
Prints {"files": {name: path}} as JSON.
Run: NAQIE_DATA=<test folder> py -3.12 engine/seed_saved.py <Save to folder>
"""
import datetime
import json
import os
import shutil
import subprocess
import sys
import time

if not os.environ.get("NAQIE_DATA"):
    sys.exit("NAQIE_DATA must point to a test data folder")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import history  # noqa: E402

out = os.path.abspath(sys.argv[1])
shutil.rmtree(out, ignore_errors=True)
today = datetime.date.today()
days = [os.path.join(out, (today - datetime.timedelta(days=n)).isoformat()) for n in (0, 1)]


def make(path, kind, kbps=192, height=720):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if kind == "mp3":
        args = ["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "libmp3lame", "-b:a", f"{kbps}k"]
    else:
        args = ["-f", "lavfi", "-i", f"color=c=green:s={height * 16 // 9 // 2 * 2}x{height}:d=2", "-f", "lavfi", "-i",
                "sine=duration=2", "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac"]
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args, path], check=True, stdin=subprocess.DEVNULL,
                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return path


def played(source, title):
    folder = history.new_history_folder()
    cache = os.path.join(folder, history.CACHE_NAME)
    open(cache, "wb").close()
    return history.add_history(source, title, None, cache)


files = {}
home = make(os.path.join(days[1], "Friday talk.mp4"), "mp4", height=480)
history.add_history(os.path.join(out, "Friday talk.avi"), "Friday talk.avi", None, home)
files["Friday talk.mp4"] = home
bunny = played("https://www.youtube.com/watch?v=bunny", "Big Buck Bunny")
files["Big Buck Bunny.mp3"] = make(os.path.join(days[0], "Big Buck Bunny.mp3"), "mp3", kbps=320)
history.add_saved(bunny, files["Big Buck Bunny.mp3"])
time.sleep(1.1)
goose = played("https://www.youtube.com/watch?v=goose", "The bar-headed goose")
files["The bar-headed goose.mp4"] = make(os.path.join(days[0], "The bar-headed goose.mp4"), "mp4", height=720)
history.add_saved(goose, files["The bar-headed goose.mp4"])
time.sleep(1.1)
files["The bar-headed goose.mp3"] = make(os.path.join(days[0], "The bar-headed goose.mp3"), "mp3", kbps=192)
history.add_saved(goose, files["The bar-headed goose.mp3"])
print(json.dumps({"files": files}))
