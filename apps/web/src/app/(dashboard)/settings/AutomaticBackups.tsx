'use client'
// LIV-248: daily backups of everything the account owns, to a bucket the owner runs (S3, R2, B2, MinIO…).
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { backupStatusLines, type BackupStatus } from '@/lib/account-backups'
import { ConfirmAction } from '@/components/ui'

const EMPTY = { endpoint: '', bucket: '', region: '', prefix: 'virvi', accessKeyId: '', secretAccessKey: '' }
const input = 'mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-100 placeholder:text-gray-600 focus:border-blue-400 focus:outline-none'

export function AutomaticBackups() {
  const { t } = useI18n()
  const api = useApi()
  const { user, scenePass } = useAuth()
  const allowed = !!user && !user.trial && !scenePass
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [form, setForm] = useState(EMPTY)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState<'save' | 'run' | 'stop' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!allowed) return
    api.getBackup().then(setStatus).catch(() => setStatus({ configured: false }))
  }, [allowed]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!allowed) return null
  const edit = () => {
    setError(null)
    setForm(status?.configured
      ? { endpoint: status.endpoint, bucket: status.bucket, region: status.region === 'auto' ? '' : status.region, prefix: status.prefix.replace(/\/$/, ''), accessKeyId: status.accessKeyId, secretAccessKey: '' }
      : EMPTY)
    setEditing(true)
  }
  const act = async (kind: 'save' | 'run' | 'stop', fn: () => Promise<BackupStatus>) => {
    setBusy(kind)
    setError(null)
    try {
      setStatus(await fn())
      if (kind === 'save') setEditing(false)
    } catch (err: any) {
      setError(err?.body?.message ?? t('settings.genericErr'))
    } finally {
      setBusy(null)
    }
  }
  const save = (e: React.FormEvent) => {
    e.preventDefault()
    const { secretAccessKey, ...rest } = form
    void act('save', () => api.saveBackup(secretAccessKey ? form : rest))
  }
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const lines = status ? backupStatusLines(status) : null
  const keepsSecret = !!status?.configured && form.accessKeyId === status.accessKeyId

  return (
    <div id="backups" className="scroll-mt-20 rounded-lg border border-gray-800 bg-gray-900 p-6">
      <h3 className="text-sm font-medium text-gray-300">{t('settings.backupsTitle')}</h3>
      <p className="mt-1 text-sm text-gray-500">
        {t('settings.backupsDesc')}{' '}
        <a href="/docs/dashboard/export-your-data/#automatic-backups" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-gray-300">{t('settings.backupsGuide')}</a>
      </p>

      {status === null ? <p className="mt-4 text-sm text-gray-500">{t('ui.loading')}</p> : !editing && (
        status.configured ? (
          <div className="mt-4 space-y-1 text-sm">
            <p className="text-gray-300">{t('settings.backupsTo')} <span className="font-mono text-xs text-gray-200">{status.bucket}/{status.prefix}</span> {t('settings.backupsAt', { host: new URL(status.endpoint).host })}</p>
            <p className="text-gray-300">{lines?.ok}</p>
            {lines?.problem && <p role="alert" className="text-amber-300">{lines.problem}</p>}
            {lines?.next && <p className="text-gray-500">{lines.next}</p>}
            <div className="flex flex-wrap items-center gap-3 pt-3">
              <button type="button" disabled={!!busy} onClick={() => void act('run', () => api.runBackup())}
                className="rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-gray-500 disabled:opacity-50">
                {busy === 'run' ? t('settings.backupsRunning') : t('settings.backupsRunNow')}
              </button>
              <button type="button" disabled={!!busy} onClick={edit} className="rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-gray-500 disabled:opacity-50">{t('settings.backupsChange')}</button>
              <ConfirmAction prompt={t('settings.backupsStopPrompt')} confirmLabel={t('settings.backupsStopConfirm')}
                onConfirm={() => void act('stop', () => api.stopBackup())} disabled={!!busy}
                className="text-sm text-gray-400 hover:text-red-300 disabled:opacity-50">{t('settings.backupsStop')}</ConfirmAction>
            </div>
          </div>
        ) : (
          <button type="button" onClick={edit} className="mt-4 rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-gray-500">{t('settings.backupsSetup')}</button>
        )
      )}

      {editing && (
        <form onSubmit={save} className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-sm text-gray-300 sm:col-span-2">{t('settings.backupsEndpoint')}
            <input className={input} required value={form.endpoint} onChange={set('endpoint')} placeholder="https://<account>.r2.cloudflarestorage.com" inputMode="url" autoComplete="off" />
          </label>
          <label className="text-sm text-gray-300">{t('settings.backupsBucket')}
            <input className={input} required value={form.bucket} onChange={set('bucket')} placeholder="my-virvi-backups" autoComplete="off" />
          </label>
          <label className="text-sm text-gray-300">{t('settings.backupsRegion')} <span className="text-gray-500">{t('settings.backupsRegionHint')}</span>
            <input className={input} value={form.region} onChange={set('region')} placeholder="us-east-1" autoComplete="off" />
          </label>
          <label className="text-sm text-gray-300 sm:col-span-2">{t('settings.backupsFolder')} <span className="text-gray-500">{t('settings.backupsOptional')}</span>
            <input className={input} value={form.prefix} onChange={set('prefix')} placeholder="virvi" autoComplete="off" />
          </label>
          <label className="text-sm text-gray-300">{t('settings.backupsAccessKey')}
            <input className={input} required value={form.accessKeyId} onChange={set('accessKeyId')} autoComplete="off" spellCheck={false} />
          </label>
          <label className="text-sm text-gray-300">{t('settings.backupsSecretKey')} {keepsSecret && <span className="text-gray-500">{t('settings.backupsSecretHint')}</span>}
            <input className={input} type="password" required={!keepsSecret} value={form.secretAccessKey} onChange={set('secretAccessKey')} autoComplete="new-password" spellCheck={false} />
          </label>
          <p className="text-xs text-gray-500 sm:col-span-2">{t('settings.backupsKeyNote')}</p>
          <div className="flex flex-wrap gap-3 sm:col-span-2">
            <button type="submit" disabled={!!busy} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
              {busy === 'save' ? t('settings.backupsChecking') : t('settings.backupsSaveCheck')}
            </button>
            <button type="button" onClick={() => { setEditing(false); setError(null) }} className="rounded-md bg-gray-800 px-4 py-2 text-sm text-gray-300 hover:bg-gray-700">{t('ui.cancel')}</button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
    </div>
  )
}
