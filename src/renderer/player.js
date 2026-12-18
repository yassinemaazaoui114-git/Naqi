// Player (ROADMAP T4.1, SPEC R8, R12; old SPEC R14b-d): plays a library item in the window. The sound is an <audio>
// on the engine's cleaned.wav; while it is still cleaned the engine holds back every byte that is not clean yet, so
// the <audio> just waits at the clean edge and goes on by itself. The picture is a muted <video> that follows the
// sound: an own video's file (or a copy the browser can play, first part then full), or a link's stream.
// The clean parts are lit on the time bar. A jump to a part not clean yet asks the engine to clean it first (T13.11,
// SPEC R53): the sound waits there until it is, then goes on.
import { icon } from './design/icons.js'
import { detailsButton } from './details.js'
import * as pages from './pages.js'
import { seg } from './seg.js'

const $ = (sel, root = document) => root.querySelector(sel)

const MEDIA = 'naqi-media://engine'
const NOTE_MS = 4000
const SYNC_JUMP_S = 0.25     // picture further off than this jumps; closer, its speed is nudged (±10%)...
const SYNC_FAR_S = 0.03      // ...or more firmly (±30%) while it is further off than this (the muted picture only)
const NO_PICTURE = "This video's picture can't be shown. The cleaned sound still plays."

const audio = new Audio()
audio.preload = 'auto'
audio.crossOrigin = 'anonymous'   // so Steady volume's Web Audio chain may read it (T10.5c)
const video = $('#picture')
video.crossOrigin = 'anonymous'   // so the moment where it stopped may be drawn as a small picture (T13.4)
const screen = $('#screen')
const timebar = $('#timebar')
const peek = $('#screen-peek')
const tip = $('#timebar-tip')
const lines = $('#timebar-lines')
const span = $('#timebar-span')
const playBtn = $('#player-play')
const volume = $('#volume')

const p = {
  id: null, item: null,
  live: false, ready: 0, length: 0,  // still cleaned: clean from the start up to `ready` seconds
  clean: [], front: 0, jobId: null,  // ...its clean parts [[from, to], ...] (after a jump, more than one), where it cleans now
  waiting: false,                    // the sound reached the clean edge and waits
  pic: null,                         // picture description from the engine
  using: null,                       // the picture now shown: 'part' | 'full' | 'stream' | null
  streamFound: 0,                    // which address of a link's stream is shown (a new size is another one)
  partS: 0,                          // length of a first-part copy
  converted: false,                  // a copy was asked for after the file did not play as it is
  note: '', noteTimer: 0,
  dragging: false,
  mutes: { parts: [], upto: 0 },     // where Naqi muted the sound (T10.2b), seconds; read up to `upto`
  muteAsk: 0, muteBusy: false, muteAgain: false,
  played: false                      // it played since it opened: only then is where it stopped remembered (T13.4)
}

// Measured by the self-test: start, sync of every shown frame, waits at the clean edge
const stats = { firstPlaying: null, sync: [], waits: [], jumps: [], frames: [] }
window.naqiPlayerStats = () => ({ ...stats, now: performance.now(), at: audio.currentTime, using: p.using,
  waiting: p.waiting, ready: p.ready, clean: p.clean, front: p.front, live: p.live, length: p.length, mutes: p.mutes, id: p.id,
  corner: !document.querySelector('#corner').hidden, paused: audio.paused, ended: audio.ended, duration: audio.duration, readyState: audio.readyState, rate: audio.playbackRate, pitch: audio.preservesPitch })

