// Clean for later (ROADMAP T14.6, SPEC R60): links pasted together on Home (or a playlist's videos) wait in a
// "Cleaning for later" group at the top of the library. main.js cleans them one by one in the background, like Up
// next's cleaning ahead: only when Naqi is free (a video being cleaned for the player, Up next and anything started by
// hand go first), so they wait their turn while a video plays. Each one shows its own state: waiting, cleaning with
// its part done, or its error with Try again; x stops it, Stop all stops them all. Once clean it leaves the group and
// slides into the library as an ordinary row (its row is hidden from the list while it is in the group). Nothing is
// saved. Kept in settings.json, so the list goes on after a restart.
// An entry: { key, url, title, duration, id (its library row once its cleaning made one), held (why it stopped) }.
import { icon } from './design/icons.js'
import * as library from './library.js'

const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]

const MAX = 200
const box = $('#later')
const list = $('#later-list')
const l = {
  entries: [],
  frac: new Map(),   // key -> part cleaned of the one cleaned now
  ready: 0,          // cleaned since the group last filled, for "2 of 5 ready"
  wait: '',          // why the next one waits (main.js), '' when nothing holds it
  drawn: false,
  save: () => {},
  changed: () => {},  // main.js: the next one may be cleaned
  cleanNow: () => {}  // main.js: Clean and play this link now
}

export function setupLater({ saved, save, changed, cleanNow }) {
  Object.assign(l, { save, changed, cleanNow })
  try {
    l.entries = (JSON.parse(saved || '[]') || []).filter((e) => e && typeof e.url === 'string')
      .map((e) => ({ key: `l${e.url}`, url: e.url, title: e.title || '', duration: e.duration ?? null, id: null, held: null }))
  } catch { l.entries = [] }
  draw()
}

export const entries = () => l.entries
export const has = (key) => l.entries.some((e) => e.key === key)
// The next one to clean: the first not stopped by an error
export const first = () => l.entries.find((e) => !e.held) || null

function store() {
  // id and held are not kept: after a restart each one is cleaned from the start
  l.save(JSON.stringify(l.entries.map(({ url, title, duration }) => ({ url, title, duration }))))
  if (!l.entries.length) l.ready = 0
  draw()
  l.changed()
}

// items: [{ url, title, duration }] -> { added, there, full }
export function add(items) {
  let added = 0, there = 0, full = 0
  for (const it of items) {
    if (l.entries.some((e) => e.url === it.url)) { there++; continue }
    if (l.entries.length >= MAX) { full++; continue }
    l.entries.push({ key: `l${it.url}`, url: it.url, title: it.title || '', duration: it.duration ?? null, id: null, held: null })
    added++
  }
  if (added) store()
  return { added, there, full }
}

export function drop(key) {
  const before = l.entries.length
  l.entries = l.entries.filter((e) => e.key !== key)
  l.frac.delete(key)
  if (l.entries.length !== before) store()
}
export function clear() { l.entries = []; l.frac.clear(); store() }

// Its cleaning made its row / ended clean / stopped with an error / made way for something started by hand
export function setId(key, id) {
  const e = l.entries.find((e) => e.key === key)
  if (e && e.id !== id) { e.id = id; draw() }
}
export function done(key) {
  if (!has(key)) return
  l.ready++
  drop(key)
}
export function hold(key, why) {
  const e = l.entries.find((e) => e.key === key)
  if (!e) return
  // yt-dlp's "[site] id: " start says nothing to a person
  e.held = (why || '').replace(/^\[[^\]]+\] [^:]+: /, '').replace(/\s*\(caused by .*\)\s*$/, '') || 'Naqi could not clean this link.'
  e.id = null
  l.frac.delete(key)
  store()
}
export function reset(key) {
  const e = l.entries.find((e) => e.key === key)
  if (!e) return
  e.id = null
  l.frac.delete(key)
  draw()
}
export function progress(key, frac, title) {
  const e = l.entries.find((e) => e.key === key)
  if (e && title && !e.title) e.title = title
  if (frac === null) l.frac.delete(key)
  else l.frac.set(key, frac)
  draw()
}
export function setWait(text) {
  if (l.wait === text) return
  l.wait = text
  draw()
}

