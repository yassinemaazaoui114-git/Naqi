import { app, ipcMain, nativeTheme } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The demo video's recorder (run with NAQI_SELFTEST=demo, NAQIE_DATA pointing to a folder named naqie-demo outside
// OneDrive (emptied first), NAQIE_SAVE_DIR to the folder saves go into, NAQI_DEMO_DIR to the output folder; GPU +
// internet). It drives the real app through the main features (T13.12: one minute, Clean and play, the player's
// comforts, Save) with a moving pointer, like a person would, and records: raw.mp4 (the window, 30 frames a second),
// frames.jsonl (per frame: pointer, the sounds playing, where and how loud), marks.json (named moments for the
// captions), sound/<id>.bin (each played sound: the cleaned one and the original). The video itself is put together
// afterwards by demo/compose (captions, pointer, sound).
const FPS = 30
// Janardanan Wildlife, Bar Headed Goose (CC BY): a man narrating over loud music, birds only (Yassine, 2026-11-28)
const LINK = 'https://www.youtube.com/watch?v=5vi5nzqs8Gk'
// The window settings the demo is recorded with (Yassine's own settings.json is put back afterwards)
const LOOK = { sidebar: 'open', theater: '0', steady: '0', marks: '1', volume: '1', queue: '[]' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)

export async function run(win, engine) {
  const out = process.env.NAQI_DEMO_DIR
  const page = (js) => win.webContents.executeJavaScript(js)
  const send = (e) => win.webContents.sendInputEvent(e)
  const notes = []
  const t0 = Date.now()
  const note = (text) => { notes.push(`${((Date.now() - t0) / 1000).toFixed(1)} s  ${text}`); console.log('[demo]', text) }

  // ---------- Recording: the newest painted frame is written 30 times a second, so the video keeps wall-clock time ----------
  let latest = null
  let bitmap = null
  let size = null
  let frames = 0
  let start = 0
  let ffmpeg = null
  let where = 'home'
  let media = []
  const cur = { x: 640, y: 420, down: false }
  const marks = []
  const mark = (id, data = {}) => { marks.push({ id, f: frames, ...data }); note(`mark ${id}`) }
  const log = []
  const begin = () => {
    const s = latest.getSize()
    size = { width: s.width & ~1, height: s.height & ~1 }   // the encoder needs even sizes
    ffmpeg = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${size.width}x${size.height}`,
      // encoded on the processor, so the graphics card is left to the cleaning (with NVENC: 4.7x instead of 8x)
      '-r', String(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', '-g', String(FPS),
      '-pix_fmt', 'yuv420p', join(out, 'raw.mp4')], { stdio: ['pipe', 'inherit', 'inherit'] })
    start = Date.now()
    note(`recording ${size.width}x${size.height}`)
  }
  const tick = () => {
    if (!latest) return
    if (!ffmpeg) begin()
    const due = Math.floor(((Date.now() - start) / 1000) * FPS)
    while (frames < due) {
      if (!bitmap) {
        const s = latest.getSize()
        const img = Math.abs(s.width - size.width) < 2 && Math.abs(s.height - size.height) < 2
          ? latest.crop({ x: 0, y: 0, ...size }) : latest.resize(size)
        bitmap = img.toBitmap()
      }
      ffmpeg.stdin.write(bitmap)
      log.push(JSON.stringify({ c: [Math.round(cur.x), Math.round(cur.y), cur.down ? 1 : 0], m: media, p: where }))
      frames++
    }
  }

  // ---------- What the page plays: every <audio> that was started (cleaned and original), sampled all the time ----------
  const sample = async () => {
    try {
      const s = await page('window.__demoState && window.__demoState()')
      if (s) { media = s.m; where = s.p }
    } catch { /* page busy */ }
  }

  // ---------- The pointer: moves like a hand (eased, a slight bow), real mouse events, so hover and press show ----------
  let seed = 7
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  async function moveTo(x, y, ms) {
    const x0 = cur.x
    const y0 = cur.y
    const dist = Math.hypot(x - x0, y - y0)
    if (dist < 1) return
    ms = ms ?? Math.min(800, 320 + dist * 0.45)
    const steps = Math.max(2, Math.round(ms / 16))
    const bow = Math.min(36, dist * 0.08) * (rand() < 0.5 ? -1 : 1)
    const nx = -(y - y0) / dist
    const ny = (x - x0) / dist
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      const e = ease(t)
      const arc = Math.sin(Math.PI * e) * bow
      cur.x = x0 + (x - x0) * e + nx * arc
      cur.y = y0 + (y - y0) * e + ny * arc
      send({ type: 'mouseMove', x: Math.round(cur.x), y: Math.round(cur.y) })
      await sleep(16)
    }
  }
  const rect = (sel) => page(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null;
    const r = el.getBoundingClientRect(); return r.width ? [r.left, r.top, r.width, r.height] : null })()`)
  async function point(sel, fx = 0.5, fy = 0.5) {
    const r = await rect(sel)
    if (!r) throw new Error(`not on the page: ${sel}`)
    return [r[0] + r[2] * fx, r[1] + r[3] * fy]
  }
  async function press(x, y) {
    cur.down = true
    send({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 })
    await sleep(90)
    send({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 })
    cur.down = false
  }
  async function click(sel, { fx = 0.5, fy = 0.5, wait = 400, pause = 120 } = {}) {
    const [x, y] = await point(sel, fx, fy)
    await moveTo(x, y)
    await sleep(pause)
    await press(x, y)
    await sleep(wait)
  }
  async function hover(sel, ms = 900, fx = 0.5, fy = 0.5) {
    if (!(await rect(sel))) { note(`hover skipped, not shown: ${sel}`); return sleep(ms) }
    const [x, y] = await point(sel, fx, fy)
    await moveTo(x, y)
    await sleep(ms)
  }
  // A key (chip shown in the video)
  async function key(keyCode, label, modifiers = []) {
    mark('key', { label })
    send({ type: 'keyDown', keyCode, modifiers })
    if (!modifiers.length && keyCode.length === 1) send({ type: 'char', keyCode })
    await sleep(70)
    send({ type: 'keyUp', keyCode, modifiers })
    await sleep(300)
  }

  // ---------- Waiting for the app ----------
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100) } return false }
  const stats = () => page('window.naqiPlayerStats()')
  const jobs = []
  const saves = []
  engine.on('event', (event, v) => {
    if (event === 'job' && v.state !== 'running') jobs.push(v)
    // the steps of the first Clean and play, shown in the video with their real times: the sound downloaded (the
    // cleaning starts, its length known), the first piece clean (it can play)
    if (event === 'job' && v.total_s && !marks.some((m) => m.id === 'downloaded')) mark('downloaded')
    if (event === 'job' && v.plays && !marks.some((m) => m.id === 'first-clean')) mark('first-clean')
    if (event === 'save' && v.state !== 'running') saves.push(v)
  })
  const theme = nativeTheme.themeSource
  // theme.json and settings.json are Yassine's own: put back afterwards
  const keep = (name) => { const f = join(app.getPath('userData'), name); return { f, was: existsSync(f) ? readFileSync(f) : null } }
  const kept = [keep('theme.json'), keep('settings.json')]
  const putBack = () => { for (const k of kept) { if (k.was) writeFileSync(k.f, k.was); else rmSync(k.f, { force: true }) } }
  app.once('will-quit', putBack)   // again at the very end, in case the page saved a setting after

  // Each played sound, for the soundtrack (kept once, when it is complete)
  const have = new Set()
  async function keepSounds() {
    for (const id of new Set(log.flatMap((l) => JSON.parse(l).m.map((m) => m.s)))) {
      if (have.has(id)) continue
      try {
        const res = await engine.request(`/media/${id}`)
        if (!res.ok) throw new Error(`engine answered ${res.status}`)
        writeFileSync(join(out, 'sound', `${id.replace(/\W+/g, '_')}.bin`), Buffer.from(await res.arrayBuffer()))
        have.add(id)
      } catch (e) { note(`sound ${id} not saved: ${e.message}`) }
    }
  }

  let recorder = null
  let sampler = null
  try {
    const data = process.env.NAQIE_DATA || ''
    if (!/naqie-demo[\\/]?$/.test(data)) throw new Error('NAQIE_DATA must be a folder named naqie-demo (the real history is never used)')
    if (!out || !process.env.NAQIE_SAVE_DIR) throw new Error('NAQI_DEMO_DIR and NAQIE_SAVE_DIR must be set')
    rmSync(process.env.NAQIE_SAVE_DIR, { recursive: true, force: true })
    rmSync(out, { recursive: true, force: true })
    mkdirSync(join(out, 'sound'), { recursive: true })
    // Nothing leaves the window: no Explorer, no real clipboard
    ipcMain.removeHandler('show-in-folder')
    ipcMain.handle('show-in-folder', () => '')
    ipcMain.removeHandler('clipboard-text')
    ipcMain.handle('clipboard-text', () => LINK)
    nativeTheme.themeSource = 'dark'
    win.setContentSize(1216, 760)
    win.center()
    win.webContents.setBackgroundThrottling(false)
    // the same look on every PC: library open, plain sound, muted marks shown; the page loads again with it
    await page(`window.naqi.setSettings(${JSON.stringify(LOOK)})`)
    win.webContents.reload()
    await new Promise((r) => win.webContents.once('did-finish-load', r))
    await sleep(300)
    await page(`(() => {
      const all = new Set()
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function () { all.add(this); return play.apply(this, arguments) }
      const shown = (s) => !document.querySelector(s).hidden
      window.__demoState = () => ({
        p: shown('#watch') ? 'watch' : 'home',
        m: [...all].filter((a) => a instanceof HTMLAudioElement && !a.paused && !a.muted && a.readyState >= 3 && !a.seeking && a.volume > 0)
          .map((a) => ({ s: a.src.replace('naqi-media://engine/', ''), at: +a.currentTime.toFixed(3), v: +a.volume.toFixed(3) }))
      })
    })()`)
    // NAQI_DEMO_NOREC=1: the same run with nothing captured, to time the app alone
    if (!process.env.NAQI_DEMO_NOREC) win.webContents.beginFrameSubscription(false, (image) => { latest = image; bitmap = null })
    recorder = setInterval(tick, 6)
    sampler = setInterval(sample, 25)
    await sleep(500)
    send({ type: 'mouseMove', x: cur.x, y: cur.y })

    // ===== 0. The engine starts =====
    mark('boot')
    await until(async () => engine.status.status === 'ready' && (await engine.call('/health')).models, 120000)
    await sleep(2000)   // the launch intro has handed over to Home
    mark('ready')

    // ===== 1. A link: Clean and play, plays while it is cleaned, jump ahead =====
    mark('ch-link')
    await moveTo(640, 360)
    // Ctrl+V outside the link box: the app's own Paste runs (it reads the demo link, never the real clipboard)
    await page('document.activeElement && document.activeElement.blur()')
    await key('V', 'Ctrl + V', ['control'])
    if ((await page(`document.querySelector('#url').value`)) !== LINK) throw new Error('the link was not pasted')
    await sleep(300)
    mark('go-link')
    await click('#go', { wait: 0 })
    const clickAt = Date.now()
    mark('clicked')
    await sleep(1200)
    mark('ff+', { x: 6 })
    await until(async () => (await stats()).firstPlaying !== null, 180000)
    mark('sound-plays', { s: (Date.now() - clickAt) / 1000 })
    await until(() => page(`document.querySelector('#screen').dataset.picture === 'shown'`), 30000)
    mark('ff-')
    mark('plays', { s: (Date.now() - clickAt) / 1000 })
    await moveTo(880, 600)
    await sleep(1300)
    await hover('#timebar', 1700, 0.12)
    mark('lit')
    await sleep(300)
    // a jump far past the clean part: that part is cleaned first (R53)
    const length = (await stats()).length || (await stats()).duration
    const target = length * 0.7
    await click('#timebar', { fx: 0.7, wait: 200 })
    const jumpAt = Date.now()
    mark('jump')
    await sleep(1500)
    mark('ff+', { x: 5 })
    await until(async () => { const s = await stats(); return !s.waiting && !s.paused && s.readyState >= 3 && s.at > target - 1 && s.at < target + 30 }, 90000)
    mark('ff-')
    { const s = await stats(); note(`after the jump: target ${target.toFixed(1)}, at ${s.at.toFixed(1)}, waiting ${s.waiting}, paused ${s.paused}, clean ${JSON.stringify(s.clean)}, front ${s.front}`) }
    mark('jump-plays', { s: (Date.now() - jumpAt) / 1000 })
    await moveTo(820, 560)
    await sleep(1500)

    // ===== 2. Player comforts: the original sound, theater, the corner =====
    mark('ch-comforts')
    await until(async () => !(await page(`document.querySelector('#sound-switch [data-value="original"]').disabled`)), 20000)
    await click('#sound-switch [data-value="original"]', { wait: 200 })
    mark('cut+')   // the original sound loads: left out of the video
    await until(async () => (await page('window.naqiOriginal().mix')) === 1, 8000)
    await sleep(300)
    mark('cut-')
    mark('original')
    await sleep(700)   // only a glimpse: the music is not meant to be heard (Yassine)
    await click('#sound-switch [data-value="clean"]', { wait: 200 })
    mark('clean')
    await sleep(2000)
    await key('T', 'T')
    mark('theater')
    await sleep(2000)
    await key('T', 'T')
    await sleep(300)
    await click('#watch-back', { wait: 300 })
    mark('corner')
    await moveTo(760, 420)
    if (!(await until(async () => !!(await rect('#corner-open')), 3000))) { const s = await stats(); note(`no corner: at ${s.at.toFixed(1)}, paused ${s.paused}, waiting ${s.waiting}, ended ${s.ended}`) }
    await sleep(1900)
    await click('#corner-open', { wait: 300 })
    mark('back-player')
    await moveTo(820, 560)
    await sleep(900)

    // ===== 3. Save =====
    mark('ch-save')
    mark('ff+', { x: 8 })
    await until(async () => !(await page(`document.querySelector('#save-toggle').disabled`)), 300000)
    mark('ff-')
    const done = jobs.at(-1)
    note(`cleaning: ${JSON.stringify(done?.numbers || {})}`)
    mark('done')
    await sleep(400)
    await click('#gear-toggle', { wait: 300 })
    mark('gear')
    await hover('#gear-menu .gear-item[data-go="speed"]', 1000, 0.4)
    await click('#save-toggle', { wait: 300 })
    await until(async () => !!(await rect('#save-go')), 3000)
    await sleep(300)
    await click('#save-fmt [data-value="mp3"]', { wait: 300 })
    await until(async () => !!(await rect('#save-kbps [data-value="192 kbps"]')), 3000)
    if ((await page(`document.querySelector('#save-kbps [data-value="192 kbps"]').getAttribute('aria-checked')`)) !== 'true') await click('#save-kbps [data-value="192 kbps"]', { wait: 200 })
    const s = saves.length
    await click('#save-go', { wait: 400 })
    const saveAt = Date.now()
    mark('cut+')   // the save's wait: its time is in the caption
    await until(async () => saves.length > s, 60000)
    mark('cut-')
    mark('saved-mp3', { s: (Date.now() - saveAt + 400) / 1000 })
    await hover('#save-show', 1400)
    mark('end')
    await sleep(1500)
  } catch (e) {
    note(`stopped: ${e.stack || e.message}`)
  } finally {
    try { win.webContents.endFrameSubscription() } catch { /* not started */ }
    clearInterval(recorder)
    clearInterval(sampler)
    if (ffmpeg) {
      ffmpeg.stdin.end()
      await new Promise((r) => ffmpeg.on('close', r))
    }
    await keepSounds()
    writeFileSync(join(out, 'frames.jsonl'), log.join('\n') + '\n')
    writeFileSync(join(out, 'marks.json'), JSON.stringify({ fps: FPS, size, scale: size ? size.width / 1216 : 1, marks }, null, 1))
    note(`${frames} frames (${(frames / FPS).toFixed(0)} s)`)
    writeFileSync(join(out, 'log.txt'), notes.join('\n') + '\n')
    nativeTheme.themeSource = theme
    putBack()
    setTimeout(() => app.quit(), 500)
  }
}
