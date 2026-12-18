import { icon } from './design/icons.js'
import logo from './assets/naqi.png'

// The "Done" card (T14.7, SPEC R61). The main process (src/main/notice.js) sends what to show:
// { kind: 'clean' | 'save' | 'later', kicker, title, meta, picture (data: URL or ''), tall, glyph ('video' | 'audio' |
//   'library'), count, buttons: [[label, icon, act], ...], sound }
// The card rises with a ring that closes into a tick; after 8 s (the line at its foot) it leaves; the mouse on it holds
// it. A click on the card is its first button. Nothing here takes the focus from the app in front.
const card = document.getElementById('card')
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
let leaving = null
let last = null   // the last card given (the self-test reads it)

const seal = `<span class="nq-seal"><svg class="seal-ring" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="11"/></svg>
  <svg class="tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>`

function draw(c) {
  clearTimeout(leaving)
  last = c
  const pic = c.picture
    ? `<img src="${esc(c.picture)}" alt="">`
    : `${icon(c.glyph || 'video')}${c.count > 1 ? `<span class="nq-count">${c.count}</span>` : ''}`
  card.innerHTML = `<div class="nq-thumb${c.tall ? ' tall' : ''}">${pic}${seal}</div>
    <div class="nq-txt"><span class="nq-kicker"><img src="${logo}" alt="">${esc(c.kicker)}</span>
      <span class="nq-title">${esc(c.title)}</span><span class="nq-meta">${esc(c.meta)}</span></div>
    <button class="btn btn-icon btn-sm nq-x" aria-label="Close" data-act="close">${icon('close', 'icon-sm')}</button>
    <div class="nq-btns">${(c.buttons || []).map(([label, ic, act], i) =>
      `<button class="btn btn-sm ${i === 0 ? 'btn-primary' : 'btn-ghost'}" data-act="${esc(act)}">${icon(ic, 'icon-sm')}<span>${esc(label)}</span></button>`).join('')}</div>
    <span class="nq-life"></span>`
  card.dataset.act = c.buttons?.[0]?.[2] || ''
  card.removeAttribute('data-out')
  card.removeAttribute('data-in')
  card.hidden = false
  void card.offsetWidth   // a newer card in place of the last one rises again
  card.setAttribute('data-in', '')
  window.notice.height(card.offsetHeight + 16)
  card.querySelector('.nq-life').addEventListener('animationend', leave)
  if (c.sound) chime()
}

function leave() {
  if (card.hidden || card.hasAttribute('data-out')) return
  card.removeAttribute('data-in')
  card.setAttribute('data-out', '')
  leaving = setTimeout(() => { card.hidden = true; window.notice.gone() }, 240)
}

card.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act || card.dataset.act
  if (act === 'close' || !act) return leave()
  card.hidden = true
  window.notice.act(act)
})

// A soft two-note sound of Naqi's own (Settings can turn it off): two sine tones, quiet, 0.45 s in all
function chime() {
  try {
    const ctx = new AudioContext()
    const t = ctx.currentTime + 0.05
    for (const [f, at] of [[659.25, 0], [987.77, 0.11]]) {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = 'sine'
      o.frequency.value = f
      g.gain.setValueAtTime(0, t + at)
      g.gain.linearRampToValueAtTime(0.07, t + at + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.34)
      o.connect(g).connect(ctx.destination)
      o.start(t + at)
      o.stop(t + at + 0.36)
    }
    setTimeout(() => ctx.close(), 800)
  } catch { /* no sound device: the card still shows */ }
}

window.naqiNotice = () => ({ last, shown: !card.hidden, leaving: card.hasAttribute('data-out'),
  text: card.innerText, img: !!card.querySelector('.nq-thumb img'), height: card.offsetHeight })
window.notice.onCard(draw)
window.notice.onLeave(leave)
