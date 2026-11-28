<p align="center">
  <img src="build/icon.png" alt="Naqi logo" width="140">
</p>

<h1 align="center">Naqi | نقي</h1>

<p align="center">
  <strong>Remove the music from any video, keep every voice.</strong><br>
  A Windows desktop app that strips background music from online videos and your own files, entirely on your PC.
</p>

<p align="center">
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D4">
  <img alt="Python" src="https://img.shields.io/badge/python-3.12-3776AB">
  <img alt="GPU" src="https://img.shields.io/badge/GPU-CUDA%20%7C%20CPU%20fallback-76B900">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-green">
</p>

---

## Demo





https://github.com/user-attachments/assets/7e89ed02-d3aa-4248-a0df-723dbe8d8e2d



## Overview

Naqi takes a video link or a file from your computer and plays it back without the music. Talking, singing and
everyday sounds (footsteps, applause, nature) stay; instruments are removed. The picture stays in sync, because the
music is removed from the sound track instead of cutting the video.

Watch first, save later: a video starts playing while it is still being cleaned, and you save it as MP3 or MP4 only
if you want to keep it. All processing runs locally on your graphics card. Nothing is uploaded, and there are no
accounts or tracking.

## Features

- **Clean and play.** Paste one link or drop one file and it plays in the window about 20 seconds later, cleaned in
  growing pieces ahead of the playhead. You can jump anywhere in the part that is already clean.
