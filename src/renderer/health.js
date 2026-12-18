// Health check on the Settings page (ROADMAP T14.4, SPEC R58). Check now asks the
// engine for each part in turn (engine/health.py), in the order a video goes through Naqi, so the rows tick as they
// finish. A part that is not ok opens under its row with what to do, its fix button when Naqi can act on it, and
// Copy details; the end shows one line for all of it. When it was last checked is kept in settings.json.
import { icon } from './design/icons.js'

const $ = (s) => document.querySelector(s)
const PARTS = [
  { part: 'ytdlp', name: 'Link reader', tool: 'yt-dlp', icon: 'link' },
  { part: 'solver', name: 'YouTube solver', tool: 'yt-dlp-ejs + Deno', icon: 'options' },
  { part: 'ffmpeg', name: 'Sound and video tool', tool: 'ffmpeg', icon: 'wave' },
  { part: 'gpu', name: 'Graphics card', tool: 'NVIDIA', icon: 'chip' },
  { part: 'models', name: 'Cleaning models', tool: 'Roformer + Bandit', icon: 'music-off' },
  { part: 'space', name: 'Free space', tool: 'disk', icon: 'folder' }
]
const FIX = { solver: 'Get it again', keep: 'Keep fewer' }
const COPIED_MS = 1800
const s = { results: {}, running: false, done: false, down: null, last: null }
const list = $('#health-list')
const plain = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

// ---------- Drawing ----------
const markHtml = (state) => `<span class="h-mark" data-s="${state}" aria-hidden="true">${
  state === 'ok' ? icon('check') : state === 'bad' ? icon('close') : state === 'warn' ? '<b>!</b>' : ''}</span>`
const STATE_WORDS = { wait: 'not checked', run: 'checking', ok: 'works', warn: 'needs you', bad: 'broken' }

list.innerHTML = PARTS.map((p) => `
  <li class="h-row" data-part="${p.part}" data-s="wait">
    <span class="h-icon">${icon(p.icon, '')}</span>
    <div class="h-text"><p class="h-name">${p.name} <span class="h-tool">· ${p.tool}</span></p><p class="h-say">Not checked yet</p><div class="h-more"></div></div>
    <span class="h-state" role="img" aria-label="${STATE_WORDS.wait}">${markHtml('wait')}</span>
  </li>`).join('')
const row = (part) => list.querySelector(`[data-part="${part}"]`)

function drawRow(part, state, say, result) {
  const r = row(part)
  r.dataset.s = state
  r.querySelector('.h-say').textContent = say
  const mark = r.querySelector('.h-state')
  mark.innerHTML = markHtml(state)
  mark.setAttribute('aria-label', STATE_WORDS[state])
  const more = r.querySelector('.h-more')
  more.replaceChildren()
  if (!result || result.state === 'ok') return
  const box = document.createElement('div')
  box.className = 'h-fix'
  box.dataset.s = result.state
  box.innerHTML = `<p><b>What to do:</b> ${escape(result.todo || '')}</p><div class="h-acts"></div><p class="h-note" aria-live="polite"></p>`
  const acts = box.querySelector('.h-acts')
  if (result.fix) {
    const b = document.createElement('button')
    b.className = 'btn btn-primary btn-sm'
    b.dataset.fix = result.fix
    b.textContent = FIX[result.fix]
    b.addEventListener('click', () => fix(result.fix, b, box))
    acts.append(b)
  }
  acts.append(copyButton())
  more.append(box)
}
const escape = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function problems() { return PARTS.filter((p) => ['warn', 'bad'].includes(s.results[p.part]?.state)) }

function drawEnd() {
  const end = $('#health-end')
  end.replaceChildren()
  if (s.running) { end.dataset.s = ''; end.innerHTML = '<p class="h-when">Checking…</p>'; return }
  if (s.down) {
    end.dataset.s = 'bad'
    end.innerHTML = `${icon('error', 'icon-sm')}<span class="grow"><b>The engine is not running,</b> so nothing could be checked. ${escape(s.down)}</span>`
    end.append(copyButton())
    return
  }
  if (!s.done) {
    end.dataset.s = ''
    end.innerHTML = `<p class="h-when">${lastText()}</p>`
    return
  }
  const p = problems()
  end.dataset.s = p.length ? 'bad' : 'ok'
  end.innerHTML = p.length
    ? `${icon('warning', 'icon-sm')}<span class="grow"><b>${p.length === 1 ? 'One thing needs you' : `${p.length} things need you`}.</b> The rest works.</span>`
    : `${icon('done', 'icon-sm')}<span class="grow"><b>All good.</b> Every part Naqi needs works.</span>`
  end.append(copyButton())
}

