import { app, ipcMain, net } from 'electron'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import APPLY from './apply.ps1?raw'   // the installer step, run after Naqi has ended

// Naqi updates itself (T14.1, SPEC R55). The installed Naqi reads the version file of the latest GitHub release once
// a day (when it opens, or comes back from the tray). A newer version shows a card (what is new, size): nothing is
// downloaded or installed without "Install now" (Yassine, 2026-12-18). Only the pieces that changed are downloaded
// (build/update-packs.mjs: app = the window, engine without the models, shell = Electron), each file checked with its
// SHA-256, unpacked next to the app folder; then, after "Restart now" (or at the next quit), a small PowerShell
// script waits for Naqi to end, swaps the pieces in (the models move into a new engine), puts everything back if a
// step fails, and starts Naqi again. Data (Naqi-data) and settings (%APPDATA%\Naqi) are never touched.
// NAQI_UPDATE_FEED: another version file (the self-test's own server); dev mode checks nothing without it.
const REPO_FEED = 'https://github.com/yassinemaazaoui114-git/Naqi/releases/latest/download/naqi-update.json'
const DAY_MS = 24 * 3600 * 1000
const PIECES = ['app', 'engine', 'shell']
const TAR = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')

let feedUrl = process.env.NAQI_UPDATE_FEED || (app.isPackaged ? REPO_FEED : null)
const root = () => process.env.NAQI_UPDATE_DIR || join(process.env.LOCALAPPDATA || app.getPath('temp'), 'Naqi-update')
const savedFile = () => join(app.getPath('userData'), 'update.json')
const resultFile = () => join(root(), 'result.json')
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) } catch { return null } }
const piecesFile = () => join(process.resourcesPath, 'pieces.json')

