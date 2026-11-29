import { app } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Dev check for T12.4 (NAQI_SELFTEST=web; GPU + internet, about 6 min per browser): the Naqi website in a real
// browser. Brave (or the ones in NAQI_WEB_BROWSERS) is started muted with their debugging port, open the page
// through Naqi's one-time address and are driven from here: a YouTube link (Big Buck Bunny, YouTube's player)
// and a link from another site (Wikimedia Commons' Big Buck Bunny: the stream in our own <video>; Vimeo now asks for a
// login) are each cleaned and played; start delay, the picture's sync,
// Clean / Original and its sync, a jump past the clean part, pause, light and dark, a small window, Back. Then the
// key rules: no cookie, another host name, a used ticket and a POST from another page are refused.
// Log, shots and sync.json in test_out/t12.4/.
const outDir = join(app.getAppPath(), 'test_out', 't12.4')
const YOUTUBE = process.env.NAQI_WEB_YT || 'https://www.youtube.com/watch?v=aqz-KE-bpKQ'   // Big Buck Bunny, 10.6 min
const OTHER = process.env.NAQI_WEB_OTHER || 'https://commons.wikimedia.org/wiki/File:Big_Buck_Bunny_4K.webm'   // 10.6 min
const PLAY_S = Number(process.env.NAQI_WEB_PLAY_S || 60)
// Brave (Yassine's browser, 2026-11-28); NAQI_WEB_BROWSERS=brave,edge,chrome picks others too
const BROWSERS = [
  ['Brave', 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'],
  ['Brave', join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')],
  ['Edge', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'],
  ['Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
  ['Chrome', join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')]
].filter(([name]) => (process.env.NAQI_WEB_BROWSERS || 'brave').toLowerCase().split(',').includes(name.toLowerCase()))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// A tiny DevTools client: one page, Runtime.evaluate and screenshots
async function connect(port) {
  let target
  for (let i = 0; i < 100 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page') } catch { /* not up yet */ }
    if (!target) await sleep(200)
  }
  if (!target) throw new Error('the browser did not open its debugging port')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let n = 0
  const waiting = new Map()
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id) }
  }
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++n; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
  const page = async (js) => {
    const r = await send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true })
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'page error')
    return r.result?.result?.value
  }
  return { send, page, close: () => ws.close() }
}

