'use client'
// LIV-248: daily backups of everything the account owns, to a bucket the owner runs (S3, R2, B2, MinIO…).
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { backupStatusLines, type BackupStatus } from '@/lib/account-backups'
import { ConfirmAction } from '@/components/ui'

const EMPTY = { endpoint: '', bucket: '', region: '', prefix: 'virvi', accessKeyId: '', secretAccessKey: '' }
const input = 'mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-100 placeholder:text-gray-600 focus:border-blue-400 focus:outline-none'

export function AutomaticBackups() {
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
      setError(err?.body?.message ?? "That didn't work. Try again in a moment.")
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
      <h3 className="text-sm font-medium text-gray-300">Automatic backups</h3>
      <p className="mt-1 text-sm text-gray-500">
        Every day, Virvi puts a copy of your export in storage you own: an Amazon S3, Cloudflare R2, Backblaze B2 or other
        S3-compatible bucket. Each one is a new, dated file, so if Virvi is ever unavailable you still have your scenes, events
        and BEAT attendance.{' '}
        <a href="/docs/dashboard/export-your-data/#automatic-backups" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-gray-300">How to set up a bucket</a>
      </p>

      {status === null ? <p className="mt-4 text-sm text-gray-500">Loading…</p> : !editing && (
        status.configured ? (
          <div className="mt-4 space-y-1 text-sm">
            <p className="text-gray-300">To <span className="font-mono text-xs text-gray-200">{status.bucket}/{status.prefix}</span> at {new URL(status.endpoint).host}</p>
            <p className="text-gray-300">{lines?.ok}</p>
            {lines?.problem && <p role="alert" className="text-amber-300">{lines.problem}</p>}
            {lines?.next && <p className="text-gray-500">{lines.next}</p>}
            <div className="flex flex-wrap items-center gap-3 pt-3">
              <button type="button" disabled={!!busy} onClick={() => void act('run', () => api.runBackup())}
                className="rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-gray-500 disabled:opacity-50">
                {busy === 'run' ? 'Backing up…' : 'Back up now'}
              </button>
              <button type="button" disabled={!!busy} onClick={edit} className="rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-gray-500 disabled:opacity-50">Change</button>
              <ConfirmAction prompt="Stop backups and forget the key? Backups already in your bucket stay there." confirmLabel="Stop backups"
                onConfirm={() => void act('stop', () => api.stopBackup())} disabled={!!busy}
                className="text-sm text-gray-400 hover:text-red-300 disabled:opacity-50">Stop</ConfirmAction>
            </div>
          </div>
        ) : (
          <button type="button" onClick={edit} className="mt-4 rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-gray-500">Set up backups</button>
        )
      )}

      {editing && (
        <form onSubmit={save} className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-sm text-gray-300 sm:col-span-2">Storage address
            <input className={input} required value={form.endpoint} onChange={set('endpoint')} placeholder="https://<account>.r2.cloudflarestorage.com" inputMode="url" autoComplete="off" />
          </label>
          <label className="text-sm text-gray-300">Bucket
            <input className={input} required value={form.bucket} onChange={set('bucket')} placeholder="my-virvi-backups" autoComplete="off" />
          </label>
          <label className="text-sm text-gray-300">Region <span className="text-gray-500">(empty for R2)</span>
            <input className={input} value={form.region} onChange={set('region')} placeholder="us-east-1" autoComplete="off" />
          </label>
          <label className="text-sm text-gray-300 sm:col-span-2">Folder in the bucket <span className="text-gray-500">(optional)</span>
            <input className={input} value={form.prefix} onChange={set('prefix')} placeholder="virvi" autoComplete="off" />
          </label>
          <label className="text-sm text-gray-300">Access key ID
            <input className={input} required value={form.accessKeyId} onChange={set('accessKeyId')} autoComplete="off" spellCheck={false} />
          </label>
          <label className="text-sm text-gray-300">Secret access key {keepsSecret && <span className="text-gray-500">(empty keeps the saved one)</span>}
            <input className={input} type="password" required={!keepsSecret} value={form.secretAccessKey} onChange={set('secretAccessKey')} autoComplete="new-password" spellCheck={false} />
          </label>
          <p className="text-xs text-gray-500 sm:col-span-2">
            Use a key that may only put files in this one bucket: Virvi never reads, lists or deletes anything there. Virvi checks it
            can write before saving, by leaving a small virvi-backup-check.txt in the folder.
          </p>
          <div className="flex flex-wrap gap-3 sm:col-span-2">
            <button type="submit" disabled={!!busy} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
              {busy === 'save' ? 'Checking the bucket…' : 'Save and check'}
            </button>
            <button type="button" onClick={() => { setEditing(false); setError(null) }} className="rounded-md bg-gray-800 px-4 py-2 text-sm text-gray-300 hover:bg-gray-700">Cancel</button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
    </div>
  )
}
