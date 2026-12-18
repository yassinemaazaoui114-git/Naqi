// The Saved files page (ROADMAP T14.5, SPEC R59): every MP3 / MP4
// saved from Naqi (the player's Save and Home's saves), newest first, in cards by day folder as on the disk, with
// All / MP4 / MP3. Each file: Open (Windows' own app for it) and Show in folder; a file moved or deleted stays, as gone.
// Opened by the button at the foot of the library (and on the strip); Back or Escape returns where it was opened from.
// The list is read again when the page opens, when Naqi comes to the front and when a save finishes.
import { icon } from './design/icons.js'
import * as pages from './pages.js'
import * as player from './player.js'
import { seg } from './seg.js'

const $ = (s) => document.querySelector(s)
const s = { back: 'home', files: [], kind: 'all', asked: 0, seen: null }
const NAMES = { home: 'Home', player: 'the player', report: 'Report a slip', settings: 'Settings' }
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const plain = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e8 ? `${Math.round(b / 1e6)} MB` : b >= 1e5 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`)
const time = (iso) => (iso || '').slice(11, 16)
function dayName(day) {
  const d = new Date(`${day}T12:00:00`)
  if (Number.isNaN(d.getTime())) return 'Other files'
  const today = new Date(); today.setHours(12, 0, 0, 0)
  const ago = Math.round((today - d) / 864e5)
  if (ago === 0) return 'Today'
  if (ago === 1) return 'Yesterday'
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) })
}

// ---------- Opening and Back ----------
export function open() {
  if (pages.shown() === 'saved') return
  s.back = ['player', 'report', 'settings'].includes(pages.shown()) ? pages.shown() : 'home'
  $('#saved-back').setAttribute('aria-label', `Back to ${NAMES[s.back]}`)
  pages.show('saved')
}
const goBack = (instant = false) => pages.show(s.back === 'player' && player.openId() === null ? 'home' : s.back, {}, { instant })
$('#saved-back').addEventListener('click', () => goBack())
$('#open-saved').addEventListener('click', () => open())
$('#rail-saved').addEventListener('click', () => open())
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || $('#saved').hidden || e.ctrlKey || e.altKey) return
  goBack(true)
})
window.addEventListener('naqi-page', (e) => {
  for (const b of [$('#open-saved'), $('#rail-saved')]) {
    if (e.detail.page === 'saved') b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
  }
  if (e.detail.page === 'saved') load()
})
window.addEventListener('focus', () => { if (!$('#saved').hidden) load() })
window.naqi.onSave((sv) => { if (sv.state === 'done' && !$('#saved').hidden) load() })

// ---------- The list ----------
const kind = seg($('#saved-kind'), (v) => { s.kind = v; draw() })
kind.set(null, 'all')

async function load() {
  const ask = ++s.asked
  try {
    const { files } = await window.naqi.savedFiles()
    if (ask !== s.asked) return   // an older answer arriving late
    s.files = files || []
  } catch {
    if (ask !== s.asked) return
    s.files = []
  }
  draw()
}

function row(f, fresh) {
  const what = f.here
    ? `${f.quality ? `${esc(f.quality)} · ` : ''}${size(f.size)} · ${time(f.when)}`
    : `<span class="saved-gone">Moved or deleted</span>`
  const acts = f.here
    ? `<div class="saved-acts"><button class="btn btn-ghost btn-sm" data-act="open">${icon('open', 'icon-sm')}<span>Open</span></button>
       <button class="btn btn-ghost btn-sm" data-act="show">${icon('folder', 'icon-sm')}<span>Show in folder</span></button></div>`
    : ''
  return `<div class="saved-row${fresh ? ' is-new' : ''}" data-here="${f.here}" data-path="${esc(f.path)}">
    <span class="saved-tile" data-fmt="${f.fmt}">${icon(f.fmt === 'MP4' ? 'video' : 'audio')}</span>
    <div class="saved-text"><p class="saved-name" dir="auto" title="${esc(f.path)}">${esc(f.name)}</p>
      <p class="saved-meta"><span class="tag ${f.fmt === 'MP4' ? 'tag-video' : 'tag-audio'}">${f.fmt}</span>${what}</p></div>${acts}</div>`
}

function draw() {
  const all = s.files
  const list = s.kind === 'all' ? all : all.filter((f) => f.fmt === s.kind)
  const here = list.filter((f) => f.here)
  $('#saved-empty').hidden = all.length > 0
  $('#saved-tools').hidden = all.length === 0
  $('#saved-sub').textContent = all.length ? `Everything you saved from Naqi, newest first.` : 'Everything you saved from Naqi.'
  $('#saved-count').textContent = `${list.length} ${list.length === 1 ? 'file' : 'files'}${here.length ? ` · ${size(here.reduce((a, f) => a + f.size, 0))}` : ''}`
  // A file not seen before (a save made while the page was away) comes in with a small entrance
  const before = s.seen
  s.seen = new Set(all.map((f) => f.path))
  const groups = new Map()
  for (const f of list) {
    const k = `${f.day}|${f.folder}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(f)
  }
  $('#saved-list').innerHTML = list.length || !all.length ? [...groups.values()].map((fs) => {
    const f = fs[0]
    const folder = f.folder.split(/[\\/]/).pop()
    return `<section class="card saved-group" data-folder="${esc(f.folder)}">
      <div class="saved-ghead"><h2 class="card-title">${dayName(f.day)}</h2><p class="meta num" title="${esc(f.folder)}">${esc(folder)}</p>
        ${fs.some((x) => x.here) ? '<button class="btn-link" data-act="folder">Open folder</button>' : ''}</div>
      ${fs.map((x) => row(x, before && !before.has(x.path))).join('')}</section>`
  }).join('') : `<p class="meta saved-none">No ${s.kind} files saved yet.</p>`
}

// ---------- Open, Show in folder ----------
// A file that will not open says why on its own line for a moment (one moved or deleted just now turns gone)
let tip = 0
function say(path, text) {
  const t = [...document.querySelectorAll('#saved-list .saved-row')].find((r) => r.dataset.path === path)?.querySelector('.saved-meta')
  if (!t) return
  const old = t.innerHTML
  t.innerHTML = `<span class="saved-gone">${esc(text)}</span>`
  clearTimeout(tip)
  tip = setTimeout(() => { if (t.isConnected) t.innerHTML = old }, 4000)
}
$('#saved-list').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]')
  if (!b) return
  const path = b.closest('.saved-row')?.dataset.path
  if (b.dataset.act === 'folder') return window.naqi.showInFolder(b.closest('.saved-group').dataset.folder)
  if (b.dataset.act === 'show') return window.naqi.showInFolder(path)
  try {
    await window.naqi.openSaved(path)
  } catch (err) {
    await load()
    if (s.files.find((f) => f.path === path)?.here) say(path, plain(err))
  }
})
