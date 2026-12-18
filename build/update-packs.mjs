// Update packs (T14.1, SPEC R55): the pieces of an app folder, their ids, and the packs Naqi downloads.
// An app folder (made by make-installer.mjs) has three pieces that change apart from each other:
//   app    = resources\app (the window: a few MB, changes with almost every version)
//   engine = resources\engine without _internal\models (PyInstaller's engine, several GB, changes rarely)
//   shell  = everything else (Electron's own files, licences), changes when Electron does
// The models (1.3 GB) are never in a pack: they stay on the PC and move into a new engine when it is installed.
// A piece's id is a hash of its files, so a version that did not change a piece points at the pack made before.
// A pack is a .tar.zst made by Windows' own tar, cut into parts under GitHub's 2 GB limit per file.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export const PIECES = ['app', 'engine', 'shell']
export const PART_BYTES = 1900 * 1024 * 1024   // under GitHub Releases' 2 GiB per file
export const TAR = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
export const FEED_NAME = 'naqi-update.json'

// The files of one piece, as paths relative to the app folder (sorted, forward slashes)
export function pieceFiles(appDir, piece) {
  const all = []
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else all.push(relative(appDir, p).split(sep).join('/'))
    }
  }
  walk(appDir)
  const inPiece = (f) => {
    if (f.startsWith('resources/app/')) return 'app'
    if (f.startsWith('resources/engine/')) return f.startsWith('resources/engine/_internal/models/') ? null : 'engine'
    if (f === 'resources/pieces.json' || /^unins\d+\./.test(f)) return null   // written by the installer and the update
    return 'shell'
  }
  return all.filter((f) => inPiece(f) === piece).sort()
}

const hashFile = (path) => new Promise((resolve, reject) => {
  const h = createHash('sha256')
  createReadStream(path).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject)
})

// The id of a piece: a hash over its files' names and contents. Naqi.exe is left out of the shell's id: the
// installer stamps the version into it, which alone is no reason to send Electron again.
export async function pieceId(appDir, piece) {
  const h = createHash('sha256')
  for (const f of pieceFiles(appDir, piece)) {
    if (piece === 'shell' && f === 'Naqi.exe') continue
    h.update(`${f}\0${await hashFile(join(appDir, f))}\n`)
  }
  return h.digest('hex').slice(0, 16)
}

export async function pieceIds(appDir) {
  const ids = {}
  for (const p of PIECES) ids[p] = await pieceId(appDir, p)
  return ids
}

// Pack a piece into outDir as <piece>-<id>.tar.zst(.001, .002, ...) -> [{ name, size, sha256 }]
// The pack holds the piece's files relative to its own top folder (resources\app, resources\engine, or the app folder).
export async function packPiece(appDir, piece, id, outDir) {
  mkdirSync(outDir, { recursive: true })
  const base = { app: join(appDir, 'resources', 'app'), engine: join(appDir, 'resources', 'engine'), shell: appDir }[piece]
  const prefix = { app: 'resources/app/', engine: 'resources/engine/', shell: '' }[piece]
  const list = join(outDir, `${piece}.list`)
  const files = pieceFiles(appDir, piece).map((f) => f.slice(prefix.length))
  writeFileSync(list, files.join('\n') + '\n', 'utf8')
  const whole = join(outDir, `${piece}-${id}.tar.zst`)
  rmSync(whole, { force: true })
  execFileSync(TAR, ['--zstd', '--options', 'zstd:compression-level=9,zstd:threads=0', '-c', '-f', whole, '-C', base, '-T', list], { stdio: 'inherit' })
  rmSync(list, { force: true })
  const size = statSync(whole).size
  if (size <= PART_BYTES) return [{ name: `${piece}-${id}.tar.zst`, size, sha256: await hashFile(whole) }]
  // cut into parts; Naqi joins them in order before unpacking
  const parts = []
  const fd = openSync(whole, 'r')
  const buf = Buffer.alloc(16 * 1024 * 1024)
  let n = 0
  for (let at = 0; at < size; at += PART_BYTES) {
    const name = `${piece}-${id}.tar.zst.${String(++n).padStart(3, '0')}`
    const out = openSync(join(outDir, name), 'w')
    let left = Math.min(PART_BYTES, size - at), pos = at
    while (left > 0) {
      const got = readSync(fd, buf, 0, Math.min(buf.length, left), pos)
      writeSync(out, buf, 0, got)
      left -= got; pos += got
    }
    closeSync(out)
    parts.push({ name, size: statSync(join(outDir, name)).size, sha256: await hashFile(join(outDir, name)) })
  }
  closeSync(fd)
  rmSync(whole, { force: true })
  return parts
}

// The version file Naqi reads: { version, date, notes, pieces: { app: { id, files: [{ url, size, sha256 }] }, ... } }.
// urlFor(name): where a new file will be (a GitHub release, or a relative name for the self-test's own server).
// last: the version file published before (pieces that did not change keep its files).
export async function makeFeed({ appDir, version, notes, outDir, urlFor, last = null, ids = null, skip = [] }) {
  if (!notes?.length) throw new Error('No notes: write what is new (one line each) before making the packs')
  ids = ids || await pieceIds(appDir)
  const feed = { version, date: new Date().toISOString().slice(0, 10), notes, pieces: {} }
  for (const p of PIECES) {
    if (last?.pieces?.[p]?.id === ids[p] && last.pieces[p].files?.length) {
      feed.pieces[p] = last.pieces[p]
      console.log(`${p}: unchanged (${ids[p]}), its pack from ${last.version} is kept`)
    } else if (skip.includes(p)) {
      feed.pieces[p] = { id: ids[p], files: [] }
      console.log(`${p}: ${ids[p]}, not packed (skipped)`)
    } else {
      console.log(`${p}: ${ids[p]}, packing...`)
      const files = await packPiece(appDir, p, ids[p], outDir)
      feed.pieces[p] = { id: ids[p], files: files.map((f) => ({ url: urlFor(f.name), size: f.size, sha256: f.sha256 })) }
      console.log(`${p}: ${files.length} file(s), ${(files.reduce((a, f) => a + f.size, 0) / 1e6).toFixed(1)} MB`)
    }
  }
  return feed
}

export const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null)
