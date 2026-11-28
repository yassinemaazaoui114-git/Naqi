import { app, ipcMain } from 'electron'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Dev check for T13.11 (run with NAQI_SELFTEST=jump and NAQIE_DATA pointing to a folder named naqie-t13.11, outside
// OneDrive; it is emptied first; GPU, about 6 min): jump anywhere. The 5 min video samples/mutes_5min.mp4 is cleaned
// and played; a click on the time bar at 3:30 (not clean yet) plays there after about one piece's time, the picture
// in sync after it; the lit parts, the edge where it cleans and the tip; its muted parts show in the far part too;
// all of it ends clean. Then the 41 min sound samples/long_41min.mp3: a click at 20:00, then J back into the first
// part (the gap after it is cleaned next), arrow keys, a small window. Log, shots and jump.json in test_out/t13.11/.
const outDir = join(app.getAppPath(), 'test_out', 't13.11')
const VIDEO = join(app.getAppPath(), 'samples', 'mutes_5min.mp4')
const LONG = join(app.getAppPath(), 'samples', 'long_41min.mp3')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function run(win, engine) {
  mkdirSync(outDir, { recursive: true })
  const log = []
  const numbers = {}
  let fails = 0
  const t0 = Date.now()
  const note = (text) => { log.push(`${((Date.now() - t0) / 1000).toFixed(2)} s  ${text}`); console.log('[jumptest]', text) }
  const check = (name, ok, detail = '') => { fails += !ok; note(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`) }
  const page = (js) => win.webContents.executeJavaScript(js)
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(150) } return false }
  const stats = () => page('window.naqiPlayerStats()')
  const watching = () => page(`!document.querySelector('#watch').hidden`)
  const shot = async (name) => { await sleep(400); writeFileSync(join(outDir, name), (await win.webContents.capturePage()).toPNG()) }
  const move = async (x, y) => { win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) }); await sleep(250) }
  const bar = () => page(`(() => { const r = document.querySelector('#timebar').getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width } })()`)
  const setTheme = (t) => page(`(() => { const d = document.documentElement.dataset; if (${JSON.stringify(t)}) d.theme = ${JSON.stringify(t)}; else delete d.theme })()`)
  const tip = () => page(`document.querySelector('#timebar-tip').textContent`)
  const key = async (keyCode) => {
    for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode })
    await sleep(300)
  }
  const clickAt = async (t, len) => {
    const r = await bar()
    const x = r.x + r.w * (t / len)
    await move(x, r.y)
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(r.y), button: 'left', clickCount: 1 })
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(r.y), button: 'left', clickCount: 1 })
    await sleep(200)
  }
  const partWith = (s, t) => s.clean.find(([a, b]) => a <= t && t < b)
  // Seconds from `since` (ms, performance.now()) until it plays again at the jump spot
  const playsAt = async (spot, ms) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const s = await stats()
      if (!s.paused && !s.waiting && s.readyState >= 3 && s.at > spot && s.at < spot + 30) return s
      await sleep(100)
    }
    return null
  }
  const play = async (path, label) => {
    // From Home (the player opens by itself only when Home is shown); the item before is closed
    if (await watching()) { await page(`document.querySelector('#watch-back').click()`); await sleep(800) }
    if (await page(`!document.querySelector('#corner').hidden`)) { await page(`document.querySelector('#corner-close').click()`); await sleep(800) }
    const before = (await stats()).id
    ipcMain.removeHandler('choose-files')
    ipcMain.handle('choose-files', () => [path])
    await page(`document.querySelector('#choose').click()`)
    await sleep(800)
    await page(`document.querySelector('#go').click()`)
    check(`the player opens with ${label}`, await until(async () => (await watching()) && (await stats()).id !== before && (await stats()).id !== null, 120000))
    await until(async () => (await stats()).firstPlaying !== null, 120000)
  }

  try {
    const data = process.env.NAQIE_DATA || ''
    if (!/naqie-t13\.11[\\/]?$/.test(data)) throw new Error('NAQIE_DATA must be a folder named naqie-t13.11 (the real history is never used)')
    rmSync(data, { recursive: true, force: true })
    check('engine ready with the models', await until(async () => engine.status.status === 'ready' && (await engine.call('/health')).models, 120000), engine.status.gpu?.name)
    const theme = await page('document.documentElement.dataset.theme || null')

    // ----- The 5 min video: a click at 3:30 -----
    await play(VIDEO, 'the 5 min video')
    let s = await stats()
    const len = s.length
    check('only the first part is clean when it starts', s.live && s.clean.length === 1 && s.clean[0][1] < 210, JSON.stringify(s.clean))
    let r = await bar()
    await move(r.x + r.w * (210 / len), r.y)
    const t1 = await tip()
    check('hovering a part not clean yet says a click cleans it first', t1.includes('a click cleans it first'), `"${t1}"`)
    const jumpAt = Date.now()
    await clickAt(210, len)
    s = await stats()
    check('the click lands at 3:30 (not held back at the clean edge)', Math.abs(s.at - 210) < 1.5 && Math.abs(s.jumps.at(-1).to - 210) < 1.5, `at ${s.at.toFixed(1)} s`)
    const note1 = await page(`document.querySelector('#watch-note').textContent`)
    check('... and says it is cleaned first', note1.startsWith('Cleaning this part first'), `"${note1}"`)
    check('the edge moves to where it cleans now', await until(async () => { const x = await stats(); return x.front > 150 && x.front <= 210 }, 5000), `front ${(await stats()).front.toFixed(1)} s`)
    const back = await playsAt(209, 60000)
    const wait1 = (Date.now() - jumpAt) / 1000
    numbers.video_jump_s = +wait1.toFixed(1)
    check('it plays at 3:30 after about one piece\'s time', back && wait1 <= 30, `${wait1.toFixed(1)} s after the click (the first piece: about 17 s)`)
    s = await stats()
    check('two clean parts are lit, with the gap between', s.clean.length === 2 && (await page(`document.querySelector('.timebar-parts').children.length`)) === 1, JSON.stringify(s.clean.map(([a, b]) => [+a.toFixed(1), +b.toFixed(1)])))
    await setTheme('dark')
    await shot('two-parts-dark.png')
    await setTheme('light')
    await shot('two-parts-light.png')
    await setTheme(theme)
    // Sync over 15 s after the jump
    await page('window.naqiPlayerStats().sync.length = 0')
    await sleep(15000)
    const errs = (await stats()).sync.map((x) => Math.abs(x[1]) * 1000).sort((a, b) => a - b)
    const max = errs.at(-1) ?? NaN
    numbers.video_sync_after_jump_ms = { n: errs.length, median: errs[errs.length >> 1], max }
    check('picture in sync after the jump (max 50 ms)', errs.length > 100 && max <= 50, `${errs.length} frames, median ${errs[errs.length >> 1]?.toFixed(0)} ms, max ${max.toFixed(0)} ms`)
    check('muted parts show in the far part too', await until(async () => (await stats()).mutes.parts.some(([a]) => a > 200), 15000) || !(await stats()).live,
      `${(await stats()).mutes.parts.length} parts`)
    check('all of it ends clean', await until(async () => !(await stats()).live, 120000))
    s = await stats()
    check('... the time bar is one clean part again', (await page(`document.querySelector('.timebar-parts').children.length`)) === 0 && s.mutes.parts.length >= 25, `${s.mutes.parts.length} muted parts`)

    // ----- The 41 min sound: a click at 20:00, then back into the first part -----
    await play(LONG, 'the 41 min sound')
    s = await stats()
    const L = s.length
    const jump2 = Date.now()
    await clickAt(1200, L)
    const back2 = await playsAt(1199, 60000)
    const wait2 = (Date.now() - jump2) / 1000
    numbers.long_jump_s = +wait2.toFixed(1)
    check('41 min: it plays at 20:00 after about one piece\'s time', back2 && wait2 <= 30, `${wait2.toFixed(1)} s after the click`)
    // J (10 s back) three times does not move the cleaning (still in the part after 20:00); then a jump into the first part
    for (let i = 0; i < 3; i++) await key('J')
    await sleep(800)
    s = await stats()
    check('J inside the far part: the cleaning stays there', s.front > 1200, `front ${s.front.toFixed(0)} s, at ${s.at.toFixed(0)} s`)
    const first = s.clean.find(([a]) => a === 0)
    await clickAt(Math.max(5, first[1] - 40), L)
    check('a jump into the first part, 40 s before its end: the gap after it is cleaned next', await until(async () => { const x = await stats(); return Math.abs(x.front - first[1]) < 2 }, 8000),
      `front ${(await stats()).front.toFixed(1)} s, first part ends at ${first[1].toFixed(1)} s`)
    check('... it never waits there (the gap is clean before the playhead reaches it)', await until(async () => { const x = await stats(); return x.at > first[1] + 5 }, 60000) && !(await stats()).waits.some((w) => Math.abs(w.at - first[1]) < 3),
      `waits ${JSON.stringify((await stats()).waits.map((w) => [+w.at.toFixed(1), +w.s.toFixed(1)]))}`)
    // Right / Left (5 s) and a click near the end
    await key('Right')
    await key('Left')
    s = await stats()
    check('arrow keys still step inside the clean part', !s.waiting && partWith(s, s.at), `at ${s.at.toFixed(1)} s`)
    const jump3 = Date.now()
    await clickAt(L - 50, L)
    const back3 = await playsAt(L - 51, 60000)
    numbers.long_near_end_s = +((Date.now() - jump3) / 1000).toFixed(1)
    check('a click 50 s before the end plays there', !!back3, `${numbers.long_near_end_s} s after the click`)
    const size = win.getSize()
    win.setSize(720, 480)
    await sleep(700)
    await shot('small.png')
    s = await stats()
    numbers.long_parts = s.clean.map(([a, b]) => [+a.toFixed(1), +b.toFixed(1)])
    check('small window: the parts still drawn', (await page(`document.querySelector('.timebar-parts').children.length`)) === s.clean.filter(([a]) => a > 0).length, JSON.stringify(numbers.long_parts))
    win.setSize(...size)
    await sleep(400)
    await shot('long-parts.png')
  } catch (e) {
    check('test ran', false, e.stack || e.message)
  } finally {
    note(fails ? `${fails} check(s) FAILED` : 'ALL PASSED')
    writeFileSync(join(outDir, 'selftest-log.txt'), log.join('\n') + '\n')
    writeFileSync(join(outDir, 'selftest.json'), JSON.stringify(numbers, null, 1))
    setTimeout(() => app.quit(), 500)
  }
}
