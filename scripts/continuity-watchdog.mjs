#!/usr/bin/env node
/**
 * Independent external continuity watchdog (runs on GitHub Actions every 12 hours).
 *
 * Monitors `GET <API_URL>/api/continuity/status`:
 * - If the 30-day dead man's switch is active, opens a labeled GitHub Issue with
 *   data export & self-hosting instructions and optionally posts to Discord.
 * - If `api.virvi.io` becomes completely unreachable (e.g. Railway or DNS outage),
 *   tracks the outage in a GitHub Issue and escalates after `OUTAGE_ESCALATE_HOURS`
 *   (default 24h) with offline recovery & self-hosting instructions + optional Discord alert.
 * - Automatically closes any open watchdog issues when Virvi is healthy again.
 */

import { pathToFileURL } from 'node:url'

export const DEFAULT_API_URL = 'https://api.virvi.io'
export const DEFAULT_WEB_URL = 'https://virvi.io'
export const DEFAULT_REPO = 'virvi-xr/virvi'
export const DEFAULT_OUTAGE_ESCALATE_HOURS = 24
export const LABEL_ALERT = 'continuity-alert'
export const LABEL_OUTAGE = 'continuity-outage'

const OUTAGE_SINCE_RE = /<!--\s*continuity-outage-since:([^>\s]+)\s*-->/
const ESCALATED_RE = /<!--\s*continuity-escalated:(true|false)\s*-->/

export function parseOutageMetadata(body = '') {
  const sinceMatch = OUTAGE_SINCE_RE.exec(body)
  const escalatedMatch = ESCALATED_RE.exec(body)
  const since = sinceMatch ? new Date(sinceMatch[1]) : null
  return {
    since: since && !Number.isNaN(since.getTime()) ? since : null,
    escalated: escalatedMatch?.[1] === 'true',
  }
}

export function shouldEscalateOutage(outageSince, now = new Date(), escalateHours = DEFAULT_OUTAGE_ESCALATE_HOURS) {
  if (!outageSince) return false
  const elapsedHours = (now.getTime() - outageSince.getTime()) / (60 * 60 * 1000)
  return elapsedHours >= escalateHours
}

export function buildContinuityWarningIssue({ daysSinceCheckIn, lastCheckInAt, webUrl = DEFAULT_WEB_URL, repo = DEFAULT_REPO }) {
  const base = webUrl.replace(/\/+$/, '')
  const repoUrl = `https://github.com/${repo}`
  const lastDate = typeof lastCheckInAt === 'string' ? lastCheckInAt.slice(0, 10) : 'unknown'
  return {
    title: `[Continuity Warning] Virvi operator check-in overdue (${daysSinceCheckIn} days) — Export & self-hosting guide`,
    body: [
      `This is an automated notice from the independent Virvi Continuity Watchdog.`,
      ``,
      `No Virvi administrator has checked in for **${daysSinceCheckIn} days** (last recorded check-in: **${lastDate}**).`,
      `Hosted Virvi (**virvi.io**) may be at risk of going unmaintained or offline.`,
      ``,
      `### 1. Export your data immediately`,
      `- Sign in to your dashboard and open **[Account Settings → Export your data](${base}/settings/)**`,
      `- Full export instructions: **[Export your data guide](${base}/docs/dashboard/export-your-data/)**`,
      ``,
      `### 2. Re-host Virvi yourself (open source)`,
      `- Source code: **[${repoUrl}](${repoUrl})**`,
      `- Self-hosting with Docker Compose: **[Self-hosting overview](${base}/docs/self-hosting/overview/)** (also in this repo under \`apps/docs/src/content/docs/self-hosting/\`)`,
      `- Restore & recovery drill: **[Disaster recovery drill](${base}/docs/self-hosting/disaster-recovery-drill/)**`,
      `- Offline archive reader: **[virvi-recover on GitHub Releases](${repoUrl}/releases)**`,
      ``,
      `This issue will close automatically as soon as an administrator checks back in.`,
      `<!-- continuity-escalated:true -->`,
    ].join('\n'),
  }
}

export function buildOutageTrackingIssue({ reason, now, repo = DEFAULT_REPO }) {
  const iso = now.toISOString()
  return {
    title: `[Watchdog] Virvi API unreachable — monitoring`,
    body: [
      `The independent Virvi Continuity Watchdog could not reach the Virvi API status endpoint.`,
      ``,
      `- **First failed check:** ${iso}`,
      `- **Reason:** \`${reason}\``,
      ``,
      `If the API remains unreachable for **${DEFAULT_OUTAGE_ESCALATE_HOURS}+ hours**, this issue will automatically escalate with offline data recovery and self-hosting instructions for **${repo}**.`,
      ``,
      `<!-- continuity-outage-since:${iso} -->`,
      `<!-- continuity-escalated:false -->`,
    ].join('\n'),
  }
}

