// The Naqi website (ROADMAP T12.4): paste a link, watch it here with Naqi's cleaned sound. Watch only (no library, no
// Save). Naqi on this PC serves the page and cleans (src/main/web.js passes the few calls on to the engine).
// The cleaned sound is an <audio> that leads, like in the window (player.js): the engine holds back what is not clean
// yet, so it simply waits there. The picture follows it: a YouTube link plays in YouTube's own embedded player, muted
// (its clock is read and the sound is nudged by at most 3% to stay in step, since YouTube plays only at fixed speeds;
// further off, YouTube's player jumps); any other site's stream plays in our own muted <video>, which follows the
// sound like the window's player does.
import { hydrateIcons, icon } from '../src/renderer/design/icons.js'
import { setupThemeButton } from '../src/renderer/design/theme.js'
import { setupTips } from '../src/renderer/design/tips.js'

const $ = (sel, root = document) => root.querySelector(sel)
window.naqiErrors = []   // read by the website test
window.addEventListener('error', (e) => window.naqiErrors.push(String(e.message)))
window.addEventListener('unhandledrejection', (e) => window.naqiErrors.push(String(e.reason?.stack || e.reason)))
const THEME_KEY = 'naqi-theme'

// theme.js asks the window's bridge for the theme; on the website the choice is kept in this browser
window.naqi = {
  getTheme: async () => { try { return localStorage.getItem(THEME_KEY) || 'system' } catch { return 'system' } },
  setTheme: async (mode) => { try { localStorage.setItem(THEME_KEY, mode) } catch { /* not kept, still applied */ } return mode }
}

