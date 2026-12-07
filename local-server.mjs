import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { createAnalyticsHandler } from './analytics-worker.mjs'

const HOST = '127.0.0.1'
const MIGRATION = new URL('./migrations/0001_analytics.sql', import.meta.url)
const PAGE = new URL('./index.html', import.meta.url)

export function openAnalyticsDatabase(path) {
  const database = new DatabaseSync(path)
  database.exec(readFileSync(MIGRATION, 'utf8'))

  return {
    prepare(sql) {
      const statement = database.prepare(sql)
      function bind(...params) {
        return {
          bind,
          run() { return { success: true, meta: statement.run(...params) } },
          all() {
            return { success: true, results: statement.all(...params).map(row => ({ ...row })) }
          },
        }
      }
      return bind()
    },
    batch(statements) {
      database.exec('BEGIN')
      try {
        const results = statements.map(statement => statement.all())
        database.exec('COMMIT')
        return results
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
    },
    close() { database.close() },
  }
}

function validatePreviewOrigin(value) {
  if (!value) return undefined
  const url = URL.parse(value)
  if (url?.protocol !== 'http:' || ![HOST, 'localhost', '[::1]'].includes(url.hostname) || value !== url.origin) {
    throw new Error('ANALYTICS_JEWEL_PREVIEW_ORIGIN must be an exact HTTP loopback origin')
  }
  return url.origin
}

function requestBody(incoming) {
  const chunks = incoming.iterator({ destroyOnReturn: false })
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await chunks.next()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel() { return chunks.return() },
  }, { highWaterMark: 0 })
}

function validateRemoteConfig(url, token) {
  if (!url && !token) return undefined
  const endpoint = URL.parse(url)
  if (!endpoint || endpoint.protocol !== 'https:' || endpoint.origin !== url ||
      !endpoint.hostname.endsWith('.workers.dev') || !/^[A-Za-z0-9_-]{24,128}$/.test(token ?? '')) {
    throw new Error('Set a valid Worker HTTPS origin and its dashboard read token')
  }
  return { url: endpoint, token }
}

export async function startLocalServer({
  port = 8787, databasePath = ':memory:', jewelPreviewOrigin, remoteUrl, remoteToken,
} = {}) {
  const preview = validatePreviewOrigin(jewelPreviewOrigin)
  const remote = validateRemoteConfig(remoteUrl, remoteToken)
  const database = openAnalyticsDatabase(databasePath)
  const token = randomBytes(32).toString('base64url')
  const env = { ANALYTICS_DB: database, DASHBOARD_TOKEN: token }
  let origin
  let handler

  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = URL.parse(incoming.url, origin)
      if (incoming.headers.host !== `${HOST}:${server.address().port}` || url?.origin !== origin) {
        outgoing.writeHead(403, { 'Cache-Control': 'no-store' }).end()
        return
      }

      const headers = new Headers(incoming.headers)
      const { method } = incoming
      if (url.pathname === '/api/health' && method === 'GET') {
        outgoing.writeHead(200, {
          'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8',
        }).end(JSON.stringify({ ok: true, service: 'affiliate-analytics', mode: remote ? 'cloud' : 'local' }))
        return
      }
      if ((url.pathname === '/' || url.pathname === '/index.html') && (method === 'GET' || method === 'HEAD')) {
        const html = await readFile(PAGE)
        outgoing.writeHead(200, {
          'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length,
        }).end(method === 'HEAD' ? undefined : html)
        return
      }

      if (url.pathname === '/api/dashboard' && method === 'GET' && headers.get('Sec-Fetch-Site') === 'same-origin' &&
          (!headers.has('Origin') || headers.get('Origin') === origin)) {
        if (remote) {
          const result = await fetch(new URL(url.pathname + url.search, remote.url), {
            headers: { Authorization: `Bearer ${remote.token}` },
            redirect: 'error',
            signal: AbortSignal.timeout(8000),
          })
          outgoing.writeHead(result.status, {
            'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8',
          }).end(Buffer.from(await result.arrayBuffer()))
          return
        }
        headers.set('Authorization', `Bearer ${token}`)
      }
      const body = method === 'GET' || method === 'HEAD' ? undefined : requestBody(incoming)
      if (remote && url.pathname === '/api/events') {
        outgoing.writeHead(405, { 'Cache-Control': 'no-store' }).end()
        return
      }
      const response = await handler(new Request(url, { method, headers, body, duplex: 'half' }), env)
      outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()))
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(500, { 'Cache-Control': 'no-store' })
      outgoing.end()
    } finally {
      incoming.resume()
    }
  })

  server.once('close', () => database.close())
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, HOST, () => {
        server.off('error', reject)
        origin = `http://${HOST}:${server.address().port}`
        handler = createAnalyticsHandler({ dashboardOrigin: origin, jewelPreviewOrigin: preview })
        resolve()
      })
    })
  } catch (error) {
    database.close()
    throw error
  }
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await startLocalServer({
    port: Number(process.env.ANALYTICS_LOCAL_PORT ?? 8787),
    databasePath: process.env.ANALYTICS_LOCAL_DB || ':memory:',
    jewelPreviewOrigin: process.env.ANALYTICS_JEWEL_PREVIEW_ORIGIN,
    remoteUrl: process.env.ANALYTICS_REMOTE_URL,
    remoteToken: process.env.ANALYTICS_REMOTE_READ_TOKEN,
  })
  console.log(`Dashboard running at http://${HOST}:${server.address().port}/`)
}
