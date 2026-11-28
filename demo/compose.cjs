// Puts the demo video together from the recorder's output (src/main/demorecord.js). Run with Electron:
//   node_modules/.bin/electron demo/compose.cjs <phase>     phase: timeline | frames | render | all
// timeline: the order of everything (intro, the recording with its fast parts, chapter cards, captions, zooms,
//           outro) into timeline.json; demo/soundtrack.py then builds soundtrack.wav and levels.json from it.
// frames:   the recording's frames that are used, as JPEG files; plus the "before / after" clip's frames.
// render:   every frame of stage.html captured and encoded with the soundtrack into the final MP4.
// Folders: NAQI_DEMO_DIR (the recording), NAQI_DEMO_WORK (frames, timeline, sound), NAQI_DEMO_OUT (final MP4),
// NAQI_DEMO_SOURCE (the link's original video file, for "before / after"), NAQI_DEMO_BEFORE_AT (its start second).
const { app, BrowserWindow, nativeImage, screen } = require('electron')
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const REC = process.env.NAQI_DEMO_DIR
const WORK = process.env.NAQI_DEMO_WORK
const OUT = process.env.NAQI_DEMO_OUT
const SOURCE = process.env.NAQI_DEMO_SOURCE
const BEFORE_AT = Number(process.env.NAQI_DEMO_BEFORE_AT || 53)
const BEFORE_S = 1.2      // "before" only a glimpse: the music is not meant to be heard (Yassine, 2026-11-28)
const AFTER_S = 4         // "after": the cleaned sound at the same moment
const MAX_S = 600         // no length limit (Yassine, 2026-11-28: normal speed, only the waits faster)
const FPS = 30
const sec = (s) => Math.round(s * FPS)
const FF_CLEAN = 3        // waits for the cleaning (and the original sound loading) play 3x (Yassine, 2026-11-28)
const FF_SAVE = 2         // the save's wait plays 2x

const CHAPTERS = {
  'ch-link': ['01', 'Clean and play', 'Paste a link from YouTube or any site yt-dlp supports, or drop your own file'],
  'ch-comforts': ['02', 'The player', 'Hear the original, theater mode, keep playing in a corner'],
  'ch-save': ['03', 'Save it', 'MP3 or MP4, made from the cleaned sound']
}
const CH_S = 2.4

// Short: the caption sits at the top, centred above the window, next to the chapter name
function captions(m, ctx) {
  const n = (x, d = 0) => Number(x).toFixed(d)
  return {
    'go-link': 'Paste a link, then <em>Clean and play</em>',
    // the first Clean and play step by step, with the times measured in this recording (Yassine, 2026-11-28)
    downloaded: `1. Sound downloaded in <em>${n(ctx.download, 1)} s</em>`,
    'first-clean': `2. First 2 minutes cleaned in <em>${n(ctx.clean, 1)} s</em>`,
    'sound-plays': `3. Plays <em>${n(ctx.plays, 1)} s</em> after the click`,
    plays: 'The rest is cleaned while it plays',
    lit: 'The lit part of the bar is already clean',
    jump: 'Jump past it: that part is cleaned first',
    'jump-plays': 'and it plays from there',
    original: '<em>Original</em>: the music it removed',
    clean: '<em>Clean</em>: music gone, every word kept',
    theater: 'Theater mode, key <em>T</em>',
    corner: 'Leave the player: it plays on in a corner',
    'back-player': 'Back at the same moment',
    done: 'All clean: <em>Save</em> turns on',
    gear: 'Speed, sleep timer, quality: one menu',
    'saved-mp3': `MP3 saved in <em>${n(m.s, 1)} s</em>, nothing cleaned again`
  }[m.id]
}

// Zoom in on what matters, following the pointer: [seconds, zoom]
const ZOOMS = { lit: [2.6, 1.18], jump: [2.4, 1.18], gear: [2.2, 1.15], 'saved-mp3': [2.4, 1.18] }

const read = (p) => fs.readFileSync(p, 'utf8')
const ease = (t) => { t = Math.min(1, Math.max(0, t)); return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2 }

