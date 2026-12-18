import { app, ipcMain, nativeTheme, screen, shell } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Dev check for T14.7 the "Done" card (run with NAQI_SELFTEST=done and NAQIE_DATA pointing to a folder named
// naqie-t14.7, outside OneDrive; it is emptied first; GPU + internet, about 5 min; no NAQIE_SAVE_DIR: the switch is
// checked in settings.json, which is put back after). Naqi's own card in the screen's corner when something ends while
// Naqi is not in front: a Clean and play ended while minimized (paused: a card with its picture; Play brings Naqi back
// playing it), the same while it plays (no card), a Save in the player (Show in folder, Naqi stays minimized), Home's
// files saved while in the tray (one card for both; its time runs out; the mouse holds it), in front (no card), two
// links cleaned for later (one card; Open Naqi), the sound switch, light / dark. Log and shots in test_out/t14.7/.
const outDir = join(app.getAppPath(), 'test_out', 't14.7')
const LONG = join(app.getAppPath(), 'samples', 'mutes_5min.mp4')
const SOUND = join(app.getAppPath(), 'samples', 'narration_30s.mp3')
const FPS30 = join(app.getAppPath(), 'samples', 'frames', 'fps30.mp4')
const SYNC = join(app.getAppPath(), 'samples', 'sync_test_5min.mp4')
const ZOO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'          // "Me at the zoo", 19 s
const PLACE = 'https://www.youtube.com/watch?v=ScMzIvxBSi4'        // "Placeholder Video", 94 s
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function run(win, engine, tray, _web, _updater, notice) {
  mkdirSync(outDir, { recursive: true })
  for (const f of readdirSync(outDir)) rmSync(join(outDir, f), { force: true })
  const log = []
  let fails = 0
  const t0 = Date.now()
  const note = (text) => { log.push(`${((Date.now() - t0) / 1000).toFixed(2)} s  ${text}`); console.log('[donetest]', text) }
  const check = (name, ok, detail = '') => { fails += !ok; note(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`) }
  const page = (js) => win.webContents.executeJavaScript(js)
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(150) } return false }
  const stats = () => page('window.naqiPlayerStats()')
  const busy = async () => (await engine.call('/health')).busy
  const cardWin = () => notice.window()
  const cardState = async () => { const w = cardWin(); return w && !w.isDestroyed() ? { visible: w.isVisible(), ...(await w.webContents.executeJavaScript('window.naqiNotice()')) } : { visible: false } }
  const cardClick = (act) => cardWin().webContents.executeJavaScript(`document.querySelector('[data-act="${act}"]').click()`)
  const cardShot = async (name) => { const w = cardWin(); if (w?.isVisible()) writeFileSync(join(outDir, `${name}.png`), (await w.webContents.capturePage()).toPNG()) }
  const shot = async (name) => writeFileSync(join(outDir, `${name}.png`), (await win.webContents.capturePage()).toPNG())
  const jobState = () => page(`document.querySelector('#job').dataset.state`)
  const front = async () => { tray.show(); await sleep(600); if (!win.isFocused()) { win.focus(); await sleep(400) } return win.isFocused() }
  const settingsPath = join(app.getPath('userData'), 'settings.json')
  let realSettings = null
  try { realSettings = readFileSync(settingsPath, 'utf8') } catch { /* none yet */ }
  const saveDir = join(process.env.NAQIE_DATA || app.getPath('temp'), '..', 'naqie-t14.7-saved')
  const realTheme = nativeTheme.themeSource
  const calls = []
  const real = { showItemInFolder: shell.showItemInFolder, openPath: shell.openPath }
  shell.showItemInFolder = (p) => { calls.push(['show', p]) }   // Windows' calls are caught: nothing opens
  shell.openPath = async (p) => { calls.push(['open', p]); return '' }
  const pickFiles = (files) => { ipcMain.removeHandler('choose-files'); ipcMain.handle('choose-files', () => files) }

  try {
    const data = process.env.NAQIE_DATA || ''
    if (!/naqie-t14\.7[\\/]?$/.test(data)) throw new Error('NAQIE_DATA must be a folder named naqie-t14.7 (the real history is never used)')
    if (process.env.NAQIE_SAVE_DIR) throw new Error('run without NAQIE_SAVE_DIR: this test checks what settings.json keeps')
    rmSync(saveDir, { recursive: true, force: true })
    check('engine ready with the models', await until(async () => engine.status.status === 'ready' && (await engine.call('/health')).models, 120000), engine.status.gpu?.name)
    let s = await page(`window.naqi.setSettings({ folder: ${JSON.stringify(saveDir)}, done_sound: 'on', format: 'mp3' })`)
    await page(`window.dispatchEvent(new CustomEvent('naqi-settings', { detail: { folder: ${JSON.stringify(saveDir)} } }))`)
    await page(`document.querySelector('#later-stop')?.click(); document.querySelector('#upnext-clear')?.click()`)
    check('Naqi in front at the start', await front())

    // ---- 1. Clean and play, paused, minimized: a card with its picture; Play brings Naqi back playing it ----
    pickFiles([LONG])
    await page(`document.querySelector('#choose').click()`)
    await sleep(800)
    let from = Date.now()
    await page(`document.querySelector('#go').click()`)
    check('Clean and play: it plays while cleaned', await until(async () => (await stats()).at > 1, 90000), `${((Date.now() - from) / 1000).toFixed(1)} s`)
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'K' }); win.webContents.sendInputEvent({ type: 'char', keyCode: 'k' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'K' })
    await sleep(500)
    if (!(await stats()).paused) await page(`document.querySelector('#play')?.click()`)
    check('... paused with K', (await stats()).paused)
    win.minimize()
    await sleep(800)
    check('... minimized, no card yet', !(await cardState()).visible && win.isMinimized())
    check('... the cleaning ends while minimized', await until(async () => (await jobState()) === 'done', 240000), `${((Date.now() - from) / 1000).toFixed(1)} s for 5 min`)
    const ended = Date.now()
    check('a card shows', await until(async () => (await cardState()).shown, 4000), `${Date.now() - ended} ms after the end`)
    let c = await cardState()
    note(`card: ${JSON.stringify(c.last && { ...c.last, picture: c.last.picture ? `${c.last.picture.length} chars` : '' })}`)
    check('... kind clean, its title, Ready to watch, length and time', c.last?.kind === 'clean' && /mutes_5min/i.test(c.last.title) && /Ready to watch/.test(c.text) && /^\d+:\d\d · cleaned in \d+/.test(c.last.meta), c.last?.meta)
    check('... the picture of that moment', c.img)
    check('... with sound (the switch is on)', c.last?.sound === true)
    const area = screen.getPrimaryDisplay().workArea
    const b = cardWin().getBounds()
    check('... in the bottom-right corner, over the taskbar', b.x + b.width <= area.x + area.width && b.x + b.width >= area.x + area.width - 12 && b.y + b.height <= area.y + area.height && b.y + b.height >= area.y + area.height - 12, JSON.stringify(b))
    check('... the card never takes the focus (Naqi stays minimized)', win.isMinimized() && !cardWin().isFocused() && !cardWin().isFocusable())
    await sleep(1200)
    await cardShot('1-clean-card')
    const pausedAt = (await stats()).at
    await cardClick('play')
    check('Play: Naqi comes back, playing it on from where it was', await until(async () => win.isVisible() && !win.isMinimized() && !(await stats()).paused, 8000) && Math.abs((await stats()).at - pausedAt) < 3,
      `paused at ${pausedAt.toFixed(1)} s, now ${(await stats()).at.toFixed(1)} s`)
    check('... the card went', !(await cardState()).visible)
    await shot('2-back-playing')

    // ---- 2. The same while it plays: no card (you are watching it) ----
    pickFiles([SYNC])
    check('Naqi in front (so it plays by itself, T14.7b)', await front(), `focused ${win.isFocused()}`)
    await page(`document.querySelector('#watch-back')?.click()`)
    await sleep(700)
    await page(`document.querySelector('#choose').click()`)
    await sleep(800)
    await page(`document.querySelector('#go').click()`)
    const second = async () => (await page(`(async () => (await window.naqi.library()).items.find((i) => /sync_test/.test(i.title))?.id ?? null)()`))
    check('a second Clean and play plays', await until(async () => { const sid = await second(); return sid !== null && (await stats()).id === sid && !(await stats()).paused && (await jobState()) === 'running' }, 60000))
    win.minimize()
    check('... ends while it plays, minimized', await until(async () => (await jobState()) === 'done', 120000))
    await sleep(2500)
    c = await cardState()
    check('... no card (it is playing)', !c.visible, c.visible ? JSON.stringify({ ...c.last, picture: '' }) : `playing ${!(await stats()).paused}`)

    // ---- 3. A Save in the player, minimized: a card; Show in folder; Naqi stays minimized ----
    const id = await page(`(async () => (await window.naqi.library()).items.find((i) => /sync_test/.test(i.title))?.id)()`)
    await page(`window.naqi.startSave(${id}, { fmt: 'mp3', kbps: 192 })`)
    check('Save MP3 while minimized: a card', await until(async () => (await cardState()).shown && (await cardState()).last?.kind === 'save', 60000))
    c = await cardState()
    check('... the file name, MP3, its folder, Open and Show in folder', /sync_test.*\.mp3$/i.test(c.last.title) && /^MP3 · in naqie-t14\.7-saved\\\d{4}-\d\d-\d\d$/.test(c.last.meta) && c.last.buttons.map((x) => x[2]).join() === 'open,folder', `${c.last.title} | ${c.last.meta}`)
    await sleep(1200)
    await cardShot('3-save-card')
    await cardClick('folder')
    await sleep(600)
    check('Show in folder: the saved file in Explorer, Naqi still minimized', calls.some(([k, p]) => k === 'show' && /sync_test.*\.mp3$/i.test(p)) && win.isMinimized(), JSON.stringify(calls))

    // ---- 4. Home's two files saved while in the tray: one card; its time runs out; the mouse holds it ----
    await front()
    await page(`document.querySelector('#watch-back')?.click()`)
    await sleep(700)
    pickFiles([SOUND, FPS30])
    await page(`document.querySelector('#choose').click()`)
    await sleep(900)
    win.hide()
    from = Date.now()
    await page(`document.querySelector('#go').click()`)
    check('Home saves 2 files while in the tray: a card', await until(async () => (await cardState()).shown && (await cardState()).last?.kind === 'save', 180000), `${((Date.now() - from) / 1000).toFixed(1)} s`)
    c = await cardState()
    check('... "2 files saved", only Show in folder', c.last.title === '2 files saved' && c.last.buttons.length === 1 && c.last.buttons[0][2] === 'folder', `${c.last.title} | ${c.last.meta}`)
    const shownAt = Date.now()
    check('... its time runs out (8 s) and it goes', await until(async () => !(await cardState()).visible, 12000), `${((Date.now() - shownAt) / 1000).toFixed(1)} s`)
    // The same card again (a Save of the other one), held by the mouse
    const id1 = await page(`(async () => (await window.naqi.library()).items.find((i) => /mutes_5min/.test(i.title))?.id)()`)
    await page(`window.naqi.startSave(${id}, { fmt: 'mp4', size: 'Original' })`)
    await until(async () => (await cardState()).shown, 60000)
    const cw = cardWin()
    const hb = cw.getBounds()
    cw.webContents.sendInputEvent({ type: 'mouseMove', x: hb.width - 120, y: hb.height - 70 })
    await sleep(10000)
    const held = (await cardState()).visible
    cw.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 })
    cw.webContents.sendInputEvent({ type: 'mouseLeave', x: 2, y: 2 })
    check('... the mouse on it holds it (10 s), and it goes after', held && await until(async () => !(await cardState()).visible, 12000))

    // ---- 5. In front: nothing ----
    check('Naqi in front again', await front(), `focused ${win.isFocused()}`)
    await page(`window.naqi.startSave(${id1}, { fmt: 'mp3', kbps: 128 })`)
    await until(async () => !(await busy()), 60000)
    await sleep(2500)
    check('a Save while Naqi is in front: no card', !(await cardState()).visible)

    // ---- 6. Two links cleaned for later, in the tray: one card for both; Open Naqi ----
    win.hide()
    from = Date.now()
    await page(`window.dispatchEvent(new CustomEvent('naqi-test-later', { detail: ${JSON.stringify([{ url: ZOO, title: 'Me at the zoo', duration: 19 }, { url: PLACE, title: 'Placeholder Video', duration: 94 }])} }))`)
    const seen = new Set()
    const got = await until(async () => {
      const x = await cardState()
      if (x.visible && x.last) seen.add(`${x.last.kind}: ${x.last.title}`)
      return x.visible && x.last?.kind === 'later'
    }, 300000)
    check('two links for later cleaned: one card, once both are clean', got && seen.size === 1, `${((Date.now() - from) / 1000).toFixed(1)} s; cards: ${[...seen].join(' / ')}`)
    c = await cardState()
    check('... "2 videos ready to watch", both titles, Play the first / Open Naqi', c.last.title === '2 videos ready to watch' && /Me at the zoo/.test(c.last.meta) && /Placeholder/.test(c.last.meta) && c.last.ids.length === 2, `${c.last.title} | ${c.last.meta}`)
    await sleep(1200)
    await cardShot('4-later-card')
    await cardClick('later')
    check('Open Naqi: the window is back, the first one picked in the library', await until(async () => win.isVisible() && await page(`document.querySelector('#lib li[data-id="${c.last.ids[0]}"] .lib-row')?.getAttribute('aria-current') === 'true'`), 6000))

    // ---- 7. The sound switch, kept ----
    await page(`document.querySelector('#open-settings').click()`)
    await sleep(900)
    check('Settings: Sound with the done card shows on', await page(`document.querySelector('#set-sound').checked`))
    await page(`document.querySelector('#set-sound').click()`)
    await sleep(400)
    s = JSON.parse(readFileSync(settingsPath, 'utf8'))
    check('Settings: Sound with the done card off, kept', s.done_sound === 'off' && !(await page(`document.querySelector('#set-sound').checked`)))
    win.minimize()
    await page(`window.naqi.startSave(${id1}, { fmt: 'mp4', size: 'Original' })`)
    check('... the next card is silent', await until(async () => (await cardState()).shown && (await cardState()).last?.sound === false, 60000))

    // ---- 8. Light and dark ----
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme
      await sleep(700)
      await cardShot(`5-card-${theme}`)
    }
    nativeTheme.themeSource = realTheme
    await cardClick('close')
    check('x closes it', await until(async () => !(await cardState()).visible, 2000))
    const saved = existsSync(saveDir) ? readdirSync(saveDir, { recursive: true }).filter((f) => /\.(mp3|mp4)$/.test(f)) : []
    note(`saved: ${saved.join(', ')}`)
  } catch (e) {
    check('test ran', false, e.stack || e.message)
  } finally {
    Object.assign(shell, real)
    if (realSettings !== null) writeFileSync(settingsPath, realSettings)
    else rmSync(settingsPath, { force: true })
    note(fails ? `${fails} check(s) FAILED` : 'ALL PASSED')
    writeFileSync(join(outDir, 'log.txt'), log.join('\n') + '\n')
    setTimeout(() => app.quit(), 500)
  }
}
