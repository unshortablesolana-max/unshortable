// UNSHORTABLE HTTP server: JSON API under /api and the built web app. Node 22, no dependencies.
import http from 'node:http'
import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join, normalize, extname, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Fault, must, address } from './core.mjs'
import { quotePolicy } from './quote-policy.mjs'
import { providers } from './providers.mjs'
import { service } from './service.mjs'
import { HEDGES } from './hedges.mjs'
import { VERSION } from './engine.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' }
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

export function createApp({ p, env = process.env, webDir = env.WEB_DIR || join(HERE, '../../web/dist'), clock = () => Date.now(), serviceOptions = {} } = {}) {
  const prov = p ?? providers(env)
  // ORDER_SECRET signs approvals and paper sessions. Set it in production so they survive restarts and work across
  // instances; without it a random secret is used (approvals then expire on restart, which is safe).
  // Real selling stays off unless LIVE_EXECUTION=1, and it needs ORDER_SECRET and STATE_FILE (durable, single instance).
  const wantLive = env.LIVE_EXECUTION === '1' || env.LIVE_EXECUTION === 'true'
  const liveReason = !wantLive
    ? 'Live selling is turned off on this server (paper mode)'
    : !env.ORDER_SECRET
      ? 'Live selling needs ORDER_SECRET to be set on the server'
      : !env.STATE_FILE
        ? 'Live selling needs STATE_FILE so used approvals survive restarts'
        : null
  if (wantLive && liveReason) console.warn(`[unshortable] LIVE_EXECUTION requested but disabled: ${liveReason}`)
  const svc = service(prov, clock, { secret: env.ORDER_SECRET || undefined, fundingConfirmed: env.FUNDING_UNITS_CONFIRMED, liveExecution: wantLive && !liveReason, liveExecutionReason: liveReason, stateFile: env.STATE_FILE || null, ...serviceOptions })
  const hits = new Map()
  // Client IP for rate limits. X-Forwarded-For is only trusted for the number of proxy hops set in TRUST_PROXY
  // (e.g. 1 behind a single load balancer); otherwise the socket address is used, so the header cannot be spoofed.
  const hops = Math.max(0, Math.min(5, Number(env.TRUST_PROXY || 0) | 0))
  const clientIp = (req) => {
    const sock = String(req.socket.remoteAddress || '')
    if (!hops) return sock
    const list = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    return list.length >= hops ? list[list.length - hops] : sock
  }

  const limited = (ip, max = 40) => {
    const now = clock(),
      h = hits.get(ip) ?? { start: now, n: 0 }
    if (now - h.start > 60000) Object.assign(h, { start: now, n: 0 })
    h.n++
    hits.set(ip, h)
    if (hits.size > 10000) hits.clear()
    return h.n > max
  }
  async function body(req, limit = 32768) {
    let size = 0
    const chunks = []
    for await (const c of req) {
      size += c.length
      must(size <= limit, 'TOO_LARGE', 'Request too large', 413)
      chunks.push(c)
    }
    try {
      return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    } catch {
      throw new Fault('BAD_JSON', 'Invalid JSON')
    }
  }

  async function api(req, url) {
    const path = url.pathname
    if (req.method === 'GET' && path === '/api/health') return { ok: true, version: VERSION, time: clock() }
    if (req.method === 'GET' && path === '/api/config')
      return { liveConfigured: Boolean(p?.live || env.JUPITER_API_KEY?.trim()), marketConfigured: Boolean(p || (env.COINGECKO_API_KEY?.trim() && quotePolicy(env).ready)), swap: prov.swap ? { provider: prov.swap.provider, network: prov.swap.network } : null, paperQuoteProfile: quotePolicy(env).paper, version: VERSION, ...svc.info(), hedges: HEDGES.map((h) => ({ symbol: h.symbol, jupiterPerps: !!h.custody })), defaults: { horizonDays: 30, lookbackDays: 180, participation: 0.1, feeBps: 6, maxExitSlippagePct: 10, minEffectivenessPct: 25 } }
    if (req.method === 'GET' && path === '/api/search') return { results: await svc.search(url.searchParams.get('q')) }
    if (req.method === 'GET' && path === '/api/holdings') return { holdings: await svc.holdings(address(url.searchParams.get('owner') || '')) }
    if (req.method === 'GET' && path === '/api/live') {
      must(prov.live, 'CONFIG', 'Live market data is not available on this server', 503)
      return prov.live.snapshot(url.searchParams.get('mint') || null)
    }
    if (req.method === 'GET' && path === '/api/slice/status') return svc.status(url.searchParams.get('signature'))
    must(req.method === 'POST', 'NOT_FOUND', 'Not found', 404)
    if (path === '/api/evidence/verify') return svc.verify(await body(req, 4 * 1024 * 1024))
    const b = await body(req)
    if (path === '/api/analyze') return svc.analyze(b)
    if (path === '/api/mandate/parse') return svc.parse(b)
    if (path === '/api/slice/order') return svc.order(b)
    if (path === '/api/slice/execute') return svc.execute(b)
    if (path === '/api/session/create') return svc.createSession(b)
    if (path === '/api/session/check') return svc.checkSession(b)
    throw new Fault('NOT_FOUND', 'Not found', 404)
  }

  async function serveStatic(res, pathname) {
    const rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '')
    let file = join(webDir, rel)
    if (!file.startsWith(webDir)) file = join(webDir, 'index.html')
    try {
      if (!(await stat(file)).isFile()) throw 0
    } catch {
      if (extname(rel) || rel.startsWith('/assets/')) {
        res.writeHead(404, {'content-type':'text/plain'})
        return res.end('Not found')
      }
      file = join(webDir, 'index.html')
    }
    try {
      const data = await readFile(file)
      const immutable = /\/assets\//.test(file)
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] || 'application/octet-stream',
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      })
      res.end(data)
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('Web app not built. Run: cd web && npm ci && npm run build')
    }
  }

  return http.createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('content-security-policy', CSP)
    res.setHeader('strict-transport-security', 'max-age=31536000')
    let url
    try {
      url = new URL(req.url, 'http://local')
      if (!url.pathname.startsWith('/api/')) {
        if (!['GET','HEAD'].includes(req.method)) {
          res.writeHead(405, {allow:'GET, HEAD'})
          return res.end()
        }
        return await serveStatic(res, url.pathname)
      }
    } catch {
      if (!res.headersSent) res.writeHead(400)
      return res.end('Invalid request')
    }
    const ip = clientIp(req)
    let status = 200,
      out
    try {
      const heavy = url.pathname === '/api/analyze' || url.pathname === '/api/session/create'
      must(!limited(ip + (heavy ? ':h' : ''), heavy ? 20 : 60), 'RATE_LIMITED', 'Too many requests; wait a minute', 429)
      out = await api(req, url)
    } catch (e) {
      status = e instanceof Fault ? e.status : 500
      out = { error: e instanceof Fault ? e.code : 'INTERNAL', message: e instanceof Fault ? e.message : 'Unexpected error' }
      if (!(e instanceof Fault)) console.error(e)
    }
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(out))
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787)
  createApp().listen(port, () => {
    console.log(`UNSHORTABLE on :${port}`)
    // Optional Render check for services without a shell. No public trigger or HTTP report.
    if (process.env.RUN_LIVE_VALIDATION === '1' && process.env.LIVE_EXECUTION === '0') {
      const job = spawn(process.execPath, [join(HERE, '../scripts/validate-live.mjs')], { stdio: 'inherit' })
      job.on('error', () => console.error('Could not start live validation'))
      job.on('exit', code => console.log(code === 0 ? 'Live validation passed' : 'Live validation incomplete. Check provider settings.'))
    }
  })
}
