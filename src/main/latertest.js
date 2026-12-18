import { app } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Dev check for T14.6 Clean for later (run with NAQI_SELFTEST=later and NAQIE_DATA pointing to a folder named
// naqie-t14.6, outside OneDrive; it is emptied first; GPU + internet, about 8 min; no NAQIE_SAVE_DIR: the list is
// checked in settings.json, which is put back after). On the real page, by real clicks and a real paste event:
// four links pasted on Home (one cannot be read) become a list with titles and lengths; Clean 3 for later; Home stays
// free while the three are cleaned one after another in the library's group; each then plays at once from its ready
// sound. Then: x stops the one being cleaned (its row goes, the next one starts), Stop all; a link waits its turn
// while a Clean and play runs; a broken link fails with Try again (after a reload, so the list is kept); several links
// saved as files (MP3) into a test folder. Light / dark and a small window. Log and shots in test_out/t14.6/.
const outDir = join(app.getAppPath(), 'test_out', 't14.6')
const SOUND = join(app.getAppPath(), 'samples', 'narration_30s.mp3')
const ZOO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'          // "Me at the zoo", 19 s
const PLACE = 'https://www.youtube.com/watch?v=ScMzIvxBSi4'        // "Placeholder Video", 94 s
const YEAR = 'https://www.youtube.com/watch?v=DVwHCGAr_OE'         // "2014 — Year in Search", 93 s
const YEAR2 = 'https://www.youtube.com/watch?v=Hs5IuUOs2y4'        // "Google - Year in Search 2014", 93 s
const BAD = 'https://www.youtube.com/watch?v=aaaaaaaaaaa'          // unavailable
const ZOO2 = 'https://youtu.be/jNQXAC9IVRw'                        // the zoo again, written another way
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function run(win, engine) {
  mkdirSync(outDir, { recursive: true })
  const log = []
  let fails = 0
  const t0 = Date.now()
  const note = (text) => { log.push(`${((Date.now() - t0) / 1000).toFixed(2)} s  ${text}`); console.log('[latertest]', text) }
  const check = (name, ok, detail = '') => { fails += !ok; note(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`) }
  const page = (js) => win.webContents.executeJavaScript(js)
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(200) } return false }
  const shot = async (name) => writeFileSync(join(outDir, `${name}.png`), (await win.webContents.capturePage()).toPNG())
  const stats = () => page('window.naqiPlayerStats()')
  const group = () => page(`[...document.querySelectorAll('#later-list li:not(.is-leaving)')].map((li) => ({ url: li.dataset.key.slice(1),
    title: li.querySelector('.lib-title').textContent, meta: li.querySelector('.lib-meta').textContent, state: li.querySelector('.later-row').dataset.state }))`)
  const links = () => page(`[...document.querySelectorAll('#links .file:not(.is-leaving)')].map((li) => ({ url: li.dataset.url,
    title: li.querySelector('.link-title').textContent, tag: li.querySelector('.tag').textContent, bad: li.dataset.bad === 'true' }))`)
  const libRows = () => page(`[...document.querySelectorAll('#lib li[data-id]:not(.is-leaving)')].map((li) => ({ id: +li.dataset.id,
    title: li.querySelector('.lib-title').textContent, meta: li.querySelector('.lib-meta').textContent }))`)
  const goText = () => page(`document.querySelector('#go').textContent.trim()`)
  const homeFree = () => page(`document.querySelector('#zone').dataset.busy !== 'true' && !document.querySelector('#url').disabled && !document.querySelector('#go').classList.contains('is-cancel')`)
  const busy = async () => (await engine.call('/health')).busy
  // A real paste event on the link box (the system clipboard is left alone)
  const paste = (text) => page(`(() => { const u = document.querySelector('#url'); u.focus(); const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(text)});
    u.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })) })()`)
  const settingsPath = join(app.getPath('userData'), 'settings.json')
  let realSettings = null
  try { realSettings = readFileSync(settingsPath, 'utf8') } catch { /* none yet */ }
  const saveDir = join(process.env.NAQIE_DATA || app.getPath('temp'), '..', 'naqie-t14.6-saved')

  try {
    const data = process.env.NAQIE_DATA || ''
    if (!/naqie-t14\.6[\\/]?$/.test(data)) throw new Error('NAQIE_DATA must be a folder named naqie-t14.6 (the real history is never used)')
    if (process.env.NAQIE_SAVE_DIR) throw new Error('run without NAQIE_SAVE_DIR: this test checks what settings.json keeps')
    rmSync(data, { recursive: true, force: true })
    check('engine ready with the models', await until(async () => engine.status.status === 'ready' && (await engine.call('/health')).models, 120000), engine.status.gpu?.name)
    await page(`document.querySelector('#later-stop').click(); document.querySelector('#upnext-clear').click()`)
    await page(`document.body.dataset.side === 'closed' && document.querySelector('#rail-open').click()`)
    await sleep(800)

    // ---- Four links pasted at once: a list, read by the engine ----
    let from = Date.now()
    await paste(`${ZOO}\n${PLACE}\n${BAD}\n${YEAR}`)
    await sleep(300)
    let l = await links()
    check('pasting 4 links makes a list of 4 (the box itself stays empty)', l.length === 4 && await page(`document.querySelector('#url').value === ''`), JSON.stringify(l))
    check('... read by the engine', await until(async () => !(await links()).some((x) => x.title === ''), 60000), `${((Date.now() - from) / 1000).toFixed(1)} s`)
    l = await links()
    note(`list: ${JSON.stringify(l)}`)
    check('... titles and lengths', l[0].title === 'Me at the zoo' && l[0].tag === '0:19' && l[1].tag === '1:34' && /^1:3[23]$/.test(l[3].tag), l.map((x) => `${x.title} ${x.tag}`).join(' | '))
    check('... the unavailable one says so and cannot be cleaned', l[2].bad && /unavailable/i.test(l[2].title) && l[2].tag === "CAN'T", l[2].title)
    check('... the header counts it', /4 links · 1 cannot be cleaned/.test(await page(`document.querySelector('#links-title').textContent`)))
    check('... the choice shows, Clean for later first', await page(`!document.querySelector('#many').hidden && document.querySelector('#many-mode [aria-checked="true"]').dataset.value === 'later'`))
    check('... the button says Clean 3 for later', /Clean 3 for later/.test(await goText()), await goText())
    check('... no Options (nothing is saved)', await page(`document.querySelector('#opt-box').hidden`))
    await shot('1-list')
    await page(`document.querySelector('#many-mode [data-value="save"]').click()`)
    await sleep(300)
    check('Save as files: the button and Options change', /Save 3 videos/.test(await goText()) && await page(`!document.querySelector('#opt-box').hidden`), await goText())
    await shot('2-list-save')
    await page(`document.querySelector('#many-mode [data-value="later"]').click()`)
    await sleep(300)

    // ---- Clean 3 for later: Home free at once, one after another in the library ----
    await page(`document.querySelector('#go').click()`)
    await sleep(600)
    let g = await group()
    check('the 3 go to the library group, in order', g.length === 3 && g[0].url === ZOO && g[1].url === PLACE && g[2].url === YEAR, JSON.stringify(g))
    check('... Home is free and empty again', await homeFree() && await page(`document.querySelector('#links-box').hidden && document.querySelector('#job').hidden`))
    const order = []
    let freeAll = true
    let twoAtOnce = false
    from = Date.now()
    let shotTaken = false
    const doneAt = {}
    while (Date.now() - from < 480000) {
      g = await group()
      const now = g.filter((x) => x.state === 'cleaning').map((x) => x.url)
      if (now.length > 1) twoAtOnce = true
      if (now[0] && order[order.length - 1] !== now[0]) { order.push(now[0]); note(`cleaning ${now[0]}`) }
      for (const u of [ZOO, PLACE, YEAR]) if (!doneAt[u] && order.includes(u) && !g.some((x) => x.url === u)) doneAt[u] = ((Date.now() - from) / 1000).toFixed(1)
      if (!(await homeFree())) freeAll = false
      if (!shotTaken && order.length >= 2) { shotTaken = true; await shot('3-cleaning'); note(`group: ${JSON.stringify(g)}`) }
      if (!g.length) break
      await sleep(400)
    }
    check('cleaned one after another, in order', order.join() === [ZOO, PLACE, YEAR].join() && !twoAtOnce, order.join(' > '))
    check('... all three done', !(await group()).length, `done at ${JSON.stringify(doneAt)} s`)
    check('... Home stayed free all the time', freeAll)
    check('... the group is gone', await page(`document.querySelector('#later').hidden`))
    await sleep(1500)
    const rows = await libRows()
    note(`library: ${JSON.stringify(rows)}`)
    const ids = ['Me at the zoo', 'Placeholder Video', '2014 — Year in Search'].map((t) => rows.find((r) => r.title === t)?.id)
    check('... each one is in the library, ready', ids.every(Boolean) && rows.every((r) => !/Cleaning/.test(r.meta)), JSON.stringify(ids))
    await shot('4-in-library')

    // ---- Each plays at once (its sound is clean, nothing is cleaned now) ----
    for (const id of ids.filter(Boolean)) {
      const start = Date.now()
      await page(`document.querySelector('#lib li[data-id="${id}"] [data-act="play"]').click()`)
      const ok = await until(async () => { const s = await stats(); return s.id === id && !s.paused && s.at > 0.3 }, 15000)
      const s = await stats()
      check(`item ${id} plays at once from its ready sound`, ok && !s.live && !(await busy()), `${((Date.now() - start) / 1000).toFixed(2)} s, live ${!!s.live}`)
    }
    await page(`document.querySelector('#watch-back').click()`)
    await sleep(800)
    await page(`document.querySelector('#corner-close')?.click()`)
    await sleep(800)

    // ---- x on the one being cleaned: it stops, its row goes, the next one starts; Stop all ----
    const before = (await libRows()).length
    await paste(`${ZOO2} ${YEAR2}`)
    check('2 more read', await until(async () => (await links()).length === 2 && !(await links()).some((x) => x.title === ''), 60000), JSON.stringify(await links()))
    await page(`document.querySelector('#go').click()`)
    check('the first one cleans', await until(async () => (await group())[0]?.state === 'cleaning', 30000), JSON.stringify(await group()))
    await sleep(1500)
    await shot('5-before-stop')
    await page(`document.querySelector('#later-list li .later-x').click()`)
    check('x: it leaves, the next one cleans', await until(async () => { const x = await group(); return x.length === 1 && x[0].url === YEAR2 && x[0].state === 'cleaning' }, 30000), JSON.stringify(await group()))
    await sleep(1500)
    check('... no row left from the stopped one', (await libRows()).length === before, `${(await libRows()).length} rows, ${before} before`)
    await page(`document.querySelector('#later-stop').click()`)
    check('Stop all: the group goes, the engine is idle', await until(async () => !(await busy()), 15000) && await page(`document.querySelector('#later').hidden`))
    await sleep(1000)
    check('... no half-cleaned rows left', (await libRows()).length === before)

    // ---- Waits its turn while a Clean and play runs ----
    const { ipcMain } = await import('electron')
    ipcMain.removeHandler('choose-files')
    ipcMain.handle('choose-files', () => [SOUND])
    await page(`document.querySelector('#choose').click()`)
    await sleep(800)
    await page(`document.querySelector('#go').click()`)
    check('a Clean and play runs', await until(() => page(`document.querySelector('#job').dataset.state === 'running'`), 10000))
    await page(`document.querySelector('#watch-back')?.click()`)
    await sleep(600)
    // Pasted under the running cleaning: the link box is locked, so the link joins through the list of a fresh paste after
    const locked = await page(`document.querySelector('#url').disabled`)
    check('... Home is busy with it (the box locked)', locked)
    // Added through the page's own path once it is free is the normal case; here the list is given while busy
    await page(`window.dispatchEvent(new CustomEvent('naqi-test-later', { detail: ${JSON.stringify([{ url: ZOO2, title: 'Me at the zoo (again)', duration: 19 }])} }))`)
    await sleep(800)
    g = await group()
    check('... the link for later waits, and says why', g.length === 1 && g[0].state === 'hold' && /video you watch is clean/.test(g[0].meta), JSON.stringify(g))
    await shot('6-waits')
    check('... the hand cleaning ends first', await until(() => page(`document.querySelector('#job').dataset.state === 'done'`), 120000))
    check('... then the link is cleaned', await until(async () => (await group())[0]?.state === 'cleaning', 20000) && await until(async () => !(await group()).length, 120000))
    await page(`document.querySelector('#watch-back')?.click(); document.querySelector('#corner-close')?.click()`)
    await sleep(800)

    // ---- Kept after a reload; a broken link fails with Try again ----
    await page(`window.dispatchEvent(new CustomEvent('naqi-test-later', { detail: ${JSON.stringify([{ url: BAD, title: '', duration: null }])} }))`)
    await sleep(500)
    const kept = JSON.parse(JSON.parse(readFileSync(settingsPath, 'utf8')).later || '[]')
    check('the list is kept in settings.json', kept.length === 1 && kept[0].url === BAD, JSON.stringify(kept))
    await page(`document.querySelector('#later-stop').click()`)   // gone before it is cleaned
    writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(readFileSync(settingsPath, 'utf8')), later: JSON.stringify(kept) }, null, 2))
    win.webContents.reload()
    await sleep(4000)
    check('after a reload it is there again', await until(async () => (await group()).length === 1, 15000), JSON.stringify(await group()))
    check('... it fails with its reason and Try again', await until(async () => (await group())[0]?.state === 'error', 60000) &&
      await page(`!document.querySelector('#later-list .later-retry').hidden`), JSON.stringify(await group()))
    await page(`document.querySelector('#side-toggle') && document.body.dataset.side === 'closed' && document.querySelector('#rail-open').click()`)
    await sleep(600)
    await shot('7-error')
    await page(`document.querySelector('#later-list .later-retry').click()`)
    check('Try again: it is tried again and fails again', await until(async () => (await group())[0]?.state === 'cleaning' || (await group())[0]?.state === 'wait', 5000) &&
      await until(async () => (await group())[0]?.state === 'error', 60000))
    await page(`document.querySelector('#later-list .later-x').click()`)
    check('x takes it out', await until(async () => !(await group()).length, 3000))

    // ---- Several links saved as files ----
    rmSync(saveDir, { recursive: true, force: true })
    mkdirSync(saveDir, { recursive: true })
    await page(`window.dispatchEvent(new CustomEvent('naqi-settings', { detail: { folder: ${JSON.stringify(saveDir)} } }))`)
    await paste(`${ZOO}\n${PLACE}`)
    check('2 links read for saving', await until(async () => (await links()).length === 2 && !(await links()).some((x) => x.title === ''), 60000))
    await page(`document.querySelector('#many-mode [data-value="save"]').click(); document.querySelector('#fmt [data-value="mp3"]').click()`)
    await sleep(300)
    check('... Save 2 videos → MP3', /Save 2 videos/.test(await goText()) && /MP3/.test(await goText()), await goText())
    from = Date.now()
    await page(`document.querySelector('#go').click()`)
    check('... saved', await until(() => page(`document.querySelector('#job').dataset.state === 'done'`), 180000), await page(`document.querySelector('#job-text').textContent`))
    const day = join(saveDir, new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10))
    const made = existsSync(day) ? readdirSync(day).filter((f) => f.endsWith('.mp3')) : []
    check('... the MP3 files are in the day folder', made.length >= 1, `${made.join(', ')} in ${((Date.now() - from) / 1000).toFixed(1)} s; ${await page(`document.querySelector('#job-text').textContent`)}`)
    check('... the list is empty again', await page(`document.querySelector('#links-box').hidden`))
    await page(`window.dispatchEvent(new CustomEvent('naqi-settings', { detail: { folder: ${JSON.stringify(JSON.parse(realSettings || '{}').folder || join(app.getPath('videos'), 'Naqi Downloads'))} } }))`)

    // ---- Light / dark, small window ----
    await paste(`${ZOO}\n${BAD}\n${PLACE}`)
    await until(async () => !(await links()).some((x) => x.title === ''), 60000)
    await page(`window.dispatchEvent(new CustomEvent('naqi-test-later', { detail: ${JSON.stringify([{ url: YEAR2, title: 'Google - Year in Search 2014', duration: 93 }, { url: ZOO2, title: 'Me at the zoo', duration: 19 }])} }))`)
    await sleep(1500)
    for (const theme of ['light', 'dark']) {
      await page(`document.documentElement.dataset.theme = '${theme}'`)
      await sleep(500)
      await shot(`8-${theme}`)
    }
    const [w, h] = win.getSize()
    win.setSize(820, 600)
    await sleep(900)
    await shot('9-small')
    const fits = await page(`(() => { const r = document.querySelector('#links-box').getBoundingClientRect(); const s = document.querySelector('#later').getBoundingClientRect(); return r.right <= innerWidth && s.right <= innerWidth && s.width > 100 })()`)
    check('small window: the list and the group fit', fits)
    win.setSize(w, h)
    await page(`delete document.documentElement.dataset.theme; document.querySelector('#later-stop').click(); document.querySelector('#clear-links').click()`)
    await until(async () => !(await busy()), 15000)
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
