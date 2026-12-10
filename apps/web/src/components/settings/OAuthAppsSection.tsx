'use client'

import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { Badge, ConfirmAction, Skeleton } from '@/components/ui'
import { OIDC_SCOPES, type OidcScope } from '@/lib/oauth'

type OAuthApp = Awaited<ReturnType<ReturnType<typeof useApi>['getOAuthApps']>>['apps'][number]
type OAuthGrant = Awaited<ReturnType<ReturnType<typeof useApi>['getOAuthGrants']>>['grants'][number]

function parseRedirectUris(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * Developer OAuth Apps ("Sign in with Virvi" OIDC Provider, LIV-307).
 * Allows developers to register confidential or public OIDC clients, manage redirect URIs
 * and allowed identity scopes, rotate client secrets, and copy discovery endpoints.
 */
export function OAuthAppsSection() {
  const { t } = useI18n()
  const api = useApi()
  const [apps, setApps] = useState<OAuthApp[]>([])
  const [discoveryUrl, setDiscoveryUrl] = useState('')
  const [jwksUrl, setJwksUrl] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  // One-time revealed client secret (on create or rotate)
  const [revealedSecret, setRevealedSecret] = useState<{ appName: string; clientId: string; secret: string } | null>(null)

  // Create form state
  const [showCreate, setShowCreate] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [homepageUrl, setHomepageUrl] = useState('')
  const [clientType, setClientType] = useState<'confidential' | 'public'>('confidential')
  const [redirectUrisText, setRedirectUrisText] = useState('')
  const [allowedScopes, setAllowedScopes] = useState<OidcScope[]>(['openid', 'profile', 'proof'])
  const [saving, setSaving] = useState(false)

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editHomepage, setEditHomepage] = useState('')
  const [editRedirects, setEditRedirects] = useState('')
  const [editScopes, setEditScopes] = useState<OidcScope[]>(['openid', 'profile'])

  const load = async () => {
    try {
      const data = await api.getOAuthApps()
      setApps(data.apps)
      setDiscoveryUrl(data.discoveryUrl)
      setJwksUrl(data.jwksUrl)
    } catch (err: any) {
      setError(err?.message ?? t('settings.oauthLoadErr'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const copy = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value)
    setCopiedKey(id)
    setTimeout(() => setCopiedKey((cur) => (cur === id ? null : cur)), 2000)
  }

  const toggleScope = (scope: OidcScope, current: OidcScope[], setter: (v: OidcScope[]) => void) => {
    if (scope === 'openid') return
    if (current.includes(scope)) setter(current.filter((s) => s !== scope))
    else setter(OIDC_SCOPES.filter((s) => s === scope || current.includes(s)))
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    const redirects = parseRedirectUris(redirectUrisText)
    if (!name.trim() || redirects.length === 0) {
      setError(t('settings.oauthValidationErr'))
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.createOAuthApp({
        name: name.trim(),
        description: description.trim() || undefined,
        homepageUrl: homepageUrl.trim() || undefined,
        clientType,
        redirectUris: redirects,
        allowedScopes,
      })
      setApps((prev) => [res.app, ...prev])
      if (res.clientSecret) {
        setRevealedSecret({ appName: res.app.name, clientId: res.app.clientId, secret: res.clientSecret })
      } else {
        setNotice(t('settings.oauthCreatedNotice', { name: res.app.name }))
      }
      setName('')
      setDescription('')
      setHomepageUrl('')
      setClientType('confidential')
      setRedirectUrisText('')
      setAllowedScopes(['openid', 'profile', 'proof'])
      setShowCreate(false)
    } catch (err: any) {
      setError(err?.message ?? t('settings.oauthSaveErr'))
    } finally {
      setSaving(false)
    }
  }

  const startEdit = (app: OAuthApp) => {
    setEditingId(app.id)
    setEditName(app.name)
    setEditDesc(app.description ?? '')
    setEditHomepage(app.homepageUrl ?? '')
    setEditRedirects(app.redirectUris.join('\n'))
    const valid = OIDC_SCOPES.filter((s) => app.allowedScopes.includes(s))
    setEditScopes(valid.includes('openid') ? valid : ['openid', ...valid])
    setError(null)
  }

  const handleUpdate = async (e: React.FormEvent, id: string) => {
    e.preventDefault()
    const redirects = parseRedirectUris(editRedirects)
    if (!editName.trim() || redirects.length === 0) {
      setError(t('settings.oauthValidationErr'))
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.updateOAuthApp(id, {
        name: editName.trim(),
        description: editDesc.trim(),
        homepageUrl: editHomepage.trim(),
        redirectUris: redirects,
        allowedScopes: editScopes,
      })
      setApps((prev) => prev.map((a) => (a.id === id ? res.app : a)))
      setEditingId(null)
      setNotice(t('settings.oauthUpdatedNotice'))
    } catch (err: any) {
      setError(err?.message ?? t('settings.oauthSaveErr'))
    } finally {
      setSaving(false)
    }
  }

  const handleRotateSecret = async (app: OAuthApp) => {
    setError(null)
    setNotice(null)
    try {
      const res = await api.rotateOAuthAppSecret(app.id)
      setApps((prev) => prev.map((a) => (a.id === app.id ? { ...a, clientSecretPrefix: res.clientSecretPrefix } : a)))
      setRevealedSecret({ appName: app.name, clientId: app.clientId, secret: res.clientSecret })
    } catch (err: any) {
      setError(err?.message ?? t('settings.oauthRotateErr'))
    }
  }

  const handleDelete = async (id: string) => {
    setError(null)
    setNotice(null)
    try {
      await api.deleteOAuthApp(id)
      setApps((prev) => prev.filter((a) => a.id !== id))
      if (editingId === id) setEditingId(null)
      setNotice(t('settings.oauthDeletedNotice'))
    } catch (err: any) {
      setError(err?.message ?? t('settings.oauthDeleteErr'))
    }
  }

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{t('settings.oauthTitle')}</h2>
          <p className="mt-1 text-sm text-gray-400">
            {t('settings.oauthDesc')}{' '}
            <a href="/docs/api/sign-in-with-virvi/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">
              {t('settings.oauthDocsLink')}
            </a>
          </p>
        </div>
        <button
          type="button"
          onClick={() => { setShowCreate((v) => !v); setError(null) }}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          {t('settings.oauthRegisterBtn')}
        </button>
      </div>

      {/* Discovery & JWKS quick reference */}
      {discoveryUrl && (
        <div className="mb-4 grid gap-2 rounded-lg border border-gray-800 bg-gray-900/70 p-3 text-xs sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2 rounded bg-gray-950/70 px-3 py-2">
            <div className="min-w-0">
              <span className="block text-[11px] uppercase tracking-wide text-gray-400">{t('settings.oauthDiscoveryLabel')}</span>
              <code className="block truncate font-mono text-gray-200">{discoveryUrl}</code>
            </div>
            <button
              type="button"
              onClick={() => copy('discovery', discoveryUrl)}
              className="shrink-0 rounded bg-gray-800 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-700"
            >
              {copiedKey === 'discovery' ? t('settings.copiedBang') : t('settings.copy')}
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 rounded bg-gray-950/70 px-3 py-2">
            <div className="min-w-0">
              <span className="block text-[11px] uppercase tracking-wide text-gray-400">{t('settings.oauthJwksLabel')}</span>
              <code className="block truncate font-mono text-gray-200">{jwksUrl}</code>
            </div>
            <button
              type="button"
              onClick={() => copy('jwks', jwksUrl)}
              className="shrink-0 rounded bg-gray-800 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-700"
            >
              {copiedKey === 'jwks' ? t('settings.copiedBang') : t('settings.copy')}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mb-4 rounded-md border border-red-800 bg-red-900/40 px-3 py-2 text-sm text-red-300">
          {error}
        </p>
      )}
      {notice && (
        <p className="mb-4 rounded-md border border-emerald-800 bg-emerald-950/50 px-3 py-2 text-sm text-emerald-300">
          {notice}
        </p>
      )}

      {/* One-time secret banner */}
      {revealedSecret && (
        <div className="mb-6 rounded-lg border border-yellow-700 bg-yellow-900/30 p-4">
          <p className="mb-2 text-sm font-medium text-yellow-300">
            {t('settings.oauthSecretShownOnce', { name: revealedSecret.appName })}
          </p>
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <code className="flex-1 break-all rounded-md bg-gray-900 px-3 py-2 font-mono text-xs text-white select-all">
                {revealedSecret.secret}
              </code>
              <button
                type="button"
                onClick={() => copy('secret', revealedSecret.secret)}
                className="shrink-0 rounded-md bg-gray-700 px-4 py-2 text-sm font-medium hover:bg-gray-600"
              >
                {copiedKey === 'secret' ? t('settings.copiedBang') : t('settings.copy')}
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setRevealedSecret(null)}
            className="mt-3 text-xs text-gray-400 hover:text-gray-300"
          >
            {t('ui.dismiss')}
          </button>
        </div>
      )}

      {/* Create form */}
      {showCreate && (
        <form onSubmit={handleCreate} className="mb-6 space-y-4 rounded-lg border border-gray-800 bg-gray-900 p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-300" htmlFor="oauth-app-name">
                {t('settings.oauthNameLabel')}
              </label>
              <input
                id="oauth-app-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('settings.oauthNamePlaceholder')}
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-300" htmlFor="oauth-app-type">
                {t('settings.oauthClientTypeLabel')}
              </label>
              <select
                id="oauth-app-type"
                value={clientType}
                onChange={(e) => setClientType(e.target.value as 'confidential' | 'public')}
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400"
              >
                <option value="confidential">{t('settings.oauthTypeConfidential')}</option>
                <option value="public">{t('settings.oauthTypePublic')}</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-300" htmlFor="oauth-app-desc">
                {t('settings.oauthDescLabel')}
              </label>
              <input
                id="oauth-app-desc"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t('settings.oauthDescPlaceholder')}
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-300" htmlFor="oauth-app-home">
                {t('settings.oauthHomepageLabel')}
              </label>
              <input
                id="oauth-app-home"
                type="url"
                value={homepageUrl}
                onChange={(e) => setHomepageUrl(e.target.value)}
                placeholder="https://example.com"
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-gray-300" htmlFor="oauth-app-redirects">
              {t('settings.oauthRedirectsLabel')}
            </label>
            <textarea
              id="oauth-app-redirects"
              rows={3}
              required
              value={redirectUrisText}
              onChange={(e) => setRedirectUrisText(e.target.value)}
              placeholder={'https://example.com/api/auth/callback/virvi\nhttp://localhost:3000/api/auth/callback/virvi'}
              className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 font-mono text-xs text-white outline-none focus:border-blue-400"
            />
            <p className="mt-1 text-xs text-gray-400">{t('settings.oauthRedirectsHint')}</p>
          </div>

          <fieldset>
            <legend className="mb-1.5 text-xs font-medium text-gray-300">{t('settings.oauthScopesLabel')}</legend>
            <div className="flex flex-wrap gap-3">
              {OIDC_SCOPES.map((scope) => (
                <label key={scope} className="flex items-center gap-1.5 text-sm text-gray-300">
                  <input
                    type="checkbox"
                    checked={allowedScopes.includes(scope)}
                    disabled={scope === 'openid'}
                    onChange={() => toggleScope(scope, allowedScopes, setAllowedScopes)}
                  />
                  <span className="font-mono text-xs">{scope}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="flex gap-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? t('common.saving') : t('settings.create')}
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700"
            >
              {t('ui.cancel')}
            </button>
          </div>
        </form>
      )}

      {/* Registered apps list */}
      {loading ? (
        <Skeleton rows={2} className="h-16" />
      ) : apps.length === 0 ? (
        <p className="rounded-lg border border-gray-800 bg-gray-900/50 p-4 text-sm text-gray-400">
          {t('settings.oauthEmpty')}
        </p>
      ) : (
        <div className="space-y-3">
          {apps.map((app) => (
            <div key={app.id} className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-3">
              {editingId === app.id ? (
                <form onSubmit={(e) => handleUpdate(e, app.id)} className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <input
                      aria-label={t('settings.oauthNameLabel')}
                      type="text"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400"
                    />
                    <input
                      aria-label={t('settings.oauthHomepageLabel')}
                      type="url"
                      value={editHomepage}
                      onChange={(e) => setEditHomepage(e.target.value)}
                      placeholder="https://example.com"
                      className="rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400"
                    />
                  </div>
                  <input
                    aria-label={t('settings.oauthDescLabel')}
                    type="text"
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder={t('settings.oauthDescPlaceholder')}
                    className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400"
                  />
                  <textarea
                    aria-label={t('settings.oauthRedirectsLabel')}
                    rows={3}
                    required
                    value={editRedirects}
                    onChange={(e) => setEditRedirects(e.target.value)}
                    className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white outline-none focus:border-blue-400"
                  />
                  <fieldset>
                    <legend className="mb-1 text-xs font-medium text-gray-300">{t('settings.oauthScopesLabel')}</legend>
                    <div className="flex flex-wrap gap-3">
                      {OIDC_SCOPES.map((scope) => (
                        <label key={scope} className="flex items-center gap-1.5 text-sm text-gray-300">
                          <input
                            type="checkbox"
                            checked={editScopes.includes(scope)}
                            disabled={scope === 'openid'}
                            onChange={() => toggleScope(scope, editScopes, setEditScopes)}
                          />
                          <span className="font-mono text-xs">{scope}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={saving}
                      className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      {saving ? t('common.saving') : t('common.save')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700"
                    >
                      {t('ui.cancel')}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium text-white">{app.name}</p>
                        <Badge tone={app.clientType === 'confidential' ? 'violet' : 'info'}>
                          {app.clientType === 'confidential'
                            ? t('settings.oauthBadgeConfidential')
                            : t('settings.oauthBadgePublic')}
                        </Badge>
                      </div>
                      {app.description && <p className="text-xs text-gray-400">{app.description}</p>}
                      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
                        <span>{t('settings.oauthClientIdLabel')}:</span>
                        <code className="rounded bg-gray-950 px-2 py-0.5 font-mono text-gray-200">{app.clientId}</code>
                        <button
                          type="button"
                          onClick={() => copy(app.clientId, app.clientId)}
                          className="rounded bg-gray-800 px-2 py-0.5 text-[11px] text-gray-200 hover:bg-gray-700"
                        >
                          {copiedKey === app.clientId ? t('settings.copiedBang') : t('settings.copy')}
                        </button>
                        {app.clientSecretPrefix && (
                          <span className="font-mono text-gray-400">
                            {t('settings.oauthSecretPrefixLabel')}: {app.clientSecretPrefix}…
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => startEdit(app)}
                        className="rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700"
                      >
                        {t('settings.oauthEditBtn')}
                      </button>
                      {app.clientType === 'confidential' && (
                        <ConfirmAction
                          prompt={t('settings.oauthRotatePrompt', { name: app.name })}
                          confirmLabel={t('settings.oauthRotateConfirm')}
                          onConfirm={() => handleRotateSecret(app)}
                          className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-amber-300 hover:bg-gray-700"
                        >
                          {t('settings.oauthRotateBtn')}
                        </ConfirmAction>
                      )}
                      <ConfirmAction
                        prompt={t('settings.oauthDeletePrompt', { name: app.name })}
                        confirmLabel={t('settings.delete')}
                        onConfirm={() => handleDelete(app.id)}
                        className="rounded-md border border-red-800 bg-red-900/50 px-3 py-1.5 text-xs text-red-400 hover:bg-red-900"
                      >
                        {t('settings.delete')}
                      </ConfirmAction>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-gray-800 pt-2 text-xs text-gray-400">
                    <span>{t('settings.oauthScopesLabel')}:</span>
                    {app.allowedScopes.map((s) => (
                      <span key={s} className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-[11px] text-gray-200">
                        {s}
                      </span>
                    ))}
                  </div>
                  <div className="text-xs text-gray-400">
                    <span className="mr-1.5">{t('settings.oauthRedirectsLabel')}:</span>
                    <span className="font-mono text-gray-300">{app.redirectUris.join(', ')}</span>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * Connected "Sign in with Virvi" Apps list in Settings → Account (LIV-307).
 * Lets users inspect every third-party app they signed into with Virvi and revoke its access.
 */
export function ConnectedSignInApps() {
  const { t } = useI18n()
  const api = useApi()
  const [grants, setGrants] = useState<OAuthGrant[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api.getOAuthGrants()
      .then((d) => setGrants(d.grants))
      .catch(() => setGrants([]))
      .finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const revoke = async (clientId: string) => {
    setError(null)
    try {
      await api.revokeOAuthGrant(clientId)
      setGrants((prev) => prev.filter((g) => g.clientId !== clientId))
    } catch (err: any) {
      setError(err?.message ?? t('settings.oauthGrantRevokeErr'))
    }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-3">
      <div>
        <h3 className="text-sm font-medium text-white">{t('settings.oauthGrantsTitle')}</h3>
        <p className="mt-0.5 text-xs text-gray-400">{t('settings.oauthGrantsDesc')}</p>
      </div>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {loading ? (
        <Skeleton rows={1} className="h-10" />
      ) : grants.length === 0 ? (
        <p className="text-xs text-gray-500">{t('settings.oauthGrantsEmpty')}</p>
      ) : (
        <div className="space-y-2">
          {grants.map((g) => (
            <div key={g.clientId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-800 bg-gray-950/60 px-3 py-2.5">
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium text-gray-100">{g.appName}</p>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-gray-400">
                  {g.scopes.map((s) => (
                    <span key={s} className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-[11px] text-gray-300">
                      {s}
                    </span>
                  ))}
                  <span className="ml-1">
                    {t('settings.oauthGrantConnected', { date: new Date(g.firstConnectedAt).toLocaleDateString() })}
                  </span>
                </div>
              </div>
              <ConfirmAction
                prompt={t('settings.oauthGrantRevokePrompt', { name: g.appName })}
                confirmLabel={t('settings.oauthGrantRevokeBtn')}
                onConfirm={() => revoke(g.clientId)}
                className="rounded-md border border-red-800 bg-red-900/50 px-3 py-1.5 text-xs text-red-400 hover:bg-red-900"
              >
                {t('settings.oauthGrantRevokeBtn')}
              </ConfirmAction>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
