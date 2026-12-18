import { app, nativeTheme, shell } from 'electron'
import { execFile } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Dev check for T14.5 (run with NAQI_SELFTEST=saved and NAQIE_DATA pointing to a folder named naqie-t14.5, outside
// OneDrive): the Saved files page on the real page, by mouse clicks. Empty first, then engine/seed_saved.py adds
// 4 saved files from 3 items (player saves and a Home save, today and yesterday). Checks the list, its order, groups,
// quality, the MP4 / MP3 choice, Open / Show in folder / Open folder (Windows' calls are caught, nothing opens),
// a deleted file shown as gone, Open on a file deleted after the list was read, Back / Escape / from Settings,
// light, dark and a small window. Log and shots in test_out/t14.5/. No GPU work, no internet.
const outDir = join(app.getAppPath(), 'test_out', 't14.5')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function run(win, engine) {
  mkdirSync(outDir, { recursive: true })
  const log = []
  let fails = 0
  const t0 = Date.now()
  const note = (text) => { log.push(`${((Date.now() - t0) / 1000).toFixed(2)} s  ${text}`); console.log('[savedtest]', text) }
  const check = (name, ok, detail = '') => { fails += !ok; note(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`) }
  const page = (js) => win.webContents.executeJavaScript(js)
  const shot = async (name) => { await sleep(500); writeFileSync(join(outDir, name), (await win.webContents.capturePage()).toPNG()) }
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(150) } return false }
  const key = async (keyCode) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode }); await sleep(200) }
  // A real mouse click in the middle of an element (the page's own click when the window is not painted)
  const click = async (sel) => {
    const r = await page(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } })()`)
    if (!r) throw new Error(`nothing to click: ${sel}`)
    await sleep(80)
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: r.x, y: r.y, button: 'left', clickCount: 1 })
    await sleep(350)
  }
  const rows = () => page(`[...document.querySelectorAll('#saved-list .saved-row')].map((r) => ({ name: r.querySelector('.saved-name').textContent, meta: r.querySelector('.saved-meta').textContent, here: r.dataset.here === 'true', buttons: r.querySelectorAll('button').length }))`)
  const names = async () => (await rows()).map((r) => r.name)
  const row = (name) => `#saved-list .saved-row[data-path$=${JSON.stringify('\\' + name)}]`
  const theme = nativeTheme.themeSource
  const calls = []
  const real = { openPath: shell.openPath, showItemInFolder: shell.showItemInFolder }
  const [w, h] = win.getSize()

  try {
    const data = process.env.NAQIE_DATA || ''
    if (!/naqie-t14\.5[\\/]?$/.test(data)) throw new Error('NAQIE_DATA must be a folder named naqie-t14.5 (the real history is never used)')
    // Windows' open and show calls are caught: nothing opens on the screen during the test
    shell.openPath = async (p) => { calls.push(['open', p]); return '' }
    shell.showItemInFolder = (p) => { calls.push(['show', p]) }
    if (await page(`document.body.dataset.side === 'closed'`)) await page(`document.querySelector('#rail-open').click()`)
    check('engine ready', await until(() => engine.status.status === 'ready', 90000), engine.status.gpu?.name)
    await sleep(800)

    // Empty: the button at the foot of the library opens the page
    await click('#open-saved')
    check('the foot button opens the page', await until(() => page(`!document.querySelector('#saved').hidden`), 3000))
    check('... marked as the page shown', await page(`document.querySelector('#open-saved').getAttribute('aria-current') === 'page'`))
    check('... Back says where it goes', await page(`document.querySelector('#saved-back').getAttribute('aria-label')`) === 'Back to Home')
    check('nothing saved: the empty card, no tools', await until(() => page(`!document.querySelector('#saved-empty').hidden && document.querySelector('#saved-tools').hidden`), 3000))
    nativeTheme.themeSource = 'dark'
    await shot('1-empty-dark.png')
    await click('#saved-back')
    check('Back returns to Home', await until(() => page(`!document.querySelector('.home').hidden && document.querySelector('#saved').hidden`), 2000))

    // Seed: 4 files from 3 items
    const seeded = await new Promise((resolve, reject) => execFile('py', ['-3.12', join(app.getAppPath(), 'engine', 'seed_saved.py'), join(data, 'saved-out')],
      { env: process.env, windowsHide: true }, (err, out, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(JSON.parse(out)))))
    const files = seeded.files
    const t1 = Date.now()
    await click('#open-saved')
    check('4 files listed', await until(async () => (await rows()).length === 4, 5000), `${Date.now() - t1} ms`)
    check('newest first', JSON.stringify(await names()) === JSON.stringify(['The bar-headed goose.mp3', 'The bar-headed goose.mp4', 'Big Buck Bunny.mp3', 'Friday talk.mp4']), (await names()).join(' | '))
    const groups = await page(`[...document.querySelectorAll('.saved-group')].map((g) => g.querySelector('.card-title').textContent + ' ' + g.querySelectorAll('.saved-row').length)`)
    check('a card per day folder: Today 3, Yesterday 1', JSON.stringify(groups) === '["Today 3","Yesterday 1"]', groups.join(', '))
    const r = await rows()
    check('quality, size and time on each row', /^MP3192 kbps · [\d.]+ [KM]B · \d\d:\d\d$/.test(r[0].meta) && /^MP4720p · /.test(r[1].meta) && /^MP3320 kbps/.test(r[2].meta) && /^MP4480p/.test(r[3].meta), r.map((x) => x.meta).join(' | '))
    check('count line', await page(`document.querySelector('#saved-count').textContent`) === '4 files · ' + (await page(`document.querySelector('#saved-count').textContent`)).split(' · ')[1], await page(`document.querySelector('#saved-count').textContent`))
    check('every row has Open and Show in folder', r.every((x) => x.here && x.buttons === 2))
    nativeTheme.themeSource = 'light'
    await shot('2-list-light.png')
    nativeTheme.themeSource = 'dark'
    await shot('3-list-dark.png')

    // MP4 / MP3 / All
    await click('#saved-kind [data-value="MP4"]')
    check('MP4 only', JSON.stringify(await names()) === JSON.stringify(['The bar-headed goose.mp4', 'Friday talk.mp4']), (await names()).join(' | '))
    await click('#saved-kind [data-value="MP3"]')
    check('MP3 only', JSON.stringify(await names()) === JSON.stringify(['The bar-headed goose.mp3', 'Big Buck Bunny.mp3']), (await names()).join(' | '))
    await click('#saved-kind [data-value="all"]')
    check('All again', (await rows()).length === 4)

    // Open, Show in folder, Open folder (caught)
    calls.length = 0
    await click(`${row('The bar-headed goose.mp4')} [data-act="open"]`)
    check('Open opens that file in its Windows app', await until(() => calls.length > 0, 2000) && calls[0][0] === 'open' && calls[0][1] === files['The bar-headed goose.mp4'], JSON.stringify(calls[0]))
    calls.length = 0
    await click(`${row('Big Buck Bunny.mp3')} [data-act="show"]`)
    check('Show in folder shows that file', calls[0]?.[0] === 'show' && calls[0]?.[1] === files['Big Buck Bunny.mp3'], JSON.stringify(calls[0]))
    calls.length = 0
    await click('.saved-group:last-child [data-act="folder"]')
    check('Open folder opens the day folder', calls[0]?.[0] === 'open' && files['Friday talk.mp4'].startsWith(calls[0]?.[1]), JSON.stringify(calls[0]))
    calls.length = 0
    const refused = await page(`window.naqi.openSaved(${JSON.stringify(join(data, 'history.db'))}).then(() => 'opened', (e) => e.message)`)
    check('Open refuses a file that is not a saved one', refused !== 'opened' && calls.length === 0, refused.replace(/^Error invoking[^:]+: (Error: )?/, ''))

    // A file deleted outside Naqi: gone when Naqi comes to the front
    rmSync(files['Big Buck Bunny.mp3'])
    await page(`window.dispatchEvent(new Event('focus'))`)
    check('a deleted file shows as gone', await until(async () => (await rows()).some((x) => !x.here), 3000))
    const gone = (await rows()).find((x) => !x.here)
    check('... still listed, named, no buttons', gone?.name === 'Big Buck Bunny.mp3' && gone.meta === 'MP3Moved or deleted' && gone.buttons === 0, JSON.stringify(gone))
    check('... the size counts only files there', !(await page(`document.querySelector('#saved-count').textContent`)).includes('NaN'), await page(`document.querySelector('#saved-count').textContent`))
    await shot('4-gone-dark.png')
    // Deleted after the list was read: Open says so and the row turns gone
    rmSync(files['The bar-headed goose.mp3'])
    calls.length = 0
    await click(`${row('The bar-headed goose.mp3')} [data-act="open"]`)
    check('Open on a file deleted just now: nothing opens, the row turns gone', await until(async () => (await rows()).find((x) => x.name === 'The bar-headed goose.mp3')?.here === false, 3000) && calls.length === 0)

    // Settings and back, Escape
    await click('#open-settings')
    await sleep(500)
    check('Settings from Saved files: Back goes to Saved files', await page(`document.querySelector('#settings-back').getAttribute('aria-label')`) === 'Back to Saved files')
    await click('#settings-back')
    check('... and returns there', await until(() => page(`!document.querySelector('#saved').hidden`), 2000))
    check('Back from Saved files still says Home', await page(`document.querySelector('#saved-back').getAttribute('aria-label')`) === 'Back to Home')
    await key('Escape')
    check('Escape leaves the page', await until(() => page(`document.querySelector('#saved').hidden`), 2000))
    check('... the foot button is no longer marked', await page(`!document.querySelector('#open-saved').hasAttribute('aria-current')`))
    await page(`document.querySelector('#rail-saved').click()`)
    check('the strip button opens it too', await until(() => page(`!document.querySelector('#saved').hidden`), 2000))

    // Small window
    win.setSize(780, 620)
    await sleep(700)
    const fits = await page(`(() => { const p = document.querySelector('#saved').getBoundingClientRect(); return [...document.querySelectorAll('#saved .saved-row button, #saved-kind')].every((b) => { const r = b.getBoundingClientRect(); return r.left >= p.left && r.right <= p.right + 0.5 }) })()`)
    check('small window: every button fits', fits)
    const footFits = await page(`(() => { const s = document.querySelector('.side').getBoundingClientRect(); return ['#open-saved', '#open-settings', '#open-report'].every((q) => { const r = document.querySelector(q).getBoundingClientRect(); return r.width === 0 || (r.left >= s.left && r.right <= s.right + 0.5) }) })()`)
    check('small window: the library foot fits', footFits)
    nativeTheme.themeSource = 'light'
    await shot('5-small-light.png')
    win.setSize(w, h)
  } catch (e) {
    check('test ran', false, e.message)
  } finally {
    Object.assign(shell, real)
    nativeTheme.themeSource = theme
    note(fails ? `${fails} check(s) FAILED` : 'ALL PASSED')
    writeFileSync(join(outDir, 'log.txt'), log.join('\n') + '\n')
    setTimeout(() => app.quit(), 500)
  }
}
