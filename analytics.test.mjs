import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { test } from 'node:test'
import worker from './analytics-worker.mjs'
import { openAnalyticsDatabase, startLocalServer } from './local-server.mjs'

const JEWEL_ORIGIN = 'https://maxmoneysix-dev.github.io'
const CHARLIE_ORIGIN = 'https://power-station-picker-g3mzmt.freebuff.site'
const TITAN_ORIGIN = 'https://portable-power-picks-9fmxr0.freebuff.site'
const API_URL = 'https://collector.example'
const TOKEN = 'test-only-dashboard-token-0123456789'
const JEWEL_HOME = '/jewel-live-funnel/'
const GUIDE = '/jewel-live-funnel/guides/hydration-and-drinkware.html'

function setup(t) {
  const db = openAnalyticsDatabase(':memory:')
  t.after(() => db.close())
  return { ANALYTICS_DB: db, DASHBOARD_TOKEN: TOKEN }
}

function event(overrides = {}) {
  return { id: randomUUID(), site: 'jewel', type: 'page_view', path: JEWEL_HOME, ...overrides }
}

function post(env, payload, { origin = JEWEL_ORIGIN, type = 'application/json', body } = {}) {
  return worker.fetch(new Request(`${API_URL}/api/events`, {
    method: 'POST',
    headers: { origin, 'content-type': type },
    body: body ?? JSON.stringify(payload),
    duplex: 'half',
  }), env)
}

function dashboard(env, query = 'site=all&minutes=60', headers = {}) {
  return worker.fetch(new Request(`${API_URL}/api/dashboard?${query}`, {
    headers: { origin: JEWEL_ORIGIN, authorization: `Bearer ${TOKEN}`, ...headers },
  }), env)
}

async function insertFixture(env, data, time) {
  await env.ANALYTICS_DB.prepare(`
    INSERT INTO events (site, id, type, path, received_at) VALUES (?, ?, ?, ?, ?)
  `).bind(data.site, data.id, data.type, data.path, time).run()
}

test('records JSON and Beacon events, deduplicates UUIDs per site, and reports safe fields', async t => {
  const env = setup(t)
  const view = event()
  assert.equal((await post(env, view)).status, 204)
  assert.equal((await post(env, { ...view, id: view.id.toUpperCase() })).status, 204)
  assert.equal((await post(env, { ...view, site: 'charlie', path: '/' }, { origin: CHARLIE_ORIGIN })).status, 204)
  const click = await post(env, event({ type: 'outbound_click', path: GUIDE, asin: 'b0d2lzyq2m', placement: 'guide' }), {
    type: 'text/plain;charset=UTF-8',
  })
  assert.equal(click.status, 204)
  assert.equal(click.headers.get('access-control-allow-origin'), JEWEL_ORIGIN)
  for (const type of ['quiz_filter', 'advisor_open', 'advisor_unanswered']) {
    assert.equal((await post(env, event({ type, site: 'titan', path: '/' }), { origin: TITAN_ORIGIN })).status, 204)
  }

  const res = await dashboard(env, 'site=all&minutes=30')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const data = await res.json()
  assert.deepEqual(Object.keys(data), ['updatedAt', 'site', 'minutes', 'totals', 'coverage', 'series', 'topPages', 'recent'])
  assert.equal(new Date(data.updatedAt).toISOString(), data.updatedAt)
  assert.deepEqual(data.totals, { pageViews: 2, outboundClicks: 1, quizFilters: 1, advisorOpens: 1, unanswered: 1 })
  assert.deepEqual(data.coverage.map(item => item.site), ['jewel', 'charlie', 'titan'])
  assert.ok(data.coverage.every(item => new Date(item.lastSeen).toISOString() === item.lastSeen))
  assert.equal(data.series.reduce((total, bucket) => total + bucket.pageViews, 0), 2)
  assert.equal(data.series.reduce((total, bucket) => total + bucket.outboundClicks, 0), 1)
  assert.equal(data.topPages.some(page => page.path === GUIDE && page.outboundClicks === 1), true)
  assert.equal(data.recent.length, 6)
  const recentClick = data.recent.find(item => item.type === 'outbound_click')
  assert.deepEqual(recentClick, {
    site: 'jewel', path: GUIDE, type: 'outbound_click', at: recentClick.at, asin: 'B0D2LZYQ2M', placement: 'guide',
  })
  assert.deepEqual(Object.keys(data.recent.find(item => item.type === 'page_view')), ['site', 'path', 'type', 'at'])
})

