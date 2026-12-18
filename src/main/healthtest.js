import { app, clipboard } from 'electron'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { delimiter, join } from 'node:path'

// Dev check for T14.4 (run with NAQI_SELFTEST=health and NAQIE_DATA pointing to a folder named naqie-t14.4, outside
// OneDrive; GPU + internet, ~2 min): the Health check group on the Settings page, by real clicks. The data folder gets
// a copy of the downloaded yt-dlp without its YouTube solver, so that part needs you and "Get it again" downloads it
// (the others are ok on this PC). Then the engine starts again with ffmpeg off its PATH and a nearly full disk
// (NAQI_TEST_FREE_GB): ffmpeg is named broken, the space needs you and "Keep fewer" points at the keep rule. Copy
// details (nothing private), a page reload keeps "Last checked today", light and dark, small window. The real
// settings.json is put back. Log and shots in test_out/t14.4/.
const outDir = join(app.getAppPath(), 'test_out', 't14.4')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function run(win, engine) {
  mkdirSync(outDir, { recursive: true })
  const log = []
  let fails = 0
  const t0 = Date.now()
  const note = (text) => { log.push(`${((Date.now() - t0) / 1000).toFixed(2)} s  ${text}`); console.log('[healthtest]', text) }
  const check = (name, ok, detail = '') => { fails += !ok; note(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`) }
  const page = (js) => win.webContents.executeJavaScript(js)
  const shot = async (name) => {
    await sleep(500)
    try { writeFileSync(join(outDir, name), (await win.webContents.capturePage()).toPNG()) } catch (e) { note(`no shot ${name}: ${e.message}`) }
  }
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100) } return false }
  const click = async (sel, wait = 400) => {
    await page(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' })`)
    await sleep(250)
    const [x, y] = await page(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`)
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) })
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 })
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 })
    await sleep(wait)
  }
  const rows = () => page(`Object.fromEntries([...document.querySelectorAll('#health-list .h-row')].map((r) => [r.dataset.part, [r.dataset.s, r.querySelector('.h-say').textContent]]))`)
  const runCheck = async (label) => {
    const start = Date.now()
    await click('#health-check', 100)
    const ticks = []
    let last = ''
    const done = await until(async () => {
      const r = await rows()
      const now = Object.entries(r).filter(([, [st]]) => !['wait', 'run'].includes(st)).map(([p]) => p).join(',')
      if (now !== last) { ticks.push(`${now.split(',').pop()} ${((Date.now() - start) / 1000).toFixed(1)} s`); last = now }
      return page(`!document.querySelector('#health-check').disabled && document.querySelector('#health-end').dataset.s !== ''`)
    }, 60000)
    check(`${label}: the check finished`, done, `${((Date.now() - start) / 1000).toFixed(1)} s`)
    note(`  ticked one by one: ${ticks.join(' | ')}`)
    const r = await rows()
    for (const [part, [st, say]] of Object.entries(r)) note(`  ${part.padEnd(7)} ${st.padEnd(5)} ${say}`)
    return r
  }

  const settingsPath = join(app.getPath('userData'), 'settings.json')
  const realSettings = existsSync(settingsPath) ? readFileSync(settingsPath) : null
  const envBefore = engine.env
  const reloadEngine = async (extra) => {
    engine.env = () => ({ ...envBefore(), ...extra })
    engine.reload()
    await sleep(500)
    return until(() => engine.status.status === 'ready', 90000)
  }

  try {
    const data = process.env.NAQIE_DATA || ''
    if (!/naqie-t14\.4[\\/]?$/.test(data)) throw new Error('NAQIE_DATA must be a folder named naqie-t14.4 (the real data folder is never used)')
    check('engine ready', await until(() => engine.status.status === 'ready', 90000), engine.status.gpu?.name)

    // The downloaded yt-dlp without its solver, in the test's data folder; the engine starts again to use it
    const real = join(homedir(), 'Naqi-data', 'yt-dlp')
    const version = existsSync(real) ? readdirSync(real).filter((n) => /^[\d.]+$/.test(n)).sort().pop() : null
    if (version) {
      rmSync(join(data, 'yt-dlp'), { recursive: true, force: true })
      cpSync(join(real, version, 'yt_dlp'), join(data, 'yt-dlp', version, 'yt_dlp'), { recursive: true })
      check('engine back with the copied yt-dlp', await reloadEngine({}), version)
    } else note('no downloaded yt-dlp on this PC: the solver part checks the one that came with Naqi')

    await sleep(2500)   // the launch intro has gone
    await page(`window.naqi.setSettings({ health_last: '' })`)
    await page(`location.reload()`)
    await until(() => page(`document.readyState === 'complete' && !!document.querySelector('#open-settings')`), 20000)
    await sleep(2500)
    await page(`document.documentElement.dataset.theme = 'dark'`)
    await click('#open-settings', 900)
    check('Settings shows Not checked yet', (await page(`document.querySelector('#health-end').textContent`)).includes('Not checked yet'))
    const first = Date.now()
    await click('#health-check', 0)
    await sleep(150)
    check('rows tick: the first is checking, the button waits', await page(`document.querySelector('[data-part="ytdlp"]').dataset.s === 'run' || document.querySelector('[data-part="ytdlp"]').dataset.s === 'ok'`) &&
      await page(`document.querySelector('#health-check').disabled`))
    await until(() => page(`!document.querySelector('#health-check').disabled`), 60000)
    note(`first check (models read in full): ${((Date.now() - first) / 1000).toFixed(1)} s`)

    // 1. This PC with the solver removed
    let r = await runCheck('this PC, solver removed')
    for (const part of ['ytdlp', 'ffmpeg', 'gpu', 'models', 'space']) check(`${part} ok on this PC`, r[part][0] === 'ok')
    if (version) {
      check('the solver needs you, in plain words', r.solver[0] === 'warn' && /YouTube/.test(r.solver[1]), r.solver[1])
      check('its row says what to do, with Get it again', await page(`!!document.querySelector('[data-part="solver"] .h-fix [data-fix="solver"]')`))
      check('the end says one thing needs you', (await page(`document.querySelector('#health-end').textContent`)).includes('One thing needs you'))
      await shot('1-solver-dark.png')
      const t = Date.now()
      await click('[data-part="solver"] [data-fix="solver"]', 100)
      check('Get it again: the solver is back, ok', await until(async () => (await rows()).solver[0] === 'ok', 60000), `${((Date.now() - t) / 1000).toFixed(1)} s; ${(await rows()).solver[1]}`)
      check('the solver is next to the yt-dlp', existsSync(join(data, 'yt-dlp', version, 'yt_dlp_ejs')))
      check('the end now says all good', (await page(`document.querySelector('#health-end').textContent`)).includes('All good'))
    } else check('solver ok', r.solver[0] === 'ok')
    await shot('2-all-good-dark.png')

    // Copy details: every part, nothing private
    await clipboard.writeText('')
    await click('#health-end .copy-details', 600)
    const copied = await clipboard.readText()
    writeFileSync(join(outDir, 'copied.txt'), copied)
    let user = ''
    try { user = userInfo().username } catch { /* none */ }
    check('Copy details has every part and the versions', ['Health check', 'Link reader', 'YouTube solver', 'Sound and video tool', 'Graphics card', 'Cleaning models', 'Free space', 'yt-dlp'].every((w) => copied.includes(w)))
    check('Copy details has nothing private', !copied.toLowerCase().includes(homedir().toLowerCase()) && !(user.length > 2 && new RegExp(`\\b${user}\\b`, 'i').test(copied)))
    check('the button says Copied', (await page(`document.querySelector('#health-end .copy-details').textContent`)).includes('Copied'))

    // A reload keeps when it was last checked
    await page(`location.reload()`)
    await until(() => page(`document.readyState === 'complete' && !!document.querySelector('#open-settings')`), 20000)
    await sleep(2500)
    await click('#open-settings', 900)
    const last = await page(`document.querySelector('#health-end').textContent`)
    check('after a reload: Last checked today: all good', last.includes('Last checked today: all good'), last.trim())
    check('the settings file keeps it', JSON.parse(readFileSync(settingsPath, 'utf8')).health_last?.includes('"problems":0'))

    // 2. ffmpeg off the PATH and a nearly full disk: the engine starts again with them
    const path = (process.env.PATH || '').split(delimiter).filter((p) => !existsSync(join(p, 'ffmpeg.exe'))).join(delimiter)
    check('engine back without ffmpeg, disk nearly full', await reloadEngine({ PATH: path, NAQI_TEST_FREE_GB: '1.2' }))
    await page(`document.documentElement.dataset.theme = 'light'`)
    r = await runCheck('ffmpeg renamed, disk nearly full')
    check('ffmpeg is named broken', r.ffmpeg[0] === 'bad' && r.ffmpeg[1].includes('not found'), r.ffmpeg[1])
    check('free space needs you', r.space[0] === 'warn' && r.space[1].includes('1.2 GB'), r.space[1])
    check('the rest still ok', ['ytdlp', 'solver', 'gpu', 'models'].every((p) => r[p][0] === 'ok'))
    check('the end says 2 things need you', (await page(`document.querySelector('#health-end').textContent`)).includes('2 things need you'))
    check('the engine kept running', engine.status.status === 'ready')
    await page(`document.querySelector('[data-part="ffmpeg"]').scrollIntoView({ block: 'start' })`)
    await shot('3-broken-light.png')
    await click('[data-part="space"] [data-fix="keep"]', 300)
    check('Keep fewer points at Cleaned sounds kept', await page(`(() => { const g = document.querySelector('#set-keep').closest('.set-group'); const r = g.getBoundingClientRect(); return g.classList.contains('is-pointed') && r.top >= 0 && r.bottom <= innerHeight + 40 })()`))
    await shot('4-keep-pointed-light.png')

    // Small window
    const [w, h] = win.getSize()
    win.setSize(780, 620)
    await sleep(600)
    await page(`document.querySelector('[data-part="ffmpeg"]').scrollIntoView({ block: 'start' })`)
    check('small window: nothing wider than the page', await page(`document.querySelector('#settings').scrollWidth <= document.querySelector('#settings').clientWidth`))
    await shot('5-small-light.png')
    await page(`document.documentElement.dataset.theme = 'dark'`)
    await shot('6-small-dark.png')
    win.setSize(w, h)

    // Back to the engine as it was
    check('engine back as before', await reloadEngine({}))
  } catch (e) {
    check('test ran', false, e.message)
  } finally {
    engine.env = envBefore
    if (realSettings) writeFileSync(settingsPath, realSettings)
    else rmSync(settingsPath, { force: true })
    note(fails ? `${fails} check(s) FAILED` : 'ALL PASSED')
    writeFileSync(join(outDir, 'log.txt'), log.join('\n') + '\n')
    setTimeout(() => app.quit(), 500)
  }
}