export function buildOutageEscalatedIssue({ outageSince, hoursDown, reason, repo = DEFAULT_REPO }) {
  const repoUrl = `https://github.com/${repo}`
  const sinceIso = outageSince.toISOString()
  return {
    title: `[Continuity Alert] Virvi API unreachable for ${Math.floor(hoursDown)}+ hours — Offline recovery & self-hosting`,
    body: [
      `The independent Virvi Continuity Watchdog has been unable to reach Virvi's hosted API for **${Math.floor(hoursDown)} hours** (since **${sinceIso}**).`,
      ``,
      `- **Latest error:** \`${reason}\``,
      ``,
      `### What you can do right now`,
      `1. **Inspect existing exports offline:** Download \`virvi-recover\` from **[GitHub Releases](${repoUrl}/releases)** (works with Node 18+, no Virvi server required).`,
      `2. **Self-host Virvi from source:** Follow the Docker Compose & disaster recovery docs right inside this repository:`,
      `   - \`apps/docs/src/content/docs/self-hosting/overview.md\``,
      `   - \`apps/docs/src/content/docs/self-hosting/docker-compose.md\``,
      `   - \`apps/docs/src/content/docs/self-hosting/disaster-recovery-drill.md\``,
      `3. **Check community updates:** [Virvi XR Discord](https://discord.gg/cMAK5YCtSk) and [${repoUrl}](${repoUrl}).`,
      ``,
      `This issue will automatically close once the Virvi API recovers and reports a healthy operator check-in.`,
      ``,
      `<!-- continuity-outage-since:${sinceIso} -->`,
      `<!-- continuity-escalated:true -->`,
    ].join('\n'),
  }
}

export async function probeContinuityEndpoint(apiUrl, fetchImpl = fetch, retryDelayMs = 5_000) {
  const url = `${apiUrl.replace(/\/+$/, '')}/api/continuity/status`
  let lastReason = 'unknown_error'
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchImpl(url, {
        headers: { accept: 'application/json', 'user-agent': 'virvi-continuity-watchdog/1.0' },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) {
        lastReason = `HTTP ${res.status}`
      } else {
        const data = await res.json()
        return { reachable: true, data }
      }
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err)
    }
    if (attempt === 0 && retryDelayMs > 0) {
      await new Promise((r) => setTimeout(r, retryDelayMs))
    }
  }
  return { reachable: false, reason: lastReason }
}

async function ghApi(repo, path, token, init = {}, fetchImpl = fetch) {
  const res = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`GitHub API ${init.method || 'GET'} ${path} failed (${res.status}): ${text.slice(0, 200)}`)
  }
  return res.status === 204 ? null : res.json()
}

async function ensureLabel(repo, name, color, description, token, fetchImpl) {
  try {
    await ghApi(repo, '/labels', token, {
      method: 'POST',
      body: JSON.stringify({ name, color, description }),
    }, fetchImpl)
  } catch (err) {
    if (!String(err).includes('422')) throw err
  }
}

async function postDiscord(webhookUrl, title, description, color, url, fetchImpl = fetch) {
  if (!webhookUrl) return false
  const res = await fetchImpl(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: 'Virvi External Watchdog',
      embeds: [{ title, description, color, url, timestamp: new Date().toISOString() }],
    }),
    signal: AbortSignal.timeout(10_000),
  })
  return res.ok
}

