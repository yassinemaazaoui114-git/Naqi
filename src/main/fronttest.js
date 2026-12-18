import { app, BrowserWindow, ipcMain } from 'electron'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Dev check for T14.7b, no playing by itself when Naqi is not in front (run with NAQI_SELFTEST=front and NAQIE_DATA
// pointing to a folder named naqie-t14.7b, outside OneDrive; GPU, about 4 min; no NAQIE_SAVE_DIR: settings.json is put
// back after). Clean and play in front plays by itself; started and then minimized, in the tray or behind another
// window it opens paused at the start, never sounds, and the "Done" card says it is ready; Play on the card (or in
// Naqi) starts it in sync; Up next's next video still plays on while minimized. Log and shots in test_out/t14.7b/.
const outDir = join(app.getAppPath(), 'test_out', 't14.7b')
const FPS30 = join(app.getAppPath(), 'samples', 'frames', 'fps30.mp4')
const FPS24 = join(app.getAppPath(), 'samples', 'frames', 'fps24.mp4')
const FPS60 = join(app.getAppPath(), 'samples', 'frames', 'fps60.mp4')
const LONG = join(app.getAppPath(), 'samples', 'mutes_5min.mp4')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function run(win, engine, tray, _web, _updater, notice) {
  mkdirSync(outDir, { recursive: true })
  for (const f of readdirSync(outDir)) rmSync(join(outDir, f), { force: true })
  const log = []
  let fails = 0
  const t0 = Date.now()
  const note = (text) => { log.push(`${((Date.now() - t0) / 1000).toFixed(2)} s  ${text}`); console.log('[fronttest]', text) }
  const check = (name, ok, detail = '') => { fails += !ok; note(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`) }
  const page = (js) => win.webContents.executeJavaScript(js)
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(150) } return false }
  const stats = () => page('window.naqiPlayerStats()')
  const jobState = () => page(`document.querySelector('#job').dataset.state`)
  const cardWin = () => notice.window()
  const cardState = async () => { const w = cardWin(); return w && !w.isDestroyed() ? { visible: w.isVisible(), ...(await w.webContents.executeJavaScript('window.naqiNotice()')) } : { visible: false } }
  const cardShot = async (name) => { const w = cardWin(); if (w?.isVisible()) writeFileSync(join(outDir, `${name}.png`), (await w.webContents.capturePage()).toPNG()) }
  const shot = async (name) => writeFileSync(join(outDir, `${name}.png`), (await win.webContents.capturePage()).toPNG())
  const front = async () => { tray.show(); await sleep(600); if (!win.isFocused()) { win.focus(); await sleep(400) } return win.isFocused() }
  const settingsPath = join(app.getPath('userData'), 'settings.json')
  let realSettings = null
  try { realSettings = readFileSync(settingsPath, 'utf8') } catch { /* none yet */ }
  let pick = null
  ipcMain.removeHandler('choose-files')
  ipcMain.handle('choose-files', () => [pick])
  const cleanAndPlay = async (file) => {
    pick = file
    await page(`document.querySelector('#watch-back')?.click()`)
    await sleep(700)
    await page(`document.querySelector('#choose').click()`)
    await sleep(800)
    await page(`document.querySelector('#go').click()`)
  }
  const idOf = (re) => page(`(async () => (await window.naqi.library()).items.find((i) => ${re}.test(i.title))?.id ?? null)()`)
  // Watches the sound from the moment the player opens until `ms` later: it must stay paused at the start
  const staysQuiet = async (ms) => {
    const end = Date.now() + ms
    let worst = 0
    let sounded = false
    while (Date.now() < end) {
      const s = await stats()
      if (!s.paused) sounded = true
      worst = Math.max(worst, s.at)
      await sleep(200)
    }
    return { sounded, worst }
  }
  const syncAfter = async (n0) => {
    const sync = (await stats()).sync.slice(n0).map(([, e]) => Math.abs(e) * 1000)
    const v = await page(`(() => { const v = document.querySelector('#picture'); return { paused: v.paused, rs: v.readyState, t: v.currentTime } })()`)
    const s = await stats()
    note(`picture: ${JSON.stringify(v)}, using ${s.using}, waiting ${s.waiting}, sound at ${s.at.toFixed(2)}, readyState ${s.readyState}, frames ${s.frames?.length}`)
    return { n: sync.length, max: sync.length ? Math.max(...sync) : NaN }
  }
  // A paused open with its card: the player has the item, paused at 0, a "Ready to watch" card shows
  const pausedWithCard = async (label, re, place) => {
    const opened = await until(async () => { const id = await idOf(re); return id !== null && (await stats()).id === id }, 90000)
    check(`${label}: the player opens the item when its first part is clean`, opened)
    const card = await until(async () => { const c = await cardState(); return c.visible && c.last?.kind === 'clean' && /paused at the start/.test(c.last.meta) }, 8000)
    const c = await cardState()
    check(`... a "Ready to watch" card, paused at the start`, card && /Ready to watch/.test(c.text || ''), c.last && `${c.last.title} | ${c.last.meta}`)
    check('... its picture (the first frame)', !!c.img)
    check(`... Naqi ${place}`, place === 'minimized' ? win.isMinimized() : place === 'in the tray' ? !win.isVisible() : !win.isFocused())
    const q = await staysQuiet(4000)
    check('... never plays by itself (4 s watched)', !q.sounded && q.worst < 0.3, `paused all along ${!q.sounded}, furthest ${q.worst.toFixed(2)} s`)
  }

  try {
    const data = process.env.NAQIE_DATA || ''
    if (!/naqie-t14\.7b[\\/]?$/.test(data)) throw new Error('NAQIE_DATA must be a folder named naqie-t14.7b (the real history is never used)')
    if (process.env.NAQIE_SAVE_DIR) throw new Error('run without NAQIE_SAVE_DIR: settings.json is checked and put back')
    check('engine ready with the models', await until(async () => engine.status.status === 'ready' && (await engine.call('/health')).models, 120000), engine.status.gpu?.name)
    await page(`window.naqi.setSettings({ done_sound: 'off' })`)
    await page(`document.querySelector('#later-stop')?.click(); document.querySelector('#upnext-clear')?.click()`)

    // ---- 1. In front: plays by itself, as before; no card ----
    check('Naqi in front', await front())
    let from = Date.now()
    await cleanAndPlay(FPS30)
    check('in front: Clean and play plays by itself', await until(async () => { const s = await stats(); return !s.paused && s.at > 1 }, 90000), `${((Date.now() - from) / 1000).toFixed(1)} s`)
    check('... no card', !(await cardState()).visible)
    await until(async () => (await jobState()) === 'done', 120000)

    // ---- 2. Started, then minimized: paused, a card; Play on the card starts it in sync ----
    await cleanAndPlay(FPS24)
    win.minimize()
    await pausedWithCard('minimized', '/fps24/', 'minimized')
    await cardShot('1-ready-card')
    const n0 = (await stats()).sync.length
    await cardWin().webContents.executeJavaScript(`document.querySelector('[data-act="play"]').click()`)
    check('Play on the card: Naqi comes back and plays it from the start', await until(async () => win.isVisible() && !win.isMinimized() && !(await stats()).paused && (await stats()).at > 0.5, 8000), `at ${(await stats()).at.toFixed(2)} s`)
    await sleep(10000)
    let sy = await syncAfter(n0)
    check('... picture in sync (10 s)', sy.n > 50 && sy.max < 50, `${sy.n} frames, max ${sy.max.toFixed(1)} ms`)
    await shot('2-playing')
    await until(async () => (await jobState()) === 'done', 120000)

    // ---- 3. In the tray: paused; back in front it still waits; Play in Naqi starts it ----
    await cleanAndPlay(LONG)
    win.hide()
    await pausedWithCard('in the tray', '/mutes_5min/', 'in the tray')
    await cardWin().webContents.executeJavaScript(`document.querySelector('[data-act="close"]')?.click()`)
    check('back in front by the tray icon', await front())
    await sleep(3000)
    check('... still paused at the start (coming back does not start it)', (await stats()).paused && (await stats()).at < 0.3)
    const n1 = (await stats()).sync.length
    await page(`document.querySelector('#player-play').click()`)
    check('Play in Naqi plays it', await until(async () => !(await stats()).paused && (await stats()).at > 0.5, 6000))
    await sleep(10000)
    sy = await syncAfter(n1)
    check('... picture in sync (10 s)', sy.n > 50 && sy.max < 50, `${sy.n} frames, max ${sy.max.toFixed(1)} ms`)
    await page(`document.querySelector('#player-play').click()`)
    check('... the cleaning ends', await until(async () => (await jobState()) === 'done', 240000))

    // ---- 4. Behind another window (like a browser in front): paused, a card ----
    const other = new BrowserWindow({ width: 500, height: 400, show: true, title: 'Another program' })
    await other.loadURL('data:text/html,<h1>Another program</h1>')
    await cleanAndPlay(FPS60)
    other.focus()
    await sleep(500)
    check('another window has the focus', other.isFocused() && !win.isFocused())
    await pausedWithCard('behind another window', '/fps60/', 'behind another window')
    other.destroy()
    await front()
    await page(`document.querySelector('#player-play').click()`)
    check('... Play in Naqi plays it', await until(async () => !(await stats()).paused && (await stats()).at > 0.5, 6000))
    await until(async () => (await jobState()) === 'done', 120000)

    // ---- 5. Up next while minimized: the next video plays on after the one before ends ----
    const id24 = await idOf('/fps24/')
    const id30 = await idOf('/fps30/')
    await page(`window.dispatchEvent(new CustomEvent('naqi-play', { detail: { id: ${id24} } }))`)
    check('fps24 plays from the library', await until(async () => (await stats()).id === id24 && !(await stats()).paused, 10000))
    await page(`document.querySelector('#lib li[data-id="${id30}"] [data-act="next"]').click()`)
    await sleep(500)
    check('fps30 in Up next', await page(`document.querySelectorAll('#upnext-list li:not(.is-leaving)').length === 1`))
    win.minimize()
    check('minimized: when fps24 ends, Up next plays fps30 on', await until(async () => { const s = await stats(); return s.id === id30 && !s.paused && s.at > 1 }, 100000), `${(await stats()).id} at ${(await stats()).at.toFixed(1)} s`)
    await front()
    await page(`document.querySelector('#player-play').click()`)
  } catch (e) {
    check('test ran', false, e.stack || e.message)
  } finally {
    if (realSettings !== null) writeFileSync(settingsPath, realSettings)
    else rmSync(settingsPath, { force: true })
    note(fails ? `${fails} check(s) FAILED` : 'ALL PASSED')
    writeFileSync(join(outDir, 'log.txt'), log.join('\n') + '\n')
    setTimeout(() => app.quit(), 500)
  }
}