function timeline() {
  // the parts where nothing plays go faster until it all fits in MAX_S
  for (let quiet = 1; ; quiet += 0.05) {
    const tl = build(quiet)
    if (tl.frames.length <= MAX_S * FPS || quiet > 4) {
      fs.mkdirSync(WORK, { recursive: true })
      fs.writeFileSync(path.join(WORK, 'timeline.json'), JSON.stringify(tl))
      console.log(`timeline: ${tl.frames.length} frames = ${(tl.frames.length / FPS).toFixed(0)} s, quiet parts ${quiet.toFixed(2)}x, ${tl.chapters.length} chapters, ${tl.caps.length} captions, ${tl.clicks.length} clicks`)
      return
    }
  }
}

function build(quiet) {
  const meta = JSON.parse(read(path.join(REC, 'marks.json')))
  const rec = read(path.join(REC, 'frames.jsonl')).trim().split('\n').map((l) => JSON.parse(l))
  const marks = meta.marks
  const first = (id) => marks.find((m) => m.id === id)
  const frames = []
  const card = (name, seconds, extra = {}) => { const n = sec(seconds); for (let k = 0; k < n; k++) frames.push({ card: name, ct: k / FPS, len: n / FPS, ...extra }) }

  // Intro
  card('title', 3.4)
  card('before', BEFORE_S)
  card('after', AFTER_S)
  const bridgeAt = frames.length
  card('bridge', 1.9)

  // The recording: fast where it waits, chapter cards frozen on their moment
  // the engine's start is left out: the video opens on Home with the engine just ready
  const start = Math.max(first('boot').f, first('ready').f - sec(2.2))
  const end = Math.min(rec.length - 1, first('end').f + sec(1))
  const fast = []
  marks.forEach((m, k) => {
    if (m.id !== 'ff+') return
    const stop = marks.slice(k + 1).find((n) => n.id === 'ff-')
    const to = stop ? stop.f : end
    fast.push({ from: m.f, to, x: FF_CLEAN })
  })
  const cuts = []
  marks.forEach((m, k) => {
    if (m.id !== 'cut+') return
    const stop = marks.slice(k + 1).find((n) => n.id === 'cut-')
    // marked as cuts by the recorder; now shown faster: the save's wait (just before saved-mp3) 2x, the original's loading 3x
    const saving = marks.slice(k + 1).find((n) => !n.id.startsWith('cut'))?.id === 'saved-mp3'
    fast.push({ from: m.f, to: stop ? stop.f : end, x: saving ? FF_SAVE : FF_CLEAN })
  })
  const speedAt = (r) => fast.find((s) => r >= s.from && r < s.to)
  const recOut = new Map()   // recording frame -> first output frame showing it
  const chapters = []
  const chapterMarks = marks.filter((m) => CHAPTERS[m.id])
  let pos = start
  let prev = start - 1
  let ffStartOut = null
  while (pos <= end) {
    const cut = cuts.find((c) => pos >= c.from && pos < c.to)
    if (cut) { pos = cut.to; continue }
    const r = Math.floor(pos)
    for (const cm of chapterMarks) {
      if (cm.f > prev && cm.f <= r && !chapters.some((c) => c.id === cm.id)) {
        const [no, title, sub] = CHAPTERS[cm.id]
        chapters.push({ id: cm.id, no, title, sub, at: frames.length, len: sec(CH_S) })
        card('chapter', CH_S, { r: cm.f })
      }
    }
    const s = speedAt(r)
    if (s && ffStartOut === null) ffStartOut = frames.length
    if (!s) ffStartOut = null
    if (!recOut.has(r)) recOut.set(r, frames.length)
    frames.push({ r, ff: s ? s.x : 0, ffReal: s ? (r - s.from) / FPS : 0, ffAge: s ? (frames.length - ffStartOut) / FPS : 0 })
    prev = r
    pos += s ? s.x : rec[r].m.length ? 1 : quiet
  }
  const outOf = (f) => { for (let r = f; r <= end; r++) if (recOut.has(r)) return recOut.get(r); return frames.length - 1 }

  // Outro
  card('outro', 5.5)
  card('credits', 4.2)

  // Pointer, dragged files, zoom (around a slowly following pointer)
  let fx = meta.size.width / meta.scale / 2
  let fy = meta.size.height / meta.scale / 2
  const zooms = marks.filter((m) => ZOOMS[m.id]).map((m) => ({ at: outOf(m.f), len: sec(ZOOMS[m.id][0]), z: ZOOMS[m.id][1] }))
  frames.forEach((f, i) => {
    f.z = 1
    if (f.r === undefined) return
    const st = rec[f.r]
    f.c = st.c
    f.d = st.d
    if (f.card !== 'chapter') {
      fx += (st.c[0] - fx) * 0.05
      fy += (st.c[1] - fy) * 0.05
    }
    f.fx = fx
    f.fy = fy
    for (const z of zooms) {
      const age = i - z.at
      if (age < 0 || age > z.len) continue
      const a = Math.min(ease(age / sec(0.8)), 1 - ease((age - (z.len - sec(0.8))) / sec(0.8)))
      f.z = Math.max(f.z, 1 + (z.z - 1) * a)
    }
  })
  frames.forEach((f) => { if (f.card === 'bridge') { f.fx = frames.find((g) => g.r !== undefined).fx; f.fy = frames.find((g) => g.r !== undefined).fy; f.z = 1 } })

  // Clicks (pointer pressed), keys, captions
  const clicks = []
  for (let r = start + 1; r <= end; r++) {
    if (rec[r].c[2] && !rec[r - 1].c[2]) clicks.push({ at: outOf(r), x: rec[r].c[0], y: rec[r].c[1], r })
  }
  const keys = marks.filter((m) => m.id === 'key').map((m) => ({ at: outOf(m.f), label: m.label }))
  const at = (id) => first(id)?.f
  const ctx = { download: (at('downloaded') - at('clicked')) / FPS, clean: (at('first-clean') - at('downloaded')) / FPS,
    plays: (at('sound-plays') - at('clicked')) / FPS }
  const caps = []
  for (const m of marks) {
    const text = captions(m, ctx)
    if (!text) continue
    let from = outOf(m.f)
    const last = caps.at(-1)
    if (last && from < last.from + sec(1.8)) from = last.from + sec(1.8)
    if (last) last.to = Math.min(last.to, from)
    caps.push({ text, from, to: from + sec(3.4) })
  }
  // a caption never runs into a chapter card
  for (const c of caps) for (const ch of chapters) if (c.from < ch.at && c.to > ch.at) c.to = ch.at

  // Naqi's measured numbers (PROJECT_CONTEXT, T6.3 speed pass), not this recording's: recording the screen at the
  // same time slows the graphics card down
  const stats = [
    { value: 7.9, digits: 1, num: '7.9', unit: '×', what: '<b>faster than real time</b><br>a 41 min video in 5.2 min, RTX 4050' },
    // measured 2026-11-28 without screen recording (this video's 2 min goose piece, the engine warmed at start)
    { value: 16.4, digits: 1, num: '16.4', unit: 's', what: '<b>to clean the first 2 minutes</b><br>then it plays; longer in this video: recording the screen slows the card' },
    { value: 3.3, digits: 1, num: '3.3', unit: 'GB', what: '<b>graphics memory at most</b><br>fits a 6 GB card, any video length' },
    { value: 0, digits: 0, num: '0', unit: 'bytes', what: '<b>uploaded</b><br>everything runs on your PC' }
  ]
  const credits = '<b>Video used, under Creative Commons Attribution (CC BY):</b><br>' +
    '“Bar Headed Goose – The Magnificent Migrator”, Janardanan Wildlife, narrated by Samuel Jenkin<br>' +
    'No narration was added. Apart from “Before” and “Original”, every sound is Naqi’s own cleaned output.'

  const tl = {
    rec: { w: meta.size.width, h: meta.size.height, scale: meta.scale }, firstRec: start, bridgeAt,
    frames, chapters, caps, keys, clicks, stats, credits, beforeAt: BEFORE_AT
  }
  return tl
}