export async function run(win, engine, _tray, web) {
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const log = []
  const data = {}
  let fails = 0
  const t0 = Date.now()
  const note = (text) => { log.push(`${((Date.now() - t0) / 1000).toFixed(2)} s  ${text}`); console.log('[webtest]', text) }
  const check = (name, ok, detail = '') => { fails += !ok; note(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`) }
  const syncOf = (rows) => {
    const e = rows.map((r) => Math.abs(r[1])).sort((a, b) => a - b)
    return { n: e.length, median: e[Math.floor(e.length / 2)] ?? null, p95: e[Math.floor(e.length * 0.95)] ?? null, max: e.at(-1) ?? null,
      within50: e.length ? +(e.filter((v) => v <= 0.05).length / e.length * 100).toFixed(1) : null }
  }
  const ms = (v) => (v === null ? '-' : `${Math.round(v * 1000)} ms`)
  const save = () => {
    writeFileSync(join(outDir, 'log.txt'), log.join('\n') + '\n')
    writeFileSync(join(outDir, 'sync.json'), JSON.stringify(data, null, 1))
  }

  // The engine's job steps, as the page should get them
  let lastText = ''
  engine.on('event', (event, j) => {
    if (event !== 'job') return
    const text = `${j.state} ${j.text || ''}`.slice(0, 90)
    if (text !== lastText && !/\d+%/.test(text)) note(`  engine job ${j.id}: ${text}`)
    lastText = text
  })
  note('waiting for the engine and its models')
  const end = Date.now() + 120000
  while (Date.now() < end && !(engine.status.status === 'ready' && engine.modelsAt)) await sleep(300)
  check('engine ready', engine.status.status === 'ready')

  // ----- The key rules (before any browser has the cookie) -----
  const address = await web.address()
  const origin = new URL(address).origin
  const status = async (path, headers = {}, method = 'GET') => (await fetch(origin + path, { headers, method, redirect: 'manual' })).status
  check('no cookie: the page is refused', (await status('/')) === 403)
  check('no cookie: the API is refused', (await status('/api/health')) === 403)
  check('no cookie: media is refused', (await status('/media/1/sound')) === 403)
  const first = await fetch(address, { redirect: 'manual' })
  const cookie = (first.headers.get('set-cookie') || '').split(';')[0]
  check('the ticket gives the cookie and goes to /', first.status === 302 && first.headers.get('location') === '/' && cookie.startsWith('naqi_web='))
  check('a used ticket is refused', (await fetch(address, { redirect: 'manual' })).status === 403)
  check('with the cookie: the page', (await status('/', { cookie })) === 200)
  check('another host name is refused', (await new Promise((resolve) => {
    import('node:http').then(({ request }) => {
      const u = new URL(origin)
      request({ host: '127.0.0.1', port: u.port, path: '/', headers: { Host: `localhost:${u.port}`, cookie } }, (res) => resolve(res.statusCode === 403)).end()
    })
  })))
  check('a POST from another page is refused', (await fetch(origin + '/api/clean', { method: 'POST', headers: { cookie, Origin: 'https://example.com', 'Content-Type': 'application/json' }, body: '{"url":"https://youtu.be/x"}' })).status === 403)
  check('a POST with no Origin is refused', (await fetch(origin + '/api/clean', { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: '{}' })).status === 403)
  check('other engine calls are not passed on', (await status('/api/library', { cookie })) === 404)
  check('a file is refused as a link', (await fetch(origin + '/api/clean', { method: 'POST', headers: { cookie, Origin: origin, 'Content-Type': 'application/json' }, body: '{"url":"C:\\\\Windows\\\\win.ini"}' })).status === 400)
  check('paths outside the page are refused', (await status('/..%2F..%2Fpackage.json', { cookie })) === 404)

  const seen = new Set()
  for (const [name, exe] of BROWSERS) {
    if (seen.has(name) || !existsSync(exe)) continue
    seen.add(name)
    note(`----- ${name} -----`)
    const profile = join(tmpdir(), `naqi-webtest-${name}`)
    rmSync(profile, { recursive: true, force: true })
    const port = 9400 + seen.size
    const child = spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
      '--mute-audio', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
      '--window-size=1280,860', await web.address()], { stdio: 'ignore' })
    let b
    try {
      b = await connect(port)
      const { page } = b
      const until = async (js, wait) => { const stop = Date.now() + wait; while (Date.now() < stop) { if (await page(js).catch(() => false)) return true; await sleep(200) } return false }
      const realClick = async (sel) => {
        const r = await page(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); window.naqiClicks = 0; el.addEventListener('click', () => window.naqiClicks++, { once: true })
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, off: el.disabled, hit: hit === el || el.contains(hit) ? '' : hit?.outerHTML.slice(0, 120) } })()`)
        if (r.off) note(`  ${sel} is disabled`)
        if (r.hit) note(`  ${sel} is covered by ${r.hit}`)
        for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 })
        if (!(await until('window.naqiClicks > 0', 2000))) note(`  the click on ${sel} at ${Math.round(r.x)}, ${Math.round(r.y)} did not arrive`)
      }
      const shot = async (file) => {
        const r = await b.send('Page.captureScreenshot', { format: 'png' })
        if (r.result?.data) writeFileSync(join(outDir, `${name.toLowerCase()}-${file}.png`), Buffer.from(r.result.data, 'base64'))
      }
      check(`${name}: the page opens`, await until(`!!document.querySelector('#url') && document.readyState === 'complete'`, 20000))
      check(`${name}: engine light ready`, await until(`['gpu', 'cpu'].includes(document.querySelector('#engine').dataset.state)`, 10000),
        await page(`document.querySelector('#engine-name').textContent`))
      await page(`document.querySelector('[data-mode="light"]').click()`)
      await sleep(600)
      await shot('home-light')
      check(`${name}: a bad link is refused in the box`, await page(`(() => { const u = document.querySelector('#url'); u.value = 'hello'; u.dispatchEvent(new Event('input')); return document.querySelector('#go').disabled && !document.querySelector('#url-help').hidden })()`))

      for (const [what, link] of [['YouTube', YOUTUBE], ['Other', OTHER]].filter(([, l]) => l && l !== 'none')) {
        note(`${name}: ${what} ${link}`)
        await page(`(() => { const u = document.querySelector('#url'); u.value = ${JSON.stringify(link)}; u.dispatchEvent(new Event('input')) })()`)
        const clicked = Date.now()
        await realClick('#go')   // a real click: browsers (Brave) let sound start only after one
        await until(`!document.querySelector('#job').hidden`, 5000)
        await sleep(1500)
        await shot(`${what.toLowerCase()}-cleaning`)
        const opened = await until(`!document.querySelector('#watch').hidden || ['error', 'cancelled'].includes(document.querySelector('#job').dataset.state)`, 240000) &&
          await page(`!document.querySelector('#watch').hidden`)
        const played = opened && await until(`window.naqiWebStats().firstPlaying !== null`, 60000)
        const startS = (Date.now() - clicked) / 1000
        check(`${name} ${what}: plays while it is cleaned`, played, `${startS.toFixed(1)} s after the click`)
        if (!played) {
          note(JSON.stringify(await page(`({ watch: !document.querySelector('#watch').hidden, jobText: document.querySelector('#job-text').textContent, note: document.querySelector('#watch-note').textContent, errors: window.naqiErrors, stats: window.naqiWebStats() })`).catch((e) => e.message)))
          await shot(`${what.toLowerCase()}-failed`)
          continue
        }
        const using = (await page('window.naqiWebStats()')).using
        check(`${name} ${what}: picture from ${what === 'YouTube' ? "YouTube's player" : 'the stream'}`, using === (what === 'YouTube' ? 'yt' : 'stream'), using)
        check(`${name} ${what}: the picture shows`, await until(`document.querySelector('#screen').dataset.picture === 'shown'`, 30000))
        if (what === 'YouTube') check(`${name} YouTube: its own sound is muted`, await until('window.naqiWebStats().yt?.muted === true', 10000))
        await page(`window.naqiWebStats().sync.length = 0`)
        const playFor = what === 'YouTube' ? PLAY_S : PLAY_S
        await sleep(playFor * 1000)
        await shot(`${what.toLowerCase()}-playing`)
        let st = await page('window.naqiWebStats()')
        const sync = syncOf(st.sync)
        data[`${name}-${what}`] = { link, start_s: startS, sync, seeks: st.seeks, rows: st.sync, waits: st.waits }
        check(`${name} ${what}: sync over ${playFor} s`, sync.n > 20 && sync.p95 <= 0.05,
          `${sync.n} looks, median ${ms(sync.median)}, 95% ${ms(sync.p95)}, max ${ms(sync.max)}, ${sync.within50}% within 50 ms, ${st.seeks} jumps, ${st.aligns || 0} sound moves, ${st.frames || 0} frames, picture at ${st.video.at.toFixed(2)} / sound ${st.at.toFixed(2)}, rate ${st.video.rate}`)
        check(`${name} ${what}: the sound kept going`, !st.paused && st.at > playFor * 0.8, `at ${st.at.toFixed(1)} s`)

        // Clean / Original
        await page(`document.querySelector('#sound-switch [data-value="original"]').click()`)
        const heard = await until(`window.naqiWebStats().mix === 1`, 8000)
        await sleep(15000)
        st = await page('window.naqiWebStats()')
        const os = syncOf(st.orig)
        data[`${name}-${what}-original`] = { ...os, rows: st.orig, stalls: st.origStalls, skips: st.skips, yt: st.sync.slice(-400) }
        check(`${name} ${what}: Original plays in step`, heard && os.n > 50 && os.max <= 0.05, `median ${ms(os.median)}, max ${ms(os.max)}`)
        if (!heard) {
          for (let i = 0; i < 6; i++) {
            note(JSON.stringify(await page(`({ mix: window.naqiWebStats().mix, orig: window.naqiWebStats().origState, rate: window.naqiWebStats().rate, at: window.naqiWebStats().at, note: document.querySelector('#watch-note').textContent, sw: document.querySelector('#sound-switch').dataset.on })`)))
            await sleep(150)
          }
        }
        await shot(`${what.toLowerCase()}-original`)
        await page(`document.querySelector('#sound-switch [data-value="clean"]').click()`)
        check(`${name} ${what}: Clean again`, await until(`window.naqiWebStats().mix === 0`, 3000))

        // Pause and play
        await page('window.naqiWeb.toggle()')
        await sleep(1200)
        st = await page('window.naqiWebStats()')
        check(`${name} ${what}: pause stops the picture too`, st.paused && (what === 'YouTube' ? st.yt.state === 2 : st.video.paused), JSON.stringify(st.yt || st.video))
        await page('window.naqiWeb.toggle()')
        await sleep(1500)

        // A jump past the clean part (80 % in)
        st = await page('window.naqiWebStats()')
        const to = st.length * 0.8
        const jumped = Date.now()
        await page(`window.naqiWeb.jump(${to})`)
        const back = await until(`(() => { const s = window.naqiWebStats(); return !s.paused && !s.waiting && s.at > ${to + 0.5} })()`, 90000)
        check(`${name} ${what}: a jump to ${Math.round(to)} s plays`, back, `${((Date.now() - jumped) / 1000).toFixed(1)} s later`)
        if (!back) {
          const s = await page('window.naqiWebStats()')
          note(JSON.stringify({ ...s, sync: s.sync.length, orig: s.orig.length }))
        }
        await page(`window.naqiWebStats().sync.length = 0`)
        await sleep(10000)
        const after = syncOf((await page('window.naqiWebStats()')).sync)
        data[`${name}-${what}-after-jump`] = after
        check(`${name} ${what}: sync after the jump`, after.n > 5 && after.p95 <= 0.05, `median ${ms(after.median)}, 95% ${ms(after.p95)}, max ${ms(after.max)}`)

        if (what === 'YouTube') {
          await page(`document.querySelector('[data-mode="dark"]').click()`)
          await sleep(700)
          await shot('youtube-dark')
          await b.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 760, deviceScaleFactor: 1, mobile: false })
          await sleep(800)
          await shot('youtube-small')
          check(`${name}: no sideways scroll in a small window`, await page(`document.documentElement.scrollWidth <= innerWidth`))
          await b.send('Emulation.clearDeviceMetricsOverride')
          await page(`document.querySelector('[data-mode="light"]').click()`)
          await sleep(700)   // the theme change is a 0.5 s view transition that takes no clicks
        }
        await page('window.naqiWeb.back()')
        check(`${name} ${what}: Back goes to the link`, await until(`!document.querySelector('#home').hidden && document.querySelector('#watch').hidden`, 3000))
        check(`${name} ${what}: nothing plays after Back`, await page(`window.naqiWebStats().paused !== false && !document.querySelector('#picture').getAttribute('src')`))
        save()
      }
      await page(`document.querySelector('[data-mode="dark"]').click()`)
      await sleep(600)
      await shot('home-dark')
    } catch (e) {
      check(`${name}: ran`, false, e.message)
    } finally {
      b?.close()
      child.kill()
    }
  }
  if (!seen.size) check('a browser was found', false)
  note(`${fails ? `${fails} FAILED` : 'ALL PASSED'}`)
  save()
  app.exit(fails ? 1 : 0)
}
