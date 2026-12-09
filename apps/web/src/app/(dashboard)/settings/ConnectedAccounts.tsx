'use client'

import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { API_URL } from '@/lib/config'
import { safeApiPath } from '@/lib/safe-url'

const DISCORD_ERROR_KEYS: Record<string, MessageKey> = {
  already_linked: 'settings.discordErrAlready',
  access_denied: 'settings.discordErrDenied',
  state_mismatch: 'settings.discordErrExpired',
  link_expired: 'settings.discordErrExpired',
  invalid_link_token: 'settings.discordErrInvalid',
}

export function ConnectedAccounts() {
  const { t } = useI18n()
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
          ? t('settings.discordLinkedUser', { user: discordUser })
          : t('settings.discordLinked'),
      )
    } else if (discordErr) {
      const key = DISCORD_ERROR_KEYS[discordErr]
      setError(key ? t(key) : t('settings.discordErrGeneric', { code: discordErr }))
    }
    if (linked || discordErr) {
      params.delete('discord_linked')
      params.delete('discord_user')
      params.delete('discord_error')
      const qs = params.toString()
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
    }
  }, [t])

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
      setError(err instanceof Error ? err.message : t('settings.discordStartErr'))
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
      setNotice(t('settings.discordUnlinked'))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.discordUnlinkErr'))
    } finally {
      setLinking(false)
    }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-gray-200">{t('settings.connectedTitle')}</h3>
          <p className="mt-1 text-xs text-gray-400">{t('settings.connectedDesc')}</p>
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
        <p className="mt-4 text-xs text-gray-400">{t('settings.connectedLoading')}</p>
      ) : (
        <div className="mt-4 space-y-2.5">
          {/* Discord */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-950/80 px-4 py-3">
            <div>
              <p className="text-sm font-medium text-white">Discord</p>
              {discord ? (
                <p className="text-xs text-emerald-300">
                  {discord.username
                    ? t('settings.discordLinkedAs', { user: discord.username, id: discord.id })
                    : t('settings.discordLinkedId', { id: discord.id })}
                </p>
              ) : (
                <p className="text-xs text-gray-400">
                  {discordEnabled ? t('settings.discordNotLinked') : t('settings.discordNotConfigured')}
                </p>
              )}
            </div>
            {discord ? (
              <div className="flex items-center gap-2">
                <span className="rounded-full border border-emerald-800 bg-emerald-950/60 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                  {t('settings.connected')}
                </span>
                <button
                  type="button"
                  disabled={linking}
                  onClick={handleUnlinkDiscord}
                  className="rounded-md border border-gray-700 bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-gray-300 hover:bg-gray-700 hover:text-white disabled:opacity-50"
                >
                  {t('settings.disconnect')}
                </button>
              </div>
            ) : discordEnabled ? (
              <button
                type="button"
                disabled={linking}
                onClick={handleLinkDiscord}
                className="rounded-md bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {linking ? t('settings.redirectingDiscord') : t('settings.linkDiscord')}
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
                {t('settings.connected')}
              </span>
            </div>
          )}

          {appleLinked && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-950/80 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-white">Apple</p>
                <p className="text-xs text-gray-400">{t('settings.appleConnected')}</p>
              </div>
              <span className="rounded-full border border-emerald-800 bg-emerald-950/60 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                {t('settings.connected')}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
