import { BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'node:path'

// The "Done" card (T14.7, SPEC R61): when a cleaning, a save or the links cleaned for later end
// while Naqi is not in front (minimized, in the tray or behind another window), Naqi's own small card rises in the
// screen's bottom-right corner, over the taskbar's tray. It never takes the focus; it leaves after 8 s (the mouse on
// it holds it); one card at a time (a newer one takes its place). Its buttons send the action back to the window
// (Play, Open Naqi) or open the saved file / its folder. The page (notice.html) only shows what it is given.
const W = 380          // the card is 352 px; the rest is room for its shadow
const H = 168
const EDGE = 4         // from the work area's corner (the card's own margin adds the rest)

let card = null        // the card's window, made once and kept hidden between cards
let shown = null       // the card shown now: { ...card, at } (the self-test reads it)
let ready = null

function make(parent) {
  const w = new BrowserWindow({
    width: W, height: H, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, focusable: false, alwaysOnTop: true, hasShadow: false, title: 'Naqi',
    webPreferences: { preload: join(__dirname, '../preload/notice.js'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  })
  w.setAlwaysOnTop(true, 'pop-up-menu')
  if (process.env.NAQI_SELFTEST) w.webContents.setAudioMuted(true)   // self-tests run silent
  ready = new Promise((resolve) => w.webContents.once('did-finish-load', resolve))
  if (process.env.ELECTRON_RENDERER_URL) w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/notice.html`)
  else w.loadFile(join(__dirname, '../renderer/notice.html'))
  w.on('closed', () => { card = null; shown = null })
  parent.on('closed', () => { if (card && !card.isDestroyed()) card.destroy() })
  return w
}

// Naqi is "in front" when its window is shown, not minimized and has the focus: then nothing shows
const inFront = (win) => win.isVisible() && !win.isMinimized() && win.isFocused()

function place(win) {
  const near = win.isVisible() && !win.isMinimized() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()
  const a = near.workArea
  card.setBounds({ x: a.x + a.width - W - EDGE, y: a.y + a.height - H - EDGE, width: W, height: H })
}

// win: Naqi's window; tray: setupTray's result (show() brings the window back); settings(): the current settings;
// open: { saved(path), folder(path) } for a saved file's buttons
export function setupNotice(win, tray, settings, open) {
  ipcMain.on('notice-act', async (_event, act) => {
    const now = shown
    hide()
    if (!now) return
    if (act === 'open' && now.path) return open.saved(now.path).catch(() => open.folder(now.path))
    if (act === 'folder' && now.path) return open.folder(now.path)
    tray.show()   // Play / Open Naqi: the window comes back, then does it
    win.webContents.send('notice-act', { act, id: now.id ?? null, ids: now.ids || [] })
  })
  ipcMain.on('notice-gone', () => hide())
  // T14.7b: a Clean and play opens paused when Naqi is not in front. The self-tests other than its own (front) do not
  // keep the focus (other windows may come in front while they run), so for them Naqi counts as in front here.
  const realFocus = !process.env.NAQI_SELFTEST || process.env.NAQI_SELFTEST === 'front'
  ipcMain.handle('in-front', () => (realFocus ? inFront(win) : true))
  ipcMain.on('notice-height', (_event, h) => {
    if (!card || card.isDestroyed()) return
    const b = card.getBounds()
    const height = Math.max(80, Math.min(260, Math.round(Number(h) || H)))
    if (height !== b.height) card.setBounds({ x: b.x, y: b.y + b.height - height, width: W, height })
  })
  // c = { kind: 'clean' | 'save' | 'later', title, meta, picture (data: URL or ''), glyph, id, ids, path, buttons }
  ipcMain.handle('notice-show', async (_event, c) => {
    if (inFront(win)) return false
    if (!card || card.isDestroyed()) card = make(win)
    await ready
    place(win)
    shown = { ...c, at: Date.now() }
    card.webContents.send('notice-card', { ...c, sound: settings().done_sound !== 'off' })
    card.showInactive()
    card.setAlwaysOnTop(true, 'pop-up-menu')
    return true
  })
  win.on('focus', () => { if (shown) card?.webContents.send('notice-leave') })   // Naqi came to the front: the card goes
  return { shown: () => shown, window: () => card }
}

function hide() {
  shown = null
  if (card && !card.isDestroyed()) card.hide()
}
