// Test of the update's installer step (T14.1, src/main/apply.ps1), on small made-up app folders (~10 s, no GPU):
// node build/test-update-apply.mjs
// 1. app, engine and shell pieces swapped; the models move into the new engine; old folders removed; result ok
// 2. a broken download (a new engine without its _internal folder): the models cannot move, so everything done
//    before is put back; the result says why; the download is dropped
// 3. only the window piece (the usual update): the engine and its models are not touched
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const base = join(process.env.TEMP, 'naqie-t14.1-apply')
const script = join(base, 'apply.ps1')
let pass = 0, fail = 0
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`) }
const put = (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text) }
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8').replace(/^\uFEFF/, '') : null)

function setup(pieces) {
  rmSync(base, { recursive: true, force: true })
  mkdirSync(base, { recursive: true })
  writeFileSync(script, '\uFEFF' + readFileSync(join(root, 'src', 'main', 'apply.ps1'), 'utf8'))
  const app = join(base, 'Naqi'), stage = join(base, 'up', 'v2.0.0')
  put(join(app, 'Naqi.exe'), 'exe 1')
  put(join(app, 'locales', 'en-US.pak'), 'pak 1')
  put(join(app, 'resources', 'app', 'package.json'), '{"version":"1.0.0"}')
  put(join(app, 'resources', 'engine', 'NaqiEngine.exe'), 'engine 1')
  put(join(app, 'resources', 'engine', '_internal', 'old.dll'), 'old dll')
  put(join(app, 'resources', 'engine', '_internal', 'models', 'roformer.ckpt'), 'the models')
  put(join(app, 'resources', 'pieces.json'), '{"app":"a1","engine":"e1","shell":"s1"}')
  if (pieces.includes('app')) put(join(stage, 'app', 'package.json'), '{"version":"2.0.0"}')
  if (pieces.includes('engine')) { put(join(stage, 'engine', 'NaqiEngine.exe'), 'engine 2'); put(join(stage, 'engine', '_internal', 'new.dll'), 'new dll') }
  if (pieces.includes('shell')) { put(join(stage, 'shell', 'Naqi.exe'), 'exe 2'); put(join(stage, 'shell', 'locales', 'en-US.pak'), 'pak 2'); put(join(stage, 'shell', 'new.dll'), 'shell new') }
  put(join(stage, 'pieces.json'), `{"app":"${pieces.includes('app') ? 'a2' : 'a1'}","engine":"${pieces.includes('engine') ? 'e2' : 'e1'}","shell":"${pieces.includes('shell') ? 's2' : 's1'}"}`)
  return { app, stage, result: join(base, 'up', 'result.json') }
}
function apply({ app, stage, result }) {
  const t = Date.now()
  writeFileSync(join(base, 'apply.json'), JSON.stringify({ naqiPid: 999999, app, stage, result, version: '2.0.0', relaunch: false }))
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { stdio: 'inherit' })
  return { ms: Date.now() - t, r: JSON.parse(read(result) || '{}') }
}
const r = (app, p) => read(join(app, ...p.split('/')))

// 1. every piece
{
  const s = setup(['app', 'engine', 'shell'])
  const { ms, r: res } = apply(s)
  check('1 result ok', res.ok === true && res.version === '2.0.0', `${ms} ms`)
  check('1 window swapped', r(s.app, 'resources/app/package.json') === '{"version":"2.0.0"}')
  check('1 engine swapped', r(s.app, 'resources/engine/NaqiEngine.exe') === 'engine 2' && r(s.app, 'resources/engine/_internal/new.dll') === 'new dll'
    && !existsSync(join(s.app, 'resources', 'engine', '_internal', 'old.dll')))
  check('1 models moved into the new engine', r(s.app, 'resources/engine/_internal/models/roformer.ckpt') === 'the models')
  check('1 shell files replaced and added', r(s.app, 'Naqi.exe') === 'exe 2' && r(s.app, 'locales/en-US.pak') === 'pak 2' && r(s.app, 'new.dll') === 'shell new')
  check('1 pieces.json updated', r(s.app, 'resources/pieces.json').includes('"e2"'))
  check('1 old folders and the download removed', !existsSync(join(s.app, 'resources', 'app.old')) && !existsSync(join(s.app, 'resources', 'engine.old')) && !existsSync(s.stage))
}

// 2. the models cannot move into the new engine: everything is put back
{
  const s = setup(['app', 'engine', 'shell'])
  rmSync(join(s.stage, 'engine', '_internal'), { recursive: true })
  const res = apply(s).r
  check('2 result says it failed, and why', res.ok === false && !!res.error, res.error)
  check('2 window put back', r(s.app, 'resources/app/package.json') === '{"version":"1.0.0"}')
  check('2 engine and models unchanged', r(s.app, 'resources/engine/NaqiEngine.exe') === 'engine 1' && r(s.app, 'resources/engine/_internal/models/roformer.ckpt') === 'the models')
  check('2 shell unchanged', r(s.app, 'Naqi.exe') === 'exe 1' && r(s.app, 'locales/en-US.pak') === 'pak 1' && !existsSync(join(s.app, 'new.dll')))
  check('2 pieces.json unchanged', r(s.app, 'resources/pieces.json').includes('"e1"'))
  check('2 no .old folders left, the download dropped', !existsSync(join(s.app, 'resources', 'app.old')) && !existsSync(join(s.app, 'resources', 'engine.old')) && !existsSync(s.stage))
}

// 3. the window only
{
  const s = setup(['app'])
  const res = apply(s).r
  check('3 result ok', res.ok === true)
  check('3 window swapped, engine and shell untouched', r(s.app, 'resources/app/package.json') === '{"version":"2.0.0"}'
    && r(s.app, 'resources/engine/NaqiEngine.exe') === 'engine 1' && r(s.app, 'resources/engine/_internal/models/roformer.ckpt') === 'the models' && r(s.app, 'Naqi.exe') === 'exe 1')
}

rmSync(base, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
