import * as library from './library.js'
import * as player from './player.js'

// The "Done" card (T14.7, SPEC R61): what ended, said in Naqi's own card in the screen's corner when Naqi is not in
// front (the main process decides that, src/main/notice.js, and shows nothing when it is). Told here:
// - a "Clean and play" cleaning ended (not while that item is playing: you are already watching it);
// - a Save in the player, or Home's files / playlist saved;
// - the links cleaned for later: one card once the whole group is clean, not one per link.
// Up next's cleaning ahead is not said (it plays by itself when its turn comes).
const later = []   // the links for later cleaned since the last card: { id, title }

const clock = (s) => {
  s = Math.round(s || 0)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
const took = (s) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`)
const baseName = (p) => String(p || '').split(/[\\/]/).pop()
// "Naqi Downloads\2026-12-18": the day folder and the folder it is in
const whereIs = (p) => String(p || '').split(/[\\/]/).slice(-3, -1).join('\\')
const show = (card) => window.naqi.showDone(card).catch(() => false)

// A "Clean and play" cleaning ended clean (Home's job, j = the engine's job)
export function cleaned(j) {
  if (!j.row_id || (player.playing() && player.openId() === j.row_id)) return
  const it = library.item(j.row_id)
  const frame = player.frameOf(j.row_id)
  const len = j.total_s || it?.length
  return show({
    kind: 'clean', kicker: 'Ready to watch', title: j.title || it?.title || 'Your video',
    meta: [len ? clock(len) : '', j.started ? `cleaned in ${took(Date.now() / 1000 - j.started)}` : ''].filter(Boolean).join(' · '),
    picture: frame?.shot || it?.shot || '', tall: !!frame?.tall, glyph: it?.kind === 'audio' ? 'audio' : 'video',
    id: j.row_id, buttons: [['Play', 'play', 'play']]
  })
}

// T14.7b: a Clean and play's first part is clean while Naqi is not in front: the player waits paused at the start and
// this card says so. Its picture is the first frame, once the player has it (up to 3 s).
export async function readyToWatch(j) {
  const it = library.item(j.row_id)
  let frame = null
  for (let i = 0; i < 20 && it?.kind !== 'audio'; i++) {
    frame = player.frameOf(j.row_id)
    if (!frame || frame.shot) break
    await new Promise((r) => setTimeout(r, 150))
  }
  if (player.openId() !== j.row_id || player.playing()) return   // gone, or played already
  const len = j.total_s || it?.length
  return show({
    kind: 'clean', kicker: 'Ready to watch', title: j.title || it?.title || 'Your video',
    meta: [len ? clock(len) : '', 'paused at the start, still cleaning'].filter(Boolean).join(' · '),
    picture: frame?.shot || it?.shot || '', tall: !!frame?.tall, glyph: it?.kind === 'audio' ? 'audio' : 'video',
    id: j.row_id, buttons: [['Play', 'play', 'play']]
  })
}

// Home's files or playlist saved (j = the engine's 'files' / 'link' job, done)
export function savedFiles(j) {
  const files = j.saved || []
  if (!files.length) return
  const one = files.length === 1
  const fmt = /\.mp3$/i.test(files.at(-1)) ? 'MP3' : 'MP4'
  return show({
    kind: 'save', kicker: j.outcome === 'partial' ? 'Partly saved' : 'Saved',
    title: one ? baseName(files[0]) : `${files.length} files saved`,
    meta: `${one ? fmt : `${files.length} × ${fmt}`} · in ${whereIs(files.at(-1))}`,
    picture: '', glyph: fmt === 'MP3' ? 'audio' : 'video', count: files.length,
    path: files.at(-1), buttons: one ? [['Open', 'open', 'open'], ['Show in folder', 'folder', 'folder']] : [['Show in folder', 'folder', 'folder']]
  })
}

// A Save in the player ended (s = the engine's save)
window.naqi.onSave((s) => {
  if (s.state !== 'done' || !s.path) return
  const fmt = /\.mp3$/i.test(s.path) ? 'MP3' : 'MP4'
  const frame = fmt === 'MP4' ? player.frameOf(s.row_id) : null
  show({
    kind: 'save', kicker: 'Saved', title: baseName(s.path), meta: `${fmt} · in ${whereIs(s.path)}`,
    picture: frame?.shot || '', tall: !!frame?.tall, glyph: fmt === 'MP3' ? 'audio' : 'video',
    id: s.row_id ?? null, path: s.path, buttons: [['Open', 'open', 'open'], ['Show in folder', 'folder', 'folder']]
  })
})

// The links for later: each one cleaned is kept; once none is left to clean, one card says them all
export function laterReady(id, title) { if (id) later.push({ id, title }) }
export function laterEnded() {
  if (!later.length) return
  const all = later.splice(0)
  const one = all.length === 1
  return show({
    kind: 'later', kicker: 'Cleaned for later', title: one ? all[0].title || 'Your video is ready' : `${all.length} videos ready to watch`,
    meta: one ? 'Ready to watch' : all.map((x) => x.title).filter(Boolean).join(' · '),
    picture: '', glyph: 'library', count: all.length, ids: all.map((x) => x.id), id: all[0].id,
    buttons: [[one ? 'Play' : 'Play the first', 'play', 'play'], ['Open Naqi', 'library', 'later']]
  })
}

// Play / Open Naqi on the card: the window is already back (the main process brought it)
window.naqi.onNoticeAct(({ act, id, ids }) => {
  // the item open in the player goes on from where it is; another one opens (where it was left, R48)
  if (act === 'play' && id !== null && !player.resume(id)) window.dispatchEvent(new CustomEvent('naqi-play', { detail: { id } }))
  else if (act === 'later' && ids?.length) library.select(ids[0])
})
