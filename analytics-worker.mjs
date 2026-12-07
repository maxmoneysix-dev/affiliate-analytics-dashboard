const PAGE_ORIGIN = 'https://maxmoneysix-dev.github.io'
const SITE_ORIGINS = {
  jewel: PAGE_ORIGIN,
  charlie: 'https://power-station-picker-g3mzmt.freebuff.site',
  titan: 'https://portable-power-picks-9fmxr0.freebuff.site',
}
const SITES = Object.keys(SITE_ORIGINS)
const TYPES = new Set(['page_view', 'outbound_click', 'quiz_filter', 'advisor_open', 'advisor_unanswered'])
const FIELDS = new Set(['id', 'site', 'type', 'path', 'asin', 'placement'])
const JEWEL_PATHS = new Set([
  '', 'index.html', 'mobile/', 'mobile/index.html',
  'blog/how-to-choose-a-pimple-patch.html',
  'blog/retro-digicam-trend.html',
  'blog/weighted-vest-walking-guide.html',
  'blog/why-insulated-bottles-matter.html',
  'compare/airpods-pro-3-vs-pro-2.html',
  'compare/owala-vs-hydrojug-vs-stanley.html',
  'guides/best-trending-amazon-finds.html',
  'guides/fitness-and-wellness.html',
  'guides/hydration-and-drinkware.html',
  'guides/kitchen-and-home.html',
  'guides/skincare-and-beauty.html',
  'guides/tech-and-electronics.html',
  'guides/toys-and-gifts.html',
  'products/airpods-pro-3.html',
  'products/aquasonic-black-series.html',
  'products/hydrojug-traveler-40oz.html',
  'products/kodak-pixpro-fz55.html',
  'products/mighty-patch-original.html',
  'products/needoh-nice-cube.html',
  'products/ninja-slushi-fs301.html',
  'products/owala-freesip-24oz.html',
  'products/stanley-quencher-40oz.html',
  'products/zelus-weighted-vest.html',
].map(path => `/jewel-live-funnel/${path}`))
const HOME_PATHS = new Set(['/', '/index.html'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const JEWEL_ASINS = new Set([
  'B074PVTPBW', 'B0BZYCJK89', 'B0BQZFVJTB', 'B0CQVWW5QK', 'B07R8DQHZK',
  'B0D2LZYQ2M', 'B07518RBH2', 'B0CP9Z1S51', 'B09ZRN1N3Z', 'B0FQFB8FMG',
])
const JEWEL_PLACEMENTS = new Set(['top-cards', 'quiz-result', 'blog', 'comparison', 'guide', 'mobile', 'product-page'])
const BODY_LIMIT = 2048
const MINUTE = 60_000
const RETENTION = 7 * 24 * 60 * MINUTE
const BUCKET_MINUTES = new Map([[30, 5], [60, 10], [1440, 60]])
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

const COUNT_VIEWS_AND_CLICKS = `
  COUNT(CASE WHEN type = 'page_view' THEN 1 END) AS pageViews,
  COUNT(CASE WHEN type = 'outbound_click' THEN 1 END) AS outboundClicks
`

function response(status, json, origin, headers = {}) {
  const options = {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Vary': 'Origin',
      ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
      ...headers,
    },
  }
  return json === null ? new Response(null, options) : Response.json(json, options)
}

function preflight(request, origin, method, header) {
  const headers = request.headers.get('Access-Control-Request-Headers')
  const requestedHeaders = headers ? headers.toLowerCase().split(',').map(value => value.trim()) : []
  if (request.headers.get('Access-Control-Request-Method') !== method || requestedHeaders.some(value => value !== header)) {
    return response(400, { error: 'invalid_preflight' }, origin)
  }
  return response(204, null, origin, {
    'Access-Control-Allow-Methods': method,
    'Access-Control-Allow-Headers': header,
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers',
  })
}

async function readEvent(request) {
  const contentType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase()
  if (contentType !== 'application/json' && contentType !== 'text/plain') return { status: 415 }
  if (Number(request.headers.get('Content-Length')) > BODY_LIMIT) return { status: 413 }
  if (!request.body) return { status: 400 }

  const reader = request.body.getReader()
  const bytes = new Uint8Array(BODY_LIMIT)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (size + value.byteLength > BODY_LIMIT) {
        void reader.cancel().catch(() => {})
        return { status: 413 }
      }
      bytes.set(value, size)
      size += value.byteLength
    }
    return { data: JSON.parse(decoder.decode(bytes.subarray(0, size))) }
  } catch {
    return { status: 400 }
  } finally {
    reader.releaseLock()
  }
}

