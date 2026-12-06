'use client'
// A scene's own code (LIV-256): edit the files, save a version, see its build, look back through versions. Saving
// doesn't change the live scene; previews and deploys come next. The Assistant can write here too.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApi } from '@/lib/api'
import { safeHttpUrl } from '@/lib/safe-url'
import { buildLine, lineDiff, liveLine, newFileName, previewLine, problemText, type CodePreview, type CodeVersion, type SceneCode as Code } from '@/lib/scene-code'

const box = 'rounded-lg border border-gray-800 bg-gray-900'
const field = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

export function SceneCode({ sceneId }: { sceneId: string }) {
  const api = useApi()
  const [code, setCode] = useState<Code | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [file, setFile] = useState('scene.ts')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [versions, setVersions] = useState<CodeVersion[]>([])
  const [viewing, setViewing] = useState<{ version: number; diffs: Array<{ file: string; lines: ReturnType<typeof lineDiff> }> } | null>(null)
  const [preview, setPreview] = useState<{ available: boolean; current: CodePreview | null }>({ available: false, current: null })
  const alive = useRef(true)
  // Set on every mount: React's dev Strict Mode unmounts and remounts once
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const load = useCallback(async () => {
    try {
      const [c, v] = await Promise.all([api.getSceneCode(sceneId), api.getSceneCodeVersions(sceneId)])
      if (!alive.current) return
      setCode(c)
      setDraft(c.files)
      setVersions(v.versions)
      if (!(file in c.files)) setFile('scene.ts')
    } catch (err: any) {
      setError(err?.body?.message ?? "Couldn't load the scene's code.")
    }
  }, [api, sceneId, file])
  useEffect(() => { void load() }, [load])

  // Previews (LIV-256): checked every few seconds while one starts
  const loadPreviews = useCallback(async () => {
    try {
      const r = await api.getSceneCodePreviews(sceneId)
      if (alive.current) setPreview({ available: r.available, current: r.previews[0] ?? null })
    } catch { /* the code still works */ }
  }, [api, sceneId])
  useEffect(() => { void loadPreviews() }, [loadPreviews])
  useEffect(() => {
    if (preview.current?.status !== 'starting') return
    const t = setTimeout(() => { void loadPreviews() }, 4000)
    return () => clearTimeout(t)
  }, [preview, loadPreviews])
  const startPreview = async (v: number) => {
    setError(null)
    try {
      const r = await api.startSceneCodePreview(sceneId, v)
      setPreview((p) => ({ ...p, current: r.preview }))
    } catch (err: any) { setError(err?.body?.message ?? "Couldn't start the preview.") }
  }
  // Which version deploys to Decentraland (LIV-256); an earlier one is the roll back, none the plain runtime
  const setLive = async (v: number | null) => {
    setError(null)
    try {
      const r = await api.setSceneCodeLive(sceneId, v)
      setCode((c) => c && { ...c, live: r.live })
    } catch (err: any) { setError(err?.body?.message ?? "Couldn't change which version deploys.") }
  }
  const endPreview = async () => {
    if (!preview.current) return
    try { await api.endSceneCodePreview(sceneId, preview.current.id) } catch { /* gone already */ }
    setPreview((p) => ({ ...p, current: null }))
  }

  // While the latest build runs, check on it
  useEffect(() => {
    if (code?.build?.status !== 'pending') return
    const t = setTimeout(() => { void load() }, 1500)
    return () => clearTimeout(t)
  }, [code, load])

  const dirty = code ? JSON.stringify(draft) !== JSON.stringify(code.files) : false
  const save = async (files: Record<string, string>, msg: string) => {
    setBusy(true)
    setError(null)
    try {
      await api.saveSceneCode(sceneId, { files, message: msg })
      setMessage('')
      await load()
    } catch (err: any) {
      const problems = err?.body?.problems as Array<{ file: string | null; message: string }> | undefined
      setError(problems?.length ? problems.map((p) => `${p.file ? `${p.file}: ` : ''}${p.message}`).join(' ') : err?.body?.message ?? "Couldn't save.")
    } finally {
      setBusy(false)
    }
  }

  const changesOf = async (v: number) => {
    if (viewing?.version === v) return setViewing(null)
    try {
      const now = (await api.getSceneCodeVersion(sceneId, v)).version.files ?? {}
      const before = v > 1 ? (await api.getSceneCodeVersion(sceneId, v - 1)).version.files ?? {} : {}
      const names = [...new Set([...Object.keys(before), ...Object.keys(now)])].sort()
      setViewing({ version: v, diffs: names.filter((n) => before[n] !== now[n]).map((n) => ({ file: n, lines: lineDiff(before[n] ?? '', now[n] ?? '') })) })
    } catch { setError("Couldn't load that version.") }
  }
  const restore = async (v: number) => {
    try {
      const files = (await api.getSceneCodeVersion(sceneId, v)).version.files
      if (files) await save(files, `Restore version ${v}`)
    } catch { setError("Couldn't restore that version.") }
  }

  if (!code) return <p className="text-sm text-gray-400">{error ?? 'Loading the code…'}</p>
  const names = Object.keys(draft).sort((a, b) => (a === 'scene.ts' ? -1 : b === 'scene.ts' ? 1 : a.localeCompare(b)))
  const build = code.started ? code.build : undefined

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-400">
        Your scene&apos;s own code, for what widgets and rules can&apos;t do: animation, games, scores. <code className="text-gray-300">scene.ts</code> runs once Virvi starts in Decentraland.
        Saving builds it but doesn&apos;t change your live scene; preview and deploy are coming. You can also ask the Assistant to write it.
      </p>

      <div className={`${box} p-3 text-sm`} role="status">
        <span className="text-gray-300">{code.started ? `Version ${code.version}: ` : 'Starter code, not saved yet. '}</span>
        <span className={build?.status === 'failed' ? 'text-amber-300' : build?.status === 'ok' ? 'text-green-300' : 'text-gray-300'}>{buildLine(build)}</span>
        {build?.status === 'failed' && (
          <ul className="mt-2 space-y-1">
            {build.problems.map((p, i) => (
              <li key={i}>
                <button type="button" className="text-left text-amber-200 underline-offset-2 hover:underline" onClick={() => p.file && p.file in draft && setFile(p.file)}>{problemText(p)}</button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={`${box} flex flex-wrap items-center gap-3 p-3 text-sm`}>
        <span className="text-gray-300">{liveLine(code.live)}</span>
        {code.live ? <button type="button" onClick={() => void setLive(null)} className="text-blue-300 hover:text-blue-200">Stop using code</button> : null}
      </div>

      {preview.current && (() => {
        const previewHref = safeHttpUrl(preview.current.link)
        return (
        <div className={`${box} flex flex-wrap items-center gap-3 p-3 text-sm`} role="status">
          <span className="text-gray-200">{previewLine(preview.current)}</span>
          {previewHref && <a href={previewHref} target="_blank" rel="noopener noreferrer" className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700">Open in Decentraland</a>}
          <button type="button" onClick={() => void endPreview()} className="text-gray-300 hover:text-white">End preview</button>
          <span className="w-full text-xs text-gray-400">Only people with the link can visit. It shows your code&apos;s version, not your live scene, and ends on its own after 2 hours.</span>
        </div>
        )
      })()}

      <div className="grid gap-3 md:grid-cols-[12rem_1fr]">
        <div className="space-y-1">
          {names.map((n) => (
            <div key={n} className="flex items-center gap-1">
              <button type="button" aria-pressed={file === n} onClick={() => setFile(n)}
                className={`flex-1 truncate rounded px-2 py-1 text-left font-mono text-sm ${file === n ? 'bg-gray-800 text-white' : 'text-gray-300 hover:bg-gray-800/60'}`}>{n}</button>
              {n !== 'scene.ts' && (
                <button type="button" aria-label={`Remove ${n}`} className="rounded px-1 text-xs text-gray-400 hover:text-red-300"
                  onClick={() => { const next = { ...draft }; delete next[n]; setDraft(next); if (file === n) setFile('scene.ts') }}>Remove</button>
              )}
            </div>
          ))}
          <button type="button" className="mt-1 text-sm text-blue-300 hover:text-blue-200"
            onClick={() => { const n = newFileName(draft); setDraft({ ...draft, [n]: 'export {}\n' }); setFile(n) }}>Add file</button>
        </div>
        <label className="block">
          <span className="sr-only">Code of {file}</span>
          <textarea value={draft[file] ?? ''} spellCheck={false} rows={22}
            onChange={(e) => setDraft({ ...draft, [file]: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== 'Tab' || e.shiftKey) return
              e.preventDefault()
              const t = e.currentTarget
              const { selectionStart: s, selectionEnd: end, value } = t
              const next = `${value.slice(0, s)}  ${value.slice(end)}`
              setDraft({ ...draft, [file]: next })
              requestAnimationFrame(() => { t.selectionStart = t.selectionEnd = s + 2 })
            }}
            className="w-full rounded-lg border border-gray-800 bg-gray-950 p-3 font-mono text-sm leading-relaxed text-gray-100 outline-none focus:border-blue-400" />
          <span className="mt-1 block text-xs text-gray-400">Tab adds two spaces. Press Esc then Tab to move on.</span>
        </label>
      </div>

      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); void save(draft, message.trim() || 'Saved') }}>
        <label className="flex-1">
          <span className="sr-only">What changed</span>
          <input value={message} onChange={(e) => setMessage(e.target.value)} maxLength={300} placeholder="What changed (optional)" className={field} />
        </label>
        <button type="submit" disabled={busy || (!dirty && code.started)} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
          {busy ? 'Saving…' : 'Save and build'}
        </button>
        {dirty && <button type="button" onClick={() => setDraft(code.files)} className="rounded-md border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:border-gray-500">Discard changes</button>}
      </form>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}

      <section aria-labelledby="code-history" className={`${box} p-4`}>
        <h2 id="code-history" className="mb-2 font-semibold">History</h2>
        {versions.length === 0 ? <p className="text-sm text-gray-400">No versions yet.</p> : (
          <ul className="divide-y divide-gray-800 text-sm">
            {versions.map((v) => (
              <li key={v.version} className="py-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium text-gray-200">Version {v.version}</span>
                  <span className="text-gray-300">{v.message}</span>
                  <span className="text-gray-400">{v.authorKind === 'assistant' ? 'by the Assistant' : 'by a person'}, {new Date(v.createdAt).toLocaleString()}</span>
                  <span className={v.build.status === 'failed' ? 'text-amber-300' : 'text-gray-400'}>{buildLine(v.build)}</span>
                  <span className="ml-auto flex gap-3">
                    <button type="button" className="text-blue-300 hover:text-blue-200" aria-expanded={viewing?.version === v.version} onClick={() => void changesOf(v.version)}>
                      {viewing?.version === v.version ? 'Hide changes' : 'Changes'}
                    </button>
                    {v.version !== code.version && <button type="button" className="text-blue-300 hover:text-blue-200" onClick={() => void restore(v.version)}>Restore</button>}
                    {preview.available && v.build.status === 'ok' && <button type="button" className="text-blue-300 hover:text-blue-200" onClick={() => void startPreview(v.version)}>Preview</button>}
                    {v.build.status === 'ok' && v.version !== code.live && <button type="button" className="text-blue-300 hover:text-blue-200" onClick={() => void setLive(v.version)}>Use in Decentraland</button>}
                    {v.version === code.live && <span className="text-green-300">Deploys</span>}
                  </span>
                </div>
                {viewing?.version === v.version && (
                  <div className="mt-2 space-y-3">
                    {viewing.diffs.length === 0 && <p className="text-gray-400">No changes.</p>}
                    {viewing.diffs.map((d) => (
                      <div key={d.file}>
                        <p className="mb-1 font-mono text-xs text-gray-400">{d.file}</p>
                        <pre tabIndex={0} aria-label={`Changes to ${d.file}`} className="max-h-80 overflow-auto rounded bg-gray-950 p-2 font-mono text-xs leading-relaxed">
                          {d.lines.map((l, i) => (
                            <div key={i} className={l.kind === 'add' ? 'bg-green-950 text-green-200' : l.kind === 'remove' ? 'bg-red-950 text-red-200' : 'text-gray-400'}>
                              <span aria-hidden="true">{l.kind === 'add' ? '+ ' : l.kind === 'remove' ? '- ' : '  '}</span>
                              <span className="sr-only">{l.kind === 'add' ? 'Added: ' : l.kind === 'remove' ? 'Removed: ' : ''}</span>
                              {l.text}
                            </div>
                          ))}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
