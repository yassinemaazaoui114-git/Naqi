import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { Readable } from 'node:stream'

// The Naqi website (ROADMAP T12.4): Naqi serves the page itself on 127.0.0.1 (a port the system picks) and opens it in
// the browser. Only that page can use it: "Open in browser" opens /open?ticket=<one-time ticket>, which gives the
// browser a session cookie (HttpOnly, SameSite=Strict) and sends it on to /. Every other request needs that cookie;
// a request for another host name (DNS rebinding) or a POST from another page is refused. The engine's own token
// never leaves this process: the few calls the page needs are passed on to the engine here, nothing else.
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const TICKET_MS = 60000
const MAX_BODY = 16 * 1024
const COOKIE = 'naqi_web'

const same = (a, b) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const isLink = (s) => { try { return ['http:', 'https:'].includes(new URL(s).protocol) } catch { return false } }

export class Web {
  constructor(engine, folder) {
    this.engine = engine
    this.folder = folder       // the built page (out/web)
    this.session = randomBytes(32).toString('hex')
    this.tickets = new Map()   // ticket -> when it stops working
    this.clients = new Set()   // open event streams
    this.port = null
    this.server = null
    engine.on('event', (event, value) => { if (['job', 'stream', 'picture'].includes(event)) this._send(event, value) })
    engine.on('status', (s) => this._send('engine', this._status(s)))
  }

  // Starts the server once; -> the address to open (with a new one-time ticket)
  async address() {
    if (!this.server) {
      this.server = createServer((req, res) => this._handle(req, res).catch(() => this._json(res, { error: 'Naqi could not answer.' }, 500)))
      await new Promise((resolve, reject) => {
        this.server.once('error', reject)
        this.server.listen(0, '127.0.0.1', () => { this.port = this.server.address().port; resolve() })
      })
    }
    const ticket = randomBytes(24).toString('hex')
    this.tickets.set(ticket, Date.now() + TICKET_MS)
    return `http://127.0.0.1:${this.port}/open?ticket=${ticket}`
  }

  _status(s = this.engine.status) {
    return { status: s.status, gpu: s.gpu ? { name: s.gpu.name, device: s.gpu.device } : null, message: s.message || null }
  }

  _send(event, value) {
    const line = `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`
    for (const res of this.clients) res.write(line)
  }

  _json(res, data, code = 200) {
    if (res.headersSent) return res.end()
    const body = JSON.stringify(data)
    res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' })
    res.end(body)
  }

  _refuse(res) {
    const body = '<!doctype html><meta charset="utf-8"><title>Naqi</title><body style="font:15px Segoe UI,sans-serif;padding:40px">' +
      '<p>Open the Naqi website from Naqi: Settings, then <b>Open in browser</b>.</p>'
    res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
    res.end(body)
  }

  async _handle(req, res) {
    if (req.headers.host !== `127.0.0.1:${this.port}`) return this._refuse(res)
    const url = new URL(req.url, `http://127.0.0.1:${this.port}`)
    if (url.pathname === '/open') return this._open(url, res)
    const cookie = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
    if (!same(cookie, this.session)) return this._refuse(res)
    if (req.method === 'POST' && req.headers.origin !== `http://127.0.0.1:${this.port}`) return this._json(res, { error: 'forbidden' }, 403)
    if (url.pathname.startsWith('/api/')) return this._api(req, res, url.pathname.slice(5).split('/'))
    if (url.pathname.startsWith('/media/')) return this._media(req, res, url.pathname.slice(7).split('/'))
    return this._file(res, url.pathname)
  }

  _open(url, res) {
    const ticket = url.searchParams.get('ticket') || ''
    const until = this.tickets.get(ticket)
    this.tickets.delete(ticket)   // works once
    if (!until || until < Date.now()) return this._refuse(res)
    res.writeHead(302, { Location: '/', 'Set-Cookie': `${COOKIE}=${this.session}; HttpOnly; SameSite=Strict; Path=/`, 'Content-Length': 0 })
    res.end()
  }

