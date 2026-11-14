// The only place badday talks HTTP. Every request and response passes through here, so the
// record of a check is complete. Each request gets its own connection, which badday opens
// itself. That is what lets a burst put all its requests on the wire in the same tick.
import http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import type { Exchange, Model, Req } from './types.ts'

const SECRET_HEADER = /^(authorization|cookie|x-api-key|proxy-authorization)$/i
const DEFAULT_TIMEOUT_MS = 15_000

/** Keeps the scheme of a credential and drops the secret, because people share reports. */
export function redact(value: string): string {
  const scheme = value.match(/^(Bearer|Basic|Token) /i)
  return scheme ? scheme[1] + ' [redacted]' : '[redacted]'
}

export class Client {
  readonly exchanges: Exchange[] = []
  private readonly model: Model
  private readonly t0 = performance.now()

  constructor(model: Model) { this.model = model }

  send(req: Req): Promise<Exchange> { return this.dispatch(req, null, null) }

  /**
   * Sends every request at the same instant. It opens one connection per request and waits
   * until all of them are up. Only then does it write the requests, in one tick, so no request
   * waits behind another for a socket.
   */
  async burst(reqs: Req[]): Promise<Exchange[]> {
    const sockets = await Promise.all(reqs.map(() => this.open()))
    const at = this.elapsed()
    return Promise.all(reqs.map((req, i) => this.dispatch(req, sockets[i], at)))
  }

  private elapsed(): number { return performance.now() - this.t0 }

  private open(): Promise<net.Socket> {
    const { base } = this.model
    const host = base.hostname.replace(/^\[|\]$/g, '')
    const secure = base.protocol === 'https:'
    const port = Number(base.port) || (secure ? 443 : 80)
    return new Promise((resolve, reject) => {
      const socket = secure
        ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host })
        : net.connect({ host, port })
      socket.setNoDelay(true)
      socket.once('error', reject)
      socket.once(secure ? 'secureConnect' : 'connect', () => { socket.off('error', reject); resolve(socket) })
    })
  }

  private async dispatch(req: Req, ready: net.Socket | null, burstAt: number | null): Promise<Exchange> {
    const actorHeaders = req.actor ? this.model.actors[req.actor]?.headers ?? {} : {}
    const headers: Record<string, string> = { ...actorHeaders, ...req.headers }
    let payload: Buffer | null = null
    if (req.rawBody !== undefined) payload = Buffer.from(req.rawBody)
    else if (req.body !== undefined) {
      payload = Buffer.from(JSON.stringify(req.body))
      if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json'
    }

    const shown: Record<string, string> = {}
    for (const [name, value] of Object.entries(headers)) {
      shown[name] = name in actorHeaders || SECRET_HEADER.test(name) ? redact(value) : value
    }
    const exchange: Exchange = {
      at: burstAt ?? this.elapsed(),
      actor: req.actor ?? null,
      request: {
        method: req.method, path: req.path, headers: shown,
        body: req.rawBody !== undefined ? rawPreview(payload!) : req.body,
      },
      response: null,
      note: req.note,
      quiet: req.quiet,
    }
    this.exchanges.push(exchange)

    let socket: net.Socket
    try { socket = ready ?? await this.open() } catch (err) {
      exchange.error = 'could not connect, ' + (err as Error).message
      return exchange
    }

    const base = this.model.base
    const started = performance.now()
    await new Promise<void>(done => {
      let settled = false
      let answered = false
      const finish = (error?: string) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearTimeout(abortTimer)
        if (error) exchange.error = error
        socket.destroy()
        done()
      }
      // An agent whose only job is to hand over the socket badday already opened. Without it
      // Node opens a connection of its own, and badday loses control of the timing.
      const agent = new http.Agent({ keepAlive: false })
      agent.createConnection = () => socket
      const request = http.request({
        agent,
        host: base.hostname.replace(/^\[|\]$/g, ''),
        port: base.port || undefined,
        method: req.method,
        path: base.pathname.replace(/\/$/, '') + req.path,
        headers: { ...headers, Connection: 'close', ...(payload ? { 'Content-Length': String(payload.length) } : {}) },
      })
      const limit = req.timeoutMs ?? DEFAULT_TIMEOUT_MS
      const timer = setTimeout(() => finish(`no response in ${limit / 1000} s`), limit)
      const abortTimer = req.abortAfterMs === undefined ? undefined
        : setTimeout(() => finish(`badday cut the connection after ${req.abortAfterMs} ms`), req.abortAfterMs)

      request.on('response', res => {
        answered = true
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        // A server that refuses a large body can close the connection while its answer is still
        // on the way. The status and what arrived of the body still count, so a response that
        // breaks off is recorded with what badday has.
        const record = () => {
          if (settled) return
          const text = Buffer.concat(chunks).toString('utf8')
          const flat: Record<string, string> = {}
          for (const [name, value] of Object.entries(res.headers)) {
            if (value !== undefined) flat[name] = Array.isArray(value) ? value.join(', ') : value
          }
          let body: unknown = text
          if (/json/i.test(flat['content-type'] ?? '')) { try { body = JSON.parse(text) } catch {} }
          exchange.response = { status: res.statusCode ?? 0, headers: flat, body, text, ms: performance.now() - started }
          finish()
        }
        res.on('end', record)
        res.on('error', record)
        res.on('close', record)
      })
      // A write can fail because the server answered early and closed. The answer may still be
      // in the socket, so badday waits a moment for it before it gives up.
      request.on('error', err => { if (!answered) setTimeout(() => finish(err.message), 150) })
      request.end(payload ?? undefined)
    })
    return exchange
  }
}

function rawPreview(payload: Buffer): string {
  if (payload.length <= 400) return payload.toString('utf8')
  return payload.subarray(0, 200).toString('utf8') + `\n[${payload.length} bytes in total]`
}