// ---------- The group ----------
const linkText = (url) => {
  try { const u = new URL(url); return `${u.hostname.replace(/^www\./, '')}${u.pathname.length > 1 ? u.pathname : ''}${u.search}` } catch { return url }
}
export function clock(s) {
  if (!Number.isFinite(s) || s <= 0) return ''
  s = Math.round(s)
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

function textOf(e) {
  const len = clock(e.duration)
  if (e.held) return { meta: e.held, state: 'error' }
  if (l.frac.has(e.key)) return { meta: [`Cleaning… ${Math.floor(l.frac.get(e.key) * 100)}%`, len].filter(Boolean).join(' · '), state: 'cleaning' }
  const waiting = l.entries.filter((x) => !x.held && !l.frac.has(x.key))
  const before = waiting.indexOf(e) + (l.entries.some((x) => l.frac.has(x.key)) ? 1 : 0)
  if (before === 0 && l.wait) return { meta: l.wait, state: 'hold' }
  return { meta: [before <= 1 ? 'Waiting · next' : `Waiting · after ${before - 1} more`, len].filter(Boolean).join(' · '), state: 'wait' }
}

function rowEl(e) {
  const li = document.createElement('li')
  li.dataset.key = e.key
  li.innerHTML = `<button class="lib-row later-row" data-kind="video">
      <span class="lib-thumb"></span>
      <span class="lib-text"><span class="lib-title" dir="auto"></span><span class="lib-meta"></span></span>
    </button>
    <button class="btn-link later-retry" hidden>Try again</button>
    <button class="btn btn-icon btn-sm later-x" aria-label="Stop cleaning this one" data-tip="Stop">${icon('close', 'icon-sm')}</button>
    <span class="lib-progress" hidden></span>`
  $('.later-row', li).addEventListener('click', () => open(e.key))
  $('.later-retry', li).addEventListener('click', () => retry(e.key))
  $('.later-x', li).addEventListener('click', () => leave(li, e.key))
  return li
}

// A click: the one being cleaned plays (once its first part is clean), any other is cleaned and played now
function open(key) {
  const e = l.entries.find((x) => x.key === key)
  if (!e) return
  if (l.frac.has(key) && e.id !== null) return window.dispatchEvent(new CustomEvent('naqi-play', { detail: { id: e.id } }))
  l.cleanNow(e)
}
function retry(key) {
  const e = l.entries.find((x) => x.key === key)
  if (!e) return
  e.held = null
  // To the front: it is cleaned next
  l.entries = [e, ...l.entries.filter((x) => x !== e)]
  store()
}
function leave(li, key) {
  li.classList.add('is-leaving')
  const go = () => { li.remove(); drop(key) }
  li.addEventListener('animationend', go, { once: true })
  setTimeout(() => { if (li.isConnected) go() }, 400)   // also when no frame is drawn
}

export function draw() {
  const rows = new Map($$('li[data-key]', list).map((li) => [li.dataset.key, li]))
  for (const [key, li] of rows) if (!has(key) && !li.classList.contains('is-leaving')) li.remove()
  for (const e of l.entries) {
    let li = rows.get(e.key)
    if (!li) { li = rowEl(e); if (l.drawn) li.classList.add('is-new') }
    const t = textOf(e)
    const row = $('.later-row', li)
    row.dataset.state = t.state
    row.title = e.held ? `${e.held}\n${e.url}` : e.url
    const thumb = $('.lib-thumb', row)
    const glyph = e.held ? 'warning' : 'video'
    if (thumb.dataset.glyph !== glyph) { thumb.innerHTML = icon(glyph); thumb.dataset.glyph = glyph }
    $('.lib-title', li).textContent = e.title || linkText(e.url)
    const meta = $('.lib-meta', li)
    meta.textContent = t.meta
    meta.dataset.state = t.state
    $('.later-retry', li).hidden = !e.held
    li.dataset.error = !!e.held
    const x = $('.later-x', li)
    x.dataset.tip = e.held ? 'Take it out' : 'Stop'
    x.setAttribute('aria-label', e.held ? 'Take it out of the list' : 'Stop cleaning this one')
    const bar = $('.lib-progress', li)
    bar.hidden = !l.frac.has(e.key)
    bar.style.setProperty('--p', l.frac.get(e.key) || 0)
    list.append(li)
  }
  l.drawn = true
  const n = l.entries.length
  box.hidden = !n
  $('.side').dataset.later = n > 0
  const total = n + l.ready
  const cleaning = l.entries.some((e) => l.frac.has(e.key))
  const sum = $('#later-sum')
  sum.dataset.state = cleaning ? 'cleaning' : l.wait ? 'hold' : ''
  $('#later-sum-text').textContent = l.ready ? `${l.ready} of ${total} ready` : `${n} to clean`
  // Their rows wait here, not in the list below, until they are clean
  library.hide(l.entries.map((e) => e.id).filter((id) => id !== null))
}
$('#later-stop').addEventListener('click', clear)
// A row removed from the library while it was cleaned (it cannot be: Remove is off while cleaning); a row that is
// there again after a reload stays hidden while its entry waits
window.addEventListener('naqi-library', () => draw())
