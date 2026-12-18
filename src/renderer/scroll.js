// Brings an element into sight inside its own scrolling box only. scrollIntoView() also scrolls every box around it,
// the window too: Naqi's window cannot be scrolled by hand, so a moved window stayed moved (Play on a library row
// pushed the whole window up, 2026-12-18).
export function scrollWithin(el, box, smooth = false) {
  if (!el || !box) return
  const r = el.getBoundingClientRect()
  const b = box.getBoundingClientRect()
  const by = r.top < b.top ? r.top - b.top : r.bottom > b.bottom ? Math.min(r.bottom - b.bottom, r.top - b.top) : 0
  if (by) box.scrollBy({ top: by, behavior: smooth ? 'smooth' : 'auto' })
}