export async function runWatchdog(opts = {}) {
  const apiUrl = opts.apiUrl || process.env.VIRVI_API_URL || DEFAULT_API_URL
  const webUrl = opts.webUrl || process.env.VIRVI_WEB_URL || DEFAULT_WEB_URL
  const repo = opts.repo || process.env.GITHUB_REPOSITORY || DEFAULT_REPO
  const token = opts.token ?? process.env.GITHUB_TOKEN ?? ''
  const discordWebhook = opts.discordWebhook ?? process.env.DISCORD_CONTINUITY_WEBHOOK ?? ''
  const escalateHours = Number(opts.escalateHours ?? process.env.OUTAGE_ESCALATE_HOURS ?? DEFAULT_OUTAGE_ESCALATE_HOURS)
  const now = opts.now || new Date()
  const fetchImpl = opts.fetchImpl || fetch
  const retryDelayMs = opts.retryDelayMs ?? 5_000

  const probe = await probeContinuityEndpoint(apiUrl, fetchImpl, retryDelayMs)
  if (!token) {
    return { action: 'dry_run', probe }
  }

  const openAlerts = await ghApi(repo, `/issues?state=open&labels=${encodeURIComponent(LABEL_ALERT)}&per_page=10`, token, {}, fetchImpl)
  const openOutages = await ghApi(repo, `/issues?state=open&labels=${encodeURIComponent(LABEL_OUTAGE)}&per_page=10`, token, {}, fetchImpl)

  // ── Case 1: API reachable & healthy ──────────────────────────────────────
  if (probe.reachable && !probe.data?.warningActive) {
    const toClose = new Map()
    for (const i of [...openAlerts, ...openOutages]) toClose.set(i.number, i)
    let hadEscalated = false
    for (const issue of toClose.values()) {
      if (parseOutageMetadata(issue.body).escalated) hadEscalated = true
      await ghApi(repo, `/issues/${issue.number}/comments`, token, {
        method: 'POST',
        body: JSON.stringify({
          body: `Resolved — Virvi is online and the operator check-in is current (last check-in: \`${probe.data?.lastCheckInAt ?? 'unknown'}\`). Closing this automated continuity issue.`,
        }),
      }, fetchImpl)
      await ghApi(repo, `/issues/${issue.number}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ state: 'closed' }),
      }, fetchImpl)
    }
    if (hadEscalated && discordWebhook) {
      await postDiscord(
        discordWebhook,
        'Virvi Continuity Watchdog — All Clear',
        `Virvi is online and operator check-in is current (last check-in: ${String(probe.data?.lastCheckInAt ?? '').slice(0, 10)}).`,
        0x10b981,
        `${webUrl.replace(/\/+$/, '')}/status/`,
        fetchImpl,
      )
    }
    return { action: 'healthy', closedCount: toClose.size }
  }

  // ── Case 2: API reachable & 30-day dead man's switch active ──────────────
  if (probe.reachable && probe.data?.warningActive) {
    // Close any outage-only tracking issues since the API is reachable
    for (const issue of openOutages) {
      if (!openAlerts.some((a) => a.number === issue.number)) {
        await ghApi(repo, `/issues/${issue.number}`, token, {
          method: 'PATCH',
          body: JSON.stringify({ state: 'closed' }),
        }, fetchImpl)
      }
    }
    if (openAlerts.length > 0) {
      return { action: 'warning_already_open', issueNumber: openAlerts[0].number }
    }
    await ensureLabel(repo, LABEL_ALERT, 'd97706', 'Automated Virvi continuity warning', token, fetchImpl)
    const draft = buildContinuityWarningIssue({
      daysSinceCheckIn: probe.data.daysSinceCheckIn ?? 30,
      lastCheckInAt: probe.data.lastCheckInAt,
      webUrl,
      repo,
    })
    const created = await ghApi(repo, '/issues', token, {
      method: 'POST',
      body: JSON.stringify({ title: draft.title, body: draft.body, labels: [LABEL_ALERT] }),
    }, fetchImpl)
    if (discordWebhook) {
      await postDiscord(
        discordWebhook,
        draft.title,
        `No Virvi admin check-in for ${probe.data.daysSinceCheckIn ?? 30} days. See GitHub Issue #${created.number} for export and self-hosting instructions.`,
        0xf59e0b,
        created.html_url,
        fetchImpl,
      )
    }
    return { action: 'warning_opened', issueNumber: created.number }
  }

  // ── Case 3: API unreachable ──────────────────────────────────────────────
  const existing = openOutages[0]
  if (!existing) {
    await ensureLabel(repo, LABEL_OUTAGE, 'b91c1c', 'Automated Virvi API outage watchdog', token, fetchImpl)
    const draft = buildOutageTrackingIssue({ reason: probe.reason, now, repo })
    const created = await ghApi(repo, '/issues', token, {
      method: 'POST',
      body: JSON.stringify({ title: draft.title, body: draft.body, labels: [LABEL_OUTAGE] }),
    }, fetchImpl)
    return { action: 'outage_tracking_opened', issueNumber: created.number }
  }

  const meta = parseOutageMetadata(existing.body)
  const outageSince = meta.since ?? new Date(existing.created_at)
  const hoursDown = (now.getTime() - outageSince.getTime()) / (60 * 60 * 1000)

  if (!meta.escalated && shouldEscalateOutage(outageSince, now, escalateHours)) {
    await ensureLabel(repo, LABEL_ALERT, 'd97706', 'Automated Virvi continuity warning', token, fetchImpl)
    const escalated = buildOutageEscalatedIssue({ outageSince, hoursDown, reason: probe.reason, repo })
    await ghApi(repo, `/issues/${existing.number}`, token, {
      method: 'PATCH',
      body: JSON.stringify({
        title: escalated.title,
        body: escalated.body,
        labels: [LABEL_OUTAGE, LABEL_ALERT],
      }),
    }, fetchImpl)
    if (discordWebhook) {
      await postDiscord(
        discordWebhook,
        escalated.title,
        `Virvi's hosted API has been unreachable for ${Math.floor(hoursDown)}+ hours (${probe.reason}). See GitHub Issue #${existing.number} for offline recovery and self-hosting steps.`,
        0xdc2626,
        existing.html_url,
        fetchImpl,
      )
    }
    return { action: 'outage_escalated', issueNumber: existing.number, hoursDown }
  }

  return { action: 'outage_still_monitoring', issueNumber: existing.number, hoursDown, escalated: meta.escalated }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runWatchdog()
    .then((result) => {
      console.log('[continuity-watchdog]', JSON.stringify(result))
    })
    .catch((err) => {
      console.error('[continuity-watchdog] failed:', err)
      process.exit(1)
    })
}
