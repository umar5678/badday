// Two ways to see what users do in an app: a proxy that sits in front of the backend, and a HAR
// file exported from the network tab of a browser.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Seen } from './infer.ts'

const BODY_CAP = 2_000_000
/** The proxy answers these itself, so a script can drive a recording without a terminal. */
const CONTROL = '/__badday/'

function parse(text: string, type: string | undefined): unknown {
  if (!text) return undefined
  if (type && !/json/i.test(type)) return text.length > 2000 ? undefined : text
  try { return JSON.parse(text) } catch { return text.length > 2000 ? undefined : text }
}

const splitUrl = (url: string): { path: string; query: [string, string][] } => {
  const parsed = new URL(url, 'http://x')
  return { path: parsed.pathname, query: [...parsed.searchParams] }
}

export interface Recorder {
  /** Where the proxy listens. */
  url: string
  /** Starts the recording of the next user. */
  next(actor: string): void
  count(actor?: string): number
  /** Resolves when a script calls POST /__badday/done. */
  done: Promise<void>
  stop(): Promise<Seen[]>
}

/** Starts a proxy that passes every request to the target and keeps a copy of it and of the answer. */
export function startRecorder(target: string, port = 0, firstActor = 'alice'): Promise<Recorder> {
  const upstream = new URL(target)
  const seen: Seen[] = []
  let actor = firstActor
  let finish: () => void = () => {}
  const done = new Promise<void>(resolve => { finish = resolve })

  const server = http.createServer((req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith(CONTROL)) {
      const [command, name] = url.slice(CONTROL.length).split('/')
      if (command === 'next' && name) actor = decodeURIComponent(name)
      if (command === 'done') finish()
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ actor, requests: seen.length }))
      return
    }
    const who = actor
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => { size += chunk.length; chunks.push(chunk) })
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      // The backend must answer in plain bytes, so badday can read the answer.
      const headers = { ...req.headers, host: upstream.host, 'accept-encoding': 'identity' }
      const out = http.request({
        host: upstream.hostname, port: upstream.port || 80, method: req.method,
        path: upstream.pathname.replace(/\/$/, '') + url, headers,
      }, answer => {
        const parts: Buffer[] = []
        let got = 0
        answer.on('data', (chunk: Buffer) => { got += chunk.length; if (got <= BODY_CAP) parts.push(chunk) })
        answer.on('end', () => {
          const flat: Record<string, string> = {}
          for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) flat[name] = Array.isArray(value) ? value.join(', ') : value
          seen.push({
            actor: who, method: req.method ?? 'GET', ...splitUrl(url), headers: flat,
            body: size <= BODY_CAP ? parse(body.toString('utf8'), flat['content-type']) : undefined,
            status: answer.statusCode ?? 0,
            resBody: got <= BODY_CAP ? parse(Buffer.concat(parts).toString('utf8'), String(answer.headers['content-type'] ?? '')) : undefined,
          })
        })
        res.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(res)
      })
      out.on('error', err => {
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' })
        res.end(`badday could not reach ${target}: ${err.message}`)
      })
      out.end(body)
    })
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      resolve({
        url: 'http://localhost:' + (server.address() as AddressInfo).port,
        next: name => { actor = name },
        count: name => name ? seen.filter(s => s.actor === name).length : seen.length,
        done,
        stop: () => new Promise(closed => { server.closeAllConnections(); server.close(() => closed(seen)) }),
      })
    })
  })
}

interface HarEntry {
  request: { method: string; url: string; headers: { name: string; value: string }[]; postData?: { text?: string; mimeType?: string } }
  response: { status: number; content?: { text?: string; mimeType?: string; encoding?: string } }
}

/** The requests of one HAR file that went to one origin, as one user. */
export function readHar(doc: unknown, actor: string, origin: string): Seen[] {
  const entries = (doc as { log?: { entries?: HarEntry[] } })?.log?.entries
  if (!Array.isArray(entries)) throw new Error('the file has no log.entries, so it is not a HAR file')
  const seen: Seen[] = []
  for (const entry of entries) {
    let url: URL
    try { url = new URL(entry.request.url) } catch { continue }
    if (url.origin !== origin) continue
    const headers: Record<string, string> = {}
    for (const { name, value } of entry.request.headers ?? []) headers[name.toLowerCase()] = value
    const content = entry.response.content
    const text = content?.encoding === 'base64' ? Buffer.from(content.text ?? '', 'base64').toString('utf8') : content?.text ?? ''
    seen.push({
      actor, method: entry.request.method, path: url.pathname, query: [...url.searchParams], headers,
      body: parse(entry.request.postData?.text ?? '', entry.request.postData?.mimeType ?? headers['content-type']),
      status: entry.response.status, resBody: parse(text, content?.mimeType),
    })
  }
  return seen
}

/** The origin most requests of a HAR file went to, for a person who named none. */
export function mainOrigin(doc: unknown): string | null {
  const counts = new Map<string, number>()
  for (const entry of (doc as { log?: { entries?: HarEntry[] } })?.log?.entries ?? []) {
    if (!/json/i.test(entry.response?.content?.mimeType ?? '')) continue
    try { const { origin } = new URL(entry.request.url); counts.set(origin, (counts.get(origin) ?? 0) + 1) } catch {}
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}