const clock = (s) => {
  s = Math.max(0, Math.floor(s || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
const isLink = (s) => { try { return ['http:', 'https:'].includes(new URL(s).protocol) } catch { return false } }

// The YouTube video id of a link (watch, youtu.be, shorts, embed, live, music), or null for any other site
export function youtubeId(link) {
  let u
  try { u = new URL(link) } catch { return null }
  const host = u.hostname.replace(/^(www|m|music)\./, '')
  const ok = (id) => (/^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null)
  if (host === 'youtu.be') return ok(u.pathname.split('/')[1])
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null
  if (u.pathname === '/watch') return ok(u.searchParams.get('v'))
  const [, kind, id] = u.pathname.split('/')
  return ['shorts', 'embed', 'live', 'v'].includes(kind) ? ok(id) : null
}

async function call(path, body) {
  const res = await fetch(`/api/${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Naqi did not answer. Is it still open?')
  return data
}

// ---------- The engine light ----------
const engineEl = $('#engine')
let engine = { status: 'starting' }
function showEngine(s) {
  engine = s
  let look = 'starting'
  let name = 'Starting the engine…'
  let text = 'Loading the music remover'
  if (s.status === 'ready') {
    look = s.gpu?.device === 'cuda' ? 'gpu' : 'cpu'
    name = s.gpu?.device === 'cuda' ? s.gpu.name : 'CPU only'
    text = s.gpu?.device === 'cuda' ? 'Cleaning on this PC' : 'Cleaning on this PC · slower'
  } else if (s.status === 'offline') {
    look = 'stopped'
    name = 'Naqi is not reachable'
    text = 'Open Naqi, then open this page from it again'
  } else if (s.status === 'restarting') {
    name = 'Engine stopped'
    text = 'Starting it again…'
  } else if (s.status === 'stopped' || s.status === 'error') {
    look = 'stopped'
    name = s.status === 'error' ? 'The music remover is not working' : 'Engine stopped'
    text = s.message || ''
  }
  engineEl.dataset.state = look
  $('#engine-name').textContent = name
  $('#engine-text').textContent = text
  engineEl.title = s.message || ''
  drawGo()
}

const events = new EventSource('/api/events')
events.addEventListener('engine', (e) => showEngine(JSON.parse(e.data)))
events.addEventListener('job', (e) => onJob(JSON.parse(e.data)))
events.addEventListener('stream', (e) => onStream(JSON.parse(e.data)))
events.addEventListener('error', () => { if (events.readyState === EventSource.CLOSED) showEngine({ status: 'offline' }) })

// ---------- The link ----------
const url = $('#url')
const go = $('#go')
const job = $('#job')
const ring = $('#ring')
const bar = $('#bar')
const state = { job: null, link: '', starting: false }   // job: this page's cleaning { id, row_id, state, ... }
window.naqiWebJob = () => ({ job: state.job, events: events.readyState, engine })

function drawGo() {
  const link = url.value.trim()
  const ok = isLink(link)
  $('#url-clear').hidden = !link
  $('#url-help').hidden = !link || ok
  $('#url-help').textContent = 'This does not look like a video link. It should start with https://'
  $('#url-field').dataset.invalid = !!link && !ok
  const can = ok && engine.status === 'ready' && !state.starting
  go.disabled = !can
  const text = !ok ? 'Paste a video link' : engine.status !== 'ready' ? 'Waiting for the engine…' : state.starting ? 'Starting…' : 'Clean and play'
  if (go.dataset.text !== text) {
    go.dataset.text = text
    go.innerHTML = `${can ? icon('play') : ''}<span>${text}</span>`
  }
}
url.addEventListener('input', drawGo)
$('#url-clear').addEventListener('click', () => { url.value = ''; drawGo(); url.focus() })
$('#paste').addEventListener('click', async () => {
  try {
    url.value = (await navigator.clipboard.readText()).trim()
    drawGo()
  } catch {
    url.focus()   // the browser did not allow it: Ctrl+V still works
  }
})
$('#form').addEventListener('submit', (e) => { e.preventDefault(); if (!go.disabled) start() })

function progress(frac, text) {
  ring.dataset.state = frac <= 0 ? 'waiting' : 'running'
  ring.style.setProperty('--p', frac)
  bar.style.setProperty('--p', frac)
  bar.dataset.busy = true
  $('#ring-value').innerHTML = `${Math.floor(frac * 100)}<small>%</small>`
  if (text) $('#job-text').textContent = text
}
function finish(kind, title, text) {
  job.dataset.state = kind
  ring.dataset.state = kind
  bar.dataset.busy = false
  ring.style.setProperty('--p', kind === 'done' ? 1 : 0)
  bar.style.setProperty('--p', kind === 'done' ? 1 : 0)
  $('#ring-mark').innerHTML = icon({ done: 'check', error: 'warning', cancelled: 'close' }[kind] || 'info')
  $('#job-title').textContent = title
  $('#job-text').textContent = text
  $('#job-cancel').hidden = true
}

async function start() {
  const link = url.value.trim()
  state.starting = true
  drawGo()
  close()
  // This page's last cleaning (left with Back) makes room first: one cleaning at a time. Its last events no longer count.
  const before = state.job?.state === 'running' ? state.job : null
  if (before) await call(`jobs/${before.id}/cancel`, {}).catch(() => {})
  state.job = null
  job.hidden = false
  job.classList.remove('is-entering')
  void job.offsetWidth
  job.classList.add('is-entering')
  job.dataset.state = 'running'
  $('#ring-mark').innerHTML = ''
  $('#job-title').textContent = 'Clean and play'
  $('#job-item').textContent = link
  $('#job-cancel').hidden = false
  $('#play-now').hidden = true
  progress(0, 'Starting…')
  let started = null
  for (let i = 0; i < 12 && !started; i++) {   // a cancelled cleaning takes a moment to end
    try {
      started = await call('clean', { url: link })
    } catch (e) {
      if (i === 11 || !/cleaning something else/.test(e.message) || !before) {
        state.starting = false
        drawGo()
        return finish('error', 'Could not start', e.message)
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  state.job = { ...started, opened: false }
  state.link = link
  state.starting = false
  drawGo()
}

$('#job-cancel').addEventListener('click', () => { if (state.job?.state === 'running') call(`jobs/${state.job.id}/cancel`, {}).catch(() => {}) })
$('#play-now').addEventListener('click', () => { if (state.job?.row_id) openWatch(state.job.row_id) })

function onJob(j) {
  if (!state.job || j.id !== state.job.id) return
  Object.assign(state.job, j)
  if (j.row_id === p.id) onPlayJob(j)
  if (j.state === 'running') {
    progress(j.frac, j.text)
    if (j.title) $('#job-title').textContent = j.title
    $('#play-now').hidden = !(j.row_id && j.plays)
    if (j.row_id && j.plays && !state.job.opened) { state.job.opened = true; openWatch(j.row_id) }
    return
  }
  if (j.state === 'done') {
    finish('done', 'Clean', 'Cleaned. It also waits in Naqi\'s library.')
    $('#play-now').hidden = !j.row_id
    if (!state.job.opened && j.row_id) { state.job.opened = true; openWatch(j.row_id) }
  } else if (j.state === 'cancelled') finish('cancelled', 'Cancelled', 'Nothing was kept.')
  // The engine's words are the window's: there is no drop zone here
  else finish('error', 'Could not clean it', (j.text || 'Something went wrong.').replace(/drop the file here\./, 'open the file in Naqi.'))
}

// ---------- The player ----------
const audio = new Audio()
audio.preload = 'auto'
audio.preservesPitch = true
const video = $('#picture')
const screen = $('#screen')
const timebar = $('#timebar')
const tip = $('#timebar-tip')
const peek = $('#screen-peek')
const playBtn = $('#player-play')
const volume = $('#volume')
const p = {
  id: null, item: null, live: false, ready: 0, length: 0, clean: [], front: 0, jobId: null,
  waiting: false, using: null,   // 'yt' | 'stream' | null
  pic: null, streamFound: 0, ytId: null, dragging: false
}
// Measured by the website test (sync of the picture and of the original sound, start, waits)
const stats = { opened: null, firstPlaying: null, sync: [], orig: [], seeks: 0, waits: [] }
window.naqiWebStats = () => ({ ...stats, at: audio.currentTime, paused: audio.paused, using: p.using, live: p.live,
  clean: p.clean, length: length(), waiting: p.waiting, error: audio.error && { code: audio.error.code, message: audio.error.message }, net: audio.networkState, rs: audio.readyState, lead: yt.lead, rate: audio.playbackRate, original: og.on, mix: og.mix,
  origState: { rs: orig.readyState, paused: orig.paused, at: orig.currentTime, inStep: og.inStep, looks: og.looks.length, error: orig.error?.code ?? null,
    rate: orig.playbackRate, base: og.base, settleIn: Math.round(og.settle - performance.now()), nudgeIn: Math.round(og.nudgeUntil - performance.now()), lead: og.lead, plays: soundPlays(), waiting: p.waiting, ars: audio.readyState },
  yt: yt.ready ? { state: yt.player.getPlayerState(), at: ytTime(), muted: yt.player.isMuted() } : null,
  video: { at: video.currentTime, paused: video.paused, rs: video.readyState, rate: video.playbackRate } })
window.naqiWeb = { jump: (t) => jump(t), toggle: () => toggle(), original: (on) => setOriginal(on), back: () => history.back() }

const length = () => p.length || (Number.isFinite(audio.duration) ? audio.duration : 0)
const partAt = (t) => (p.live ? p.clean.find(([a, b]) => a <= t && t < b) ?? null : [0, Infinity])
const cleanAt = (t) => !!partAt(t)
const cleanShare = () => (p.live ? Math.min(1, p.clean.reduce((n, [a, b]) => n + b - a, 0) / (length() || Infinity)) : 1)
const soundPlays = () => !audio.paused && !p.waiting && audio.readyState >= 3

function showNote(text, error = false) {
  const n = $('#watch-note')
  n.textContent = text
  n.hidden = !text
  n.dataset.error = error
}

function showPage(watch) {
  $('#home').hidden = watch
  $('#watch').hidden = !watch
  if (!watch) url.focus()
}

async function openWatch(rowId) {
  let item
  try {
    item = await call(`player/${rowId}`, {})
  } catch (e) {
    return finish('error', 'Could not play it', e.message)
  }
  close()
  const j = state.job?.row_id === rowId ? state.job : null
  Object.assign(p, { id: rowId, item, live: item.live, ready: item.live ? j?.ready_s || 0 : 0,
    clean: item.live ? j?.clean?.length ? j.clean : [[0, j?.ready_s || 0]] : [], front: j?.front_s || 0, jobId: item.live ? j?.id ?? null : null,
    length: item.length || 0, waiting: false, using: null, pic: item.picture, streamFound: 0,
    ytId: item.kind === 'video' ? youtubeId(state.link) : null })
  Object.assign(stats, { opened: performance.now(), firstPlaying: null, sync: [], orig: [], seeks: 0, aligns: 0, frames: 0, waits: [] })
  triedAgain = false
  $('#watch-title').textContent = item.title
  $('#watch-title').title = item.title
  screen.dataset.kind = item.kind
  screen.dataset.picture = 'none'
  delete screen.dataset.using
  showNote('')
  resetOriginal(!!item.original)
  audio.src = `/media/${rowId}/sound`
  audio.volume = Number(volume.value)
  if (location.hash !== '#watch') history.pushState({ watch: true }, '', '#watch')
  showPage(true)
  if (j && j.state !== 'running') p.live = false   // it finished while the player was opening
  if (p.ytId) startYouTube(p.ytId)
  else setPicture(item.picture)
  // Some browsers (Brave by default) play sound only right after a click: then Play starts it
  audio.play().catch(() => showNote('Press Play to start. Your browser waits for a click before it plays sound.'))
  audio.addEventListener('playing', () => { if ($('#watch-note').textContent.startsWith('Press Play')) showNote('') }, { once: true })
  draw()
  playBtn.focus({ preventScroll: true })
}

// Back: playing stops; the cleaning goes on (the item waits in Naqi's library)
function close() {
  if (p.id === null) return
  p.id = null
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
  resetOriginal(false)
  dropPicture()
}

window.addEventListener('popstate', () => {
  if (location.hash !== '#watch' && p.id !== null) { close(); showPage(false) }
  else if (location.hash === '#watch' && p.id === null) history.replaceState(null, '', '/')
})
if (location.hash === '#watch') history.replaceState(null, '', '/')
$('#watch-back').addEventListener('click', () => history.back())

function onPlayJob(j) {
  if (j.total_s) p.length = j.total_s
  p.jobId = j.id
  if (j.state === 'running') {
    p.ready = Math.max(p.ready, j.ready_s || 0)
    if (j.clean) { p.clean = j.clean; p.front = j.front_s || 0 }
  } else if (j.state === 'done') p.live = false
  else { showNote(j.state === 'cancelled' ? 'The cleaning was stopped in Naqi.' : `The cleaning stopped: ${j.text || 'something went wrong.'}`, true); close() }
  draw()
}

audio.addEventListener('playing', () => {
  if (stats.firstPlaying === null) stats.firstPlaying = performance.now()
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
  followSound()
  draw()
})
for (const e of ['pause', 'ended']) audio.addEventListener(e, () => { followSound(); draw() })
audio.addEventListener('seeked', () => {
  settleUntil = performance.now() + 1000
  if (yt.aligning) yt.aligning = false   // the sound was moved onto YouTube's picture: it stays where it is
  else ytJump()
  followSound()
  if (og.on) origJump()
})
// A dropped read (the browser's connection to Naqi broke) is opened again at the same moment, at most every 10 s
let soundRetryAt = -Infinity
audio.addEventListener('error', () => {
  if (p.id === null || !audio.getAttribute('src')) return
  stats.soundErrors = [...(stats.soundErrors || []), { at: audio.currentTime, code: audio.error?.code, message: audio.error?.message }]
  if (performance.now() - soundRetryAt < 10000) return showNote('The cleaned sound could not be played. Is Naqi still open?', true)
  soundRetryAt = performance.now()
  const at = audio.currentTime
  audio.src = `/media/${p.id}/sound?n=${Date.now()}`
  audio.addEventListener('loadedmetadata', () => { audio.currentTime = at; audio.play().catch(() => {}) }, { once: true })
})

// ---------- The picture: YouTube's player ----------
const yt = { player: null, ready: false, api: null, last: -1, seen: 0, nudge: 0, lead: 0.1, learn: false,
  landing: 0, aligning: false, alignLead: 0.03 }
const YT_JUMP_S = 0.3      // YouTube's picture further off than this jumps...
const YT_NUDGE_S = 0.04    // ...further than this the sound is nudged (3%) until they are within YT_STEP_S
const YT_STEP_S = 0.012
const YT_NUDGE = 0.03
// A jump of YouTube's player is asked this much ahead (it needs a moment to show it); learnt from where each one lands
const YT_LEAD_MAX_S = 0.6
const YT_SETTLE_MS = 1200
// YouTube's jumps land only roughly (often 0.1 to 0.2 s off), and a 3% nudge takes seconds to close that. So for a
// few seconds after a start or a jump, while the sound has only just begun, the sound itself moves onto the picture
// once (a local sound jumps exactly); after that only nudges.
const YT_LANDING_MS = 5000

// Moves YouTube's picture to the sound (after a jump of the sound, or when it drifted far)
function ytJump() {
  if (!yt.ready || p.using !== 'yt') return
  yt.player.seekTo(audio.currentTime + (soundPlays() ? yt.lead : 0), true)
  yt.learn = soundPlays()
  yt.landing = performance.now() + YT_LANDING_MS
  settleUntil = Math.max(settleUntil, performance.now() + YT_SETTLE_MS)
  yt.nudge = 0
  if (audio.playbackRate !== 1) audio.playbackRate = 1
}

function youTubeApi() {
  if (yt.api) return yt.api
  yt.api = new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve(window.YT)
    window.onYouTubeIframeAPIReady = () => resolve(window.YT)
    const s = document.createElement('script')
    s.src = 'https://www.youtube.com/iframe_api'
    s.onerror = () => { yt.api = null; reject(new Error('YouTube could not be reached')) }
    document.head.append(s)
  })
  return yt.api
}

async function startYouTube(id) {
  p.using = 'yt'
  screen.dataset.using = 'yt'
  screen.dataset.picture = 'preparing'
  $('#screen-note').textContent = 'Loading the picture…'
  let api
  try { api = await youTubeApi() } catch { return ytFallback() }
  if (p.ytId !== id || p.id === null) return
  $('#yt-box').replaceChildren(Object.assign(document.createElement('div'), { id: 'yt' }))
  yt.ready = false
  yt.player = new api.Player('yt', {
    videoId: id,
    host: 'https://www.youtube.com',
    playerVars: { autoplay: 0, mute: 1, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, rel: 0, playsinline: 1,
      modestbranding: 1, origin: location.origin, start: Math.floor(audio.currentTime || 0) },
    events: {
      onReady: () => {
        if (p.ytId !== id) return
        yt.ready = true
        yt.player.mute()   // never YouTube's sound: Naqi's cleaned sound is heard
        ytJump()
        followSound()
      },
      onStateChange: (e) => {
        if (p.ytId !== id) return
        if (e.data === api.PlayerState.PLAYING) {
          screen.dataset.picture = 'shown'
          if (!yt.player.isMuted()) yt.player.mute()
        }
        if (e.data === api.PlayerState.ENDED && soundPlays()) settleUntil = performance.now() + YT_SETTLE_MS
      },
      onError: () => { if (p.ytId === id) ytFallback() }   // embedding not allowed (101 / 150), removed, ...
    }
  })
}

// YouTube's player cannot show it here: the picture comes like for other sites (the stream through Naqi)
function ytFallback() {
  dropYouTube()
  delete screen.dataset.using
  p.using = null
  setPicture(p.pic || { type: 'none' })
}

function dropYouTube() {
  try { yt.player?.destroy() } catch { /* already gone */ }
  yt.player = null
  yt.ready = false
  yt.last = -1
  yt.landing = 0
  yt.aligning = false
  yt.alignedAt = 0
  if (audio.playbackRate !== 1) audio.playbackRate = 1
  $('#yt-box').replaceChildren(Object.assign(document.createElement('div'), { id: 'yt' }))
}

// YouTube's clock as the page sees it, carried on between its updates while it plays
function ytTime() {
  const t = yt.player?.getCurrentTime?.() ?? 0
  const now = performance.now()
  if (t !== yt.last) { yt.last = t; yt.seen = now; return t }
  return yt.player.getPlayerState() === 1 ? t + (now - yt.seen) / 1000 : t
}

function followYouTube() {
  if (!yt.ready || p.using !== 'yt') return
  const st = yt.player.getPlayerState()
  const plays = soundPlays()
  if (!plays) {
    if (st === 1 || st === 3) yt.player.pauseVideo()
    if (audio.playbackRate !== 1) audio.playbackRate = 1
    return
  }
  const now = performance.now()
  if (st !== 1 && st !== 3) {
    yt.player.playVideo()
    settleUntil = Math.max(settleUntil, now + YT_SETTLE_MS)
    yt.landing = now + YT_LANDING_MS
  }
  if (st !== 1 || now < settleUntil || yt.aligning) return
  const err = ytTime() - audio.currentTime   // > 0: the picture is ahead
  stats.sync.push([+audio.currentTime.toFixed(3), +err.toFixed(4)])
  if (yt.learn) {   // where the last jump really landed
    yt.lead = Math.max(0, Math.min(YT_LEAD_MAX_S, yt.lead - (Math.abs(err) > YT_JUMP_S ? err / 2 : err)))
    yt.learn = false
  }
  if (yt.alignedAt) {   // where the last move of the sound really landed (it takes a moment, YouTube goes on)
    yt.alignLead = Math.max(0, Math.min(0.15, yt.alignLead + err))
    yt.alignedAt = 0
  }
  if (Math.abs(err) > YT_JUMP_S) {
    ytJump()
    stats.seeks++
  } else if (now < yt.landing && Math.abs(err) > YT_NUDGE_S && (!p.live || cleanAt(audio.currentTime + err + yt.alignLead))) {
    yt.aligning = true
    yt.alignedAt = now
    yt.landing = 0
    stats.aligns = (stats.aligns || 0) + 1
    audio.playbackRate = 1
    yt.nudge = 0
    audio.currentTime = audio.currentTime + err + yt.alignLead
    settleUntil = now + 500
  } else if (yt.nudge === 0 && Math.abs(err) > YT_NUDGE_S) {
    yt.nudge = Math.sign(err)
    audio.playbackRate = 1 + yt.nudge * YT_NUDGE
  } else if (yt.nudge !== 0 && (Math.abs(err) < YT_STEP_S || Math.sign(err) !== yt.nudge)) {
    yt.nudge = 0
    audio.playbackRate = 1
  }
}
setInterval(followYouTube, 50)

// ---------- The picture: a stream in our own <video> (any other site) ----------
const SYNC_JUMP_S = 0.25
const SYNC_FAR_S = 0.03
const NO_PICTURE = "This video's picture can't be shown. The cleaned sound still plays."
let streamTimer = 0
let triedAgain = false

function setPicture(desc) {
  p.pic = desc
  if (desc.type === 'stream') return onStream({ row_id: p.id, ...desc })
  soundOnly(desc.text && screen.dataset.kind === 'video' ? desc.text : '')
}
function soundOnly(text) {
  dropPicture()
  screen.dataset.kind = 'audio'
  if (text) showNote(text)
}
function dropPicture() {
  dropYouTube()
  clearTimeout(streamTimer)
  p.using = null
  p.streamFound = 0
  delete screen.dataset.using
  video.pause()
  video.removeAttribute('src')
  video.load()
  screen.dataset.picture = 'none'
}

function onStream(s) {
  if (s.row_id !== p.id || p.pic?.type !== 'stream' || p.using === 'yt') return
  p.pic = { ...p.pic, ...s }
  clearTimeout(streamTimer)
  if (s.state === 'done' && s.found && s.found !== p.streamFound) {
    const wait = Math.max(0, s.at * 1000 - Date.now())   // some sites serve it only from `at` on
    streamTimer = setTimeout(() => {
      if (p.id !== s.row_id) return
      p.streamFound = s.found
      showStream(`/media/stream/${s.row_id}?n=${Date.now()}`)
    }, wait)
    if (!p.using) screen.dataset.picture = 'preparing'
  } else if (s.state === 'error') {
    soundOnly(s.text || NO_PICTURE)
  } else if (s.state !== 'done' && !p.using) {
    screen.dataset.picture = 'preparing'
    $('#screen-note').textContent = 'Finding the picture…'
  }
}

function showStream(src) {
  p.using = 'stream'
  screen.dataset.using = 'stream'
  video.src = src
  watchFrames()
  video.addEventListener('loadedmetadata', () => {
    video.currentTime = Math.min(audio.currentTime + 0.05, video.duration || Infinity)
    if (soundPlays()) video.play().catch(() => {})
  }, { once: true })
  video.addEventListener('loadeddata', () => { screen.dataset.picture = 'shown' }, { once: true })
}
video.addEventListener('error', () => {
  if (p.using !== 'stream' || !video.getAttribute('src')) return
  if (triedAgain) return soundOnly(NO_PICTURE)
  triedAgain = true   // the site refused the address: Naqi looks it up once more
  call(`player/${p.id}/stream`, {}).then((s) => onStream({ row_id: p.id, ...s })).catch(() => soundOnly(NO_PICTURE))
})

let settleUntil = 0
let integ = 0
function onFrame(_now, meta) {
  stats.frames = (stats.frames || 0) + 1
  if (p.using === 'stream' && !video.paused && soundPlays()) {
    const a = audio.currentTime + (meta.expectedDisplayTime - performance.now()) / 1000
    const err = meta.mediaTime - a
    if (performance.now() > settleUntil) stats.sync.push([+a.toFixed(3), +err.toFixed(4)])
    if (Math.abs(err) > SYNC_JUMP_S) {
      video.currentTime = a + 0.03
      stats.seeks++
      settleUntil = performance.now() + 2000
      integ = 0
    } else {   // the window's player's follower (player.js, T1.1): proportional + integral, ±10% (±30% when far)
      integ = Math.max(-0.5, Math.min(0.5, integ + err / 30))
      const span = Math.abs(err) > SYNC_FAR_S ? 0.3 : 0.1
      video.playbackRate = Math.max(1 - span, Math.min(1 + span, 1 - err * (Math.abs(err) > SYNC_FAR_S ? 4 : 1.5) - integ))
    }
  }
  frameCall = video.requestVideoFrameCallback(onFrame)
}
// Set again for each stream: Chromium drops a waiting frame callback when the video's address is cleared
let frameCall = 0
function watchFrames() {
  if (frameCall) video.cancelVideoFrameCallback(frameCall)
  frameCall = video.requestVideoFrameCallback(onFrame)
}

function followSound() {
  if (p.using === 'yt') return followYouTube()
  if (p.using !== 'stream' || video.readyState < 1) return
  if (soundPlays()) video.play().catch(() => {})
  else video.pause()
}

// ---------- Clean / Original (as in the window, T13.10): the sound before cleaning, in step with the cleaned one ----------
const ORIG_FADE_MS = 160
const ORIG_JUMP_S = 0.12
const ORIG_NUDGE_S = 0.008
const ORIG_NUDGE = 0.03
const ORIG_CATCH_UP = 0.08
const ORIG_IN_STEP_S = 0.015
const ORIG_SETTLE_MS = 900
const ORIG_RESTED_MS = 600
const ORIG_LOOKS = 5
const orig = new Audio()
orig.preload = 'auto'
// Never pitch kept (the page has no speed choice): with it, Chromium's short catch-up nudges do not move the original
// where they should, and turning it on or off moves the sound ~0.1 s. YouTube's 3% nudges of the cleaned sound only
// tint the original's pitch for a moment.
orig.preservesPitch = false
const og = { ok: false, on: false, mix: 0, fadeFrom: 0, fadeAt: 0, goal: 0, settle: 0, nudgeUntil: 0, lead: 0, learn: false, looks: [], inStep: false, base: 1 }
const soundSwitch = $('#sound-switch')

// Neither sound goes to exactly 0 while Original is in use: Chromium plays a sound at volume 0 another way, and its
// clock jumps ~0.1 s when it is heard again. -80 dB is not heard.
const LEVEL_FLOOR = 0.0001
function setLevel() {
  const v = Number(volume.value)
  const floor = og.on || og.mix > 0 ? LEVEL_FLOOR : 0
  audio.volume = Math.max(floor, v * (1 - og.mix))
  orig.volume = Math.max(floor, v * og.mix)
}
function drawSwitch(loading = false) {
  soundSwitch.dataset.on = og.on ? 'original' : 'clean'
  soundSwitch.dataset.loading = loading
  for (const b of soundSwitch.querySelectorAll('button')) b.setAttribute('aria-checked', b.dataset.value === soundSwitch.dataset.on)
  const o = soundSwitch.querySelector('[data-value="original"]')
  o.disabled = !og.ok
  o.dataset.tip = og.ok ? 'With its music' : 'Its original sound is no longer kept'
}
function setOriginal(on) {
  if ((on && (!og.ok || p.id === null)) || on === og.on) return
  og.on = on
  setLevel()
  if (on) {
    const src = `/media/${p.id}/original`
    if (orig.getAttribute('src') !== src) orig.src = src
    origJump()
    showNote('Original sound: the music is back. Clean takes it away again.')
  } else showNote('')
  followOrig()
}
function origJump() {
  og.base = audio.playbackRate
  orig.playbackRate = og.base
  orig.currentTime = Math.max(0, audio.currentTime + og.lead)
  Object.assign(og, { settle: performance.now() + ORIG_SETTLE_MS, nudgeUntil: 0, learn: true, looks: [], inStep: false })
}
function followOrig() {
  const wanted = og.on && p.id !== null
  if (!wanted && og.mix === 0) {
    if (!orig.paused) orig.pause()
    return drawSwitch()
  }
  const plays = soundPlays()
  if (wanted && orig.readyState >= 1) {
    if (plays && orig.paused) orig.play().catch(() => {})
    if (!plays && !orig.paused) orig.pause()
  }
  const playing = plays && !orig.paused && orig.readyState >= 3
  const rate = audio.playbackRate   // with YouTube the cleaned sound is nudged too: the original follows that
  const now = performance.now()
  if (og.base !== rate) {
    // Both sounds change speed together, so the gap between them stays: the looks go on (YouTube's nudges come
    // every few seconds, waiting each time would never let Original start)
    orig.playbackRate = orig.playbackRate * (rate / og.base)
    og.base = rate
  }
  if (!playing) og.looks = []
  else if (now >= og.nudgeUntil && orig.playbackRate !== og.base) {
    orig.playbackRate = og.base
    og.settle = Math.max(og.settle, now + ORIG_RESTED_MS)
    og.looks = []
  } else if (now > og.settle && now >= og.nudgeUntil) {
    const err = orig.currentTime - audio.currentTime
    og.looks.push(err)
    if (og.looks.length > ORIG_LOOKS) og.looks.shift()
    if (og.mix === 1) stats.orig.push([+audio.currentTime.toFixed(3), +err.toFixed(4), +orig.playbackRate.toFixed(4), rate])
    if (og.looks.length === ORIG_LOOKS) {
      const e = [...og.looks].sort((a, b) => a - b)[ORIG_LOOKS >> 1]
      if (og.learn) {
        og.lead = Math.max(-0.25, Math.min(0.25, og.lead - (Math.abs(e) > ORIG_JUMP_S ? e / 2 : e) / rate))
        og.learn = false
      }
      // Not heard yet: it jumps into place (silent, and the learnt lead brings each landing closer) instead of a
      // catch-up nudge, after which Chromium's clock for it read ~0.1 s off
      if (Math.abs(e) > ORIG_JUMP_S || (og.mix === 0 && og.goal === 0 && Math.abs(e) >= ORIG_IN_STEP_S)) origJump()
      else {
        // Heard once in step and with enough of it loaded (through Naqi's server it can still be filling up)
        if (Math.abs(e) < ORIG_IN_STEP_S && orig.readyState >= 4) og.inStep = true
        if (Math.abs(e) > ORIG_NUDGE_S) {
          const step = og.mix === 0 ? ORIG_CATCH_UP : ORIG_NUDGE
          orig.playbackRate = rate * (1 - Math.sign(e) * step)
          og.nudgeUntil = now + (Math.abs(e) / (rate * step)) * 1000
          og.looks = []
        }
      }
    }
  }
  const ready = wanted && orig.readyState >= 2 && (!plays || og.inStep)
  fadeTo(ready ? 1 : 0, !plays)
  drawSwitch(wanted && og.mix < 1)
}
function fadeTo(goal, instant) {
  if (goal !== og.goal) Object.assign(og, { goal, fadeFrom: og.mix, fadeAt: performance.now() })
  const t = instant ? 1 : Math.min(1, (performance.now() - og.fadeAt) / ORIG_FADE_MS)
  const mix = og.fadeFrom + (og.goal - og.fadeFrom) * t
  if (mix !== og.mix) { og.mix = mix; setLevel() }
}
setInterval(followOrig, 50)
// Test aid: a sound whose clock moves more or less than the wall clock (a skip or a hold), outside seeks
const skipLook = { a: null, o: null, t: 0 }
setInterval(() => {
  const t = performance.now()
  for (const [k, el] of [['a', audio], ['o', orig]]) {
    const prev = skipLook[k]
    const plays = !el.paused && !el.seeking && el.readyState >= 3
    if (plays && prev !== null) {
      const d = (el.currentTime - prev) - ((t - skipLook.t) / 1000) * el.playbackRate
      if (Math.abs(d) > 0.06) (stats.skips ||= []).push([k, +el.currentTime.toFixed(3), +d.toFixed(3), og.mix])
    }
    skipLook[k] = plays ? el.currentTime : null
  }
  skipLook.t = t
}, 50)
for (const e of ['playing', 'pause', 'waiting', 'ended', 'ratechange']) audio.addEventListener(e, () => followOrig())
audio.addEventListener('volumechange', () => { orig.muted = audio.muted })
for (const e of ['waiting', 'stalled']) orig.addEventListener(e, () => { if (og.on) (stats.origStalls ||= []).push([e, +orig.currentTime.toFixed(3), og.mix]) })
orig.addEventListener('error', () => {
  if (!orig.getAttribute('src') || p.id === null) return
  Object.assign(og, { ok: false, on: false })
  showNote("The original sound could not be played. Naqi's cleaned sound goes on.", true)
  followOrig()
})
function resetOriginal(ok) {
  Object.assign(og, { ok, on: false, mix: 0, goal: 0, nudgeUntil: 0, looks: [], inStep: false })
  orig.pause()
  orig.removeAttribute('src')
  orig.load()
  setLevel()
  drawSwitch()
}
soundSwitch.addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !b.disabled) setOriginal(b.dataset.value === 'original')
})
soundSwitch.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  e.stopPropagation()
  setOriginal(e.key === 'ArrowRight')
  soundSwitch.querySelector(`[data-value="${og.on ? 'original' : 'clean'}"]`).focus()
})

// ---------- Controls ----------
function toggle() {
  if (p.id === null) return
  if (audio.ended) { audio.currentTime = 0; audio.play().catch(() => {}) } else if (audio.paused) audio.play().catch(() => {})
  else audio.pause()
}
playBtn.addEventListener('click', toggle)

// A spot not clean yet is cleaned first (T13.11) and the sound waits there
function jump(to) {
  if (p.id === null) return
  const len = length()
  const at = Math.max(0, Math.min(to, len || to))
  audio.currentTime = at
  if (p.live && p.jobId !== null) call(`jobs/${p.jobId}/jump`, { at }).catch(() => {})
  if (p.live && !cleanAt(at)) showNote('Cleaning this part first. It plays in a moment.')
  draw()
}

const fracAt = (e) => {
  const r = timebar.getBoundingClientRect()
  return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
}
timebar.addEventListener('pointermove', (e) => {
  const len = length()
  if (!len) return
  const f = fracAt(e)
  const blocked = p.live && !cleanAt(f * len)
  tip.dataset.blocked = blocked
  tip.textContent = blocked ? `${clock(f * len)} · not clean yet, a click cleans it first` : clock(f * len)
  const w = timebar.clientWidth
  const half = tip.offsetWidth / 2
  tip.style.left = `${Math.min(w + 12 - half, Math.max(half - 12, f * w))}px`
  if (p.dragging) drawTime(f * len)
})
timebar.addEventListener('pointerdown', (e) => {
  if (!length()) return
  timebar.setPointerCapture(e.pointerId)
  timebar.classList.add('is-dragging')
  p.dragging = true
  drawTime(fracAt(e) * length())
})
timebar.addEventListener('pointerup', (e) => {
  if (!p.dragging) return
  p.dragging = false
  timebar.classList.remove('is-dragging')
  jump(fracAt(e) * length())
})
timebar.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    e.stopPropagation()
    jump(audio.currentTime + (e.key === 'ArrowRight' ? 5 : -5))
  }
})

// Volume and mute (kept in this browser)
function showVolume() {
  volume.style.setProperty('--v', audio.muted ? 0 : volume.value)
  const muted = audio.muted || Number(volume.value) === 0
  $('#mute').innerHTML = icon(muted ? 'mute' : 'volume', 'icon-sm')
  $('#mute').setAttribute('aria-label', audio.muted ? 'Unmute (M)' : 'Mute (M)')
  $('#mute').dataset.tip = audio.muted ? 'Unmute (M)' : 'Mute (M)'
}
try { volume.value = localStorage.getItem('naqi-volume') ?? 1 } catch { /* first visit */ }
volume.addEventListener('input', () => {
  setLevel()
  if (audio.muted && Number(volume.value)) audio.muted = false
  showVolume()
})
volume.addEventListener('change', () => { try { localStorage.setItem('naqi-volume', volume.value) } catch { /* not kept */ } })
const toggleMute = () => { audio.muted = !audio.muted; showVolume() }
$('#mute').addEventListener('click', toggleMute)
showVolume()

// Fullscreen: the screen alone
const fullBtn = $('#full-toggle')
function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  else screen.requestFullscreen().catch(() => {})
}
fullBtn.addEventListener('click', toggleFull)
document.addEventListener('fullscreenchange', () => {
  const on = !!document.fullscreenElement
  fullBtn.setAttribute('aria-pressed', on)
  fullBtn.setAttribute('aria-label', on ? 'Leave fullscreen (F)' : 'Fullscreen (F)')
  fullBtn.dataset.tip = on ? 'Leave fullscreen (F)' : 'Fullscreen (F)'
})
const onPicture = (e) => !$('#screen-bar').contains(e.target)
screen.addEventListener('click', (e) => { if (onPicture(e)) toggle() })
screen.addEventListener('dblclick', (e) => { if (onPicture(e)) toggleFull() })

// The bar on the picture hides 3 s after the last move while the picture plays (as in the window)
const BAR_IDLE_MS = 3000
let wokeAt = performance.now()
const wake = () => { wokeAt = performance.now() }
screen.addEventListener('pointermove', wake)
screen.addEventListener('pointerdown', wake)
$('#screen-bar').addEventListener('focusin', wake)
function drawBar() {
  const held = audio.paused || p.waiting || screen.dataset.kind !== 'video' || timebar.matches(':hover') || p.dragging ||
    $('#screen-bar').contains(document.activeElement) && document.activeElement !== playBtn && document.activeElement !== document.body
  if (held) wokeAt = Math.max(wokeAt, performance.now())
  const want = performance.now() - wokeAt > BAR_IDLE_MS ? 'hidden' : 'shown'
  if (screen.dataset.bar !== want) screen.dataset.bar = want
}

// Keys like the window's player (Space / K, J / L, arrows, F, M); never while typing in the link box
document.addEventListener('keydown', (e) => {
  if (p.id === null || $('#watch').hidden || e.ctrlKey || e.altKey || e.metaKey) return
  if (e.target.closest('input:not([type=range]), textarea')) return
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const step = e.shiftKey ? 10 : 5
  wake()
  if (key === ' ' || key === 'k') { if (e.target.closest('button') && key === ' ') return; e.preventDefault(); toggle() }
  else if (key === 'j') jump(audio.currentTime - 10)
  else if (key === 'l') jump(audio.currentTime + 10)
  else if (key === 'ArrowLeft' && !e.target.closest('#sound-switch, input')) { e.preventDefault(); jump(audio.currentTime - step) }
  else if (key === 'ArrowRight' && !e.target.closest('#sound-switch, input')) { e.preventDefault(); jump(audio.currentTime + step) }
  else if (key === 'f') toggleFull()
  else if (key === 'm') toggleMute()
})

// ---------- Drawing ----------
function drawTime(at) {
  const len = length()
  const played = len ? Math.min(1, at / len) : 0
  timebar.style.setProperty('--played', played)
  peek.style.setProperty('--played', played)
  $('#t-now').textContent = clock(at)
  timebar.setAttribute('aria-valuenow', Math.round(at))
  timebar.setAttribute('aria-valuetext', `${clock(at)} of ${clock(len)}`)
}
const partsBox = $('#timebar-parts')
let partsKey = ''
function drawParts(len) {   // the clean parts after the first one (after a jump), lit like it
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
function draw() {
  if (p.id === null) return
  const len = length()
  const clean = p.live ? (len ? Math.min(1, p.ready / len) : 0) : 1
  timebar.style.setProperty('--cleaned', clean)
  peek.style.setProperty('--cleaned', clean)
  timebar.dataset.cleaning = p.live
  timebar.style.setProperty('--front', p.live && len ? Math.min(1, p.front / len) : clean)
  drawParts(len)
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
  const meta = [p.item.from]
  if (p.live && p.waiting) meta.push('Waiting for the cleaning…')
  else if (p.live) meta.push(`Cleaning… ${Math.floor(cleanShare() * 100)}% clean`)
  $('#watch-meta').textContent = meta.join(' · ')
  drawBar()
}
function frame() {
  if (p.id !== null && !$('#watch').hidden) draw()
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

// ---------- Start ----------
hydrateIcons()
setupTips()
setupThemeButton($('#theme'))
call('health').then(showEngine).catch(() => showEngine({ status: 'offline' }))
drawGo()