  _file(res, path) {
    const name = path === '/' ? 'index.html' : decodeURIComponent(path).replace(/^\/+/, '')
    const file = normalize(join(this.folder, name))
    if (!file.startsWith(this.folder + sep) || !existsSync(file) || !statSync(file).isFile()) return this._json(res, { error: 'not found' }, 404)
    res.writeHead(200, { 'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': statSync(file).size,
      'Cache-Control': name === 'index.html' ? 'no-store' : 'max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' })
    createReadStream(file).pipe(res)
  }

  async _body(req) {
    let size = 0
    const parts = []
    for await (const part of req) {
      size += part.length
      if (size > MAX_BODY) throw new Error('too large')
      parts.push(part)
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')
  }

  // The page's calls: GET health, events; POST clean {url}, jobs/<id>/jump {at}, jobs/<id>/cancel, player/<id>, player/<id>/stream
  async _api(req, res, parts) {
    const [what, id, action] = parts
    const num = Number(id)
    try {
      if (req.method === 'GET' && what === 'health' && !id) return this._json(res, this._status())
      if (req.method === 'GET' && what === 'events' && !id) return this._events(req, res)
      if (req.method !== 'POST') return this._json(res, { error: 'not found' }, 404)
      const body = await this._body(req)
      if (what === 'clean' && !id) {
        const link = String(body.url || '').trim()
        if (!isLink(link)) return this._json(res, { error: 'This does not look like a video link. It should start with https://' }, 400)
        if (this.engine.status.status !== 'ready') return this._json(res, { error: 'The engine is not ready yet. Try again in a moment.' }, 503)
        return this._json(res, await this.engine.call('/jobs', { kind: 'play', source: link }))
      }
      if (!Number.isInteger(num) || num < 0) return this._json(res, { error: 'not found' }, 404)
      if (what === 'jobs' && action === 'jump') return this._json(res, await this.engine.call(`/jobs/${num}/jump`, { at: Number(body.at) }))
      if (what === 'jobs' && action === 'cancel') return this._json(res, await this.engine.call(`/jobs/${num}/cancel`, {}))
      if (what === 'player' && !action) return this._json(res, await this.engine.call(`/player/${num}`, {}))
      if (what === 'player' && action === 'stream') return this._json(res, await this.engine.call(`/player/${num}/stream`, {}))
      return this._json(res, { error: 'not found' }, 404)
    } catch (e) {
      const text = /Another cleaning/.test(e.message) ? 'Naqi is cleaning something else right now. Try again when it is done.' : e.message
      return this._json(res, { error: text === 'engine not running' ? 'The engine is not running. Open Naqi.' : text }, 409)
    }
  }

  _events(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
    res.write(`event: engine\ndata: ${JSON.stringify(this._status())}\n\n`)
    this.clients.add(res)
    const alive = setInterval(() => res.write(': alive\n\n'), 15000)
    req.on('close', () => { clearInterval(alive); this.clients.delete(res) })
  }

  // The page's <audio> and <video>: <id>/sound, <id>/original, stream/<id> (byte ranges passed through)
  async _media(req, res, parts) {
    const ok = (parts.length === 2 && /^\d+$/.test(parts[0]) && ['sound', 'original'].includes(parts[1])) ||
      (parts.length === 2 && parts[0] === 'stream' && /^\d+$/.test(parts[1]))
    if (!ok || req.method !== 'GET') return this._json(res, { error: 'not found' }, 404)
    const stop = new AbortController()
    res.on('close', () => stop.abort())   // the browser dropped it (it does on every jump): the engine's request ends too
    try {
      const up = await this.engine.request(`/media/${parts.join('/')}`, { headers: req.headers.range ? { Range: req.headers.range } : {}, signal: stop.signal })
      const headers = {}
      for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (up.headers.get(key)) headers[key] = up.headers.get(key)
      res.writeHead(up.status, headers)
      if (!up.body) return res.end()
      Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res)
    } catch {
      if (!res.headersSent) this._json(res, { error: 'engine not running' }, 503)
      else res.destroy()
    }
  }
}