test('rejects unknown or mismatched origins, unsafe event fields, and oversized or malformed bodies', async t => {
  const env = setup(t)
  for (const origin of ['https://unrelated.example', 'http://localhost:45918', CHARLIE_ORIGIN, 'null']) {
    const res = await post(env, event(), { origin })
    assert.equal(res.status, 403)
    if (origin !== CHARLIE_ORIGIN) assert.equal(res.headers.has('access-control-allow-origin'), false)
  }
  assert.equal((await worker.fetch(new Request(`${API_URL}/api/events`, { method: 'POST' }), env)).status, 403)
  const invalidEvents = [
    { ip: '127.0.0.1' }, { cookie: 'example' }, { revenue: 10 }, { timestamp: 0 }, { test: true },
    { site: 'demo' }, { type: 'test' }, { id: 'bad' }, { asin: '123' }, { placement: 'raw text' },
    { path: 'https://example.com/secret' }, { path: '/jewel-live-funnel/?email=person@example.com' },
    { path: '/jewel-live-funnel/#private' }, { path: '/jewel-live-funnel/%2Fencoded' },
    { path: '/jewel-live-funnel/../index.html' }, { path: '/jewel-live-funnel/account/private-name' },
    { path: '/affiliate-dashboard/' },
    { asin: 'B0D2LZYQ2M' },
    { type: 'outbound_click' },
    { type: 'outbound_click', asin: 'B0D2LZYQ2M', placement: 'unapproved-field' },
    { type: 'outbound_click', asin: 'B0INVALID1', placement: 'guide' },
  ]
  for (const overrides of invalidEvents) {
    assert.equal((await post(env, event(overrides))).status, 400, JSON.stringify(overrides))
  }
  assert.equal((await post(env, null, { body: '[' })).status, 400)
  assert.equal((await post(env, null, { body: 'null' })).status, 400)
  assert.equal((await post(env, event(), { type: 'application/x-www-form-urlencoded' })).status, 415)
  assert.equal((await post(env, null, { body: 'x'.repeat(4096) })).status, 413)
  const chunks = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(1500))
    controller.enqueue(new Uint8Array(1500))
    controller.close()
  } })
  assert.equal((await post(env, null, { body: chunks })).status, 413)
  assert.deepEqual((await (await dashboard(env)).json()).totals, {
    pageViews: 0, outboundClicks: 0, quizFilters: 0, advisorOpens: 0, unanswered: 0,
  })
})

test('authenticates dashboard reads, validates poll parameters, and restricts preflights', async t => {
  const env = setup(t)
  assert.equal((await dashboard(env, '', { authorization: '' })).status, 401)
  assert.equal((await dashboard(env, '', { authorization: `Bearer ${TOKEN}0` })).status, 401)
  assert.equal((await dashboard({ ...env, DASHBOARD_TOKEN: 'too-short' })).status, 503)
  assert.equal((await dashboard(env, 'site=all&minutes=60', { origin: CHARLIE_ORIGIN })).status, 403)
  for (const query of ['site=demo', 'minutes=1441', 'minutes=030', 'minutes=30&minutes=60', 'site=jewel&token=secret']) {
    assert.equal((await dashboard(env, query)).status, 400)
  }

  function preflight(route, origin, method, headers) {
    return worker.fetch(new Request(`${API_URL}${route}`, { method: 'OPTIONS', headers: {
      origin, 'access-control-request-method': method, 'access-control-request-headers': headers,
    } }), env)
  }
  const collect = await preflight('/api/events', TITAN_ORIGIN, 'POST', 'content-type')
  assert.equal(collect.status, 204)
  assert.equal(collect.headers.get('access-control-allow-origin'), TITAN_ORIGIN)
  assert.equal(collect.headers.get('access-control-allow-methods'), 'POST')
  const read = await preflight('/api/dashboard', JEWEL_ORIGIN, 'GET', 'authorization')
  assert.equal(read.status, 204)
  assert.equal(read.headers.get('access-control-allow-headers'), 'authorization')
  assert.equal((await preflight('/api/dashboard', TITAN_ORIGIN, 'GET', 'authorization')).status, 403)
  assert.equal((await preflight('/api/events', TITAN_ORIGIN, 'GET', 'content-type')).status, 400)
  assert.equal((await preflight('/api/events', TITAN_ORIGIN, 'POST', 'authorization')).status, 400)
})

