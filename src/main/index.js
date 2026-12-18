import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, protocol, shell } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { details, remember } from './details'
import { Engine } from './engine'
import { linkIn, parseLink, registerLinks } from './links'
import { setupNotice } from './notice'
import { holdLock, onSecondStart, releaseLock } from './lock'
import { applyLogin, setupTray, startHidden } from './tray'
import * as update from './update'
import { Web } from './web'

// Installed (T7.1): the engine is packed into resources\engine\NaqiEngine.exe; in dev it is engine\server.py
// Each start gets the Settings page's device and keep rule (T11.2)
const engineEnv = () => {
  const s = loadSettings()
  return { NAQI_DEVICE: s.device === 'cpu' ? 'cpu' : '', NAQI_KEEP_DAYS: s.keep_days || '', NAQI_KEEP_GB: s.keep_gb || '' }
}
const engine = app.isPackaged
  ? new Engine(join(process.resourcesPath, 'engine'), join(process.resourcesPath, 'engine', 'NaqiEngine.exe'), engineEnv)
  : new Engine(join(app.getAppPath(), 'engine'), null, engineEnv)
// The Naqi website (T12.4): served by Naqi on 127.0.0.1 once it is first opened; the page is built into out/web
const web = new Web(engine, join(__dirname, '../web'))
const openWeb = async () => shell.openExternal(await web.address())

// The demo recorder (NAQI_SELFTEST=demo) needs every frame painted, even while the window is covered
if (process.env.NAQI_SELFTEST === 'demo') {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
  app.commandLine.appendSwitch('disable-background-timer-throttling')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
}

// The player's <audio> and <video> read the engine's media through naqi-media://engine/<path>: the main process
// adds the token, so the page never holds it. stream: true lets the media elements read it piece by piece.
// corsEnabled: the player's sound may go through Web Audio (Steady volume, T10.5c), which needs it read with CORS.
protocol.registerSchemesAsPrivileged([
  { scheme: 'naqi-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }
])

// The theme button's choice (system / light / dark), kept in Electron's user-data folder. Setting
// nativeTheme.themeSource flips the page's prefers-color-scheme and the Windows title bar together.
const THEMES = ['system', 'light', 'dark']
const themeFile = () => join(app.getPath('userData'), 'theme.json')
function loadTheme() {
  try {
    const mode = JSON.parse(readFileSync(themeFile(), 'utf8')).mode
    if (THEMES.includes(mode)) nativeTheme.themeSource = mode
  } catch { /* first start: follow Windows */ }
}
function setTheme(mode) {
  if (!THEMES.includes(mode)) return nativeTheme.themeSource
  nativeTheme.themeSource = mode
  try { writeFileSync(themeFile(), JSON.stringify({ mode })) } catch { /* not remembered, still applied */ }
  return mode
}

// The Home page's choices (format, quality, sizes, save folder, last files folder), kept like the theme.
// Saved files go into a folder per day inside `folder` (old Naqi SPEC R10); default Videos\Naqi.
// clip_asked: the copied links Home already offered to clean (T10.4, a JSON list), so each is asked once.
// The Settings page (T11.2) shares folder and mp3_quality with Home, and adds keep_days / keep_gb (how long and how
// much cleaned sound is kept, default 14 / 5) and device ('gpu' | 'cpu'). T11.4 adds tray ('on' | 'off', closing hides
// to the tray unless 'off'), login ('on' = start with Windows) and tray_told (the first hide's balloon was shown).
// queue: Up next (T13.8, a JSON list of library items and links). done_sound: 'off' = the "Done" card (T14.7) is silent.
const settingsFile = () => join(app.getPath('userData'), 'settings.json')
const SETTINGS = ['folder', 'format', 'mp3_quality', 'mp4_quality', 'files_format', 'files_size', 'files_folder', 'volume', 'theater', 'steady', 'marks', 'clip_asked', 'sidebar',
  'keep_days', 'keep_gb', 'device', 'tray', 'login', 'tray_told', 'queue', 'health_last', 'later', 'done_sound']
function readSaved() {
  try { return JSON.parse(readFileSync(settingsFile(), 'utf8')) } catch { return {} /* first start */ }
}
function loadSettings() {
  const settings = { folder: join(app.getPath('videos'), 'Naqi Downloads'), ...readSaved() }
  // The Home self-test saves into its own folder; never written to settings.json, so it cannot stick
  if (process.env.NAQIE_SAVE_DIR) settings.folder = process.env.NAQIE_SAVE_DIR
  return settings
}
function saveSettings(patch) {
  const next = readSaved()
  for (const key of SETTINGS) if (typeof patch?.[key] === 'string') next[key] = patch[key]
  if (!process.env.NAQIE_SAVE_DIR) {
    try { writeFileSync(settingsFile(), JSON.stringify(next, null, 2)) } catch { /* not remembered, still used */ }
  }
  if (typeof patch?.login === 'string') applyLogin(loadSettings())
  return loadSettings()
}

const MEDIA = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aac', 'wma', 'mp4', 'mkv', 'webm', 'mov', 'avi', 'wmv', 'm4v']

// several: Home's file list; one: "Report a slip" (the file where the slip was heard)
async function chooseFiles(win, several = true) {
  const { filePaths } = await dialog.showOpenDialog(win, {
    title: several ? 'Choose audio or video files' : 'The file where you heard the slip',
    defaultPath: loadSettings().files_folder || undefined,
    properties: several ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: [{ name: 'Audio or video', extensions: MEDIA }, { name: 'All files', extensions: ['*'] }]
  })
  if (filePaths.length) saveSettings({ files_folder: dirname(filePaths[0]) })
  return filePaths
}

async function chooseFolder(win) {
  const { filePaths } = await dialog.showOpenDialog(win, {
    title: 'Save to', defaultPath: loadSettings().folder, properties: ['openDirectory', 'createDirectory']
  })
  return filePaths[0] ? saveSettings({ folder: filePaths[0] }) : null
}

// Show a saved file in Explorer; its folder when the file is gone (or the folder itself for a folder path).
function showInFolder(path) {
  const p = normalize(String(path || ''))
  if (p && existsSync(p) && statSync(p).isDirectory()) return shell.openPath(p)   // Settings' Save to folder
  if (p && existsSync(p) && !p.endsWith('\\')) return shell.showItemInFolder(p)
  const folder = p && existsSync(dirname(p)) ? dirname(p) : loadSettings().folder
  mkdirSync(folder, { recursive: true })
  return shell.openPath(folder)
}

// Open a saved MP3 / MP4 in its Windows app (Saved files T14.5, the "Done" card T14.7): only one Naqi saved that is there
async function openSaved(path) {
  const p = String(path || '')
  if (!/\.(mp3|mp4)$/i.test(p) || !(await engine.call('/saved/check', { path: p })).ok) throw new Error('This file is not there any more.')
  const err = await shell.openPath(p)
  if (err) throw new Error(err)
  return true
}

// Run a command and return its first output line, or null when it is missing.
function firstLine(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return resolve(null)
      const text = (stdout || stderr || '').trim()
      resolve(text.split(/\r?\n/)[0] || null)
    })
  })
}

