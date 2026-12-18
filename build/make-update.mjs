// Makes the update packs for a new version (T14.1, SPEC R55): npm run update-packs. Publishing is Yassine's call.
// Needs the app folder of this version, made by `npm run installer` (or `NAQI_NO_SETUP=1 npm run installer`, which
// stops before Inno Setup), and build\release-notes.txt: what is new, one line each (shown in Naqi's card).
// Result: %USERPROFILE%\Naqi6-build\updates\v<version>\ with naqi-update.json and the packs of the pieces that
// changed since the last published version. Upload them all to a GitHub release named v<version> (marked latest);
// installed Naqis read https://github.com/<repo>/releases/latest/download/naqi-update.json once a day.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEED_NAME, makeFeed, readJson } from './update-packs.mjs'

const REPO = 'yassinemaazaoui114-git/Naqi'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(process.env.USERPROFILE, 'Naqi6-build')
const appDir = join(out, 'app')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const built = readJson(join(appDir, 'resources', 'app', 'package.json'))
if (!built) throw new Error(`No app folder in ${appDir}: run NAQI_NO_SETUP=1 npm run installer first`)
if (built.version !== version) throw new Error(`The app folder is ${built.version}, package.json says ${version}: build it again`)
const notesFile = join(root, 'build', 'release-notes.txt')
const notes = existsSync(notesFile) ? readFileSync(notesFile, 'utf8').split(/\r?\n/).map((l) => l.replace(/^[-*]\s*/, '').trim()).filter(Boolean) : []

// The version file published last: from GitHub when there is one, else the one kept here after the last run
let last = null
try {
  const r = await fetch(`https://github.com/${REPO}/releases/latest/download/${FEED_NAME}`)
  if (r.ok) last = await r.json()
} catch { /* offline or nothing published yet */ }
last = last || readJson(join(out, 'updates', 'last.json'))
if (last?.version === version) throw new Error(`${version} is already published: raise the version in package.json`)
console.log(last ? `Last published: ${last.version}` : 'Nothing published before: every piece is packed')

const dir = join(out, 'updates', `v${version}`)
mkdirSync(dir, { recursive: true })
const feed = await makeFeed({ appDir, version, notes, outDir: dir, last,
  urlFor: (name) => `https://github.com/${REPO}/releases/download/v${version}/${name}` })
writeFileSync(join(dir, FEED_NAME), JSON.stringify(feed, null, 2))
copyFileSync(join(dir, FEED_NAME), join(out, 'updates', 'last.json'))
console.log(`\nDone. Upload every file in ${dir} to a new GitHub release "v${version}" (latest).`)
