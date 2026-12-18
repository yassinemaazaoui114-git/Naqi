// "A new Naqi is ready" (T14.1, SPEC R55; Yassine's pick: the card in the middle, 2026-12-18). The main process
// (src/main/update.js) checks once a day; this card asks before anything is downloaded or installed.
// offer: what is new, Later / Install now. down: the download (Hide keeps it going, Cancel stops it).
// fail: nothing was changed, Later / Try again. ready: At the next start / Restart now. After an update a toast says
// "Naqi is now <version>".
import { icon } from './design/icons.js'

const $ = (s, r = document) => r.querySelector(s)
const box = () => $('#upd')
let S = { state: 'none' }, hidden = false, said = ''

const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`)
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function body() {
  if (S.state === 'down') {
    return `<div class="upd-prog"><div class="upd-prog-line"><b>Downloading Naqi ${esc(S.version)}</b><span class="num" id="upd-got">${mb(S.got)} of ${mb(S.size)}</span></div>
      <div class="bar" data-busy="true" id="upd-bar" style="--p:${S.size ? S.got / S.size : 0}"><div class="bar-fill"></div></div>
      <p class="meta">Nothing changes until Naqi restarts.</p></div>
      <div class="ask-actions"><button class="btn btn-ghost" data-do="hide">Hide</button><button class="btn btn-ghost" data-do="cancel">Cancel</button></div>`
  }
  if (S.state === 'fail') {
    return `<div class="msg" data-kind="error">${icon('error')}<div><p class="msg-title">The download stopped</p><p class="msg-text">${esc(S.error || '')} Nothing was changed: your Naqi is as it was.</p></div></div>
      <div class="ask-actions"><button class="btn btn-ghost" data-do="later">Later</button><button class="btn btn-primary" data-do="install">Try again</button></div>`
  }
  if (S.state === 'ready') {
    return `<div class="upd-ready"><p class="upd-strong">Ready to install</p><p class="meta">Naqi closes, installs ${esc(S.version)} and opens again, in about a minute. Your library, slips and settings stay.</p></div>
      ${said ? `<div class="msg" data-kind="warn">${icon('warning')}<div><p class="msg-text">${esc(said)}</p></div></div>` : ''}
      <div class="ask-actions"><button class="btn btn-ghost" data-do="later">At the next start</button><button class="btn btn-primary" data-do="restart">${icon('done', 'icon-sm')}Restart now</button></div>`
  }
  return `<p class="section-label upd-label">What is new</p>
    <ul class="upd-notes">${(S.notes || []).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
    <p class="meta">Nothing is installed until you say yes. Your library and settings stay.</p>
    <div class="ask-actions"><button class="btn btn-ghost" data-do="later">Later</button><button class="btn btn-primary" data-do="install">${icon('save', 'icon-sm')}Install now</button></div>`
}

function draw(prev) {
  const d = box()
  const open = ['offer', 'fail'].includes(S.state) || (S.state === 'down' && !hidden) || (S.state === 'ready' && !S.later)
  if (!open) { if (d.open) close(); return }
  $('#upd-ver').innerHTML = `${esc(S.from)} → <b>${esc(S.version)}</b> · ${mb(S.size)}`
  // while downloading only the numbers move, so the bar slides instead of being drawn again
  if (prev === 'down' && S.state === 'down' && d.open) {
    $('#upd-bar').style.setProperty('--p', S.size ? S.got / S.size : 0)
    $('#upd-got').textContent = `${mb(S.got)} of ${mb(S.size)}`
    return
  }
  const b = $('#upd-body')
  b.innerHTML = body()
  if (d.open) {   // a new state inside the open card: its inside fades in
    b.classList.remove('upd-swap')
    void b.offsetWidth
    b.classList.add('upd-swap')
  } else d.showModal()
  ;(b.querySelector('.btn-primary') || b.querySelector('.btn'))?.focus()
}

function close() {
  const d = box()
  if (!d.open || d.classList.contains('is-leaving')) return
  d.classList.add('is-leaving')
  setTimeout(() => { d.classList.remove('is-leaving'); d.close() }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 160)
}

function set(next) {
  const prev = S.state
  if (next.state === 'down' && prev !== 'down') hidden = false
  if (next.state !== 'ready') said = ''
  S = { ...S, ...next }
  draw(prev)
}

async function act(what) {
  if (what === 'install') return window.naqi.installUpdate()
  if (what === 'cancel') return window.naqi.cancelUpdate()
  if (what === 'hide') { hidden = true; return close() }
  if (what === 'later') { close(); return window.naqi.laterUpdate() }
  if (what === 'restart') {
    try { await window.naqi.restartUpdate() } catch (e) {
      said = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      draw()
    }
  }
}

export async function setupUpdate({ toast }) {
  const d = box()
  d.addEventListener('click', (e) => { const w = e.target.closest('[data-do]')?.dataset.do; if (w) act(w) })
  // Escape: the same as the quiet button (Later, Hide, At the next start)
  d.addEventListener('cancel', (e) => { e.preventDefault(); act(S.state === 'down' ? 'hide' : 'later') })
  window.naqi.onUpdate(set)
  const now = await window.naqi.getUpdate()
  // after the launch intro (1.5 s), so it is seen
  if (now.done?.ok) setTimeout(() => toast('', `Naqi is now ${now.done.version}`, 'Updated. Your library and settings stayed.'), 1800)
  else if (now.done) setTimeout(() => toast('error', 'The update could not be installed', `Nothing was changed. ${now.done.error}`, 'Update'), 1800)
  set(now)
  window.naqiUpdate = () => ({ ...S, open: box().open, hidden })   // the self-test reads it
}
