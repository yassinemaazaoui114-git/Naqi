import { app, dialog } from 'electron'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { linkIn } from './links'

// Only one Naqi at a time (T14.2, SPEC R56): dev and installed share one lock (the same user-data folder), so two
// engines never load their models on the card side by side. When Naqi is already running, a new start:
//   link      carries a naqi:// link (T11.5): the running Naqi takes it and comes to the front; the new start ends
//   front     is the same installed Naqi opened again (shortcut, Start): the running one comes to the front
//   takeover  anything else (npm start, a self-test, another copy): the running one keeps its place, stops its
//             engine and quits, then the new one starts. So an old dev Naqi never stays behind in the tray.
// running.json tells a new start who holds the lock (an older Naqi without this file only comes to the front).
const TAKEOVER_WAIT_MS = 30000
const RETRY_MS = 400

const runningFile = () => join(app.getPath('userData'), 'running.json')
const me = { pid: process.pid, exe: process.execPath, app: app.getAppPath(), packaged: app.isPackaged }

function alive(pid) {
  try { process.kill(pid, 0); return true } catch { return false }
}
function whoRuns() {
  try {
    const r = JSON.parse(readFileSync(runningFile(), 'utf8'))
    return Number.isInteger(r.pid) && alive(r.pid) ? r : null
  } catch { return null }
}
function startKind(running) {
  if (linkIn(process.argv)) return 'link'
  if (!running) return 'older'   // cannot be asked to quit: it comes to the front, as before T14.2
  if (app.isPackaged && !process.env.NAQI_SELFTEST && running.exe === process.execPath) return 'front'
  return 'takeover'
}
const describe = (r) => `${r.packaged ? 'installed' : 'dev'} Naqi, pid ${r.pid}`

// Resolves true once this Naqi holds the lock; false when it should end (another Naqi took over the request)
export async function holdLock() {
  const running = whoRuns()
  const kind = startKind(running)
  const take = () => app.requestSingleInstanceLock({ ...me, kind })
  if (take()) return mine()
  if (kind !== 'takeover') {
    console.log(`[naqi] Naqi is already running${running ? ` (${describe(running)})` : ''}: it comes to the front`)
    return false
  }
  console.log(`[naqi] another Naqi is running (${describe(running)}): it closes first, then this one starts`)
  const t0 = Date.now()
  while (Date.now() - t0 < TAKEOVER_WAIT_MS) {
    if (take()) {
      console.log(`[naqi] took over after ${((Date.now() - t0) / 1000).toFixed(1)} s`)
      return mine()
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
  }
  const text = 'Another Naqi is still open and did not close. Quit it from its icon in the hidden icons, then start Naqi again.'
  console.log('[naqi]', text)
  if (app.isPackaged && !process.env.NAQI_SELFTEST) {
    await app.whenReady()
    dialog.showErrorBox('Naqi', text)
  }
  return false
}

function mine() {
  try { writeFileSync(runningFile(), JSON.stringify(me)) } catch { /* a new start then only brings this one forward */ }
  return true
}

// At the very end of quitting: the file goes, so it never names a Naqi that is gone
export function releaseLock() {
  try { if (whoRuns()?.pid === process.pid) rmSync(runningFile(), { force: true }) } catch { /* left; alive() guards it */ }
}

// In the running Naqi: what a new start asked for. 'takeover' -> quit; else front (+ its link)
export function onSecondStart(data, { front, quit }) {
  if (data?.kind === 'takeover') {
    console.log(`[naqi] a new Naqi started (${describe(data)}): this one closes so it can take over`)
    return quit()
  }
  front()
}