function lastText() {
  if (!s.last?.at) return 'Not checked yet on this PC.'
  const days = Math.floor((Date.now() - s.last.at) / 86400000)
  const when = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
  return `Last checked ${when}: ${s.last.problems ? (s.last.problems === 1 ? 'one thing needed you' : `${s.last.problems} things needed you`) : 'all good'}.`
}

function drawButton() {
  const b = $('#health-check')
  b.disabled = s.running
  b.querySelector('span').textContent = s.running ? 'Checking…' : s.done ? 'Check again' : 'Check now'
  b.classList.toggle('btn-primary', !s.done && !s.running)
  b.classList.toggle('btn-quiet', s.done || s.running)
}

// ---------- Copy details: every part's answer and its facts ----------
function report() {
  const lines = PARTS.map((p) => {
    const r = s.results[p.part]
    if (!r) return `${p.name}: not checked`
    return [`${p.name}: ${r.state} - ${r.say}`, ...(r.facts || []).map((f) => `  ${f}`)].join('\n')
  })
  const p = problems()
  const title = s.down ? 'The engine is not running' : p.length ? `${p.length} of ${PARTS.length} parts need attention` : 'All good'
  return { where: 'Health check', title, text: `\n${s.down ? s.down + '\n' : ''}${lines.join('\n')}` }
}
function copyButton() {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'btn btn-quiet btn-sm copy-details'
  const draw = (state) => {
    b.dataset.state = state
    b.innerHTML = `${icon(state === 'copied' ? 'check' : 'copy', 'icon-sm')}<span>${{ copied: 'Copied', failed: 'Not copied' }[state] || 'Copy details'}</span>`
  }
  draw('')
  let timer = 0
  b.addEventListener('click', async () => {
    clearTimeout(timer)
    try { await window.naqi.copyDetails(report()); draw('copied') } catch { draw('failed') }
    timer = setTimeout(() => draw(''), COPIED_MS)
  })
  return b
}

// ---------- Checking ----------
async function run() {
  if (s.running) return
  Object.assign(s, { running: true, done: false, down: null, results: {} })
  for (const p of PARTS) drawRow(p.part, 'wait', 'Waiting…')
  drawButton()
  drawEnd()
  for (const p of PARTS) {
    drawRow(p.part, 'run', 'Checking…')
    try {
      const r = await window.naqi.checkHealth(p.part)
      s.results[p.part] = r
      drawRow(p.part, r.state, r.say, r)
    } catch (e) {
      s.down = plain(e)
      for (const q of PARTS) if (!s.results[q.part]) drawRow(q.part, 'wait', 'Not checked')
      break
    }
  }
  s.running = false
  s.done = !s.down
  if (s.done) {
    s.last = { at: Date.now(), problems: problems().length }
    window.naqi.setSettings({ health_last: JSON.stringify(s.last) })
  }
  drawButton()
  drawEnd()
}

async function fix(what, button, box) {
  const note = box.querySelector('.h-note')
  if (what === 'keep') {   // the rule is two rows up the page: bring it into view and light it for a moment
    const keep = $('#set-keep').closest('.set-group')
    keep.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' })
    keep.classList.remove('is-pointed')
    void keep.offsetWidth
    keep.classList.add('is-pointed')
    setTimeout(() => keep.classList.remove('is-pointed'), 1600)
    return
  }
  button.disabled = true
  button.textContent = 'Getting it…'
  let done = false
  try { done = (await window.naqi.fixHealth(what)).done } catch { done = false }
  if (done === 'ok') {
    drawRow('solver', 'run', 'Checking…')
    try {
      const r = await window.naqi.checkHealth('solver')
      s.results.solver = r
      drawRow('solver', r.state, r.say, r)
    } catch (e) {
      drawRow('solver', 'warn', plain(e))
    }
  } else if (done === 'later') {
    s.results.solver = { ...s.results.solver, state: 'ok', say: 'Downloaded: it is used once the cleaning or save that runs now ends' }
    drawRow('solver', 'ok', s.results.solver.say)
  } else {
    note.textContent = 'It could not be downloaded. Is the PC online? Try again in a moment.'
    button.disabled = false
    button.textContent = FIX[what]
    return
  }
  if (s.done) {
    s.last = { at: Date.now(), problems: problems().length }
    window.naqi.setSettings({ health_last: JSON.stringify(s.last) })
  }
  drawEnd()
}

$('#health-check').addEventListener('click', run)

// Called when the Settings page opens: the last check's date and result, unless one ran in this session
export function show(settings) {
  if (s.done || s.running) return
  try { s.last = JSON.parse(settings.health_last || 'null') } catch { s.last = null }
  drawButton()
  drawEnd()
}