const clock = (s) => {
  s = Math.max(0, Math.floor(s || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
const cleanError = (e) => e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const length = () => p.length || (Number.isFinite(audio.duration) ? audio.duration : 0)
// The clean part that holds t, or null (all of it once the item is clean)
const partAt = (t) => (p.live ? p.clean.find(([a, b]) => a <= t && t < b) ?? null : [0, Infinity])
const cleanAt = (t, room = 0) => { const s = partAt(t); return !!s && t + room <= s[1] }
const cleanShare = () => (p.live ? Math.min(1, p.clean.reduce((n, [a, b]) => n + b - a, 0) / (length() || Infinity)) : 1)
// Every jump goes to the engine while the item is cleaned: when the first part not clean from there is not the one
// being cleaned, the cleaning moves there (engine/speech_only.py clean_to_wav decides)
function askClean(at) {
  if (p.live && p.jobId !== null) window.naqi.jumpJob(p.jobId, at).catch(() => {})
}

// ---------- Opening and closing ----------
// Plays library item `id`; job: the running "Clean and play" job when it is this item. Throws the engine's
// words: "again" when its cleaned sound is gone and it must be cleaned first. corner: Up next (T13.8) plays the next
// item where the last one was, so a video ending in the corner goes on in the corner. play: false opens it paused
// (T14.7b: a Clean and play that became playable while Naqi was not in front never sounds by itself).
export async function open(id, job = null, { corner: inTheCorner = false, play = true } = {}) {
  // Already playing in the corner: back to it at the same moment
  if (id === p.id && inCorner()) { showPage(true); return p.item }
  const item = await window.naqi.openPlayer(id)
  close({ keepPage: true })
  openSave(item.save, await window.naqi.getSettings())
  Object.assign(p, { id, item, live: item.live, ready: item.live ? job?.ready_s || 0 : 0,
    clean: item.live ? job?.clean || [[0, job?.ready_s || 0]] : [], front: job?.front_s || 0, jobId: job?.id ?? null,
    length: item.length || 0, waiting: false, pic: null, using: null, partS: 0, converted: false, played: false })
  Object.assign(stats, { firstPlaying: null, sync: [], waits: [], jumps: [] })
  $('#watch-title').textContent = item.title
  $('#watch-title').title = item.title
  screen.dataset.kind = item.kind
  screen.removeAttribute('data-bar-instant')
  screen.dataset.bar = 'shown'
  wokeAt = performance.now()
  showNote('')
  resetOriginal(!!item.original)
  audio.src = `${MEDIA}/${id}/sound`
  // Where it stopped last time (T13.4). Past the clean part the sound simply waits there until it is clean.
  if (item.at) {
    audio.currentTime = item.at
    askClean(item.at)
    showNote(`Back where you stopped, at ${clock(item.at)}.`)
  }
  setLevel(Number(volume.value))
  if (inTheCorner && pages.shown() !== 'player') setCorner(true, true)
  else showPage(true)
  // The cleaning may have ended while this item was being opened: its "done" event came before p.id was set
  if (item.live && finished.has(id)) { p.live = false; sv.info.ready = sv.info.can }
  const pq = quality
  setPicture(item.picture)
  // The engine's size may be another one (it was restarted since): this item's stream is looked up at the chosen one
  if (item.picture.type === 'stream' && item.picture.state !== 'error' && item.picture.height !== pq) setQuality(pq)
  p.mutes = { parts: [], upto: 0 }
  drawMutes()
  loadMutes()
  drawSave()
  if (play) audio.play().catch(() => { /* a later play() or Pause wins; the button shows the real state */ })
  draw()
  window.dispatchEvent(new CustomEvent('naqi-player-opened', { detail: { id, rating: item.rating } }))
  return item
}

// Stops and unloads (the engine's held-back requests end with it). keepPage: another item opens right away.
export function close({ keepPage = false, instant = false } = {}) {
  if (p.id === null) { if (!keepPage) showPage(false, instant); return }
  keepPlace()
  p.id = null
  setCorner(false)
  p.mutes = { parts: [], upto: 0 }
  drawMutes()
  setKeys(false, { instant: true })
  setGear(false, { instant: true })
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
  resetOriginal(false)
  dropPicture()
  window.dispatchEvent(new CustomEvent('naqi-player-closed'))
  if (!keepPage) showPage(false, instant)
}

export const openId = () => p.id
export const inCorner = () => !corner.hidden
// The report page's moment is about what was just heard (Bad rating): the item waits, paused, in the corner
export function pause() { audio.pause() }
export const playhead = () => audio.currentTime || 0
// The "Done" card (T14.7): is an item playing now, and the picture of this moment of the open item (or null)
export const playing = () => p.id !== null && !audio.paused
// Play on the "Done" card for the item open now (paused, or in the corner): the full player, going on from where it is
export function resume(id) {
  if (p.id !== id) return false
  if (pages.shown() !== 'player') showPage(true)
  if (audio.paused) toggle()
  return true
}
export function frameOf(id) {
  if (p.id !== id) return null
  return { shot: shotOf(), tall: video.videoHeight > video.videoWidth }
}

// Off: back to Home, only when the player is the page shown (closing it from another page leaves that page)
function showPage(on, instant = false) {
  if (!on && pages.shown() !== 'player') return
  const before = pages.shown()
  pages.show(on ? 'player' : 'home', { id: p.id }, { instant })
  if (on && before !== 'player') playBtn.focus({ preventScroll: true })
}
// Back (and Escape), or the miniplayer button (I), leaves the item playing in the corner
$('#watch-back').addEventListener('click', () => showPage(false))
$('#mini-toggle').addEventListener('click', () => showPage(false))

// ---------- Keep playing in a corner (ROADMAP T10.2c) ----------
// Whenever another page shows while an item is open, the corner holds it: the same <audio> goes on, the <video> moves
// into the corner (moved in one step, so the browser does not pause it) and the same sync keeps it with the sound.
// A click on the picture (or a sound's title) returns to the full player at the same moment; Stop closes it.
const corner = $('#corner')
const cornerPic = $('#corner-pic')
const cornerPlay = $('#corner-play')
// The pages under the corner get as much room at their end as it covers (player.css), so their last buttons can be
// scrolled out from under it (2026-12-18: Clean, Save the slip and Copy stayed hidden behind it)
new ResizeObserver(() => document.body.style.setProperty('--corner-h', `${corner.offsetHeight}px`)).observe(corner)
function setCorner(on, instant = false) {
  if (on === inCorner()) return
  corner.getAnimations().forEach((a) => a.cancel())
  corner.classList.remove('is-entering', 'is-leaving')
  releaseHold(true)
  if (on) {
    cornerPic.append(video)
    $('#corner-title').textContent = p.item.title
    corner.title = p.item.title
    corner.hidden = false
    if (!instant) { void corner.offsetWidth; corner.classList.add('is-entering') }
  } else {
    screen.prepend(video)
    corner.hidden = true
  }
  settleUntil = performance.now() + 1000   // the move itself may cost a frame: not counted as sync
  drawCorner()
}
window.addEventListener('naqi-page', (e) => {
  if (e.detail.page !== 'player') { setKeys(false, { instant: true }); setSaveOpen(false, { instant: true }) }
  setGear(false, { instant: true })   // it belongs to where it was opened (the screen or the corner)
  setCorner(e.detail.page !== 'player' && p.id !== null, e.detail.instant)
})
$('#corner-open').addEventListener('click', () => showPage(true))
$('#corner-title').addEventListener('click', () => { if (corner.dataset.kind === 'audio') showPage(true) })
cornerPlay.addEventListener('click', toggle)
$('#corner-close').addEventListener('click', () => {
  // A short fade, then gone (the sound stops at once)
  audio.pause()
  corner.classList.remove('is-entering')
  corner.classList.add('is-leaving')
  // A window that is not painted (screen off) runs no animation, so the fade's end never comes
  setTimeout(() => { if (corner.classList.contains('is-leaving')) close() }, 400)
})
corner.addEventListener('animationend', (e) => { if (e.target === corner && corner.classList.contains('is-leaving')) close() })
// Only one sound at a time: the report page's strip pauses this one, and this one pauses the strip (strip.js)
window.addEventListener('naqi-strip-play', () => audio.pause())
audio.addEventListener('play', () => window.dispatchEvent(new CustomEvent('naqi-player-play')))

function drawCorner() {
  if (!inCorner()) return
  for (const k of ['kind', 'picture', 'waiting']) {
    // The picture in the floating window (T10.7): the corner is the slim row of a sound
    const v = k === 'kind' && inPip() ? 'audio' : screen.dataset[k] ?? ''
    if (corner.dataset[k] !== v) corner.dataset[k] = v
  }
  const len = length()
  const peek = corner.querySelector('.corner-peek')
  peek.style.setProperty('--played', len ? Math.min(1, audio.currentTime / len) : 0)
  peek.style.setProperty('--cleaned', p.live ? (len ? Math.min(1, p.ready / len) : 0) : 1)
  const playing = !audio.paused && !audio.ended
  if (cornerPlay.getAttribute('aria-pressed') !== String(playing)) {
    cornerPlay.setAttribute('aria-pressed', playing)
    setTip(cornerPlay, playing ? 'Pause' : 'Play')
  }
}

// ---------- The picture ----------
function setPicture(desc) {
  p.pic = desc
  if (desc.type === 'file') return onPictureItem(desc.item)
  if (desc.type === 'stream') return onStream({ row_id: p.id, ...desc })
  soundOnly(desc.text && screen.dataset.kind === 'video' ? desc.text : '')
}

function soundOnly(text) {
  dropPicture()
  screen.dataset.kind = 'audio'
  if (text) showNote(text)
}

// Upright pictures (ROADMAP T13.3, SPEC R47): a picture taller than wide makes the player an upright card shaped like
// it (player.css), the corner too. The screen grows from its old size into the new one (a size swap keeps the shape).
const watch = $('#watch')
function setShape(w, h) {
  const tall = w > 0 && h > w
  const ratio = tall ? `${w} / ${h}` : ''
  if ((watch.dataset.shape === 'tall') === tall && watch.style.getPropertyValue('--ratio') === ratio) return
  const from = screen.getBoundingClientRect()
  for (const el of [watch, corner]) {
    el.dataset.shape = tall ? 'tall' : 'wide'
    if (tall) el.style.setProperty('--ratio', ratio)
    else el.style.removeProperty('--ratio')
  }
  const to = screen.getBoundingClientRect()
  if (!from.width || !to.width || document.fullscreenElement || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  screen.animate({ width: [`${from.width}px`, `${to.width}px`], height: [`${from.height}px`, `${to.height}px`] },
    { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
}
video.addEventListener('resize', () => { if (video.videoWidth) setShape(video.videoWidth, video.videoHeight) })
window.naqiShape = () => ({ shape: watch.dataset.shape, ratio: watch.style.getPropertyValue('--ratio'),
  corner: corner.dataset.shape, w: video.videoWidth, h: video.videoHeight })

function dropPicture() {
  setShape(0, 0)
  p.using = null
  p.streamFound = 0
  releaseHold(true)
  if (inPip()) document.exitPictureInPicture().catch(() => {})
  video.pause()
  video.removeAttribute('src')
  video.load()
  screen.dataset.picture = 'none'
  resetPreview('')
}

function showPicture(url, which) {
  const at = audio.currentTime
  // Another size of the same stream (T10.5e): its last frame stays until the new one shows at the same moment
  const swap = which === 'stream' && p.using === 'stream' && screen.dataset.picture === 'shown'
  if (swap) holdFrame()
  p.using = which
  video.src = url
  video.addEventListener('loadedmetadata', () => {
    // A swap lands where the sound is now (it played on while the new stream opened), a little ahead for the seek
    const to = swap ? audio.currentTime + 0.12 * audio.playbackRate : at + 0.05
    video.currentTime = Math.min(to, video.duration || to)
    if (swap) {
      settleUntil = performance.now() + 1500   // the swap itself is not counted as sync
      video.addEventListener('seeked', () => video.requestVideoFrameCallback(() => releaseHold()), { once: true })
    }
    if (soundPlays()) video.play().catch(() => {})
  }, { once: true })
  video.addEventListener('loadeddata', () => { screen.dataset.picture = 'shown'; warmPreview() }, { once: true })
}

// picture.py's copies (and an own file that plays as it is), from the open answer and its "picture" events
function onPictureItem(item) {
  if (p.pic?.type !== 'file' || p.pic.item.id !== item.id) return
  p.pic.item = item
  if (item.state === 'done' && item.full) {
    if (p.using !== 'full') showPicture(`${MEDIA}/pictures/${item.id}/full`, 'full')
  } else if (item.part && !p.using) {
    p.partS = item.part_s
    showPicture(`${MEDIA}/pictures/${item.id}/part`, 'part')
  } else if (item.state === 'error') {
    soundOnly(item.text || NO_PICTURE)
  } else if (item.state === 'running' && !p.using) {
    screen.dataset.picture = 'preparing'
    $('#screen-note').textContent = `Preparing the picture… ${Math.floor(item.frac * 100)}%`
  }
}
window.naqi.onPicture(onPictureItem)

// A link's stream: found by the engine while the sound was cleaned; some sites serve it only from `at` on
let streamTimer = 0
function onStream(s) {
  if (s.row_id !== p.id || p.pic?.type !== 'stream') return
  p.pic = { ...p.pic, ...s }
  clearTimeout(streamTimer)
  if (s.height !== undefined) quality = s.height   // a size that could not be loaded falls back to the one shown
  drawQuality()
  if (s.state === 'done' && s.found === p.streamFound) {   // the same address (the old one kept): nothing to load
    if (s.text) showNote(s.text)
  } else if (s.state === 'done') {
    const wait = Math.max(0, s.at * 1000 - Date.now())
    streamTimer = setTimeout(() => {
      if (p.id !== s.row_id) return
      p.streamFound = s.found
      showPicture(`${MEDIA}/stream/${s.row_id}?n=${Date.now()}`, 'stream')
    }, wait)
    if (!p.using) screen.dataset.picture = 'preparing'
  } else if (s.state === 'error') {
    soundOnly(s.text || NO_PICTURE)
  } else if (!p.using) {
    screen.dataset.picture = 'preparing'
    $('#screen-note').textContent = 'Finding the picture…'
  }
}
window.naqi.onStream(onStream)

// ---------- Picture quality for links (ROADMAP T10.5e, SPEC R39) ----------
// Auto (up to 1080p) or one size for a link's streamed picture. The engine looks the stream up at that size while the
// old one plays on; then the picture swaps at the same moment, the old last frame held over it until the new one
// shows. Only the sizes the link has are offered. Kept for the next links while Naqi is open, like Speed.
let quality = null   // lines, or null = Auto
let hold = null
function holdFrame() {
  releaseHold(true)
  if (!video.videoWidth) return
  const c = document.createElement('canvas')
  c.className = 'picture-hold'
  c.width = video.videoWidth
  c.height = video.videoHeight
  c.getContext('2d').drawImage(video, 0, 0)
  video.after(c)
  hold = { c, timer: setTimeout(() => releaseHold(), 8000) }
}
function releaseHold(instant = false) {
  if (!hold) return
  const { c, timer } = hold
  hold = null
  clearTimeout(timer)
  if (instant) return c.remove()
  c.classList.add('is-leaving')
  setTimeout(() => c.remove(), 250)
}
function drawQuality() {
  const s = p.pic?.type === 'stream' ? p.pic : null
  const sizes = s?.heights || []
  $('#gear-quality').hidden = !s || s.state === 'error' || sizes.length < 2   // one size only: nothing to pick
  for (const b of $('#gear-qualities').querySelectorAll('[data-quality]')) {
    const h = Number(b.dataset.quality) || null
    b.hidden = h !== null && !sizes.includes(h)
    b.setAttribute('aria-checked', h === quality)
  }
  placeDot($('#gear-qualities'), !gearOpen())
  swapValue($('#gear-quality-value'), quality ? `${quality}p` : s?.got && s.height === null ? `Auto (${s.got}p)` : 'Auto')
}
async function setQuality(h) {
  quality = h
  drawQuality()
  if (p.pic?.type !== 'stream' || p.pic.height === h) return
  const id = p.id
  try {
    const desc = await window.naqi.openPlayer(id, 'quality', h)
    if (p.id === id) onStream({ row_id: id, ...desc })
  } catch (e) { if (p.id === id) showNote(cleanError(e)) }
}
window.naqiQuality = () => ({ quality, pic: p.pic, height: video.videoHeight, held: !!hold, using: p.using })

// The browser could not show it: a stream is looked up once more; a file as it is gets a converted copy
video.addEventListener('error', async () => {
  if (p.id === null || !video.getAttribute('src')) return
  const id = p.id
  const asIs = p.pic?.type === 'file' && p.pic.item.how === 'as-is' && !p.converted
  if (p.pic?.type !== 'stream' && !asIs) return soundOnly(NO_PICTURE)
  dropPicture()
  try {
    p.converted = asIs
    const desc = await window.naqi.openPlayer(id, asIs ? 'convert' : 'stream')
    if (p.id === id) setPicture(desc)
  } catch { if (p.id === id) soundOnly(NO_PICTURE) }
})

// ---------- Picture follows the sound ----------
const soundPlays = () => !audio.paused && !p.waiting && audio.readyState >= 3
let settleUntil = 0
let integ = 0
function onFrame(_now, meta) {
  noteFrame(meta)
  if (p.using && !video.paused && soundPlays()) {
    // At another speed (T10.5) the sound moves `rate` seconds a second, and the picture's own speed is that rate
    // nudged the same way
    const rate = audio.playbackRate
    // Through Steady volume's chain the sound is heard that much later than its own clock says
    const a = audio.currentTime + rate * ((meta.expectedDisplayTime - performance.now()) / 1000 - steadyLag())
    const err = meta.mediaTime - a
    if (performance.now() > settleUntil) stats.sync.push([+a.toFixed(3), +err.toFixed(4)])
    if (Math.abs(err) > SYNC_JUMP_S) {
      video.currentTime = a + 0.03 * rate
      settleUntil = performance.now() + 2000
      integ = 0
    } else {
      // proportional + integral (the integral takes away a steady lag the proportional part leaves): T1.1 spike
      // A picture that just started (or jumped) is 50 to 80 ms behind: up to ±30% speed catches up within about
      // 0.3 s instead of a second; once close, ±10% keeps it there without visible speed changes
      integ = Math.max(-0.5, Math.min(0.5, integ + err / 30))
      const span = Math.abs(err) > SYNC_FAR_S ? 0.3 : 0.1
      video.playbackRate = rate * Math.max(1 - span, Math.min(1 + span, 1 - err * (Math.abs(err) > SYNC_FAR_S ? 4 : 1.5) - integ))
    }
    if (p.using === 'part' && a > p.partS - 0.3) {   // past the first-part copy: wait for the full one
      video.pause()
      screen.dataset.picture = 'preparing'
      $('#screen-note').textContent = 'Preparing the rest of the picture…'
    }
  }
  video.requestVideoFrameCallback(onFrame)
}
video.requestVideoFrameCallback(onFrame)

function followSound() {
  if (!p.using || video.readyState < 1) return
  if (p.using === 'part' && audio.currentTime > p.partS - 0.3) return video.pause()
  if (screen.dataset.picture === 'preparing') screen.dataset.picture = 'shown'
  if (soundPlays()) { video.play().catch(() => {}) } else video.pause()
}

audio.addEventListener('playing', () => {
  if (stats.firstPlaying === null) stats.firstPlaying = performance.now()
  p.played = true
  if (p.waiting) stats.waits.push({ at: audio.currentTime, s: (performance.now() - p.waitFrom) / 1000 })
  p.waiting = false
  settleUntil = performance.now() + 1000
  followSound()
  draw()
})
audio.addEventListener('waiting', () => {
  if (p.id === null) return
  p.waiting = true
  p.waitFrom = performance.now()
  video.pause()
  draw()
})
audio.addEventListener('pause', () => { video.pause(); draw(); keepPlace() })
audio.addEventListener('ended', () => { video.pause(); draw() })

// ---------- Resume where you stopped (ROADMAP T13.4, SPEC R48) ----------
// The engine remembers the second it stopped at (on pause, every few seconds while playing, on close and when Naqi
// quits) with a small picture of that moment for the library's Continue watching; it decides when an item counts as
// finished (past 90% or in the last 60 s) and then opens it from the start.
const KEEP_EVERY_MS = 5000
const SHOT_W = 160
let keptAt = 0
function shotOf() {
  if (screen.dataset.kind !== 'video' || video.readyState < 2 || !video.videoWidth) return ''
  try {
    const c = document.createElement('canvas')
    c.width = SHOT_W
    c.height = Math.round(SHOT_W * video.videoHeight / video.videoWidth)
    c.getContext('2d').drawImage(video, 0, 0, c.width, c.height)
    return c.toDataURL('image/jpeg', 0.7)
  } catch { return '' }   // a picture the page may not read: the row shows its sign instead
}
function keepPlace() {
  const len = length()
  if (p.id === null || !p.played || !(len > 0)) return Promise.resolve()
  const id = p.id
  const at = audio.ended ? len : audio.currentTime
  const shot = shotOf()
  keptAt = performance.now()
  return window.naqi.setPosition(id, at, len, shot)
    .then((r) => window.dispatchEvent(new CustomEvent('naqi-position', { detail: { id, at: r.at, length: len, shot: r.at ? shot : '' } })))
    .catch((e) => console.warn('[naqi] where it stopped:', cleanError(e)))   // a cancelled item is gone with its row
}
audio.addEventListener('timeupdate', () => { if (!audio.paused && performance.now() - keptAt > KEEP_EVERY_MS) keepPlace() })
audio.addEventListener('ended', () => keepPlace())
// Naqi quits (main process): the place is kept before the engine stops
window.naqiKeepPlace = keepPlace
audio.addEventListener('seeked', () => {
  // A frame step lands the picture in the middle of its frame, so it shows that frame and no other
  // A frame step already moved the picture to its frame
  const step = fr.stepAt !== null && Math.abs(audio.currentTime - fr.stepAt) < 0.002
  if (p.using && video.readyState >= 1 && !step) video.currentTime = audio.currentTime + 0.03
  settleUntil = performance.now() + 2000
  integ = 0
  followSound()
})
audio.addEventListener('error', () => {
  if (p.id === null || !audio.getAttribute('src')) return
  showNote('The cleaned sound could not be played. Try again from the library.', true)
})

// ---------- Frame step (ROADMAP T13.1) ----------
// While paused, `,` / `.` show the frame before / after the one on screen (like YouTube). A frame lasts what the gaps
// between frames measured while playing say (their median, so a dropped frame does not count), else 1/30 s. The
// sound moves to the frame's start and the picture to its middle at once (not after the sound's seek), so the play
// that follows starts in sync.
const FRAME_FALLBACK_S = 1 / 30
const fr = { shown: null, count: 0, gaps: [], pending: null, stepAt: null }   // pending: the frame asked for, not shown yet
function noteFrame(meta) {
  if (!video.paused && fr.shown !== null && meta.presentedFrames === fr.count + 1) {
    const gap = meta.mediaTime - fr.shown
    if (gap > 0.004 && gap < 0.2) { fr.gaps.push(gap); if (fr.gaps.length > 40) fr.gaps.shift() }
  }
  fr.shown = meta.mediaTime
  fr.count = meta.presentedFrames
  if (!video.seeking) fr.pending = null   // a frame from an earlier step of quick presses does not count
}
function frameS() {
  if (!fr.gaps.length) return FRAME_FALLBACK_S
  const g = [...fr.gaps].sort((a, b) => a - b)
  return g[Math.floor(g.length / 2)]
}
video.addEventListener('emptied', () => { fr.shown = null; fr.gaps = []; fr.pending = null })
function stepFrame(dir) {
  if (p.id === null || !audio.paused || !p.using || video.readyState < 1 || fr.shown === null) return   // seeking (the step before) is fine
  const d = frameS()
  const start = (fr.pending ?? fr.shown) + dir * d   // a press before the last step's frame showed goes on from it
  if (start < -d / 2) return
  if (dir > 0 && !cleanAt(start, d)) return showNote('Only the lit parts are clean so far.')
  if (dir > 0 && ((p.using === 'part' && start > p.partS - 0.3) || (video.duration && start + d > video.duration))) return
  fr.pending = fr.stepAt = Math.max(0, start)
  stats.frames.push({ from: fr.shown, to: fr.pending, d })
  video.currentTime = fr.pending + d / 2
  audio.currentTime = fr.pending
  draw()
}
window.naqiFrame = () => ({ shown: fr.shown, d: frameS(), measured: fr.gaps.length, video: video.currentTime })

// ---------- Controls ----------
function toggle() {
  if (p.id === null) return
  if (audio.ended) { audio.currentTime = 0; audio.play().catch(() => {}) } else if (audio.paused) audio.play().catch(() => {})
  else audio.pause()
}
playBtn.addEventListener('click', toggle)

// Report here (old SPEC R14d): the slip was just heard, so the sound pauses and the report opens at the playhead
// (main.js). The player stays loaded, so Back on the report comes back to this same moment.
$('#report-here').addEventListener('click', () => {
  if (p.id === null) return
  setGear(false, { instant: true })
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  audio.pause()
  window.dispatchEvent(new CustomEvent('naqi-report-here', { detail: { id: p.id, at: audio.currentTime } }))
})

// Jump anywhere (T13.11; before, jumps stayed inside the clean part, old SPEC R14b): a spot not clean yet is cleaned
// first and the sound waits there
function jump(to) {
  if (p.id === null) return
  const len = length()
  const at = Math.max(0, Math.min(to, len || to))
  stats.jumps.push({ asked: to, to: at, t: performance.now() })
  audio.currentTime = at
  askClean(at)
  if (p.live && !cleanAt(at)) showNote('Cleaning this part first. It plays in a moment.')
  draw()
}

const TIP_ROOM = 12   // px the time tip may stick out past the time bar's ends (the bar's side padding is 16)
const fracAt = (e) => {
  const r = timebar.getBoundingClientRect()
  return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
}
timebar.addEventListener('pointermove', (e) => {
  const len = length()
  if (!len) return
  const f = fracAt(e)
  const blocked = p.live && !cleanAt(f * len)
  const part = p.dragging ? null : mutedAt(f * timebar.clientWidth)
  showSpan(part)
  previewAt(f * len, f * timebar.clientWidth)
  tip.dataset.blocked = blocked
  tip.textContent = blocked ? `${clock(f * len)} · not clean yet, a click cleans it first` : part ? `Muted ${clock(part[0])} – ${clock(part[1])}` : clock(f * len)
  // Centred on the pointer, but never past the screen's edge (the bar sits inside it)
  const w = timebar.clientWidth
  const half = tip.offsetWidth / 2
  tip.style.left = `${Math.min(w + TIP_ROOM - half, Math.max(half - TIP_ROOM, f * w))}px`
  if (p.dragging) drawTime(f * len)
})
timebar.addEventListener('pointerleave', () => { showSpan(null); hidePreview() })
timebar.addEventListener('pointerdown', (e) => {
  if (!length()) return
  timebar.setPointerCapture(e.pointerId)
  timebar.classList.add('is-dragging')
  p.dragging = true
  drawTime(fracAt(e) * length())
})
timebar.addEventListener('pointerup', (e) => {   // the jump comes on release (old Naqi)
  if (!p.dragging) return
  p.dragging = false
  timebar.classList.remove('is-dragging')
  jump(fracAt(e) * length())
})

// ---------- Preview picture on the time bar (ROADMAP T13.5, SPEC R49) ----------
// Hovering the clean part shows the picture of that moment above the time, like YouTube. A second muted <video>,
// never shown, reads the same picture (a link: its smallest stream, through the engine) and is sought to the moment
// under the pointer. Every frame it lands on is kept, one per second of the video, so a spot seen once shows at once
// the next time; while a seek runs the last picture stays, and only the newest spot is sought next. Past the clean
// part (and past a first-part copy) there is no picture: the tip alone says it is not clean yet.
const PV_MAX = 168        // css px: the picture's longer side
const PV_KEEP = 900       // pictures kept per item (one per second: 15 min of hovering)
const pvBox = $('#timebar-frame')
const pvCanvas = pvBox.querySelector('canvas')
const pvVideo = document.createElement('video')
pvVideo.muted = true
pvVideo.preload = 'auto'   // a detached <video> with 'metadata' waits for the first hover to open
pvVideo.crossOrigin = 'anonymous'
const pvShots = new Map()   // second -> ImageBitmap
const pv = { src: '', want: null, busy: false, on: false, drawn: null, failed: false, asked: 0, x: 0, times: [] }

function previewUrl() {
  if (p.id === null || screen.dataset.kind !== 'video' || !p.using) return ''
  return p.using === 'stream' ? `${MEDIA}/stream/${p.id}/preview` : video.currentSrc || video.src
}
function resetPreview(url) {
  for (const b of pvShots.values()) b.close()
  pvShots.clear()
  Object.assign(pv, { src: url, want: null, busy: false, drawn: null, failed: false, times: [] })
  hidePreview()
  pv.openedAt = url ? performance.now() : 0
  pv.metaAt = 0
  if (url) pvVideo.src = url
  else { pvVideo.removeAttribute('src'); pvVideo.load() }
}
// Opened as soon as the picture shows, so the first hover does not wait for the file (or the link's lookup)
function warmPreview() {
  const url = previewUrl()
  if (url && url !== pv.src) resetPreview(url)
}
pvVideo.addEventListener('error', () => { if (pvVideo.getAttribute('src')) { pv.failed = true; pv.busy = false; hidePreview() } })
pvVideo.addEventListener('loadedmetadata', () => { pv.metaAt = performance.now(); if (pv.on) seekPreview() })

function previewAt(t, x) {
  const url = previewUrl()
  if (!url || !cleanAt(t) || (p.using === 'part' && t > p.partS)) return hidePreview()
  if (url !== pv.src) resetPreview(url)
  if (pv.failed) return hidePreview()
  pv.on = true
  pv.x = x
  const key = Math.floor(t)
  if (pv.want !== key) { pv.want = key; pv.asked = performance.now() }
  const shot = pvShots.get(key)
  if (shot) drawPreview(shot, key)
  else seekPreview()
  placePreview()
}
function seekPreview() {
  if (pv.busy || pv.want === null || pvVideo.readyState < 1) return
  const key = pv.want
  const d = pvVideo.duration
  pv.busy = true
  pvVideo.currentTime = Math.min(key + 0.5, Number.isFinite(d) ? Math.max(0, d - 0.05) : key + 0.5)
  pvVideo.addEventListener('seeked', async () => {
    try {
      const { w, h } = previewSize()
      const dpr = window.devicePixelRatio || 1
      const shot = await createImageBitmap(pvVideo, { resizeWidth: Math.round(w * dpr), resizeHeight: Math.round(h * dpr), resizeQuality: 'medium' })
      pvShots.set(key, shot)
      if (pvShots.size > PV_KEEP) { const [k, old] = pvShots.entries().next().value; old.close(); pvShots.delete(k) }
      if (pv.on && pv.want === key) drawPreview(shot, key)
    } catch { /* the source went away while it was sought */ }
    pv.busy = false
    if (pv.on && !pvShots.has(pv.want)) seekPreview()   // the pointer moved on meanwhile: the newest spot next
  }, { once: true })
}
// The picture's shape: its longer side PV_MAX, never taller than about half the screen
function previewSize() {
  const vw = pvVideo.videoWidth || 16
  const vh = pvVideo.videoHeight || 9
  const max = Math.min(PV_MAX, Math.max(72, screen.clientHeight * 0.45))
  const s = max / Math.max(vw, vh)
  return { w: Math.round(vw * s), h: Math.round(vh * s) }
}
function drawPreview(shot, key) {
  if (pv.drawn !== key) {
    const dpr = window.devicePixelRatio || 1
    if (pvCanvas.width !== shot.width || pvCanvas.height !== shot.height) {
      pvCanvas.width = shot.width
      pvCanvas.height = shot.height
      pvCanvas.style.width = `${shot.width / dpr}px`
      pvCanvas.style.height = `${shot.height / dpr}px`
    }
    pvCanvas.getContext('2d').drawImage(shot, 0, 0)
    pv.drawn = key
    pv.times.push(performance.now() - pv.asked)
    if (pv.times.length > 200) pv.times.shift()
  }
  pvBox.dataset.on = 'true'
  placePreview()
}
// Centred over the pointer like the tip, never past the bar's ends by more than the tip may
function placePreview() {
  if (pvBox.dataset.on !== 'true') return
  const w = timebar.clientWidth
  const half = pvBox.offsetWidth / 2
  pvBox.style.left = `${Math.min(w + TIP_ROOM - half, Math.max(half - TIP_ROOM, pv.x))}px`
}
function hidePreview() {
  pv.on = false
  pvBox.dataset.on = 'false'
}
window.naqiPreview = () => ({ src: pv.src, on: pvBox.dataset.on === 'true', drawn: pv.drawn, want: pv.want,
  busy: pv.busy, failed: pv.failed, kept: pvShots.size, at: pvVideo.currentTime, height: pvVideo.videoHeight,
  width: pvVideo.videoWidth, readyState: pvVideo.readyState, times: pv.times.slice(),
  opened: pv.openedAt ? performance.now() - pv.openedAt : null, meta: pv.metaAt ? pv.metaAt - pv.openedAt : null,
  box: (({ left, top, width, height }) => ({ left, top, width, height }))(pvBox.getBoundingClientRect()),
  tip: (({ left, top, width, height }) => ({ left, top, width, height }))(tip.getBoundingClientRect()),
  lit: (() => {   // how varied the shown picture is (0 = one flat colour: nothing drawn)
    try {
      const d = pvCanvas.getContext('2d').getImageData(0, 0, pvCanvas.width, pvCanvas.height).data
      let lo = 255, hi = 0
      for (let i = 0; i < d.length; i += 16) { const v = (d[i] + d[i + 1] + d[i + 2]) / 3; lo = Math.min(lo, v); hi = Math.max(hi, v) }
      return hi - lo
    } catch { return -1 }
  })() })

// ---------- Steady volume (ROADMAP T10.5c) ----------
// On, the sound goes through a small Web Audio chain in the window (no engine change): a slow compressor brings loud
// voices down and its make-up gain lifts the quiet ones, a limiter keeps the peaks down, and a trim takes back the
// make-up gain the browser adds to both, so loud voices stay about as loud as before and the quiet ones come up. The
// chain is built the first time it is turned on and then stays (a sound given to Web Audio cannot go back), so off,
// the sound passes it untouched. The volume is the chain's last gain, after the steadying, so the slider still turns
// everything down evenly. Remembered (settings.json).
const STEADY_COMP = { threshold: -36, knee: 12, ratio: 4, attack: 0.05, release: 0.6 }
const STEADY_LIMIT = { threshold: -6, knee: 0, ratio: 20, attack: 0.001, release: 0.1 }
const STEADY_TRIM = 0.5
const steady = { on: false, ctx: null, src: null, first: null, last: null, mix: null, out: null, to: null }
function steadyChain() {
  if (steady.ctx) return true
  try {
    const ctx = new AudioContext()
    const first = new DynamicsCompressorNode(ctx, STEADY_COMP)
    const last = new GainNode(ctx, { gain: STEADY_TRIM })
    first.connect(new DynamicsCompressorNode(ctx, STEADY_LIMIT)).connect(last)
    const mix = new GainNode(ctx)
    const out = new GainNode(ctx)
    last.connect(mix).connect(out).connect(ctx.destination)
    const src = ctx.createMediaElementSource(audio)
    Object.assign(steady, { ctx, src, first, last, mix, out })
    return true
  } catch (e) {
    console.warn('Steady volume could not start:', e)
    return false
  }
}
function routeSteady() {
  if (steady.ctx.state === 'suspended') steady.ctx.resume().catch(() => {})
  const to = steady.on ? steady.first : steady.mix
  if (steady.to === to) return
  if (steady.to) steady.src.disconnect(steady.to)   // only that link: the self-test listens on the sound too
  steady.src.connect(to)
  steady.to = to
}
// Seconds the chain adds before the sound is heard (the picture waits for it)
const steadyLag = () => (steady.ctx ? steady.ctx.baseLatency + (steady.ctx.outputLatency || 0) : 0)
export function setSteady(on, { save = false } = {}) {
  if (on && !steadyChain()) on = false
  steady.on = on
  if (steady.ctx) { routeSteady(); setLevel(level) }
  settleUntil = performance.now() + 1000
  const item = $('#gear-steady')
  item.setAttribute('aria-checked', on)
  if (save) window.naqi.setSettings({ steady: on ? '1' : '0' })
}
$('#gear-steady').addEventListener('click', () => setSteady(!steady.on, { save: true }))
audio.addEventListener('play', () => { if (steady.ctx?.state === 'suspended') steady.ctx.resume().catch(() => {}) })
// The self-test listens before and after the chain
window.naqiSteady = () => ({ on: steady.on, built: !!steady.ctx, state: steady.ctx?.state, lag: steadyLag(), level, volume: audio.volume })
window.naqiSteadyNodes = () => steady

// The sound's level: the element's own volume, or once the chain is built its last gain. The Clean / Original switch
// (T13.10) shares it between the cleaned sound and the original.
let level = 1
let lastLevel = 1   // the volume before it was turned down to 0: Unmute brings it back
function setLevel(v) {
  level = v
  const clean = v * (1 - og.mix)
  if (steady.out) { audio.volume = 1; steady.out.gain.value = clean } else audio.volume = clean
  orig.volume = v * og.mix
}

// Volume and mute, remembered
function showVolume() {
  volume.style.setProperty('--v', audio.muted ? 0 : volume.value)
  const muted = audio.muted || Number(volume.value) === 0
  $('#mute').innerHTML = icon(muted ? 'mute' : 'volume', 'icon-sm')
  $('#mute').setAttribute('aria-label', muted ? 'Unmute (M)' : 'Mute (M)')
  $('#mute').dataset.tip = muted ? 'Unmute (M)' : 'Mute (M)'
  if (Number(volume.value) > 0) lastLevel = Number(volume.value)
}
volume.addEventListener('input', () => {
  setLevel(Number(volume.value))
  if (audio.muted && level) audio.muted = false
  showVolume()
})
volume.addEventListener('change', () => window.naqi.setSettings({ volume: volume.value }))
// At 0 the speaker shows muted, so Unmute must be heard: it brings back the volume from before (like YouTube; it
// did nothing, 2026-12-18)
function toggleMute() {
  if (!audio.muted && Number(volume.value) === 0) {
    volume.value = lastLevel
    setLevel(lastLevel)
    window.naqi.setSettings({ volume: volume.value })
  } else audio.muted = !audio.muted
  showVolume()
}
// Up / Down keys: 5% a press (like YouTube); turning it up unmutes; remembered once the presses stop
const VOLUME_STEP = 0.05
let volumeSaveTimer = 0
let volumeShowTimer = 0
const volumeGroup = $('#volume-group')
function stepVolume(d) {
  volume.value = Math.min(1, Math.max(0, Number(volume.value) + d)).toFixed(2)
  setLevel(Number(volume.value))
  if (audio.muted && d > 0) audio.muted = false
  showVolume()
  volumeGroup.classList.add('is-open')
  clearTimeout(volumeShowTimer)
  volumeShowTimer = setTimeout(() => volumeGroup.classList.remove('is-open'), 1200)
  clearTimeout(volumeSaveTimer)
  volumeSaveTimer = setTimeout(() => window.naqi.setSettings({ volume: volume.value }), 500)
}
$('#mute').addEventListener('click', toggleMute)
export function setVolume(value) {
  if (value !== undefined && value !== null && value !== '') volume.value = value
  setLevel(Number(volume.value))
  showVolume()
}

// ---------- Clean / Original (ROADMAP T13.10, SPEC R52) ----------
// A switch on the bar, like HaramMute's, plays the sound before cleaning, to judge Naqi's work by ear. The cleaned
// <audio> stays the clock (the picture, the clean edge and the time bar follow it, so jumps still stay inside the
// clean part); a second <audio> on the original follows it the way the picture does, and once it plays in step the
// two cross over in a short fade (the cleaned one keeps playing, unheard, so nothing ever goes silent). An item always
// opens on Clean, so music is never heard by surprise.
// Both sounds run on the same sound card clock, so once in step they stay in step; what moves them apart is a jump's
// start-up delay (learned: the next jump lands that much ahead) and a hiccup now and then. Small gaps are closed with a
// timed nudge: the original runs a little faster or slower for exactly as long as the gap needs, then at its speed
// again. Its clock is read only at its own speed and a moment after any change (while nudged the browser's clock is
// off by a few tens of ms). At 1x a nudge is a plain resample (no voice-keeping stretch, which adds its own delay
// the moment it starts; the pitch moves a little for a moment); at other speeds the stretch is on all the time anyway.
// Until it is in step the original is not heard, so it may catch up faster; the cleaned sound is heard meanwhile.
const ORIG_FADE_MS = 160
const ORIG_JUMP_S = 0.12     // further off than this (the median of the last few looks) the original jumps (a jump
//                              lands within about ±80 ms, so a closer one is caught up instead)...
const ORIG_NUDGE_S = 0.008   // ...further than this it is nudged
const ORIG_NUDGE = 0.03      // the nudge while heard (3%), and while not heard yet (8%)
const ORIG_CATCH_UP = 0.08
const ORIG_IN_STEP_S = 0.015 // it is heard once this close
const ORIG_SETTLE_MS = 900   // after a jump or a start its clock reads true after this long...
const ORIG_RESTED_MS = 600   // ...and after a nudge after this long
const ORIG_LOOKS = 5
const orig = new Audio()
orig.preload = 'auto'
const og = { ok: false, on: false, mix: 0, fadeFrom: 0, fadeAt: 0, goal: 0, sync: [], settle: 0, nudgeUntil: 0,
  lead: 0, learn: false, looks: [], inStep: false }
const soundSwitch = $('#sound-switch')
// Where the original should be: the moment the cleaned sound is heard (Steady volume's chain delays it a little)
const origTarget = () => audio.currentTime - audio.playbackRate * steadyLag()
const origErr = () => orig.currentTime - origTarget()
function drawSwitch(loading = false) {
  soundSwitch.dataset.on = og.on ? 'original' : 'clean'
  soundSwitch.dataset.loading = loading
  for (const b of soundSwitch.querySelectorAll('button')) b.setAttribute('aria-checked', b.dataset.value === soundSwitch.dataset.on)
  const o = soundSwitch.querySelector('[data-value="original"]')
  o.disabled = !og.ok
  o.dataset.tip = og.ok ? 'With its music' : 'Its original sound is no longer kept'
}
export function setOriginal(on) {
  if (on && (!og.ok || p.id === null)) return
  if (on === og.on) return
  og.on = on
  if (on) {
    const src = `${MEDIA}/${p.id}/original`
    if (orig.getAttribute('src') !== src) orig.src = src
    origJump()
    showNote('Original sound: the music is back. Clean takes it away again.')
  } else showNote('')
  followOrig()
}
function origJump() {
  orig.playbackRate = audio.playbackRate
  orig.currentTime = Math.max(0, origTarget() + og.lead * audio.playbackRate)
  Object.assign(og, { settle: performance.now() + ORIG_SETTLE_MS, nudgeUntil: 0, learn: true, looks: [], inStep: false })
}
// Runs on a timer (not frames), so it keeps going in the corner, in picture-in-picture and with Naqi minimized
function followOrig() {
  const wanted = og.on && p.id !== null
  if (!wanted && og.mix === 0) {
    if (!orig.paused) orig.pause()
    drawSwitch()
    return
  }
  const plays = soundPlays()
  if (wanted && orig.readyState >= 1) {
    if (plays && orig.paused) orig.play().catch(() => {})
    if (!plays && !orig.paused) orig.pause()
  }
  const playing = plays && !orig.paused && orig.readyState >= 3
  const rate = audio.playbackRate
  const now = performance.now()
  if (orig.preservesPitch !== (rate !== 1)) orig.preservesPitch = rate !== 1
  if (!playing) og.looks = []
  else if (now >= og.nudgeUntil && orig.playbackRate !== rate) {   // a nudge ended (or the speed changed)
    orig.playbackRate = rate
    og.settle = Math.max(og.settle, now + ORIG_RESTED_MS)
    og.looks = []
  } else if (now > og.settle && now >= og.nudgeUntil) {
    const err = origErr()
    og.looks.push(err)
    if (og.looks.length > ORIG_LOOKS) og.looks.shift()
    if (og.mix === 1) og.sync.push([+audio.currentTime.toFixed(3), +err.toFixed(4)])
    if (og.looks.length === ORIG_LOOKS) {
      const e = [...og.looks].sort((a, b) => a - b)[ORIG_LOOKS >> 1]   // one late look is not a reason to move
      if (og.learn) {   // where the last jump really landed (an odd landing counts half)
        og.lead = Math.max(-0.25, Math.min(0.25, og.lead - (Math.abs(e) > ORIG_JUMP_S ? e / 2 : e) / rate))
        og.learn = false
      }
      if (Math.abs(e) > ORIG_JUMP_S) origJump()
      else {
        if (Math.abs(e) < ORIG_IN_STEP_S) og.inStep = true
        if (Math.abs(e) > ORIG_NUDGE_S) {
          const step = og.mix === 0 ? ORIG_CATCH_UP : ORIG_NUDGE
          orig.playbackRate = rate * (1 - Math.sign(e) * step)
          og.nudgeUntil = now + (Math.abs(e) / (rate * step)) * 1000
          og.looks = []
        }
      }
    }
  }
  // Heard once it plays in step, or at once while nothing plays (paused, waiting at the clean edge)
  const ready = wanted && orig.readyState >= 2 && (!plays || og.inStep)
  fadeTo(ready ? 1 : 0, !plays)
  drawSwitch(wanted && og.mix < 1)
}
function fadeTo(goal, instant) {
  if (goal !== og.goal) Object.assign(og, { goal, fadeFrom: og.mix, fadeAt: performance.now() })
  const t = instant ? 1 : Math.min(1, (performance.now() - og.fadeAt) / ORIG_FADE_MS)
  const mix = og.fadeFrom + (og.goal - og.fadeFrom) * t
  if (mix !== og.mix) { og.mix = mix; setLevel(level) }
}
function stepFade() {
  if (og.mix !== og.goal) { fadeTo(og.goal, document.hidden); requestAnimationFrame(stepFade) }
}
setInterval(() => { followOrig(); stepFade() }, 50)
for (const e of ['playing', 'pause', 'waiting', 'ended', 'ratechange']) audio.addEventListener(e, () => followOrig())
audio.addEventListener('seeked', () => { if (og.on) origJump() })
audio.addEventListener('volumechange', () => { orig.muted = audio.muted })
orig.addEventListener('error', () => {
  if (!orig.getAttribute('src') || p.id === null) return
  og.ok = false
  og.on = false
  showNote("The original sound could not be played. Naqi's cleaned sound goes on.", true)
  followOrig()
})
// Back on Clean and nothing left of the last item's original
function resetOriginal(ok) {
  Object.assign(og, { ok, on: false, mix: 0, goal: 0, sync: [], nudgeUntil: 0, looks: [], inStep: false })
  orig.pause()
  orig.removeAttribute('src')
  orig.load()
  setLevel(level)
  drawSwitch()
}
soundSwitch.addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !b.disabled) setOriginal(b.dataset.value === 'original')
})
// Its arrow keys pick a side (and do not also move the playhead)
soundSwitch.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  setOriginal(e.key === 'ArrowRight')
  soundSwitch.querySelector(`[data-value="${og.on ? 'original' : 'clean'}"]`).focus()
})
window.naqiOriginal = () => ({ lead: og.lead, ok: og.ok, on: og.on, mix: og.mix, sync: og.sync, at: orig.currentTime, err: orig.readyState >= 1 ? origErr() : null,
  paused: orig.paused, rate: orig.playbackRate, volume: orig.volume, clean: steady.out ? steady.out.gain.value : audio.volume, src: orig.getAttribute('src') })

// Fullscreen (F, its button or a double click on the picture): the screen alone. The browser leaves it on Escape by
// itself; that Escape must not also close the player.
const fullBtn = $('#full-toggle')
let leftFullAt = 0
document.addEventListener('fullscreenchange', () => {
  const on = !!document.fullscreenElement
  // Escape there is the browser's: it leaves fullscreen and closes the settings menu with it (like YouTube)
  if (!on) { leftFullAt = performance.now(); setGear(false, { instant: true }) }
  fullBtn.setAttribute('aria-pressed', on)
  setTip(fullBtn, on ? 'Leave fullscreen (F)' : 'Fullscreen (F)')
})
function toggleFull() {
  if (document.fullscreenElement) return document.exitFullscreen().catch((err) => console.warn('[naqi] fullscreen:', err.message))
  setKeys(false, { instant: true })
  if (inPip()) document.exitPictureInPicture().catch(() => {})   // the picture comes back for the fullscreen
  screen.requestFullscreen().catch((err) => console.warn('[naqi] fullscreen:', err.message))
}
fullBtn.addEventListener('click', toggleFull)
// Not on the bar or the settings menu; a click that only closed the menu does nothing more (like YouTube)
const onPicture = (e) => !bar.contains(e.target) && !gearMenu.contains(e.target) && !e.target.closest('#pip-back, #next-card, #save-panel') &&
  performance.now() - Math.max(gearClosedAt, saveClosedAt) > 400
screen.addEventListener('dblclick', (e) => { if (onPicture(e)) toggleFull() })
// One click on the picture pauses or plays (like YouTube: a double click's two clicks cancel out)
screen.addEventListener('click', (e) => { if (onPicture(e)) toggle() })
const setTip = (btn, text) => { btn.setAttribute('aria-label', text); btn.dataset.tip = text }

// Theater mode (T, its button): the player wide, the library hidden; only while the player shows, remembered
const theaterBtn = $('#theater-toggle')
let theater = false
export function setTheater(on, { save = false } = {}) {
  theater = on
  theaterBtn.setAttribute('aria-pressed', on)
  setTip(theaterBtn, on ? 'Default view (T)' : 'Theater mode (T)')
  $('#gear-theater').setAttribute('aria-checked', on)
  document.body.toggleAttribute('data-theater', on && pages.shown() === 'player')
  if (save) window.naqi.setSettings({ theater: on ? '1' : '0' })
}
theaterBtn.addEventListener('click', () => setTheater(!theater, { save: true }))
// On a narrow screen these three live in the settings menu (T13.3); the theater switch keeps the menu open
$('#gear-theater').addEventListener('click', () => setTheater(!theater, { save: true }))
$('#gear-mini').addEventListener('click', () => { setGear(false, { instant: true }); showPage(false) })
$('#gear-keys').addEventListener('click', () => setKeys(true))
window.addEventListener('naqi-page', (e) => document.body.toggleAttribute('data-theater', theater && e.detail.page === 'player'))

// The keys card: the keys button or ? opens it; a click outside, the button again, ? or Escape closes it
const keysCard = $('#keys-card')
const keysToggle = $('#keys-toggle')
const keysOpen = () => keysCard.matches(':popover-open')
function setKeys(open, { instant = false } = {}) {
  if (open === keysOpen()) return
  keysCard.toggleAttribute('data-instant', instant)
  if (open) { setGear(false, { instant: true }); setSaveOpen(false, { instant: true }); keysCard.showPopover() } else keysCard.hidePopover()
  keysToggle.setAttribute('aria-expanded', open)
}
keysToggle.addEventListener('click', () => setKeys(!keysOpen()))
document.addEventListener('pointerdown', (e) => {
  if (keysOpen() && !keysCard.contains(e.target) && !keysToggle.contains(e.target)) setKeys(false)
})
// A key pressed while the card is open lights up on it, so the list answers what the hand just did
function lightKey(k) {
  if (!keysOpen()) return
  for (const cap of keysCard.querySelectorAll(`kbd[data-k~="${CSS.escape(k)}"]`)) {
    cap.classList.add('is-lit')
    clearTimeout(cap.litTimer)
    cap.litTimer = setTimeout(() => cap.classList.remove('is-lit'), 180)
  }
}

// ---------- Picture-in-picture (ROADMAP T10.7) ----------
// The picture in Windows' small floating window, on top of every app (the corner, T10.2c, stays inside Naqi). It is the
// same <video>, so the same sync keeps it with the sound, also with Naqi minimized. The floating window's play / pause
// plays or pauses the sound, and so does its close (like a browser's); its "back" button and P bring the picture back
// with the sound going on. The picture's own sound (the original, with the music) stays muted whatever it offers.
const pipItem = $('#gear-pip')
const inPip = () => document.pictureInPictureElement === video
const pipReady = () => p.id !== null && screen.dataset.kind === 'video' && screen.dataset.picture === 'shown' && video.readyState >= 1
let pipLeftAt = -Infinity
export async function setPip(on) {
  if (on === inPip()) return
  if (!on) return document.exitPictureInPicture().catch(() => {})
  if (!pipReady()) return showNote(screen.dataset.kind === 'video' ? 'The picture is not ready yet.' : 'A sound has no picture to float.')
  setGear(false, { instant: true })
  setKeys(false, { instant: true })
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
  try {
    await video.requestPictureInPicture()
  } catch (e) {
    showNote(`Picture-in-picture did not open: ${e.message}`)
  }
}
function drawPip() {
  const on = inPip()
  screen.dataset.pip = on
  pipItem.setAttribute('aria-checked', on)
  pipItem.hidden = screen.dataset.kind !== 'video' || !document.pictureInPictureEnabled
  pipItem.disabled = !on && !pipReady()
  drawCorner()
}
pipItem.addEventListener('click', () => setPip(!inPip()))
$('#pip-back').addEventListener('click', () => setPip(false))
video.addEventListener('enterpictureinpicture', () => { settleUntil = performance.now() + 1000; drawPip() })
video.addEventListener('leavepictureinpicture', () => {
  pipLeftAt = performance.now()
  settleUntil = performance.now() + 1000   // the picture moving back may cost a frame: not counted as sync
  drawPip()
  setTimeout(followSound, 350)   // after a close's own pause (below), the picture follows the sound again
})
// The floating window's buttons act on the picture: they are passed on to the sound. Naqi's own pauses come when the
// sound does not play (or the picture reloads), so a pause while it plays is the floating window's (or its close).
video.addEventListener('pause', () => {
  const ours = !soundPlays() || video.readyState < 2 || (p.using === 'part' && audio.currentTime > p.partS - 0.3)
  if (!ours && (inPip() || performance.now() - pipLeftAt < 300)) audio.pause()
})
video.addEventListener('play', () => {
  if (!inPip()) return
  if (audio.paused) toggle()
  else if (!soundPlays()) video.pause()   // the sound waits at the clean edge: the picture waits with it
})
video.addEventListener('volumechange', () => { if (!video.muted) video.muted = true })
window.naqiPip = () => ({ on: inPip(), ready: pipReady(), shown: screen.dataset.pip, item: !pipItem.hidden, disabled: pipItem.disabled, muted: video.muted, vpaused: video.paused })

// ---------- Settings (ROADMAP T10.5) ----------
// The gear opens a small menu like YouTube's: a list of settings, each opening its own list in the same card (Back
// returns). It lives in the screen (so it stays in fullscreen) and moves into the corner with the picture. Keys: the
// arrows move in it, Right / Enter open, Left goes back, Escape closes; a click outside closes it.
const gearMenu = $('#gear-menu')
const gearButtons = [$('#gear-toggle'), $('#corner-gear')]
let gearClosedAt = 0   // a click outside closed it: that click does nothing else
const gearOpen = () => gearMenu.dataset.open === 'true'
const gearPanel = (name = gearMenu.dataset.panel) => gearMenu.querySelector(`.gear-panel[data-name="${name}"]`)
// The card takes the shown list's full height (borders included; a small screen caps it and the list scrolls),
// animated only between two lists
function sizeGear(animate) {
  gearMenu.toggleAttribute('data-sizing', !animate)
  gearMenu.style.setProperty('--h', `${gearPanel().scrollHeight + 2}px`)
}
function setGear(open, { instant = false } = {}) {
  if (open === gearOpen()) return
  const opener = inCorner() ? $('#corner-gear') : $('#gear-toggle')
  gearMenu.toggleAttribute('data-instant', instant)
  if (open) {
    setKeys(false, { instant: true })
    setSaveOpen(false, { instant: true })
    ;(inCorner() ? corner : screen).append(gearMenu)
    gearMenu.dataset.panel = 'main'
    $('#gear-report-value').textContent = clock(audio.currentTime || 0)
    drawPip()
    gearMenu.inert = false
    sizeGear(false)
    void gearMenu.offsetWidth
    gearMenu.dataset.open = 'true'
    gearPanel().querySelector('.gear-item').focus({ preventScroll: true })
  } else {
    const hadFocus = gearMenu.contains(document.activeElement)
    gearMenu.dataset.open = 'false'
    gearMenu.inert = true
    if (hadFocus && opener.offsetWidth) opener.focus({ preventScroll: true })
  }
  for (const b of gearButtons) b.setAttribute('aria-expanded', open && b === opener)
}
function showGearPanel(name) {
  const from = gearMenu.dataset.panel
  gearMenu.dataset.panel = name
  sizeGear(true)
  const list = gearPanel().querySelector('.gear-choices')
  if (list) placeDot(list, true)
  const target = name === 'main' ? gearPanel().querySelector(`[data-go="${from}"]`)
    : gearPanel().querySelector('[aria-checked="true"]') || gearPanel().querySelector('.gear-item')
  target.focus({ preventScroll: true })
  // A small screen caps the card and the list scrolls: the chosen one is brought into sight once the card has its height
  setTimeout(() => {
    const pnl = gearPanel()
    const below = target.getBoundingClientRect().bottom - pnl.getBoundingClientRect().bottom + 6
    if (below > 0) pnl.scrollTop += below
  }, 240)
}
for (const b of gearButtons) b.addEventListener('click', () => setGear(!gearOpen()))
gearMenu.addEventListener('click', (e) => {
  const item = e.target.closest('.gear-item')
  if (!item) return
  if (item.dataset.go) return showGearPanel(item.dataset.go)
  if (item.dataset.speed) {
    setSpeed(Number(item.dataset.speed))
    // The dot slides to the new speed, then the list goes back to the settings, which show the new value
    setTimeout(() => { if (gearOpen() && gearMenu.dataset.panel === 'speed') showGearPanel('main') }, 260)
  }
  if (item.dataset.quality !== undefined) {
    setQuality(Number(item.dataset.quality) || null)
    setTimeout(() => { if (gearOpen() && gearMenu.dataset.panel === 'quality') showGearPanel('main') }, 260)
  }
  if (item.dataset.sleep) {
    setSleep(item.dataset.sleep)
    setTimeout(() => { if (gearOpen() && gearMenu.dataset.panel === 'sleep') showGearPanel('main') }, 260)
  }
})
gearMenu.addEventListener('keydown', (e) => {
  const items = [...gearPanel().querySelectorAll('.gear-item')].filter((b) => b.getClientRects().length && !b.disabled)
  const i = items.indexOf(document.activeElement)
  const k = e.key
  if (k === 'ArrowDown' || k === 'ArrowUp') items[(i + (k === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
  else if (k === 'Home' || k === 'End') items.at(k === 'Home' ? 0 : -1).focus()
  else if (k === 'ArrowRight' && items[i]?.dataset.go && gearMenu.dataset.panel === 'main') showGearPanel(items[i].dataset.go)
  else if ((k === 'ArrowLeft' || k === 'Backspace') && gearMenu.dataset.panel !== 'main') showGearPanel('main')
  else if (k === 'Escape') setGear(false, { instant: true })
  else if (k === 'Tab') return setGear(false)
  else return
  e.preventDefault()
  e.stopPropagation()
})
document.addEventListener('pointerdown', (e) => {
  if (gearOpen() && !gearMenu.contains(e.target) && !gearButtons.some((b) => b.contains(e.target))) {
    gearClosedAt = performance.now()
    setGear(false)
  }
})

// Speed 0.5x to 2x: the voice keeps its natural pitch (the browser stretches the sound), the picture follows the
// sound at the same rate (onFrame). Kept while Naqi is open, for the next item too (like YouTube), not after a restart.
audio.preservesPitch = true
let speed = 1
// The green dot of a list (speeds, sleep times) slides to its chosen item
function placeDot(list, instant = false) {
  const on = list.querySelector('[aria-checked="true"]')
  const dot = list.querySelector('.gear-dot')
  dot.toggleAttribute('data-instant', instant)
  dot.style.setProperty('--y', `${on.offsetTop}px`)
}
// A setting's value in the main list changes with a short swap
function swapValue(el, text) {
  if (el.textContent === text) return
  el.textContent = text
  el.classList.remove('is-swapping')
  void el.offsetWidth
  el.classList.add('is-swapping')
}
function setSpeed(r) {
  speed = r
  audio.defaultPlaybackRate = r
  audio.playbackRate = r
  video.defaultPlaybackRate = r
  video.playbackRate = r
  settleUntil = performance.now() + 1000
  integ = 0
  for (const b of $('#gear-speeds').querySelectorAll('[data-speed]')) b.setAttribute('aria-checked', Number(b.dataset.speed) === r)
  placeDot($('#gear-speeds'))
  swapValue($('#gear-speed-value'), r === 1 ? 'Normal' : `${r}x`)
}
setSpeed(1)
window.naqiSpeed = () => speed

// Sleep timer (ROADMAP T10.5b): after 15 / 30 / 60 min of playing, or at the end of the video, the sound pauses. It
// counts only while the sound plays (a pause or a wait at the clean edge stops it), in real minutes at any speed, and
// fades the sound out over its last seconds, so falling asleep is not cut off by a sudden stop. While it runs, a small
// chip on the bar and the menu show what is left. Like Speed it stays for the next item while Naqi is open.
const SLEEP_FADE_S = 8
const sleepChip = $('#sleep-chip')
const sl = { mode: '0', left: 0, last: 0, minute: 60 }   // left: seconds of playing to go; minute: shorter in the self-test
const sleepPlays = () => p.id !== null && !audio.paused && !audio.ended && !p.waiting
function setSleep(mode) {
  sl.mode = String(mode)
  sl.left = sl.mode === '0' || sl.mode === 'end' ? 0 : Number(sl.mode) * sl.minute
  sl.last = performance.now()
  setLevel(Number(volume.value))   // a fade that was under way ends
  for (const b of $('#gear-sleeps').querySelectorAll('[data-sleep]')) b.setAttribute('aria-checked', b.dataset.sleep === sl.mode)
  placeDot($('#gear-sleeps'))
  drawSleep()
}
function drawSleep() {
  const on = sl.mode !== '0'
  const text = sl.mode === 'end' ? 'end of video' : on ? clock(Math.ceil(sl.left)) : 'Off'
  const value = $('#gear-sleep-value')
  if (on && value.textContent !== 'Off' && value.textContent !== text) value.textContent = text   // the countdown ticks
  else swapValue(value, text)
  if (sleepChip.hidden === on) {
    sleepChip.hidden = !on
    if (on) { sleepChip.classList.remove('is-entering'); void sleepChip.offsetWidth; sleepChip.classList.add('is-entering') }
  }
  $('#sleep-left').textContent = sl.mode === 'end' ? 'end' : text
  sleepChip.dataset.fading = on && sl.mode !== 'end' && sl.left <= SLEEP_FADE_S
}
function sleepNow() {
  setSleep('0')
  audio.pause()
  showNote('Sleep timer: the sound is paused.')
}
setInterval(() => {   // not tied to frames, so it still counts with the window minimized
  const now = performance.now()
  const dt = (now - sl.last) / 1000
  sl.last = now
  if (sl.mode === '0' || sl.mode === 'end' || !sleepPlays()) return
  sl.left = Math.max(0, sl.left - dt)
  if (sl.left <= 0) return sleepNow()
  setLevel(Number(volume.value) * Math.min(1, sl.left / SLEEP_FADE_S))
  drawSleep()
}, 200)
// The end: Up next (T13.8) plays on, unless the sleep timer was waiting for this end
audio.addEventListener('ended', () => {
  const stop = sl.mode === 'end'
  if (stop) { setSleep('0'); showNote('Sleep timer: the video ended.') }
  window.dispatchEvent(new CustomEvent('naqi-ended', { detail: { id: p.id, stop } }))
})
sleepChip.addEventListener('click', () => {
  setGear(true)
  showGearPanel('sleep')
})
setSleep('0')
// The self-test runs the timer with short "minutes"
window.naqiSleep = (minuteS) => { if (minuteS) sl.minute = minuteS; return { mode: sl.mode, left: sl.left, volume: level } }

// Keys while the player is open and no other control takes the key (ROADMAP T10.1): Space / K play / pause,
// M mute (old Naqi), Up / Down volume, Left / Right 5 s, Shift + arrows and J / L 10 s (like YouTube), F fullscreen,
// T theater mode, I miniplayer (the corner), P picture-in-picture, `,` / `.` one frame while paused, ? the keys card,
// Escape back.
// Jumps go through jump(), so they stay inside the clean part like the time bar. A text box keeps its keys.
const STEP_S = 5
const BIG_STEP_S = 10
document.addEventListener('keydown', (e) => {
  if (p.id === null || $('#watch').hidden || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return
  const el = document.activeElement
  if (el && (el.tagName === 'TEXTAREA' || el.isContentEditable)) return
  const isInput = el && el.tagName === 'INPUT'
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  wake(true)
  if (key === 'Escape') {
    // Fullscreen ends first (the browser does it), then the keys card and the Save card close, then the player goes
    // back to Home (at once: it came from a key)
    if (document.fullscreenElement) return toggleFull()
    if (performance.now() - leftFullAt < 500) return
    if (keysOpen()) { lightKey('esc'); return setKeys(false, { instant: true }) }
    if (saveOpen()) { setSaveOpen(false, { instant: true }); saveToggle.focus({ preventScroll: true }) }
    else showPage(false, true)
    return
  }
  if (isInput && el.type !== 'range') return   // typing in a box
  if (key === '?') {
    if (document.fullscreenElement) return
    lightKey('?')
    return setKeys(!keysOpen(), { instant: true })
  }
  // The volume slider and the Save choices use their own arrows
  const ownArrows = isInput || (el && el.closest('.seg, .slip-kinds'))
  if ((key === 'ArrowUp' || key === 'ArrowDown') && !ownArrows) {
    e.preventDefault()
    lightKey(key === 'ArrowUp' ? 'up' : 'down')
    return stepVolume(key === 'ArrowUp' ? VOLUME_STEP : -VOLUME_STEP)
  }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    if (ownArrows) return
    e.preventDefault()
    const step = (e.shiftKey ? BIG_STEP_S : STEP_S) * (key === 'ArrowRight' ? 1 : -1)
    lightKey(`${e.shiftKey ? 'shift-' : ''}${key === 'ArrowRight' ? 'right' : 'left'}`)
    return jump(audio.currentTime + step)
  }
  if (e.shiftKey) return
  if (key === ' ' && !(el && el.tagName === 'BUTTON')) { e.preventDefault(); lightKey('space'); return toggle() }
  if (key === ',' || key === '.') { e.preventDefault(); lightKey(key); return stepFrame(key === '.' ? 1 : -1) }
  if (key.length !== 1 || !'kjlmftip'.includes(key)) return
  if ((key === 't' || key === 'i') && document.fullscreenElement) return   // their buttons are out of sight there too
  lightKey(key)
  if (key === 'k') toggle()
  else if (key === 'j') jump(audio.currentTime - BIG_STEP_S)
  else if (key === 'l') jump(audio.currentTime + BIG_STEP_S)
  else if (key === 'm') toggleMute()
  else if (key === 'f') toggleFull()
  else if (key === 't') setTheater(!theater, { save: true })
  else if (key === 'p') setPip(!inPip())
  else if (key === 'i') { e.preventDefault(); showPage(false, true) }   // its letter must not land in Home's link box
})

// ---------- The item still being cleaned ----------
const finished = new Set()   // items whose "Clean and play" ended (done, cancelled or failed)
window.naqi.onJob((j) => {
  if (j.kind === 'play' && j.row_id && j.state !== 'running') finished.add(j.row_id)
  else if (j.kind === 'play' && j.row_id) finished.delete(j.row_id)   // cleaned again
  if (j.kind !== 'play' || j.row_id !== p.id || p.id === null) return
  if (j.total_s) p.length = j.total_s
  p.jobId = j.id
  if (j.state === 'running') {
    const before = cleanShare()
    p.ready = Math.max(p.ready, j.ready_s || 0)
    if (j.clean) { p.clean = j.clean; p.front = j.front_s || 0 }
    if (cleanShare() > before) loadMutes()   // a new part is clean: its muted parts show
    return draw()
  }
  if (j.state === 'done') { p.live = false; loadMutes(); if (sv.info) sv.info.ready = sv.info.can; drawSave(); return draw() }
  // Cancelled or failed: its cleaned sound is gone with it (Home tells why)
  close()
})

// ---------- Where the music was removed (ROADMAP T10.2b) ----------
// The engine reads where the cleaned sound was muted (exact silence, the same sound the report page's strip shows);
// they pinch the time bar to a hairline, like the strip's flat gaps. While the item is cleaned, each newly clean part
// adds its own. Hovering one brackets it and the tip gives its times.
const MUTE_HIT_PX = 3        // a short part is found this far from its pinch
const MUTE_MIN_PX = 2        // and is drawn at least this wide
async function loadMutes() {
  if (p.id === null) return
  if (p.muteBusy) { p.muteAgain = true; return }
  const id = p.id
  p.muteBusy = true
  try {
    const m = await window.naqi.mutedParts(id)
    if (p.id === id) { p.mutes = m; drawMutes() }
  } catch (e) {
    console.warn('[naqi] muted parts:', cleanError(e))
  } finally {
    p.muteBusy = false
    if (p.muteAgain) { p.muteAgain = false; loadMutes() }
  }
}

// Muted marks on / off (ROADMAP T10.5d): off, the bar is plain and hovering gives only the time. Remembered
// (settings.json), on unless turned off.
let marksOn = true
export function setMarks(on, { save = false } = {}) {
  marksOn = on
  $('#gear-marks').setAttribute('aria-checked', on)
  drawMutes()
  if (!on) showSpan(null)
  if (save) window.naqi.setSettings({ marks: on ? '1' : '0' })
}
$('#gear-marks').addEventListener('click', () => setMarks(!marksOn, { save: true }))

// The parts in px of the time bar, short ones widened around their middle
function mutePx() {
  const len = length()
  const w = lines.clientWidth
  if (!marksOn || !len || !w) return []
  return p.mutes.parts.map(([a, b]) => {
    const x0 = (a / len) * w
    const x1 = (b / len) * w
    const grow = Math.max(0, MUTE_MIN_PX - (x1 - x0)) / 2
    return [x0 - grow, x1 + grow, a, b]
  })
}

let muteKey = ''
function drawMutes() {
  const w = lines.clientWidth
  const key = `${marksOn}|${w}|${length()}|${p.mutes.parts.length}|${p.mutes.parts.at(-1)?.[1]}`
  if (key === muteKey) return
  muteKey = key
  const px = mutePx()
  if (!px.length) return lines.style.removeProperty('--muted-mask')
  // Full height between the parts (rounded ends, so each pinch narrows softly), a thin line all along
  let d = ''
  let x = 0
  for (const [x0, x1] of [...px, [w, w]]) {
    if (x0 > x) d += `<rect x="${x.toFixed(1)}" y="0" width="${(x0 - x).toFixed(1)}" height="10" rx="2.5" ry="5"/>`
    x = Math.max(x, x1)
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} 10" preserveAspectRatio="none">` +
    `<rect x="0" y="3.6" width="${w}" height="2.8"/>${d}</svg>`
  lines.style.setProperty('--muted-mask', `url("data:image/svg+xml,${encodeURIComponent(svg)}")`)
}
new ResizeObserver(() => drawMutes()).observe(lines)
audio.addEventListener('durationchange', () => drawMutes())

const mutedAt = (x) => {
  const hit = mutePx().find(([x0, x1]) => x >= x0 - MUTE_HIT_PX && x <= x1 + MUTE_HIT_PX)
  return hit ? [hit[2], hit[3]] : null
}
let spanOn = null
function showSpan(part) {
  if (part?.[0] === spanOn?.[0]) return
  spanOn = part
  span.dataset.on = Boolean(part)
  if (!part) return
  const [x0, x1] = mutePx().find(([, , a]) => a === part[0])
  const w = Math.max(10, x1 - x0 + 6)
  span.style.left = `${(x0 + x1) / 2 - w / 2}px`
  span.style.width = `${w}px`
}

// The moment of a quick slip (quickslip.js) in red on the time bar: [from, to] in seconds, null = none
export function markSlip(part) {
  const el = $('#timebar-slip')
  const len = length()
  el.hidden = !part || !len
  if (el.hidden) return
  const [a, b] = part.map((t) => Math.min(1, t / len) * 100)
  el.style.left = `${a}%`
  el.style.width = `${b - a}%`
}

// ---------- Save (ROADMAP T4.3, old SPEC R14e) ----------
// Optional and last: the item's cleaned sound becomes an MP3 or MP4 in the Save to day folder, nothing is cleaned
// again; ready once all of it is clean. One Save at a time (any item); it goes on when the player is left.
const saveToggle = $('#save-toggle')
const saveGo = $('#save-go')
const saveBar = $('#save-bar')
const sv = { info: null, running: null, done: false }   // info: this item's save state from the engine; running: the Save now; done: it just ended well
const saveFmt = seg($('#save-fmt'), (v) => { window.naqi.setSettings({ save_format: v }); drawSave() })
const saveSize = seg($('#save-size'), (v) => window.naqi.setSettings({ files_size: v }))
const saveKbps = seg($('#save-kbps'), (v) => window.naqi.setSettings({ mp3_quality: v }))
const baseName = (path) => path.split(/[\\/]/).pop()

function openSave(info, settings) {
  sv.info = info
  if (info.running) sv.running = info.running
  $('#save-fmt').hidden = !info.video   // MP4 only for a link or an own video; a sound is saved as MP3
  saveFmt.set(null, info.video ? settings.save_format || 'mp4' : 'mp3')
  saveSize.set(null, settings.files_size || 'Original')
  saveKbps.set(null, settings.mp3_quality || '192 kbps')
  sv.done = false
  setSaveOpen(false, { instant: true })   // a Save still running for it shows as the ring on its button
  setSaveStatus('')
}

// The card on the picture, opened by its button on the bar; a click outside, the button again or Escape closes it (a
// Save goes on, the ring shows it). Opened again after a Save, it offers the choices again.
const savePanel = $('#save-panel')
let saveClosedAt = 0   // a click outside closed it: that click does nothing else
const saveOpen = () => savePanel.dataset.open === 'true'
function setSaveOpen(open, { instant = false } = {}) {
  if (open === saveOpen()) return
  const hadFocus = savePanel.contains(document.activeElement)
  savePanel.toggleAttribute('data-instant', instant)
  savePanel.dataset.open = open
  savePanel.inert = !open
  saveToggle.setAttribute('aria-expanded', open)
  if (!open && hadFocus && saveToggle.offsetWidth) saveToggle.focus({ preventScroll: true })
}
saveToggle.addEventListener('click', () => {
  const open = !saveOpen()
  setGear(false, { instant: true })
  setKeys(false, { instant: true })
  if (open && sv.done) { sv.done = false; setSaveStatus('') }
  setSaveOpen(open)
  drawSave()
  if (open) (saveGo.disabled ? $('#save-show') : saveGo).focus({ preventScroll: true })
})
document.addEventListener('pointerdown', (e) => {
  if (saveOpen() && !savePanel.contains(e.target) && !saveToggle.contains(e.target)) {
    saveClosedAt = performance.now()
    setSaveOpen(false)
  }
})
$('#save-again').addEventListener('click', () => {
  sv.done = false
  setSaveStatus('')
  drawSave()
  saveGo.focus({ preventScroll: true })
})

function setSaveStatus(text, state = '') {
  const el = $('#save-status')
  if (el.textContent !== text) el.textContent = text
  el.dataset.state = state
  el.title = text
  // A failed Save can be reported: Copy details puts it on the clipboard with the versions
  const details = $('#save-details')
  if (state === 'error') details.replaceChildren(detailsButton({ where: `Player, Save as ${saveFmt.value().toUpperCase()}`, title: 'Save failed', text }, { small: true }))
  details.hidden = state !== 'error'
}

function drawSave() {
  const info = sv.info
  if (!info || p.id === null) return
  const busy = sv.running?.state === 'running'
  const mine = busy && sv.running.row_id === p.id
  const ready = info.ready && !p.live
  const saved = info.saved.at(-1)
  const state = mine ? 'running' : sv.done ? 'done' : 'idle'
  const why = p.live ? 'Save is ready when all of it is clean' : info.why
  savePanel.dataset.state = state
  saveToggle.dataset.state = state
  // Nothing to save and nothing saved: no button. A file saved before keeps it usable, its folder is in the card.
  saveToggle.hidden = !info.can && !saved
  saveToggle.disabled = !ready && !mine && !saved
  const tip = mine ? 'Saving…' : ready || saved ? 'Save' : why
  if (saveToggle.dataset.tip !== tip) saveToggle.dataset.tip = tip
  if (saveToggle.disabled || saveToggle.hidden) setSaveOpen(false)
  const mp4 = saveFmt.value() === 'mp4'
  $('#save-size').hidden = !mp4
  $('#save-kbps').hidden = mp4
  saveGo.textContent = mine ? 'Cancel' : 'Save'
  saveGo.classList.toggle('is-cancel', mine)
  saveGo.disabled = !mine && (busy || !ready)
  saveGo.hidden = state === 'done'
  $('#save-show').hidden = !saved || mine
  $('#save-again').hidden = state !== 'done'
  for (const s of [saveFmt, saveSize, saveKbps]) s.disable(busy || !ready)
  saveBar.dataset.busy = mine
  if (mine) {
    for (const el of [saveBar, saveToggle]) el.style.setProperty('--p', sv.running.frac)
    $('#save-pct').textContent = `${Math.round(sv.running.frac * 100)}%`
    setSaveStatus(sv.running.text.replace(/\s*\d+%$/, ''))   // the percent is the big number
  } else if (state === 'idle' && $('#save-status').dataset.state !== 'error' && (busy || !ready)) {
    setSaveStatus(busy ? 'Another file is being saved…' : why, 'wait')
  } else if ($('#save-status').dataset.state === 'wait') setSaveStatus('')
}

saveGo.addEventListener('click', async () => {
  if (p.id === null) return
  if (sv.running?.state === 'running' && sv.running.row_id === p.id) {
    saveGo.disabled = true
    return window.naqi.cancelSave(sv.running.id).catch(() => {})
  }
  const id = p.id
  const fmt = saveFmt.value()
  try {
    const started = await window.naqi.startSave(id, { fmt, size: saveSize.value(), kbps: parseInt(saveKbps.value(), 10) })
    if (sv.running && sv.running.id >= started.id) return   // its events came first (a short sound is saved at once)
    sv.running = started
    if (p.id === id) { sv.done = false; setSaveStatus(''); drawSave() }
  } catch (e) {
    if (p.id === id) setSaveStatus(cleanError(e), 'error')
  }
})

$('#save-show').addEventListener('click', () => {
  const path = sv.info?.saved.at(-1)
  if (path) window.naqi.showInFolder(path)
})

window.naqi.onSave((s) => {
  if (sv.running && s.id < sv.running.id) return   // an older Save's late event
  sv.running = s
  if (p.id === null) return
  if (s.row_id !== p.id) {   // another item's Save: this one can be saved again once it ends
    if (!sv.done) setSaveStatus('')
    return drawSave()
  }
  sv.done = false
  if (s.state === 'done' && s.path) {
    sv.info.saved = [...sv.info.saved, s.path]
    window.dispatchEvent(new CustomEvent('naqi-saved', { detail: { id: s.row_id, path: s.path } }))
    sv.done = true
    setSaveStatus(baseName(s.path))
  } else {
    setSaveStatus(s.text, s.state === 'error' ? 'error' : '')
    if (s.state === 'error') setSaveOpen(true)   // a failed Save is said, also when the card was closed
  }
  const hadFocus = document.activeElement === saveGo
  drawSave()
  if (sv.done && hadFocus && saveOpen()) $('#save-show').focus({ preventScroll: true })
})

// ---------- The bar on the picture (ROADMAP T10.1b) ----------
// Like YouTube: while the picture plays, the bar hides a moment after the mouse stops and comes back when the mouse
// moves over the screen or a key is pressed. It stays while anything needs it: paused or ended, waiting at the clean
// edge, a sound only (no picture to uncover), the time bar dragged, the mouse on the bar, the Save card or the keys card
// open. Keyboard focus on a control does not hold it (it stayed for good after a key in fullscreen); a key wakes it.
const BAR_IDLE_MS = 3000
const bar = $('#screen-bar')
let wokeAt = 0
let lastMove = ''
function wake(instant = false) {
  wokeAt = performance.now()
  if (screen.dataset.bar === 'hidden') {
    screen.toggleAttribute('data-bar-instant', instant)   // from a key: at once, a key should not wait for motion
    screen.dataset.bar = 'shown'
  }
}
// The browser also sends a move when the page changes under a still mouse: only a real move counts
screen.addEventListener('pointermove', (e) => {
  const at = `${e.screenX},${e.screenY},${e.clientX},${e.clientY}`
  if (at !== lastMove) { lastMove = at; wake() }
})
screen.addEventListener('pointerdown', () => wake())
screen.addEventListener('pointerleave', () => { if (!barNeeded()) wokeAt = -Infinity })   // the mouse left: hide now
bar.addEventListener('focusin', () => wake())
const barNeeded = () => screen.dataset.kind !== 'video' || audio.paused || audio.ended || p.waiting || p.dragging ||
  bar.matches(':hover') || inPip() || keysOpen() || gearOpen() || saveOpen()
function drawBar() {
  const now = performance.now()
  if (barNeeded()) wokeAt = Math.max(wokeAt, now)   // the wait starts once nothing holds the bar any more
  const state = now - wokeAt > BAR_IDLE_MS ? 'hidden' : 'shown'
  if (screen.dataset.bar === state) return
  if (state === 'hidden') screen.removeAttribute('data-bar-instant')
  screen.dataset.bar = state
}

// ---------- Drawing ----------
export const note = (text) => showNote(text)
function showNote(text, error = false) {
  clearTimeout(p.noteTimer)
  p.note = text
  $('#watch-note').textContent = text
  $('#watch-note').dataset.state = error ? 'error' : ''
  $('#watch-note').hidden = !text
  if (text && !error && text !== NO_PICTURE && !text.startsWith('Sound only') && !text.includes('no picture')) {
    p.noteTimer = setTimeout(() => showNote(''), NOTE_MS)
  }
}

function metaText() {
  const it = p.item
  const parts = [it.from]
  if (p.live && p.waiting) parts.push('Waiting for the cleaning…')
  else if (p.live) parts.push(`Cleaning… ${Math.floor(cleanShare() * 100)}% clean`)
  return parts.join(' · ')
}

function drawTime(at) {
  const len = length()
  const played = len ? Math.min(1, at / len) : 0
  timebar.style.setProperty('--played', played)
  peek.style.setProperty('--played', played)
  $('#t-now').textContent = clock(at)
  timebar.setAttribute('aria-valuenow', Math.round(at))
  timebar.setAttribute('aria-valuetext', `${clock(at)} of ${clock(len)}`)
}

function draw() {
  if (p.id === null) return
  const len = length()
  const clean = p.live ? (len ? Math.min(1, p.ready / len) : 0) : 1
  timebar.style.setProperty('--cleaned', clean)
  peek.style.setProperty('--cleaned', clean)
  timebar.dataset.cleaning = p.live
  timebar.style.setProperty('--front', p.live && len ? Math.min(1, p.front / len) : clean)
  drawParts(len)
  drawMutes()
  timebar.setAttribute('aria-valuemax', Math.round(len))
  if (!p.dragging) drawTime(audio.currentTime)
  $('#t-len').textContent = clock(len)
  const tag = $('#clean-tag')
  tag.hidden = !p.live
  const here = partAt(audio.currentTime)
  tag.textContent = here ? `Clean up to ${clock(here[1])}` : 'Cleaning this part first'
  const playing = !audio.paused && !audio.ended
  if (playBtn.getAttribute('aria-pressed') !== String(playing)) {
    playBtn.setAttribute('aria-pressed', playing)
    playBtn.setAttribute('aria-label', playing ? 'Pause (Space)' : 'Play (Space)')
  }
  screen.dataset.waiting = p.live && p.waiting
  $('#watch-meta').textContent = metaText()
  drawBar()
  drawCorner()
}

// The clean parts after the first one (T13.11), lit like it; the first one is .timebar-clean (it grows from the start)
const partsBox = document.createElement('div')
partsBox.className = 'timebar-parts'
lines.querySelector('.timebar-played').before(partsBox)
let partsKey = ''
function drawParts(len) {
  const later = p.live && len ? p.clean.filter(([a]) => a > 0) : []
  const key = later.map(([a, b]) => `${a}-${b}`).join() + `|${len}`
  if (key === partsKey) return
  partsKey = key
  while (partsBox.children.length > later.length) partsBox.lastChild.remove()
  while (partsBox.children.length < later.length) partsBox.append(document.createElement('div'))
  later.forEach(([a, b], i) => {
    partsBox.children[i].style.left = `${(a / len) * 100}%`
    partsBox.children[i].style.width = `${((Math.min(b, len) - a) / len) * 100}%`
  })
}

// The time moves smoothly while the player is open (in its page or in the corner)
function frame() {
  if (p.id !== null && (!$('#watch').hidden || inCorner())) draw()
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