- **Any video link.** YouTube (videos and playlists), TikTok, Facebook, Instagram, X and the other sites supported by
  [yt-dlp](https://github.com/yt-dlp/yt-dlp). No login is ever needed. yt-dlp keeps itself up to date.
- **Your own files.** Drag and drop audio or video files, several at once. The originals are never changed. Videos
  the window cannot show directly get a quick playable copy.
- **Save as MP3 or MP4.** From the player, at the original size or 1080p, 720p or 480p; MP3 at 128, 192 or 320 kbps.
  Several files or a playlist are cleaned and saved in one go, in one folder per day.
- **Library.** Every cleaned file is listed on the left, to play again, rate *Bad*, *Good* or *Perfect*, or show in
  its folder. Kept sounds are tidied away after two weeks or 5 GB.
- **Report a slip.** Mark a moment where music was heard or a voice was cut, right from the player. It is saved as a
  permanent test case so future versions can be checked against it.
- **Light and dark.** Follows the Windows theme, with a button to choose.

## How it works

```
 video link ──► yt-dlp ──┐
                         ├──► Mel-Band Roformer ──► Bandit v2 ──► music-trace ──► player / ffmpeg
 your file ──────────────┘    keeps the voices      keeps the     mutes moments    plays it, or writes
                                                    other sounds  where music      MP3 / MP4
                                                                  still shows
```

1. **Download.** yt-dlp fetches the sound (the picture is streamed while you watch), or Naqi opens your own file.
2. **Voices.** [Mel-Band Roformer](https://huggingface.co/KimberleyJSN/melbandroformer) separates all voices,
   including singing, from the rest.
3. **Other sounds.** [Bandit v2](https://zenodo.org/records/12701995) recovers sound effects from what is left and
   drops the music.
4. **Safety check.** The music-trace check compares what was kept with what was removed and mutes short moments
   where music would still be heard. When unsure, it mutes.
5. **Play or save.** The cleaned sound plays with the picture in sync, and ffmpeg writes an MP3 or MP4 when you save.

The window is HTML, CSS and JavaScript; the cleaning engine is Python, running next to it as a small local server
that only this PC can reach.

## Performance

Measured on an NVIDIA RTX 4050 Laptop GPU (6 GB VRAM).

| Video length | Time to clean | Speed | Peak VRAM |
|---|---|---|---|
| 5 min | ~45 s | ~7x realtime | 3.2 GB |
| 41 min | ~5.2 min | ~7.9x realtime | 3.3 GB |

Playback starts about 18 seconds after the click. VRAM use does not grow with the length of the video. Without an
NVIDIA graphics card Naqi runs on the CPU at about 0.3x realtime, and plays once the whole file is clean.

### Accuracy

Scored on 140 test mixes of speech, singing and sound effects over music:

| Measure | Result |
|---|---|
| Time where music is heard on its own | 2% |
| Time where music is clearly audible | 6% |
| Talking lost | 7% |
| Singing lost | 7% |
| Sound effects lost | 25% |

## Requirements

- Windows 10 or 11 (64-bit)
- An NVIDIA graphics card with at least 6 GB of VRAM is recommended; other PCs work on the CPU, much more slowly
- About 7 GB of free disk space for the installed app

## Getting started

### Install

Run `Naqi-Setup.exe`. It installs for your Windows user only (no administrator rights), with everything inside:
the models, ffmpeg and the downloader. Nothing else needs to be set up.

### Run from source

Takes about 20 minutes and a 4 GB download (mostly PyTorch and the two models). Open **Command Prompt** and run
the steps one by one.

**1. Install the tools** (skip any you already have). Close and reopen Command Prompt afterwards so they are found.

```bat
winget install -e --id Git.Git
winget install -e --id OpenJS.NodeJS.24
winget install -e --id Python.Python.3.12
winget install -e --id Gyan.FFmpeg
winget install -e --id DenoLand.Deno
```

**2. Get Naqi and its packages**

```bat
git clone https://github.com/yassinemaazaoui114-git/Naqi.git
cd Naqi
npm install
py -3.12 -m pip install -r requirements.txt
```

**3. Get the two models** (too large for GitHub, 1.4 GB together). They go into `%USERPROFILE%\Naqi-data\models`
under these exact names:

```bat
mkdir "%USERPROFILE%\Naqi-data\models"
curl -L -o "%USERPROFILE%\Naqi-data\models\MelBandRoformer.ckpt" https://huggingface.co/KimberleyJSN/melbandroformer/resolve/main/MelBandRoformer.ckpt
curl -L -o "%USERPROFILE%\Naqi-data\models\bandit_v2_multi.ckpt" https://zenodo.org/records/12701995/files/checkpoint-multi.ckpt
```

| File | Source | License |
|---|---|---|
| `MelBandRoformer.ckpt` | [KimberleyJSN/melbandroformer](https://huggingface.co/KimberleyJSN/melbandroformer) | MIT |
| `bandit_v2_multi.ckpt` | `checkpoint-multi.ckpt` from [Bandit v2 on Zenodo](https://zenodo.org/records/12701995) | CC BY-SA 4.0 |

**4. Start Naqi**

```bat
npm start
```

The window opens; after a few seconds the engine light at the top shows your graphics card, and Naqi is ready. Next time, only `cd Naqi`
and `npm start` are needed. To get the newest version later: `git pull`, then `npm install` and step 2's `pip` line.

### Build the installer

After the steps above, it also needs PyInstaller and Inno Setup 6:

```bat
py -3.12 -m pip install pyinstaller==6.22.3
winget install -e --id JRSoftware.InnoSetup
npm run installer
```

Builds the window, packs the engine with PyInstaller (models, ffmpeg and Deno included) and makes a per-user installer
with Inno Setup. The result, `Naqi-Setup.exe`, is written to `%USERPROFILE%\Naqi6-build\installer`.

### Tests

Each part has its own self-test (`src/main/*test.js`, `engine/test_*.py`). Quick engine measurement:

```bat
py -3.12 bench\test_speech_only.py path\to\clip.mp3
```

Accuracy benchmarks: `py -3.12 -I bench\benchmark.py -h` and `py -3.12 -I bench\r7_bench.py -h`.

## Project structure

| Path | Contents |
|---|---|
| `src/main/` | The app's main process: window, engine start-up, self-tests |
| `src/preload/` | The safe bridge between the page and the main process |
| `src/renderer/` | The pages (Home, library, player, Report a slip) and the design system |
| `engine/` | The cleaning engine: music removal, downloads, history, player media, saving, local server |
| `engine/separators/` | Model code for Mel-Band Roformer and Bandit v2 |
| `bench/` | Accuracy benchmarks and separator comparisons |
| `build/` | Icons and the installer recipe |

## Known limitations

- Faint music can still be heard at moments, and some sound effects are muted together with the music.
- Without an NVIDIA graphics card, cleaning is too slow for long videos.
- Private or login-only videos cannot be downloaded; save the file and drop it into Naqi instead.

## Privacy

Naqi does not send audio, video or usage data anywhere. The only network traffic is the video download itself and
the downloader's own updates.

## License

Naqi is released under the [MIT License](LICENSE). It is meant for **personal use**: downloading or streaming a video
is subject to that site's own terms (YouTube's allow personal, non-commercial use).

The code in `engine/separators/` comes from
[Music-Source-Separation-Training](https://github.com/ZFTurbo/Music-Source-Separation-Training) and keeps its own MIT
license (`engine/separators/LICENSE`); its `bandit_v2/` part is Apache-2.0 (`engine/separators/bandit_v2/LICENSE`).
Model files are not covered by Naqi's license and remain under their authors' terms. Every part the installed app
ships, with its license, is listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt); full texts are in
`licenses/`.

## Credits

| Part | By | License |
|---|---|---|
| [Mel-Band Roformer](https://huggingface.co/KimberleyJSN/melbandroformer) weights (the voice model) | Kimberley Jensen | MIT |
| [Bandit v2](https://zenodo.org/records/12701995) weights (the sound-effects model), trained on Divide and Remaster v3 | Karn N. Watcharasupat, Chih-Wei Wu, Iroro Orife | CC BY-SA 4.0 |
| [Bandit v2 code](https://github.com/kwatcharasupat/bandit-v2) | Karn N. Watcharasupat | Apache-2.0 |
| [Music-Source-Separation-Training](https://github.com/ZFTurbo/Music-Source-Separation-Training) (model code) | Roman Solovyev (ZFTurbo) | MIT |
| [FFmpeg](https://ffmpeg.org) 9.0.2, [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) build ([source](https://github.com/FFmpeg/FFmpeg/commit/946fcce07b)) | the FFmpeg developers | GPLv3 |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | the yt-dlp contributors | Unlicense |
| [Deno](https://github.com/denoland/deno) | the Deno authors | MIT |
| [PyTorch](https://pytorch.org), torchaudio | the PyTorch contributors | BSD-style |
| [Electron](https://www.electronjs.org) | the Electron contributors | MIT |

Benchmark data (on the developer's PC only, never shipped): [MUSAN](https://www.openslr.org/17/) (CC BY 4.0),
[MUSDB18](https://zenodo.org/records/1117372) (non-commercial), [ESC-50](https://github.com/karolpiczak/ESC-50)
(CC BY-NC 3.0; its ESC-10 part CC BY), AVA-Speech / SMAD. [Demucs](https://github.com/facebookresearch/demucs) (MIT)
is used in the benchmarks.