// a > b for versions like 6.1.0
export function newer(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

// What the card shows: state 'none' | 'offer' | 'down' | 'fail' | 'ready'
const U = { state: 'none', version: null, from: app.getVersion(), notes: [], size: 0, got: 0, error: null }
let feed = null, need = [], abort = null, win = null, engine = null, done = null
let applyAtQuit = false, relaunch = false, checking = false

function emit(patch) {
  Object.assign(U, patch)
  if (win && !win.isDestroyed()) win.webContents.send('update-state', { ...U })
}

function friendly(e) {
  const m = String(e?.message || e)
  if (/abort/i.test(m)) return 'Cancelled.'
  if (/ERR_(CONTENT_LENGTH|INCOMPLETE|HTTP2|SPDY|CONNECTION_(RESET|CLOSED))|before the end/i.test(m)) return 'The connection dropped before the end.'
  if (/ENOTFOUND|ECONNRE|ETIMEDOUT|ERR_INTERNET|ERR_NAME|net::ERR_|ERR_CONNECTION|network|fetch failed|timed? ?out/i.test(m)) return 'No internet for a moment.'
  if (/ENOSPC/i.test(m)) return 'The disk is full.'
  return m
}

// The version file; refreshed at most once a day unless forced (the self-test)
export async function check({ force = false } = {}) {
  if (!feedUrl || checking || ['down', 'ready'].includes(U.state)) return U
  const saved = readJson(savedFile()) || {}
  if (!force && saved.checked && Date.now() - saved.checked < DAY_MS) return U
  checking = true
  try {
    const r = await net.fetch(feedUrl, { cache: 'no-store', signal: AbortSignal.timeout(20000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const f = await r.json()
    // the day's check is remembered (not by the self-test, which runs against the real settings folder)
    if (!process.env.NAQI_SELFTEST) writeFileSync(savedFile(), JSON.stringify({ ...saved, checked: Date.now() }))
    if (!f?.version || !newer(f.version, app.getVersion())) { console.log('[naqi] update: none newer than', app.getVersion()); return U }
    const mine = readJson(piecesFile()) || {}
    const wanted = PIECES.filter((p) => f.pieces?.[p] && f.pieces[p].id !== mine[p])
    if (wanted.some((p) => !f.pieces[p].files?.length)) {   // a piece with no pack: only a full installer brings it
      console.log('[naqi] update:', f.version, 'needs the installer (no pack for', wanted.filter((p) => !f.pieces[p].files?.length).join(', '), ')')
      return U
    }
    feed = f
    need = wanted
    const size = need.reduce((a, p) => a + f.pieces[p].files.reduce((b, x) => b + x.size, 0), 0)
    console.log('[naqi] update:', f.version, 'offered, pieces', need.join(', ') || 'none', `${(size / 1e6).toFixed(1)} MB`)
    emit({ state: 'offer', version: f.version, notes: f.notes || [], size, got: 0, error: null })
  } catch (e) {
    console.log('[naqi] update: no check:', friendly(e))   // quiet: tried again at the next start
  } finally { checking = false }
  return U
}

const stage = () => join(root(), `v${feed.version}`)

async function download(file, to, onBytes, signal) {
  const url = new URL(file.url, feedUrl).href
  const r = await net.fetch(url, { cache: 'no-store', signal })
  if (!r.ok) throw new Error(`The download stopped (HTTP ${r.status}).`)
  const h = createHash('sha256')
  const out = createWriteStream(to)
  let n = 0
  try {
    for await (const chunk of r.body) {
      h.update(chunk); n += chunk.length; onBytes(chunk.length)
      if (!out.write(chunk)) await new Promise((res) => out.once('drain', res))
    }
  } finally { await new Promise((res) => out.end(res)) }
  if (n !== file.size || h.digest('hex') !== file.sha256) throw new Error('The download stopped before the end.')
}

// The parts of a pack joined in order straight into Windows' tar
function unpack(parts, dest) {
  mkdirSync(dest, { recursive: true })
  return new Promise((resolve, reject) => {
    const tar = spawn(TAR, ['-x', '--zstd', '-f', '-', '-C', dest], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    let err = ''
    tar.stderr.on('data', (d) => { err += d })
    tar.on('error', reject)
    tar.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`The update could not be unpacked (${err.trim() || code}).`))))
    ;(async () => {
      for (const p of parts) for await (const chunk of createReadStream(p)) if (!tar.stdin.write(chunk)) await new Promise((res) => tar.stdin.once('drain', res))
      tar.stdin.end()
    })().catch(reject)
  })
}

export async function install() {
  if (!feed || !['offer', 'fail'].includes(U.state)) return U
  abort = new AbortController()
  const dir = stage(), dl = join(dir, 'download')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dl, { recursive: true })
  emit({ state: 'down', got: 0, error: null })
  let got = 0, last = 0
  const onBytes = (n) => { got += n; if (Date.now() - last > 150) { last = Date.now(); emit({ got }) } }
  try {
    for (const p of need) {
      const parts = []
      for (const f of feed.pieces[p].files) {
        const to = join(dl, f.url.split('/').pop())
        await download(f, to, onBytes, abort.signal)
        parts.push(to)
      }
      if (abort.signal.aborted) throw new Error('aborted')
      await unpack(parts, join(dir, p))
      for (const part of parts) rmSync(part, { force: true })
    }
    rmSync(dl, { recursive: true, force: true })
    const mine = readJson(piecesFile()) || {}
    const ids = Object.fromEntries(PIECES.map((p) => [p, feed.pieces[p]?.id || mine[p]]))
    writeFileSync(join(dir, 'pieces.json'), JSON.stringify(ids, null, 2))
    writeFileSync(join(dir, 'ready.json'), JSON.stringify({ version: feed.version, notes: feed.notes || [], size: U.size, pieces: need }))
    console.log('[naqi] update:', feed.version, 'downloaded and checked')
    emit({ state: 'ready', got: U.size })
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    const cancelled = abort.signal.aborted
    console.log('[naqi] update:', cancelled ? 'cancelled' : `failed: ${e.message}`)
    emit(cancelled ? { state: 'offer', got: 0 } : { state: 'fail', error: friendly(e) })
  } finally { abort = null }
  return U
}

export function cancel() { abort?.abort() }

// Later: the card closes; a downloaded version is installed when Naqi quits ("At the next start")
export function later() {
  if (U.state === 'ready') { applyAtQuit = true; return emit({ state: 'ready', later: true }) }
  if (U.state === 'down') return
  emit({ state: 'none' })
}

