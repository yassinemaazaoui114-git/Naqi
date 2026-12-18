// The update self-test's setup (T14.1): node build/make-update-test.mjs (after npm run build; ~1 min).
// In %TEMP%\naqie-t14.1:
//   app\   an "installed" Naqi 6.0.0 made like the installer does (Electron renamed Naqi.exe, the window from out\);
//          its engine is the installed Naqi's, linked file by file (hard links: no copy, no space)
//   feed\  version 6.0.1: naqi-update.json + the packs of the window and Electron's files (the shell gets a marker
//          file, so the test sees it replaced); the engine is the same, so it is not in the update
// Then run the test from that folder (see PROJECT_CONTEXT Commands).
import { cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEED_NAME, makeFeed, pieceId } from './update-packs.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const base = join(process.env.TEMP, 'naqie-t14.1')
const installed = join(process.env.LOCALAPPDATA, 'Programs', 'Naqi', 'resources', 'engine')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (!existsSync(join(root, 'out', 'main', 'index.js'))) throw new Error('Run npm run build first')
if (!existsSync(join(installed, 'NaqiEngine.exe'))) throw new Error(`No installed engine in ${installed}`)

function appFolder(dir, version, marker) {
  cpSync(join(root, 'node_modules', 'electron', 'dist'), dir, { recursive: true })
  renameSync(join(dir, 'electron.exe'), join(dir, 'Naqi.exe'))
  rmSync(join(dir, 'resources', 'default_app.asar'), { force: true })
  const res = join(dir, 'resources', 'app')
  mkdirSync(join(res, 'build'), { recursive: true })
  writeFileSync(join(res, 'package.json'), JSON.stringify({ name: pkg.name, productName: pkg.productName, version, description: pkg.description, main: pkg.main }, null, 2))
  cpSync(join(root, 'out'), join(res, 'out'), { recursive: true })
  cpSync(join(root, 'build', 'icon.ico'), join(res, 'build', 'icon.ico'))
  if (marker) writeFileSync(join(dir, marker), `shell of ${version}\n`)
}
function linkTree(from, to) {
  mkdirSync(to, { recursive: true })
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) linkTree(join(from, e.name), join(to, e.name))
    else linkSync(join(from, e.name), join(to, e.name))
  }
}

rmSync(base, { recursive: true, force: true })
const app = join(base, 'app'), next = join(base, 'next'), feedDir = join(base, 'feed')
console.log('6.0.0 app folder...')
appFolder(app, '6.0.0')
linkTree(installed, join(app, 'resources', 'engine'))
const ids = { app: await pieceId(app, 'app'), engine: 'test-engine', shell: await pieceId(app, 'shell') }
writeFileSync(join(app, 'resources', 'pieces.json'), JSON.stringify(ids, null, 2))
console.log('6.0.1 packs...')
appFolder(next, '6.0.1', 'update-test-6.0.1.txt')
const nextIds = { app: await pieceId(next, 'app'), engine: 'test-engine', shell: await pieceId(next, 'shell') }
mkdirSync(feedDir, { recursive: true })
const feed = await makeFeed({ appDir: next, version: '6.0.1', outDir: feedDir, ids: nextIds, skip: ['engine'], urlFor: (n) => n,
  notes: ['Save has its own button on the player bar', 'Quick slip opens as a small card under its button', 'The update self-test was here'] })
writeFileSync(join(feedDir, FEED_NAME), JSON.stringify(feed, null, 2))
rmSync(next, { recursive: true, force: true })
console.log(`Done: ${app} (6.0.0, pieces ${JSON.stringify(ids)}) and ${feedDir} (6.0.1)`)
