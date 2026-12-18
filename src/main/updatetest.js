import { app } from 'electron'
import { createHash } from 'node:crypto'
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'

// Update self-test (T14.1, NAQI_SELFTEST=update), run in the test copy made by build/make-update-test.mjs
// (an "installed" Naqi 6.0.0, and a version 6.0.1 served here by a small local server). Two parts, as Naqi restarts:
// 6.0.0: the card (version, notes, size); Later changes nothing; a download cut halfway says so and changes nothing;
//        Cancel; Escape; Install, Hide while it downloads, the card back when it is ready; Restart now.
// 6.0.1: Naqi came back by itself as 6.0.1 ("Naqi is now 6.0.1"), the new window and Electron files are in, the
//        engine and its models untouched and ready, the data folder and settings unchanged, the old files removed.
const base = () => dirname(dirname(process.execPath))   // %TEMP%\naqie-t14.1 (the app is in its app\ folder)
const outDir = () => process.env.NAQI_TEST_OUT || join(base(), 'out')
const settingsFiles = () => ['settings.json', 'theme.json'].map((f) => join(app.getPath('userData'), f))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const hashOf = (p) => (existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 12) : 'none')

export async function run(win, engine, _tray, _web, updater) {
  mkdirSync(outDir(), { recursive: true })
  const logFile = join(outDir(), 'log.txt')
  const t0 = Date.now()
  const part = app.getVersion()
  const note = (t) => { appendFileSync(logFile, `[${part}] ${((Date.now() - t0) / 1000).toFixed(2)} s  ${t}\n`); console.log('[updatetest]', t) }
  let fails = 0
  const check = (name, ok, detail = '') => { if (!ok) fails++; note(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`) }
  const page = (js) => win.webContents.executeJavaScript(js)
  const card = () => page('window.naqiUpdate?.() || null')
  const until = async (what, test, ms = 30000) => {
    const end = Date.now() + ms
    while (Date.now() < end) { const v = await test(); if (v) return v; await sleep(150) }
    throw new Error(`waited ${ms / 1000} s for ${what}`)
  }
  const click = (sel) => page(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return false; b.click(); return true })()`)
  const shot = async (name) => writeFileSync(join(outDir(), `${part}-${name}.png`), (await win.webContents.capturePage()).toPNG())
  const appDir = dirname(process.execPath)
  const pieces = () => readFileSync(join(process.resourcesPath, 'pieces.json'), 'utf8')
  const stageDir = join(process.env.NAQI_UPDATE_DIR, 'v6.0.1')
  const marker = join(outDir(), 'before.json')
  try {
    note(`app ${appDir}, version ${part}, packaged ${app.isPackaged}`)
    if (part === '6.0.0') {
      // the local server: serves the feed folder; "cut" sends half of a pack, then hangs up
      let mode = 'ok'
      const feedDir = join(base(), 'feed')
      const server = createServer((req, res) => {
        const name = decodeURIComponent(req.url.split('?')[0].slice(1))
        const file = join(feedDir, name)
        if (!/^[\w.-]+$/.test(name) || !existsSync(file)) { res.writeHead(404); return res.end() }
        const size = statSync(file).size
        res.writeHead(200, { 'Content-Length': size })
        if (mode === 'cut' && name !== 'naqi-update.json') {
          const s = createReadStream(file, { start: 0, end: Math.floor(size / 2) })
          s.on('end', () => req.socket.destroy())
          return s.pipe(res, { end: false })
        }
        if (mode === 'slow' && name !== 'naqi-update.json') {   // slow enough to click Hide and Cancel while it runs
          const s = createReadStream(file, { highWaterMark: 4 << 20 })
          s.on('data', (c) => { s.pause(); res.write(c); setTimeout(() => s.resume(), 120) })
          return s.on('end', () => res.end())
        }
        createReadStream(file).pipe(res)
      })
      await new Promise((r) => server.listen(0, '127.0.0.1', r))
      updater.setFeed(`http://127.0.0.1:${server.address().port}/naqi-update.json`)
      const feed = JSON.parse(readFileSync(join(feedDir, 'naqi-update.json'), 'utf8'))
      await until('the engine', () => engine.status.status === 'ready', 240000)
      const data = process.env.NAQIE_DATA
      writeFileSync(join(data, 'kept-by-the-update.txt'), 'this stays')
      const before = { pieces: pieces(), settings: settingsFiles().map(hashOf), data: existsSync(join(data, 'history.db')) }
      writeFileSync(marker, JSON.stringify(before))

      // the offer
      await updater.check({ force: true })
      let c = await until('the card', async () => { const s = await card(); return s?.open && s.state === 'offer' ? s : null })
      const text = await page(`document.querySelector('#upd').innerText`)
      check('card: version and size', /6\.0\.0\s*→\s*6\.0\.1/.test(text) && /MB/.test(text), text.split('\n').slice(0, 2).join(' | '))
      check('card: what is new', feed.notes.every((n) => text.includes(n)), `${feed.notes.length} notes`)
      check('card: only the window and Electron files', c.size === feed.pieces.app.files[0].size + feed.pieces.shell.files.reduce((a, f) => a + f.size, 0), `${(c.size / 1e6).toFixed(1)} MB`)
      await sleep(400); await shot('1-offer')
      // Later
      await click('#upd [data-do=later]')
      c = await until('the card to close', async () => { const s = await card(); return !s.open ? s : null })
      check('Later closes it, nothing downloaded', c.state === 'none' && !existsSync(stageDir) && pieces() === before.pieces)
      // a download cut halfway
      mode = 'cut'
      await updater.check({ force: true })
      await until('the card', async () => (await card())?.state === 'offer')
      await click('#upd [data-do=install]')
      c = await until('the failure', async () => { const s = await card(); return s.state === 'fail' ? s : null }, 60000)
      const failText = await page(`document.querySelector('#upd').innerText`)
      check('a cut download says so', /download stopped/i.test(failText) && /Nothing was changed/.test(failText), c.error)
      check('a cut download changes nothing', !existsSync(stageDir) && pieces() === before.pieces && app.getVersion() === '6.0.0')
      await sleep(300); await shot('2-failed')
      // Escape = Later
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
      c = await until('Escape to close it', async () => { const s = await card(); return !s.open ? s : null }, 5000).catch(() => null)
      check('Escape closes it', !!c)
      // Cancel while it downloads
      mode = 'slow'
      await updater.check({ force: true })
      await until('the card', async () => (await card())?.state === 'offer')
      await click('#upd [data-do=install]')
      await until('some bytes', async () => (await card()).got > 0)
      await sleep(300); await shot('3-downloading')
      await click('#upd [data-do=cancel]')
      c = await until('the cancel', async () => { const s = await card(); return s.state === 'offer' ? s : null })
      check('Cancel goes back to the offer, nothing kept', !existsSync(stageDir))
      // Install, Hide while downloading, the card comes back when it is ready
      await click('#upd [data-do=install]')
      await until('some bytes', async () => (await card()).got > 0)
      await click('#upd [data-do=hide]')
      c = await until('Hide', async () => { const s = await card(); return !s.open && s.state === 'down' ? s : null }, 5000)
      check('Hide: the card closes, the download goes on', !!c, `${(c.got / 1e6).toFixed(1)} MB so far`)
      mode = 'ok'
      const tDown = Date.now()
      c = await until('ready', async () => { const s = await card(); return s.state === 'ready' && s.open ? s : null }, 180000)
      check('ready: the card is back', true, `${((Date.now() - tDown) / 1000).toFixed(1)} s after Hide`)
      check('the download is unpacked next to the app', existsSync(join(stageDir, 'app', 'package.json')) && existsSync(join(stageDir, 'shell', 'update-test-6.0.1.txt')) && !existsSync(join(stageDir, 'engine')))
      check('nothing installed yet', pieces() === before.pieces && app.getVersion() === '6.0.0')
      await sleep(400); await shot('4-ready')
      server.close()
      note('Restart now')
      await click('#upd [data-do=restart]')
      return   // Naqi quits; the installer step runs; Naqi 6.0.1 starts with the same environment
    }

    if (part === '6.0.1') {
      const before = JSON.parse(readFileSync(marker, 'utf8'))
      check('Naqi came back as 6.0.1 by itself', true, `${app.getPath('exe')}`)
      const toast = await until('the toast', () => page(`[...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ')`), 15000).catch(() => '')
      check('it says "Naqi is now 6.0.1"', /Naqi is now 6\.0\.1/.test(toast), toast.replace(/\n/g, ' '))
      await sleep(700); await shot('5-updated')
      const now = JSON.parse(pieces())
      const feed = JSON.parse(readFileSync(join(base(), 'feed', 'naqi-update.json'), 'utf8'))
      check('pieces.json is the new one', now.app === feed.pieces.app.id && now.shell === feed.pieces.shell.id && now.engine === 'test-engine')
      check('Electron files replaced', existsSync(join(appDir, 'update-test-6.0.1.txt')))
      const log = readFileSync(join(process.env.NAQI_UPDATE_DIR, 'apply.log'), 'utf8')
      check('installer step log', /done/.test(log), log.trim().split('\n').map((l) => l.slice(13)).join(' / '))
      await until('the old files to go', () => !existsSync(join(process.resourcesPath, 'app.old')) && !existsSync(stageDir), 30000).catch(() => {})
      check('old window and the download removed', !existsSync(join(process.resourcesPath, 'app.old')) && !existsSync(stageDir))
      check('settings unchanged', JSON.stringify(settingsFiles().map(hashOf)) === JSON.stringify(before.settings))
      const data = process.env.NAQIE_DATA
      check('data folder unchanged', existsSync(join(data, 'kept-by-the-update.txt')) && existsSync(join(data, 'history.db')) === before.data)
      await until('the engine', () => engine.status.status === 'ready', 240000)
      check('engine (not in the update) ready', engine.status.status === 'ready', JSON.stringify(engine.status.gpu))
      check('models still there', existsSync(join(process.resourcesPath, 'engine', '_internal', 'models')))
      const s = await card()
      check('no card after the update', !s.open && s.state === 'none')
    }
  } catch (e) {
    check('test ran', false, e.stack || e.message)
  }
  note(`part ${part}: ${fails ? fails + ' FAILED' : 'all passed'}`)
  if (part === '6.0.1' || fails) app.quit()
}
