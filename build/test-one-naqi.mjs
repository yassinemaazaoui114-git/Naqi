// Only one Naqi at a time (T14.2): node build/test-one-naqi.mjs (after npm run build and node build/make-update-test.mjs;
// GPU, ~3 min). Uses the built dev Naqi (out\) and the "installed" test copy in %TEMP%\naqie-t14.1\app (same code,
// packed like the installer does). Data in %TEMP%\naqie-t14.2. Each step counts the Naqi windows' main processes,
// the engines and the engines on the card (nvidia-smi). Log in test_out\t14.2\log.txt.
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const installed = join(process.env.TEMP, 'naqie-t14.1', 'app', 'Naqi.exe')
const data = join(process.env.TEMP, 'naqie-t14.2')
const outDir = join(root, 'test_out', 't14.2')
if (!existsSync(join(root, 'out', 'main', 'index.js'))) throw new Error('Run npm run build first')
if (!existsSync(installed)) throw new Error('Run node build/make-update-test.mjs first')
rmSync(data, { recursive: true, force: true }); mkdirSync(data, { recursive: true }); mkdirSync(outDir, { recursive: true })
const logFile = join(outDir, 'log.txt'); writeFileSync(logFile, '')
const t0 = Date.now()
const log = (s) => { const line = `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${s}`; console.log(line); appendFileSync(logFile, line + '\n') }
let fails = 0
const check = (name, ok, extra = '') => { if (!ok) fails++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`) }

function start(name, kind, args = []) {
  const exe = kind === 'dev' ? electron : installed
  const child = spawn(exe, kind === 'dev' ? ['.', ...args] : args, { cwd: kind === 'dev' ? root : dirname(installed),
    env: { ...process.env, NAQIE_DATA: data, NAQI_UPDATE_FEED: 'http://127.0.0.1:9/none.json' }, stdio: ['ignore', 'pipe', 'pipe'] })
  const p = { name, child, text: '', exited: null }
  const take = (b) => { for (const l of String(b).split(/\r?\n/)) if (l.trim()) { p.text += l + '\n'; if (/\[naqi\] (engine|another|took|Naqi is|a new|link)/.test(l)) log(`   ${name}: ${l.trim()}`) } }
  child.stdout.on('data', take); child.stderr.on('data', take)
  child.on('exit', (code) => { p.exited = Date.now(); log(`   ${name}: exited (${code})`) })
  return p
}
const stop = async (p) => { try { execFileSync('taskkill', ['/PID', String(p.child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* gone */ } await gone(p) }
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 250)) } return fn() }
const ready = (p, ms = 90000) => until(() => /engine: ready/.test(p.text), ms)
const gone = (p, ms = 30000) => until(() => p.exited !== null, ms)

function count() {
  const ps = execFileSync('powershell', ['-NoProfile', '-Command',
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'electron.exe','Naqi.exe','python.exe','py.exe','NaqiEngine.exe' } | ForEach-Object { \"$($_.ProcessId)`t$($_.Name)`t$($_.CommandLine)\" }"], { encoding: 'utf8' })
  const rows = ps.split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'))
  const windows = rows.filter(([, n, c]) => ['electron.exe', 'Naqi.exe'].includes(n) && !/--type=/.test(c || '')).length
  const enginePids = rows.filter(([, n, c]) => n === 'NaqiEngine.exe' || (n === 'python.exe' && /server\.py/.test(c || ''))).map(([pid]) => Number(pid))
  const engines = enginePids.length
  let card = 0, vram = 0
  try {
    const apps = execFileSync('nvidia-smi', ['--query-compute-apps=pid', '--format=csv,noheader'], { encoding: 'utf8' })
    card = apps.split(/\r?\n/).filter((l) => enginePids.includes(Number(l))).length   // engines holding the card
    vram = Number(execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim())
  } catch { /* no nvidia-smi */ }
  return { windows, engines, card, vram }
}
// After the engine is ready its warm-up puts the models on the card: wait for that, then count
const one = async (name) => {
  await until(() => count().card >= 1, 30000)
  await new Promise((r) => setTimeout(r, 2000))
  const c = count()
  check(`${name}: one Naqi, one engine on the card`, c.windows === 1 && c.engines === 1 && c.card === 1, `windows ${c.windows}, engines ${c.engines}, on the card ${c.card}, card memory used ${c.vram} MB`)
  return c
}

const before = count()
if (before.windows || before.engines) { log(`Another Naqi is open (${JSON.stringify(before)}): quit it first`); process.exit(1) }

// 1. A dev start, then another dev start: the second takes over
const a = start('dev A', 'dev'); check('dev A ready', await ready(a)); await one('dev A')
let t = Date.now(); const b = start('dev B', 'dev')
check('dev A quits for dev B', await gone(a), `${((a.exited || Date.now()) - t) / 1000} s`)
check('dev B ready', await ready(b), `${((Date.now() - t) / 1000).toFixed(1)} s after its start`); await one('dev B')

// 2. The installed Naqi in the tray (started with --hidden), then a dev start: the installed one quits
await stop(b); const i1 = start('installed 1', 'installed', ['--hidden']); check('installed 1 ready (hidden in the tray)', await ready(i1)); await one('installed 1')
t = Date.now(); const c = start('dev C', 'dev')
check('installed 1 quits for dev C', await gone(i1), `${((i1.exited || Date.now()) - t) / 1000} s`)
check('dev C ready', await ready(c)); await one('dev C')

// 3. A naqi:// link while dev C runs: dev C takes it, no new Naqi
const l = start('link', 'installed', ['naqi://clean?url=https%3A%2F%2Fyoutu.be%2FjNQXAC9IVRw'])
check('the link start ends at once', await gone(l, 15000)); check('dev C got the link', await until(() => /link: https:\/\/youtu\.be\/jNQXAC9IVRw/.test(c.text), 5000)); check('dev C still running', c.exited === null)
await one('after the link')

// 4. The installed Naqi opened while dev C runs: it takes over; opened again: the running one comes to the front
t = Date.now(); const i2 = start('installed 2', 'installed')
check('dev C quits for installed 2', await gone(c), `${((c.exited || Date.now()) - t) / 1000} s`)
check('installed 2 ready', await ready(i2)); await one('installed 2')
const i3 = start('installed 3', 'installed')
check('installed 3 ends at once (installed 2 to the front)', await gone(i3, 15000)); check('installed 2 still running', i2.exited === null)
await one('after installed 3')
await stop(i2)
log(fails ? `${fails} FAILED` : 'ALL PASSED')
process.exit(fails ? 1 : 0)
