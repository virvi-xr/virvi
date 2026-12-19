import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildContinuityWarningIssue,
  buildOutageEscalatedIssue,
  buildOutageTrackingIssue,
  LABEL_ALERT,
  LABEL_OUTAGE,
  parseOutageMetadata,
  runWatchdog,
  shouldEscalateOutage,
} from './continuity-watchdog.mjs'

describe('external continuity watchdog', () => {
  it('parses outage metadata markers and computes escalation threshold', () => {
    const start = new Date('2026-12-01T00:00:00.000Z')
    const draft = buildOutageTrackingIssue({ reason: 'ECONNREFUSED', now: start })
    const meta = parseOutageMetadata(draft.body)
    assert.equal(meta.since?.toISOString(), start.toISOString())
    assert.equal(meta.escalated, false)
    assert.equal(shouldEscalateOutage(meta.since, new Date('2026-12-01T12:00:00.000Z'), 24), false)
    assert.equal(shouldEscalateOutage(meta.since, new Date('2026-12-02T00:00:00.000Z'), 24), true)
  })

  it('opens a continuity warning issue and alerts Discord when the 30-day switch is active', async () => {
    const calls = []
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      if (url.endsWith('/api/continuity/status')) {
        return new Response(
          JSON.stringify({ enabled: true, state: 'warning', warningActive: true, daysSinceCheckIn: 31, lastCheckInAt: '2026-11-18T00:00:00.000Z' }),
          { status: 200 },
        )
      }
      if (url.includes('/issues?state=open')) {
        return new Response(JSON.stringify([]), { status: 200 })
      }
      if (url.endsWith('/labels')) {
        return new Response(JSON.stringify({ name: LABEL_ALERT }), { status: 201 })
      }
      if (url.endsWith('/issues') && init.method === 'POST') {
        return new Response(JSON.stringify({ number: 42, html_url: 'https://github.com/virvi-xr/virvi/issues/42' }), { status: 201 })
      }
      if (url === 'https://discord.example/webhook') {
        return new Response(null, { status: 204 })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }

    const res = await runWatchdog({
      apiUrl: 'https://api.virvi.io',
      token: 'ghs_test',
      discordWebhook: 'https://discord.example/webhook',
      fetchImpl,
      retryDelayMs: 0,
    })

    assert.equal(res.action, 'warning_opened')
    assert.equal(res.issueNumber, 42)
    const createdIssue = calls.find((c) => c.url.endsWith('/issues') && c.method === 'POST')
    assert.ok(createdIssue.body.body.includes('/docs/dashboard/export-your-data/'))
    assert.ok(createdIssue.body.body.includes('/docs/self-hosting/overview/'))
    assert.ok(calls.some((c) => c.url === 'https://discord.example/webhook'))
  })

  it('tracks an initial outage quietly and escalates after 24 hours with recovery instructions', async () => {
    const start = new Date('2026-12-01T00:00:00.000Z')
    const later = new Date('2026-12-02T02:00:00.000Z')
    const tracking = buildOutageTrackingIssue({ reason: 'HTTP 503', now: start })

    // Run 1: opens quiet tracking issue without Discord alert
    const calls1 = []
    const fetch1 = async (url, init = {}) => {
      calls1.push({ url, method: init.method || 'GET' })
      if (url.endsWith('/api/continuity/status')) return new Response('down', { status: 503 })
      if (url.includes('/issues?state=open')) return new Response(JSON.stringify([]), { status: 200 })
      if (url.endsWith('/labels')) return new Response('{}', { status: 201 })
      if (url.endsWith('/issues') && init.method === 'POST') {
        return new Response(JSON.stringify({ number: 77, html_url: 'https://github.com/virvi-xr/virvi/issues/77' }), { status: 201 })
      }
      throw new Error(`Unexpected fetch1: ${url}`)
    }
    const r1 = await runWatchdog({
      apiUrl: 'https://api.virvi.io',
      token: 'ghs_test',
      discordWebhook: 'https://discord.example/webhook',
      now: start,
      fetchImpl: fetch1,
      retryDelayMs: 0,
    })
    assert.equal(r1.action, 'outage_tracking_opened')
    assert.equal(calls1.some((c) => c.url === 'https://discord.example/webhook'), false)

    // Run 2 (26 hours later): escalates issue + notifies Discord
    const calls2 = []
    const fetch2 = async (url, init = {}) => {
      calls2.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      if (url.endsWith('/api/continuity/status')) return new Response('down', { status: 503 })
      if (url.includes(`labels=${encodeURIComponent(LABEL_ALERT)}`)) return new Response(JSON.stringify([]), { status: 200 })
      if (url.includes(`labels=${encodeURIComponent(LABEL_OUTAGE)}`)) {
        return new Response(
          JSON.stringify([{ number: 77, body: tracking.body, created_at: start.toISOString(), html_url: 'https://github.com/virvi-xr/virvi/issues/77' }]),
          { status: 200 },
        )
      }
      if (url.endsWith('/labels')) return new Response('{}', { status: 201 })
      if (url.endsWith('/issues/77') && init.method === 'PATCH') return new Response('{}', { status: 200 })
      if (url === 'https://discord.example/webhook') return new Response(null, { status: 204 })
      throw new Error(`Unexpected fetch2: ${url}`)
    }
    const r2 = await runWatchdog({
      apiUrl: 'https://api.virvi.io',
      token: 'ghs_test',
      discordWebhook: 'https://discord.example/webhook',
      now: later,
      fetchImpl: fetch2,
      retryDelayMs: 0,
    })
    assert.equal(r2.action, 'outage_escalated')
    const patch = calls2.find((c) => c.url.endsWith('/issues/77') && c.method === 'PATCH')
    assert.ok(patch.body.body.includes('virvi-recover'))
    assert.ok(patch.body.labels.includes(LABEL_ALERT))
    assert.ok(calls2.some((c) => c.url === 'https://discord.example/webhook'))
  })

  it('closes open continuity issues and sends Discord all-clear once healthy again', async () => {
    const escalated = buildContinuityWarningIssue({
      daysSinceCheckIn: 31,
      lastCheckInAt: '2026-11-18T00:00:00.000Z',
    })
    const calls = []
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      if (url.endsWith('/api/continuity/status')) {
        return new Response(JSON.stringify({ enabled: true, state: 'ok', warningActive: false, lastCheckInAt: '2026-12-19T00:00:00.000Z' }), { status: 200 })
      }
      if (url.includes(`labels=${encodeURIComponent(LABEL_ALERT)}`)) {
        return new Response(JSON.stringify([{ number: 42, body: escalated.body }]), { status: 200 })
      }
      if (url.includes(`labels=${encodeURIComponent(LABEL_OUTAGE)}`)) {
        return new Response(JSON.stringify([]), { status: 200 })
      }
      if (url.endsWith('/issues/42/comments') || url.endsWith('/issues/42')) {
        return new Response('{}', { status: 200 })
      }
      if (url === 'https://discord.example/webhook') return new Response(null, { status: 204 })
      throw new Error(`Unexpected fetch: ${url}`)
    }
    const res = await runWatchdog({
      apiUrl: 'https://api.virvi.io',
      token: 'ghs_test',
      discordWebhook: 'https://discord.example/webhook',
      fetchImpl,
      retryDelayMs: 0,
    })
    assert.equal(res.action, 'healthy')
    assert.equal(res.closedCount, 1)
    assert.ok(calls.some((c) => c.url.endsWith('/issues/42') && c.body?.state === 'closed'))
    assert.ok(calls.some((c) => c.url === 'https://discord.example/webhook'))
  })

  it('includes self-hosting docs and offline recovery links in escalated outage body', () => {
    const out = buildOutageEscalatedIssue({
      outageSince: new Date('2026-12-01T00:00:00.000Z'),
      hoursDown: 26,
      reason: 'ENOTFOUND',
    })
    assert.ok(out.body.includes('apps/docs/src/content/docs/self-hosting/docker-compose.md'))
    assert.ok(out.body.includes('virvi-recover'))
  })
})