async function extractFrames() {
  const tl = JSON.parse(read(path.join(WORK, 'timeline.json')))
  const need = new Set(tl.frames.filter((f) => f.r !== undefined).map((f) => f.r))
  need.add(tl.firstRec)
  const dir = path.join(WORK, 'rec')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const { w, h } = tl.rec
  const ff = spawn('ffmpeg', ['-v', 'error', '-i', path.join(REC, 'raw.mp4'), '-f', 'rawvideo', '-pix_fmt', 'bgra', '-'])
  const size = w * h * 4
  let buf = Buffer.alloc(0)
  let k = 0
  let written = 0
  await new Promise((resolve, reject) => {
    ff.stdout.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      while (buf.length >= size) {
        if (need.has(k)) {
          fs.writeFileSync(path.join(dir, `${k}.jpg`), nativeImage.createFromBitmap(buf.subarray(0, size), { width: w, height: h }).toJPEG(93))
          written++
        }
        buf = buf.subarray(size)
        k++
      }
    })
    ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`))))
  })
  console.log(`frames: ${written} of ${k} recording frames kept`)
  // "before / after": the link's own video at the chosen moment
  const src = path.join(WORK, 'src')
  fs.rmSync(src, { recursive: true, force: true })
  fs.mkdirSync(src, { recursive: true })
  spawnSync('ffmpeg', ['-v', 'error', '-ss', String(BEFORE_AT), '-t', String(Math.max(BEFORE_S, AFTER_S)), '-i', SOURCE, '-vf', 'fps=30,scale=1400:-2',
    '-q:v', '2', path.join(src, '%04d.jpg')], { stdio: 'inherit' })
}

async function render() {
  const tl = JSON.parse(read(path.join(WORK, 'timeline.json')))
  tl.levels = JSON.parse(read(path.join(WORK, 'levels.json')))
  tl.recUrl = pathToFileURL(path.join(WORK, 'rec')).href
  tl.srcUrl = pathToFileURL(path.join(WORK, 'src')).href
  tl.srcFrames = fs.readdirSync(path.join(WORK, 'src')).length
  // Frameless and allowed larger than this screen, so the page is the full 1920 x 1080 (an offscreen page draws at
  // 1 pixel per page pixel)
  const win = new BrowserWindow({ width: 1920, height: 1080, show: false, frame: false, useContentSize: true, enableLargerThanScreen: true,
    webPreferences: { offscreen: true, backgroundThrottling: false } })
  win.setContentSize(1920, 1080)   // a size given at creation is cut down to the screen
  win.webContents.setFrameRate(60)
  await win.loadFile(path.join(__dirname, 'stage.html'))
  win.webContents.setZoomFactor(1)   // Chromium remembers a zoom per page address; never inherit one
  await win.webContents.executeJavaScript(`init(${JSON.stringify(tl)})`)
  console.log('page size', await win.webContents.executeJavaScript('[innerWidth, innerHeight]'), 'capture', (await win.webContents.capturePage()).getSize())
  const from = Number(process.env.NAQI_DEMO_FROM || 0)
  const to = Math.min(tl.frames.length, Number(process.env.NAQI_DEMO_TO || tl.frames.length))
  const preview = !!process.env.NAQI_DEMO_FROM || !!process.env.NAQI_DEMO_TO
  const target = preview ? path.join(WORK, 'preview.mp4') : OUT
  const args = ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', '1920x1080', '-r', String(FPS), '-i', '-']
  if (!preview) args.push('-i', path.join(WORK, 'soundtrack.wav'))
  args.push('-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(FPS))
  if (!preview) args.push('-c:a', 'aac', '-b:a', '192k', '-shortest')
  args.push('-movflags', '+faststart', target)
  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'inherit', 'inherit'] })
  const t0 = Date.now()
  for (let i = from; i < to; i++) {
    await win.webContents.executeJavaScript(`render(${i})`)
    let img = await win.webContents.capturePage()
    const s = img.getSize()
    if (s.width >= 1920 && s.height >= 1080) { if (s.width > 1920 || s.height > 1080) img = img.crop({ x: 0, y: 0, width: 1920, height: 1080 }) }
    else img = img.resize({ width: 1920, height: 1080, quality: 'best' })
    if (!ff.stdin.write(img.toBitmap())) await new Promise((r) => ff.stdin.once('drain', r))
    if (i % 300 === 0) console.log(`render ${i}/${to} (${((Date.now() - t0) / 1000).toFixed(0)} s)`)
  }
  ff.stdin.end()
  await new Promise((r) => ff.on('close', r))
  console.log(`rendered ${to - from} frames into ${target} in ${((Date.now() - t0) / 60000).toFixed(1)} min`)
}

app.whenReady().then(async () => {
  const phase = process.argv.at(-1)
  try {
    if (phase === 'timeline' || phase === 'all') timeline()
    if (phase === 'frames' || phase === 'all') await extractFrames()
    if (phase === 'all') spawnSync('py', ['-3.12', path.join(__dirname, 'soundtrack.py')], { stdio: 'inherit' })
    if (phase === 'render' || phase === 'all') await render()
  } catch (e) {
    console.error(e)
    process.exitCode = 1
  }
  app.quit()
})