test('bounds aggregations by time and site, returns coverage across sites, and expires rows after seven days', async t => {
  const env = setup(t)
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  for (let index = 0; index < 35; index += 1) {
    await insertFixture(env, event({ path: `/fixture-${index}` }), now - index * 1000)
  }
  await insertFixture(env, event({ site: 'charlie', path: '/' }), now - 45 * 60000)
  await insertFixture(env, event({ site: 'charlie', path: '/' }), now - day - 1000)
  await insertFixture(env, event({ site: 'titan', path: '/' }), now - 7 * day - 1000)
  await insertFixture(env, event({ site: 'titan', path: '/' }), now - 7 * day)

  const res = await (await dashboard(env, 'site=jewel&minutes=30')).json()
  assert.equal(res.totals.pageViews, 35)
  assert.equal(res.topPages.length, 10)
  assert.equal(res.recent.length, 30)
  assert.ok(res.recent.every(item => item.site === 'jewel'))
  assert.ok(res.recent.every((item, index) => index === 0 || item.at <= res.recent[index - 1].at))
  assert.deepEqual(res.coverage.map(item => item.lastSeen), [now, now - 45 * 60000, now - 7 * day].map(value => new Date(value).toISOString()))
  const thirty = await (await dashboard(env, 'site=charlie&minutes=30')).json()
  const sixty = await (await dashboard(env, 'site=charlie&minutes=60')).json()
  const daily = await (await dashboard(env, 'site=charlie&minutes=1440')).json()
  assert.equal(thirty.totals.pageViews, 0)
  assert.equal(sixty.totals.pageViews, 1)
  assert.equal(daily.totals.pageViews, 1)

  await worker.scheduled({ scheduledTime: now }, env)
  const retained = await env.ANALYTICS_DB.prepare('SELECT received_at FROM events WHERE site = ?').bind('titan').all()
  assert.deepEqual(retained.results, [{ received_at: now - 7 * day }])
})

test('loopback server serves the UI, protects reads by browser origin, and opts in to preview events', async t => {
  const previewOrigin = 'http://localhost:45918'
  const server = await startLocalServer({ port: 0, jewelPreviewOrigin: previewOrigin })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const address = server.address()
  assert.equal(address.address, '127.0.0.1')
  const origin = `http://127.0.0.1:${address.port}`
  const page = await fetch(origin)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /<!doctype html/i)
  const location = `${origin}/api/dashboard?site=all&minutes=60`
  assert.equal((await fetch(location)).status, 401)
  assert.equal((await fetch(location, { headers: { 'sec-fetch-site': 'same-origin', origin: previewOrigin } })).status, 403)
  assert.equal((await fetch(location, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 401)

  const badHostStatus = await new Promise((resolve, reject) => {
    request(`${origin}/`, { headers: { host: 'unrelated.example' } }, res => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject).end()
  })
  assert.equal(badHostStatus, 403)

  const largeBodyStatus = await new Promise((resolve, reject) => {
    const upload = request(origin + '/api/events', {
      method: 'POST', headers: { origin: previewOrigin, 'content-type': 'text/plain' },
    }, res => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject)
    upload.write('x'.repeat(1500))
    upload.end('x'.repeat(1500))
  })
  assert.equal(largeBodyStatus, 413)

  const payload = JSON.stringify(event())
  async function previewCollect(targetOrigin, senderOrigin) {
    return fetch(`${targetOrigin}/api/events`, { method: 'POST', headers: {
      origin: senderOrigin, 'content-type': 'text/plain',
    }, body: payload })
  }
  assert.equal((await previewCollect(origin, 'http://localhost:45919')).status, 403)
  assert.equal((await previewCollect(origin, previewOrigin)).status, 204)
  const res = await fetch(location, { headers: { 'sec-fetch-site': 'same-origin' } })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).totals.pageViews, 1)
  await assert.rejects(startLocalServer({ port: 0, jewelPreviewOrigin: 'https://unrelated.example' }), /loopback/i)
})
