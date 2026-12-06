'use client'

import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { API_URL } from '@/lib/config'
import { safeApiPath } from '@/lib/safe-url'

const DISCORD_ERROR_MESSAGES: Record<string, string> = {
  already_linked:
    'That Discord account is already linked to a different Virvi account (often from signing in with Discord earlier). Sign into that other account to disconnect Discord or delete the unused account under Settings, then link it here.',
  access_denied: 'Discord linking was cancelled.',
  state_mismatch: 'Your Discord link session expired. Please try again.',
  link_expired: 'Your Discord link session expired. Please try again.',
  invalid_link_token: 'Invalid Discord link session. Please try again.',
}

export function ConnectedAccounts() {
  const api = useApi()
  const [loading, setLoading] = useState(true)
  const [linking, setLinking] = useState(false)
  const [discord, setDiscord] = useState<{ id: string; username: string | null } | null>(null)
  const [discordEnabled, setDiscordEnabled] = useState(false)
  const [googleEmail, setGoogleEmail] = useState<string | null>(null)
  const [appleLinked, setAppleLinked] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const linked = params.get('discord_linked')
    const discordUser = params.get('discord_user')
    const discordErr = params.get('discord_error')
    if (linked === '1') {
      setNotice(
        discordUser
          ? `Discord account @${discordUser} is now linked to your Virvi account.`
          : 'Discord account linked to your Virvi account.',
      )
    } else if (discordErr) {
      setError(DISCORD_ERROR_MESSAGES[discordErr] ?? `Unable to link Discord (${discordErr}).`)
    }
    if (linked || discordErr) {
      params.delete('discord_linked')
      params.delete('discord_user')
      params.delete('discord_error')
      const qs = params.toString()
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    api
      .getLinkedAccounts()
      .then((data) => {
        if (cancelled) return
        setDiscord(data.discord)
        setDiscordEnabled(data.providers.discord)
        setGoogleEmail(data.google?.email ?? null)
        setAppleLinked(data.apple)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function handleLinkDiscord() {
    setLinking(true)
    setError(null)
    setNotice(null)
    try {
      const { url } = await api.startDiscordLink('/settings')
      window.location.href = `${API_URL}${safeApiPath(url)}`
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Discord OAuth link')
      setLinking(false)
    }
  }

  async function handleUnlinkDiscord() {
    setLinking(true)
    setError(null)
    setNotice(null)
    try {
      await api.unlinkDiscord()
      setDiscord(null)
      setNotice('Discord disconnected from this Virvi account.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect Discord')
    } finally {
      setLinking(false)
    }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-gray-200">Connected Accounts</h3>
          <p className="mt-1 text-xs text-gray-400">
            Link your Discord account via OAuth so you can verify and bind it to your Virvi Proof identity and sign in seamlessly.
          </p>
        </div>
      </div>

      {notice && (
        <p role="status" className="mt-3 rounded-md border border-emerald-700/80 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-md border border-red-700/80 bg-red-950/40 px-3 py-2 text-xs text-red-200">
          {error}
        </p>
      )}

      {loading ? (
        <p className="mt-4 text-xs text-gray-400">Loading connected accounts…</p>
      ) : (
        <div className="mt-4 space-y-2.5">
          {/* Discord */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-950/80 px-4 py-3">
            <div>
              <p className="text-sm font-medium text-white">Discord</p>
              {discord ? (
                <p className="text-xs text-emerald-300">
                  Linked{discord.username ? ` as @${discord.username}` : ''} (ID: {discord.id})
                </p>
              ) : (
                <p className="text-xs text-gray-400">
                  {discordEnabled ? 'Not linked yet' : 'Discord OAuth is not configured on this server'}
                </p>
              )}
            </div>
            {discord ? (
              <div className="flex items-center gap-2">
                <span className="rounded-full border border-emerald-800 bg-emerald-950/60 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                  Connected
                </span>
                <button
                  type="button"
                  disabled={linking}
                  onClick={handleUnlinkDiscord}
                  className="rounded-md border border-gray-700 bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-gray-300 hover:bg-gray-700 hover:text-white disabled:opacity-50"
                >
                  Disconnect
                </button>
              </div>
            ) : discordEnabled ? (
              <button
                type="button"
                disabled={linking}
                onClick={handleLinkDiscord}
                className="rounded-md bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {linking ? 'Redirecting to Discord…' : 'Link Discord Account'}
              </button>
            ) : null}
          </div>

          {googleEmail && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-950/80 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-white">Google</p>
                <p className="text-xs text-gray-400">{googleEmail}</p>
              </div>
              <span className="rounded-full border border-emerald-800 bg-emerald-950/60 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                Connected
              </span>
            </div>
          )}

          {appleLinked && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-950/80 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-white">Apple</p>
                <p className="text-xs text-gray-400">Sign in with Apple connected</p>
              </div>
              <span className="rounded-full border border-emerald-800 bg-emerald-950/60 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                Connected
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