async function systemInfo() {
  const [python, ffmpeg, gpu] = await Promise.all([
    app.isPackaged ? null : firstLine('py', ['-3.12', '--version']),
    firstLine(app.isPackaged ? join(process.resourcesPath, 'engine', '_internal', 'bin', 'ffmpeg.exe') : 'ffmpeg', ['-version']),
    firstLine('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader'])
  ])
  return {
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
    python: python ? python.replace(/^Python\s+/, '') : null,
    ffmpeg: ffmpeg ? ffmpeg.split(' ')[2] : null,
    gpu,
    packaged: app.isPackaged   // Start with Windows works only in the installed app (Settings says so in dev)
  }
}

const icon = join(app.getAppPath(), 'build', 'icon.ico')

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 720,
    minHeight: 480,
    title: 'Naqi | نقي',
    icon,
    show: false,
    // Match the Windows theme before the page paints, so there is no white flash in dark mode.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0f1e' : '#eef3fa',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => { if (!startHidden) win.show() })   // started with Windows: stays in the tray
  const send = (status) => win.webContents.send('engine-status', status)
  const sendJob = (event, value) => {
    if (event === 'job') win.webContents.send('engine-job', value)
    if (event === 'picture') win.webContents.send('engine-picture', value)
    if (event === 'stream') win.webContents.send('engine-stream', value)
    if (event === 'save') win.webContents.send('engine-save', value)
  }
  engine.on('status', send)
  engine.on('event', sendJob)
  win.on('closed', () => { engine.off('status', send); engine.off('event', sendJob) })

  // NAQI_PAGE=kitchen opens the design sheet directly
  const page = process.env.NAQI_PAGE === 'kitchen' ? 'kitchen.html' : 'index.html'
  // NAQI_INTRO=wave | sweep | headline shows one of the other launch intros (launch.js); none = the ring
  const query = process.env.NAQI_INTRO ? { intro: process.env.NAQI_INTRO } : {}
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${page}?${new URLSearchParams(query)}`)
  else win.loadFile(join(__dirname, '../renderer', page), { query })
  return win
}

// Only one Naqi at a time (T14.2, lock.js): opening the installed Naqi again or a naqi:// link brings back the
// running window (also from the tray); a dev start, a self-test or another copy makes the running Naqi quit first.
// Nothing (engine included) starts before this Naqi holds the lock.
const locked = holdLock()
locked.then((ok) => { if (!ok) app.exit(0) })

app.whenReady().then(() => locked).then(async (ok) => {
  if (!ok) return
  loadTheme()
  ipcMain.handle('theme-get', () => nativeTheme.themeSource)
  ipcMain.handle('theme-set', (_event, mode) => setTheme(mode))
  const info = systemInfo()
  ipcMain.handle('system-info', () => info)
  ipcMain.handle('engine-status', () => engine.status)
  ipcMain.handle('engine-restart', () => engine.restart())
  ipcMain.handle('job-start', (_event, spec) => engine.call('/jobs', spec))
  ipcMain.handle('job-cancel', (_event, id) => engine.call(`/jobs/${Number(id)}/cancel`, {}))
  ipcMain.handle('job-jump', (_event, id, at) => engine.call(`/jobs/${Number(id)}/jump`, { at: Number(at) }))
  ipcMain.handle('picture-start', (_event, spec) => engine.call('/pictures', spec))
  ipcMain.handle('picture-cancel', (_event, id) => engine.call(`/pictures/${Number(id)}/cancel`, {}))
  ipcMain.handle('player-open', (_event, id, action, height) =>
    engine.call(`/player/${Number(id)}${['convert', 'stream', 'quality'].includes(action) ? '/' + action : ''}`,
      action === 'quality' ? { height: Number(height) || null } : {}))
  protocol.handle('naqi-media', (request) => engine.media(request))
  ipcMain.handle('library', () => engine.call('/library'))
  // Saved files (T14.5): the list, and Open (only a saved MP3 / MP4 that is there, in Windows' own app for it)
  ipcMain.handle('saved-files', () => engine.call('/saved'))
  ipcMain.handle('saved-open', (_event, path) => openSaved(path))
  ipcMain.handle('library-remove', (_event, id) => engine.call(`/library/${Number(id)}/remove`, {}))
  // Save goes into the same "Save to" folder as Home's saves (a day folder is made inside it)
  ipcMain.handle('save-start', (_event, id, spec) =>
    engine.call(`/library/${Number(id)}/save`, { ...spec, out: loadSettings().folder }))
  ipcMain.handle('save-cancel', (_event, id) => engine.call(`/saves/${Number(id)}/cancel`, {}))
  ipcMain.handle('library-rate', (_event, id, rating) => engine.call(`/library/${Number(id)}/rate`, { rating }))
  ipcMain.handle('library-position', (_event, id, at, length, shot) =>
    engine.call(`/library/${Number(id)}/position`, { at: Number(at), length: Number(length), shot: String(shot || '') }))
  // Settings (T11.2): the keep rule (applied by the engine at once) and GPU or CPU (the engine starts again)
  ipcMain.handle('keep-get', () => engine.call('/keep'))
  ipcMain.handle('keep-set', (_event, days, gb) => {
    saveSettings({ keep_days: String(days), keep_gb: String(gb) })
    return engine.call('/keep', { days: Number(days), gb: Number(gb) })
  })
  ipcMain.handle('device-set', async (_event, device) => {
    if (!['gpu', 'cpu'].includes(device)) throw new Error('GPU or CPU')
    if (engine.status.status === 'ready' && (await engine.call('/health')).busy) {
      throw new Error('Naqi is cleaning or saving right now. Change it when that is done: the engine starts again.')
    }
    saveSettings({ device })
    engine.reload()
    return device
  })
  // Health check (T14.4): one part at a time (the page ticks its rows), its drive checked with the Save to folder's
  ipcMain.handle('health-check', (_event, part) => engine.call('/health/check', { part: String(part), save: loadSettings().folder || '' }))
  ipcMain.handle('health-fix', (_event, fix) => engine.call('/health/fix', { fix: String(fix) }))
  ipcMain.handle('cases-count', () => engine.call('/cases'))
  ipcMain.handle('cases-source', (_event, what) => engine.call('/cases/source', what))
  ipcMain.handle('cases-save', (_event, spec) => engine.call('/cases', spec))
  ipcMain.handle('cases-wave', (_event, id) => engine.call(`/library/${Number(id)}/wave`))
  ipcMain.handle('player-muted', (_event, id) => engine.call(`/library/${Number(id)}/muted`))
  ipcMain.handle('choose-file', (event) => chooseFiles(BrowserWindow.fromWebContents(event.sender), false))
  ipcMain.handle('file-kinds', (_event, paths) => engine.call('/kinds', { paths }))
  ipcMain.handle('links-info', (_event, urls) => engine.call('/links', { urls: Array.isArray(urls) ? urls.map(String) : [] }))
  ipcMain.handle('settings-get', () => loadSettings())
  ipcMain.handle('settings-set', (_event, patch) => saveSettings(patch))
  ipcMain.handle('choose-files', (event) => chooseFiles(BrowserWindow.fromWebContents(event.sender)))
  ipcMain.handle('choose-folder', (event) => chooseFolder(BrowserWindow.fromWebContents(event.sender)))
  ipcMain.handle('clipboard-text', () => clipboard.readText())
  ipcMain.handle('clipboard-write', (_event, text) => clipboard.writeText(String(text)))   // Settings' Copy (T11.5)
  ipcMain.handle('clipboard-offer', () => (!process.env.NAQI_SELFTEST || process.env.NAQI_SELFTEST === 'clip' ? clipboard.readText() : ''))
  ipcMain.handle('show-in-folder', (_event, path) => showInFolder(path))
  ipcMain.handle('web-open', () => openWeb())
  ipcMain.handle('error-details', (_event, what) => details(engine, info, what || {}))
  engine.on('status', (s) => console.log('[naqi] engine:', s.status, s.gpu?.name || '', s.message || ''))
  engine.on('status', (s) => { if (s.status === 'ready') remember(engine) })   // its versions, for Copy details
  engine.start()
  const win = createWindow()
  const tray = setupTray(win, icon, loadSettings, saveSettings, openWeb)
  const updater = update.setupUpdate(win, engine)   // Naqi updates itself (T14.1)
  const notice = setupNotice(win, tray, loadSettings, { saved: openSaved, folder: showInFolder })   // the "Done" card (T14.7)
  // Share to Naqi (T11.5): a naqi:// link Windows started Naqi with, or passed on to the Naqi already running
  const sendLink = (raw) => {
    const link = parseLink(raw)
    console.log('[naqi] link:', link.url || link.error)
    const go = () => win.webContents.send('naqi-link', link)
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go)
    else go()
  }
  app.on('second-instance', (_event, argv, _cwd, data) => onSecondStart(data, {
    front: () => { tray.show(); if (linkIn(argv)) sendLink(linkIn(argv)) },
    quit: () => app.quit()
  }))
  if (linkIn(process.argv)) sendLink(linkIn(process.argv))
  registerLinks()
  applyLogin(loadSettings())
  console.log('[naqi] system info:', await info)
  const tests = { home: () => import('./hometest'), library: () => import('./librarytest'), player: () => import('./playertest'),
    report: () => import('./reporttest'), save: () => import('./savetest'), polish: () => import('./polishtest'),
    speed: () => import('./speedtest'), installed: () => import('./installtest'), demo: () => import('./demorecord'),
    keys: () => import('./keystest'), full: () => import('./fulltest'), mutes: () => import('./mutestest'),
    corner: () => import('./cornertest'), details: () => import('./detailstest'), clip: () => import('./cliptest'),
    gear: () => import('./geartest'), sleep: () => import('./sleeptest'),
    steady: () => import('./steadytest'), marks: () => import('./markstest'),
    quality: () => import('./qualitytest'), search: () => import('./searchtest'), pip: () => import('./piptest'),
    side: () => import('./sidetest'), settings: () => import('./settingstest'), tray: () => import('./traytest'),
    share: () => import('./sharetest'), frame: () => import('./frametest'), upright: () => import('./uprighttest'),
    resume: () => import('./resumetest'), preview: () => import('./previewtest'), queue: () => import('./queuetest'),
    slips: () => import('./slipstest'), original: () => import('./originaltest'), jump: () => import('./jumptest'),
    web: () => import('./webtest'), update: () => import('./updatetest'), health: () => import('./healthtest'),
    saved: () => import('./savedtest'), later: () => import('./latertest'), done: () => import('./donetest'),
    front: () => import('./fronttest') }
  // Self-tests run silent: the window's sound is muted, the player itself is unchanged
  if (process.env.NAQI_SELFTEST) win.webContents.setAudioMuted(true)
  if (tests[process.env.NAQI_SELFTEST]) {
    const which = tests[process.env.NAQI_SELFTEST]()
    const test = async () => (await which).run(win, engine, tray, web, updater, notice)
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', test)
    else test()
  } else if (process.env.NAQI_SELFTEST) (await import('./selftest')).run(win, engine)
})

app.on('window-all-closed', () => app.quit())

// Stop the engine before the app ends, so no python.exe is left behind.
// The open item's place is kept first (T13.4), given at most KEEP_PLACE_MS.
const KEEP_PLACE_MS = 1500
let stopped = false
let stopping = false
app.on('before-quit', (event) => {
  if (stopped) return
  event.preventDefault()
  if (stopping) return
  stopping = true
  const page = BrowserWindow.getAllWindows()[0]?.webContents
  const kept = page && !page.isDestroyed() ? page.executeJavaScript('window.naqiKeepPlace?.()').catch(() => {}) : null
  Promise.race([kept, new Promise((resolve) => setTimeout(resolve, KEEP_PLACE_MS))])
    .then(() => engine.stop()).then(() => update.beforeExit()).then(() => { releaseLock(); stopped = true; app.quit() })
})
