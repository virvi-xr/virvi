'use client'
// Captions for one video in the media library (LIV-42): its tracks, and a form to add one per language.
import { useState } from 'react'
import { CAPTION_LANGUAGES, captionLang } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { safeHttpUrl } from '@/lib/safe-url'
import { CAPTION_ACCEPT, OTHER_LANG, captionErrorMessage, captionFileProblem, captionSummary, defaultCaptionLabel, type CaptionTrackRow } from '@/lib/captions'
import { useI18n } from '@/lib/i18n/context'

export function CaptionsPanel({ assetId, filename, tracks, onChange }: {
  assetId: string
  filename: string
  tracks: CaptionTrackRow[]
  onChange: (tracks: CaptionTrackRow[]) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [choice, setChoice] = useState(CAPTION_LANGUAGES[0].lang)
  const [other, setOther] = useState('')
  const [label, setLabel] = useState(CAPTION_LANGUAGES[0].label)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lang = choice === OTHER_LANG ? captionLang(other) : choice
  const replacing = lang ? tracks.find((tr) => tr.lang === lang) : undefined

  const pick = (v: string) => {
    setChoice(v)
    setLabel(v === OTHER_LANG ? '' : defaultCaptionLabel(v))
  }

  const add = async () => {
    setError(null)
    if (!lang) return setError(t('captions.errNoLang'))
    if (!file) return setError(t('captions.errNoFile'))
    const problem = captionFileProblem(file)
    if (problem) return setError(problem)
    setBusy(true)
    try {
      const { caption } = await api.addCaption(assetId, { lang, label: label.trim() || lang, text: await file.text() })
      onChange([...tracks.filter((tr) => tr.id !== caption.id && tr.lang !== caption.lang), caption])
      setFile(null)
    } catch (err: any) {
      setError(captionErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (tr: CaptionTrackRow) => {
    setError(null)
    try {
      await api.deleteCaption(assetId, tr.id)
      onChange(tracks.filter((x) => x.id !== tr.id))
    } catch (err: any) {
      setError(captionErrorMessage(err))
    }
  }

  const id = `captions-${assetId}`
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3 border-t border-gray-800 px-4 py-3 text-sm">
      <h3 id={`${id}-title`} className="font-medium text-gray-200">{t('captions.title')}</h3>
      <p className="text-gray-400">{t('captions.description')}</p>
      {tracks.length > 0 && (
        <ul className="space-y-1">
          {tracks.map((tr) => {
            const trackHref = safeHttpUrl(tr.url)
            return (
              <li key={tr.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-gray-200">{captionSummary(tr)}</span>
                {trackHref && <a href={trackHref} className="text-blue-300 underline underline-offset-2" target="_blank" rel="noopener noreferrer">{t('captions.fileLink')}</a>}
                <button type="button" onClick={() => remove(tr)} className="rounded px-2 py-1 text-red-400 hover:bg-red-500/10"
                  aria-label={t('captions.removeAria', { label: tr.label, filename })}>{t('captions.remove')}</button>
              </li>
            )
          })}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-gray-400">{t('captions.language')}</span>
          <select value={choice} onChange={(e) => pick(e.target.value)} className="rounded-md border border-gray-800 bg-gray-950 px-2 py-2 text-gray-200">
            {CAPTION_LANGUAGES.map((l) => <option key={l.lang} value={l.lang}>{l.label}</option>)}
            <option value={OTHER_LANG}>{t('captions.anotherLanguage')}</option>
          </select>
        </label>
        {choice === OTHER_LANG && (
          <label className="flex flex-col gap-1">
            <span className="text-gray-400">{t('captions.languageCode')}</span>
            <input value={other} onChange={(e) => setOther(e.target.value)} placeholder={t('captions.languageCodePlaceholder')} className="rounded-md border border-gray-800 bg-gray-950 px-2 py-2 text-gray-200" />
          </label>
        )}
        <label className="flex flex-col gap-1">
          <span className="text-gray-400">{t('captions.nameVisitorsSee')}</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} className="rounded-md border border-gray-800 bg-gray-950 px-2 py-2 text-gray-200" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-gray-400">{t('captions.fileLabel')}</span>
          <input type="file" accept={CAPTION_ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-gray-300" />
        </label>
      </div>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      <button type="button" onClick={add} disabled={busy} className="rounded-md bg-gray-800 px-3 py-2 text-gray-100 hover:bg-gray-700 disabled:opacity-50">
        {busy ? t('captions.adding') : replacing ? t('captions.replace', { label: replacing.label }) : t('captions.add')}
      </button>
    </section>
  )
}