export async function restart() {
  if (U.state !== 'ready') return
  if (!app.isPackaged) throw new Error('Only the installed Naqi can install an update.')
  if (engine?.status?.status === 'ready' && (await engine.call('/health').catch(() => ({}))).busy) {
    throw new Error('Naqi is cleaning or saving right now. Restart when that is done, or choose At the next start.')
  }
  relaunch = true
  applyAtQuit = true
  app.quit()
}

// Called by index.js once the engine has stopped, just before Naqi ends
// Called by index.js once the engine has stopped, just before Naqi ends. The installer step must outlive Naqi: a
// child of Naqi is ended with it, and a fully detached PowerShell does not run, so a short PowerShell starts the
// step as a process of its own (Start-Process), and Naqi waits for that launcher (a second or so) before it ends.
// The step's settings go in apply.json next to it (no quoting of paths on a command line).
export function beforeExit() {
  if (!applyAtQuit || U.state !== 'ready' || !app.isPackaged) return null
  const script = join(root(), 'apply.ps1')
  writeFileSync(script, '\uFEFF' + APPLY, 'utf8')   // BOM: Windows PowerShell 5.1 reads the file as UTF-8
  writeFileSync(join(root(), 'apply.json'), JSON.stringify({ naqiPid: process.pid, app: dirname(process.execPath), stage: stage(),
    result: resultFile(), version: feed.version, relaunch: relaunch }))
  rmSync(resultFile(), { force: true })
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const q = (t) => t.replace(/'/g, "''")
  console.log('[naqi] update: installing', feed.version, 'after Naqi ends', relaunch ? '(then it opens again)' : '')
  return new Promise((resolve) => {
    const launcher = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      `Start-Process -FilePath '${q(ps)}' -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${q(script)}"'`],
    { stdio: 'ignore', windowsHide: true })
    const timer = setTimeout(resolve, 15000)
    launcher.on('exit', () => { clearTimeout(timer); resolve() })
    launcher.on('error', (e) => { console.log('[naqi] update: could not start the installer step:', e.message); clearTimeout(timer); resolve() })
  })
}

// At start: the result of an update just installed, a version downloaded but not installed yet, then the daily check
export function setupUpdate(window, eng) {
  win = window
  engine = eng
  const r = readJson(resultFile())
  if (r) {
    rmSync(resultFile(), { force: true })
    done = r.ok && r.version === app.getVersion() ? { ok: true, version: r.version } : { ok: false, version: r.version, error: r.error || 'unknown' }
    console.log('[naqi] update result:', JSON.stringify(r))
  }
  // a version downloaded before and not installed yet: offered again, ready to install
  try {
    for (const name of readdirSync(root())) {
      const dir = join(root(), name)
      const ready = readJson(join(dir, 'ready.json'))
      if (ready && newer(ready.version, app.getVersion()) && !U.version) {
        feed = { version: ready.version, notes: ready.notes, pieces: {} }
        emit({ state: 'ready', version: ready.version, notes: ready.notes, size: ready.size, got: ready.size })
      } else if (name.startsWith('v')) rmSync(dir, { recursive: true, force: true })   // installed or older: tidy
    }
  } catch { /* no update folder yet */ }
  ipcMain.handle('update-get', () => { const d = done; done = null; return { ...U, done: d } })
  ipcMain.handle('update-install', () => { install(); return U })
  ipcMain.handle('update-cancel', () => cancel())
  ipcMain.handle('update-later', () => later())
  ipcMain.handle('update-restart', () => restart())
  // The daily check: a little after the window opens (the intro first), and when it comes back from the tray.
  // Self-tests never check by themselves (the update self-test checks its own server).
  if (!process.env.NAQI_SELFTEST) {
    win.webContents.once('did-finish-load', () => setTimeout(() => check(), 4000))
    win.on('show', () => check())
  }
  return { check, install, cancel, later, restart, state: () => ({ ...U }), setFeed: (url) => { feedUrl = url } }
}