function validString(value, pattern) {
  return typeof value === 'string' && pattern.test(value)
}

function validEvent(data) {
  if (!data || typeof data !== 'object' || Object.keys(data).some(field => !FIELDS.has(field))) return false
  if (!SITES.includes(data.site) || !TYPES.has(data.type) || !validString(data.id, UUID)) return false
  const paths = data.site === 'jewel' ? JEWEL_PATHS : HOME_PATHS
  if (!paths.has(data.path)) return false
  if (data.type === 'outbound_click') {
    return data.site === 'jewel' && typeof data.asin === 'string' &&
      JEWEL_ASINS.has(data.asin.toUpperCase()) && JEWEL_PLACEMENTS.has(data.placement)
  }
  return !Object.hasOwn(data, 'asin') && !Object.hasOwn(data, 'placement')
}

async function collect(request, url, db, origin, jewelPreviewOrigin) {
  if (url.search) return response(400, { error: 'invalid_event' }, origin)
  const receivedAt = Date.now()
  const { data, status } = await readEvent(request)
  if (status) return response(status, { error: 'invalid_event' }, origin)
  if (!validEvent(data)) return response(400, { error: 'invalid_event' }, origin)
  if (SITE_ORIGINS[data.site] !== origin && !(data.site === 'jewel' && jewelPreviewOrigin === origin)) {
    return response(403, { error: 'forbidden' }, origin)
  }

  await db.prepare(`
    INSERT OR IGNORE INTO events (site, id, type, path, asin, placement, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).bind(data.site, data.id.toLowerCase(), data.type, data.path, data.asin?.toUpperCase() ?? null,
    data.placement ?? null, receivedAt).run()
  return response(204, null, origin)
}

async function authorized(request, token) {
  const [, provided] = /^Bearer ([^\s]+)$/i.exec(request.headers.get('Authorization') ?? '') ?? []
  if (!provided) return false
  const [actual, expected] = await Promise.all(
    [provided, token].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))),
  )
  if (typeof crypto.subtle.timingSafeEqual === 'function') return crypto.subtle.timingSafeEqual(actual, expected)
  const actualBytes = new Uint8Array(actual)
  const expectedBytes = new Uint8Array(expected)
  let difference = 0
  for (let index = 0; index < actualBytes.length; index += 1) {
    difference |= actualBytes[index] ^ expectedBytes[index]
  }
  return difference === 0
}

function dashboardParameters(params) {
  const site = params.get('site') ?? 'all'
  const window = params.get('minutes') ?? '60'
  const minutes = Number(window)
  if (site !== 'all' && !SITES.includes(site)) return null
  if (String(minutes) !== window || !BUCKET_MINUTES.has(minutes)) return null
  if ([...params.keys()].some(key => (key !== 'site' && key !== 'minutes') || params.getAll(key).length > 1)) return null
  return { site, minutes }
}

async function dashboardData(db, { site, minutes }, now) {
  const cutoff = now - minutes * MINUTE
  const bucketMinutes = BUCKET_MINUTES.get(minutes)
  const bucketSize = bucketMinutes * MINUTE
  const bucketCount = minutes / bucketMinutes
  const window = site === 'all'
    ? { sql: 'received_at BETWEEN ? AND ?', bindings: [cutoff, now] }
    : { sql: 'site = ? AND received_at BETWEEN ? AND ?', bindings: [site, cutoff, now] }

  const [totals, coverage, series, topPages, recent] = await db.batch([
    db.prepare(`
      SELECT ${COUNT_VIEWS_AND_CLICKS},
        COUNT(CASE WHEN type = 'quiz_filter' THEN 1 END) AS quizFilters,
        COUNT(CASE WHEN type = 'advisor_open' THEN 1 END) AS advisorOpens,
        COUNT(CASE WHEN type = 'advisor_unanswered' THEN 1 END) AS unanswered
      FROM events WHERE ${window.sql}
    `).bind(...window.bindings),
    db.prepare(`
      WITH sites(site) AS (VALUES ('jewel'), ('charlie'), ('titan'))
      SELECT sites.site, (
        SELECT received_at FROM events WHERE events.site = sites.site AND received_at <= ?
        ORDER BY received_at DESC LIMIT 1
      ) AS lastSeen FROM sites
    `).bind(now),
    db.prepare(`
      SELECT MIN(CAST((received_at - ?) / ? AS INTEGER), ?) AS bucket, ${COUNT_VIEWS_AND_CLICKS}
      FROM events WHERE ${window.sql} AND type IN ('page_view', 'outbound_click')
      GROUP BY bucket
    `).bind(cutoff, bucketSize, bucketCount - 1, ...window.bindings),
    db.prepare(`
      SELECT site, path, ${COUNT_VIEWS_AND_CLICKS}
      FROM events WHERE ${window.sql} AND type IN ('page_view', 'outbound_click')
      GROUP BY site, path ORDER BY pageViews DESC, outboundClicks DESC, site, path LIMIT 10
    `).bind(...window.bindings),
    db.prepare(`
      SELECT site, path, type, received_at, asin, placement FROM events WHERE ${window.sql}
      ORDER BY received_at DESC, rowid DESC LIMIT 30
    `).bind(...window.bindings),
  ])

  const iso = time => new Date(time).toISOString()
  const coverageBySite = new Map(coverage.results.map(row => [row.site, row.lastSeen]))
  const statsByBucket = new Map(series.results.map(row => [row.bucket, row]))
  return {
    updatedAt: iso(now),
    site,
    minutes,
    totals: totals.results[0],
    coverage: SITES.map(site => {
      const seen = coverageBySite.get(site)
      return { site, lastSeen: seen == null ? null : iso(seen) }
    }),
    series: Array.from({ length: bucketCount }, (_, index) => {
      const counts = statsByBucket.get(index)
      return { at: iso(cutoff + index * bucketSize), pageViews: counts?.pageViews ?? 0, outboundClicks: counts?.outboundClicks ?? 0 }
    }),
    topPages: topPages.results,
    recent: recent.results.map(({ site, path, type, received_at, asin, placement }) => ({
      site, path, type, at: iso(received_at), ...(asin ? { asin } : {}), ...(placement ? { placement } : {}),
    })),
  }
}

export function createAnalyticsHandler({ dashboardOrigin = PAGE_ORIGIN, jewelPreviewOrigin } = {}) {
  const eventOrigins = new Set(Object.values(SITE_ORIGINS))
  if (jewelPreviewOrigin) eventOrigins.add(jewelPreviewOrigin)

  return async function fetch(request, env) {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    const { method } = request
    let cors = null

    try {
      switch (url.pathname) {
        case '/api/events': {
          if (!eventOrigins.has(origin)) return response(403, { error: 'forbidden' })
          cors = origin
          if (method === 'OPTIONS') return preflight(request, cors, 'POST', 'content-type')
          if (method !== 'POST') return response(405, { error: 'method_not_allowed' }, cors, { Allow: 'POST, OPTIONS' })
          return await collect(request, url, env.ANALYTICS_DB, cors, jewelPreviewOrigin)
        }
        case '/api/dashboard': {
          if (origin === dashboardOrigin) cors = origin
          else if (origin !== null || method === 'OPTIONS') return response(403, { error: 'forbidden' })
          if (method === 'OPTIONS') return preflight(request, cors, 'GET', 'authorization')
          if (method !== 'GET') return response(405, { error: 'method_not_allowed' }, cors, { Allow: 'GET, OPTIONS' })
          const token = env.DASHBOARD_TOKEN
          if (typeof token !== 'string' || token.length < 24) return response(503, { error: 'service_unavailable' }, cors)
          if (!await authorized(request, token)) {
            return response(401, { error: 'unauthorized' }, cors, { 'WWW-Authenticate': 'Bearer' })
          }
          const params = dashboardParameters(url.searchParams)
          if (!params) return response(400, { error: 'invalid_parameters' }, cors)
          return response(200, await dashboardData(env.ANALYTICS_DB, params, Date.now()), cors)
        }
        case '/api/health':
          if (method === 'GET') return response(200, { ok: true })
          return response(405, { error: 'method_not_allowed' }, null, { Allow: 'GET' })
        default:
          return response(404, { error: 'not_found' })
      }
    } catch {
      return response(503, { error: 'service_unavailable' }, cors)
    }
  }
}

export default {
  fetch: createAnalyticsHandler(),
  async scheduled({ scheduledTime }, env) {
    await env.ANALYTICS_DB.prepare('DELETE FROM events WHERE received_at < ?').bind(scheduledTime - RETENTION).run()
  },
}
