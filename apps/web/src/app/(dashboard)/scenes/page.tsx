'use client'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useState, Suspense } from 'react'
import Link from 'next/link'
import SceneEditorPage from './[sceneId]/client'
import { ArrowUpRightIcon, CheckIcon, CopyIcon, GridIcon, ListIcon, PlusIcon, ScenesIcon, TrashIcon, UploadIcon } from '@/components/icons'
import { GettingStarted } from '@/components/GettingStarted'
import { DeleteSceneDialog } from '@/components/scenes/DeleteSceneDialog'
import { RecentlyDeleted } from '@/components/scenes/RecentlyDeleted'
import { deletedToast, restoredNote, type DeletedScene } from '@/lib/scene-delete'
import { wizardErrorMessage } from '@/lib/wizard/run'
import { EmptyState, InlineDescription, PageHeader, SearchField, useStoredView, ViewToggle, Skeleton } from '@/components/ui'
import { filterScenes, placeholderHues, shortId } from '@/lib/scenes'
import { countLabel } from '@/lib/format'
import { sceneListActions, TRIAL_SCENE_NOTE } from '@/lib/trial-scene'

type Scene = { id: string; name: string; description?: string | null; thumbnailUrl?: string | null; relationship?: string; canDelete?: boolean; orgName?: string }
const RELATIONSHIP_KEY: Record<string, MessageKey> = {
  cohost: 'scenesPage.roleCohost',
  editor: 'scenesPage.roleEditor',
  viewer: 'scenesPage.roleViewer',
  org_admin: 'scenesPage.roleOrg',
}
const VIEW_KEY = 'virvi.scenes.view'
/** PrimaryButton's look, on a link to the New Scene Wizard. */
const NEW_SCENE_CLASS = 'clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-hover'
/** The secondary buttons' look, on a link to Import. */
const IMPORT_CLASS = 'inline-flex items-center gap-1.5 rounded-md bg-gray-800 px-4 py-2.5 text-sm hover:bg-gray-700'
/** Only owners and co-hosts can change a scene's details. */
const canDescribe = (s: Scene) => !s.relationship || s.relationship === 'owner' || s.relationship === 'cohost'
/** Delete is offered where the server says the caller may delete: their own scenes, and their organizations' as an owner or admin. */
const canDelete = (s: Scene) => s.canDelete ?? (!s.relationship || s.relationship === 'owner')
/** An org admin sees the org's scenes to delete them; opening one needs a role of their own. */
const canOpen = (s: Scene) => s.relationship !== 'org_admin'

type Toast = { text: string; restoreId?: string }

export default function ScenesPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <ScenesContent />
    </Suspense>
  )
}

function ScenesContent() {
  const { token, user } = useAuth()
  const { t } = useI18n()
  const trial = !!user?.trial
  const actions = sceneListActions(trial)
  const api = useApi()
  const searchParams = useSearchParams()
  const router = useRouter()
  const selectedSceneId = searchParams.get('id')
  const justDeleted = searchParams.get('deleted')
  const [scenes, setScenes] = useState<Scene[]>([])
  const [deleted, setDeleted] = useState<DeletedScene[]>([])
  const [deleting, setDeleting] = useState<string | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [loading, setLoading] = useState(true)
  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState('')
  const [query, setQuery] = useState('')
  const [view, chooseView] = useStoredView(VIEW_KEY, ['grid', 'list'], 'grid')

  const loadDeleted = () => api.getDeletedScenes().then(d => { setDeleted(d.scenes); return d.scenes }, () => deleted)
  const reload = () => {
    api.getScenes().then(data => setScenes(data.scenes)).catch(() => {})
    return loadDeleted()
  }

  useEffect(() => {
    if (!token) return
    api.getScenes().then(data => { setScenes(data.scenes); setLoading(false) }).catch(() => setLoading(false))
    loadDeleted()
  }, [token])

  // Sent here by the scene's Settings after a delete: say so, with Restore
  useEffect(() => {
    if (!token || !justDeleted || selectedSceneId) return
    loadDeleted().then(list => {
      const s = list.find(d => d.id === justDeleted)
      if (s) setToast({ text: deletedToast(s.name), restoreId: s.id })
    })
    router.replace('/scenes')
  }, [token, justDeleted])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 12_000)
    return () => clearTimeout(t)
  }, [toast])

  const afterDelete = (id: string, name: string) => {
    setDeleting(null)
    setScenes(prev => prev.filter(s => s.id !== id))
    setToast({ text: deletedToast(name), restoreId: id })
    loadDeleted()
  }

  const restore = async (id: string) => {
    try {
      const { scene, notRestored } = await api.restoreScene(id)
      setToast({ text: restoredNote(scene.name, notRestored) })
    } catch (err) {
      setToast({ text: wizardErrorMessage(err) })
    }
    reload()
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newName.trim()) return
    const { scene } = await api.createScene(newName.trim())
    setScenes(prev => [scene, ...prev])
    setNewName('')
    setShowCreate(false)
  }

  const saveDescription = async (id: string, description: string) => {
    const { scene } = await api.updateScene(id, { description })
    setScenes(prev => prev.map(s => (s.id === id ? { ...s, description: scene.description } : s)))
  }

  // Show scene editor when ?id= is present
  if (selectedSceneId) {
    return (
      <div className="mx-auto max-w-7xl">
        <SceneEditorPage />
      </div>
    )
  }

  const shown = filterScenes(scenes, query)
  const onDelete = (id: string) => setDeleting(id)

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        crumbs={[t('eventsPage.crumbWorkspace'), t('scenesPage.title')]}
        title={t('scenesPage.title')}
        count={loading ? undefined : countLabel(scenes.length)}
        subtitle={t('scenesPage.subtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {actions.includes('blank') && (
              <button type="button" onClick={() => setShowCreate(!showCreate)} className="rounded-md bg-gray-800 px-4 py-2.5 text-sm hover:bg-gray-700">{t('scenesPage.blankSceneBtn')}</button>
            )}
            <Link href="/import" className={IMPORT_CLASS}><UploadIcon size={16} /> {t('scenesPage.importSceneBtn')}</Link>
            <Link href="/scenes/new" className={NEW_SCENE_CLASS}><PlusIcon size={16} /> {t('scenesPage.newSceneBtn')}</Link>
          </div>
        }
      />

      <GettingStarted />

      {showCreate && actions.includes('blank') && (
        <form onSubmit={handleCreate} className="mb-6 flex flex-wrap gap-2 rounded-lg border border-gray-800 bg-gray-900 p-3">
          <input aria-label={t('scenesPage.blankNamePlaceholder')} type="text" value={newName} onChange={e => setNewName(e.target.value)}
            placeholder={t('scenesPage.blankNamePlaceholder')} autoFocus
            className="min-w-48 flex-1 rounded-md border border-gray-800 bg-gray-950 px-4 py-2 text-white outline-none focus:border-blue-400" />
          <button type="submit" className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-700">{t('scenesPage.createBtn')}</button>
          <button type="button" onClick={() => setShowCreate(false)} className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700">{t('common.cancel')}</button>
        </form>
      )}

      {!loading && scenes.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <SearchField value={query} onChange={setQuery} placeholder={t('scenesPage.searchPlaceholder')} label={t('scenesPage.searchLabel')} />
          <div className="ml-auto flex items-center gap-3">
            <span className="text-sm text-gray-400">
              {shown.length === 1
                ? t('scenesPage.countOne', { count: shown.length })
                : t('scenesPage.countMany', { count: shown.length })}
            </span>
            <ViewToggle value={view} onChange={chooseView} options={[['grid', GridIcon, t('scenesPage.gridView')], ['list', ListIcon, t('scenesPage.listView')]]} />
          </div>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2" aria-hidden="true">
          {[0, 1].map(i => <div key={i} className="h-80 animate-pulse rounded-lg border border-gray-800 bg-gray-900" />)}
        </div>
      ) : scenes.length === 0 ? (
        <EmptyState icon={<ScenesIcon size={40} />} title={t('scenesPage.emptyTitle')}
          body={t('scenesPage.emptyBody')}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Link href="/scenes/new" className={NEW_SCENE_CLASS}><PlusIcon size={16} /> {t('scenesPage.newSceneBtn')}</Link>
              <Link href="/import" className={IMPORT_CLASS}><UploadIcon size={16} /> {t('scenesPage.importYourSceneBtn')}</Link>
            </div>
          } />
      ) : shown.length === 0 ? (
        <p className="py-12 text-center text-gray-500">{t('scenesPage.noMatch', { query: query.trim() })}</p>
      ) : view === 'grid' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 min-[1900px]:grid-cols-3">
          {shown.map(scene => <SceneCard key={scene.id} scene={scene} trial={trial} onDescribe={saveDescription} onDelete={onDelete} />)}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-gray-800 bg-gray-900">
          {shown.map((scene, i) => <SceneRow key={scene.id} scene={scene} trial={trial} first={i === 0} onDelete={onDelete} />)}
        </div>
      )}

      <RecentlyDeleted scenes={deleted}
        onRestored={(_id, note) => { setToast({ text: note }); reload() }}
        onPurged={(id) => { setDeleted(prev => prev.filter(s => s.id !== id)); setToast({ text: t('scenesPage.deletedForGood') }) }}
        onRemoval={(sceneId, r) => setDeleted(prev => prev.map(s => (s.id === sceneId ? { ...s, removals: s.removals.map(x => (x.id === r.id ? r : x)) } : s)))} />

      {deleting && (
        <DeleteSceneDialog sceneId={deleting} onClose={() => setDeleting(null)} onDeleted={(r) => afterDelete(r.scene.id, r.scene.name)} />
      )}

      {toast && (
        <div role="status" className="fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-gray-700 bg-gray-900 px-4 py-3 text-sm shadow-lg">
          <span>{toast.text}</span>
          {toast.restoreId && (
            <button type="button" onClick={() => { const id = toast.restoreId!; setToast(null); restore(id) }} className="font-medium text-blue-300 hover:text-blue-200">{t('sceneDel.restore')}</button>
          )}
          <button type="button" onClick={() => setToast(null)} aria-label={t('resonite.dismiss')} className="text-gray-500 hover:text-white">&times;</button>
        </div>
      )}
    </div>
  )
}

const sceneHref = (id: string) => `/scenes?id=${id}`

/** The scene's preview image, or a stable two-tone placeholder with its initial. */
function ScenePreview({ scene, className }: { scene: Scene; className: string }) {
  if (scene.thumbnailUrl) return <img src={scene.thumbnailUrl} alt="" className={`${className} object-cover`} />
  const [a, b] = placeholderHues(scene.id)
  return (
    <div className={`${className} relative flex items-center justify-center overflow-hidden`}
      style={{ background: `linear-gradient(135deg, hsl(${a} 45% 16%), hsl(${b} 55% 9%))` }}>
      <div className="absolute inset-0 opacity-[0.12]"
        style={{ backgroundImage: 'linear-gradient(rgba(255,255,255,.6) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.6) 1px, transparent 1px)', backgroundSize: '28px 28px' }} />
      <span className="relative font-mono text-4xl font-semibold text-white/70">{scene.name.trim().charAt(0).toUpperCase() || '?'}</span>
    </div>
  )
}

function CopyId({ id }: { id: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // clipboard blocked: the id is still visible to select
    }
  }
  return (
    <span className="flex min-w-0 items-center gap-2 font-mono text-xs text-gray-500">
      <span className="truncate" title={id}>ID: {shortId(id)}</span>
      <button onClick={copy} aria-label={copied ? t('syncHyperfy.copied') : t('scenesPage.copyIdAria')} className="shrink-0 rounded p-1 hover:bg-white/[0.05] hover:text-white">
        {copied ? <CheckIcon size={15} className="text-blue-300" /> : <CopyIcon size={15} />}
      </button>
    </span>
  )
}

function RoleBadge({ scene }: { scene: Scene }) {
  const { t } = useI18n()
  if (!scene.relationship || scene.relationship === 'owner') return null
  const label = scene.relationship === 'org_admin' && scene.orgName
    ? t('scenesPage.roleOrgNamed', { name: scene.orgName })
    : RELATIONSHIP_KEY[scene.relationship]
      ? t(RELATIONSHIP_KEY[scene.relationship])
      : scene.relationship
  return <span className="rounded bg-gray-800 px-2 py-0.5 text-xs font-normal text-gray-400">{label}</span>
}

/** A trial's scenes are kept only while the trial lasts. */
function TrialNote() {
  return <p className="mt-1 text-xs text-amber-200/80">{TRIAL_SCENE_NOTE}</p>
}

function DeleteButton({ scene, onDelete }: { scene: Scene; onDelete: (id: string) => void }) {
  const { t } = useI18n()
  if (!canDelete(scene)) return null
  return (
    <button type="button" onClick={() => onDelete(scene.id)} aria-label={t('scenesPage.deleteNamedAria', { name: scene.name })} title={t('sceneDel.deleteTitle')}
      className="shrink-0 rounded p-2 text-gray-500 hover:bg-red-500/10 hover:text-red-300">
      <TrashIcon size={16} />
    </button>
  )
}

function SceneCard({ scene, trial, onDescribe, onDelete }: { scene: Scene; trial: boolean; onDescribe: (id: string, description: string) => Promise<void>; onDelete: (id: string) => void }) {
  const { t } = useI18n()
  return (
    <article className="corner-notch relative flex flex-col overflow-hidden rounded-lg border border-gray-800 bg-gray-900 transition-colors hover:border-gray-700">
      <Link href={sceneHref(scene.id)} tabIndex={-1} aria-hidden="true"><ScenePreview scene={scene} className="h-52 w-full" /></Link>
      <div className="flex-1 px-6 pt-5 pb-4">
        <h2 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
          <Link href={sceneHref(scene.id)} className="hover:text-blue-300">{scene.name}</Link>
          <RoleBadge scene={scene} />
        </h2>
        {trial && <TrialNote />}
        <InlineDescription value={scene.description} canEdit={canDescribe(scene)} onSave={d => onDescribe(scene.id, d)}
          label={t('scenesPage.descAria')} placeholder={t('scenesPage.descPlaceholder')} />
      </div>
      <footer className="flex items-center justify-between gap-3 border-t border-gray-800 px-6 py-3.5">
        <CopyId id={scene.id} />
        <div className="flex shrink-0 items-center gap-1">
          <DeleteButton scene={scene} onDelete={onDelete} />
          {canOpen(scene) && (
            <Link href={sceneHref(scene.id)} className="flex shrink-0 items-center gap-1.5 text-sm text-gray-200 hover:text-blue-300">
              {t('scenesPage.openScene')} <ArrowUpRightIcon size={16} />
            </Link>
          )}
        </div>
      </footer>
    </article>
  )
}

function SceneRow({ scene, trial, first, onDelete }: { scene: Scene; trial: boolean; first: boolean; onDelete: (id: string) => void }) {
  const { t } = useI18n()
  return (
    <div className={`flex items-center gap-4 px-4 py-3 ${first ? '' : 'border-t border-gray-800'}`}>
      <Link href={sceneHref(scene.id)} tabIndex={-1} aria-hidden="true" className="shrink-0 overflow-hidden rounded">
        <ScenePreview scene={scene} className="h-12 w-20" />
      </Link>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 font-medium">
          <Link href={sceneHref(scene.id)} className="truncate hover:text-blue-300">{scene.name}</Link>
          <RoleBadge scene={scene} />
        </p>
        <p className="truncate text-sm text-gray-500">{scene.description || t('scenesPage.noDescription')}</p>
        {trial && <TrialNote />}
      </div>
      <div className="hidden md:block"><CopyId id={scene.id} /></div>
      <DeleteButton scene={scene} onDelete={onDelete} />
      <Link href={sceneHref(scene.id)} aria-label={t('eventsPage.openAria', { name: scene.name })} className="shrink-0 rounded p-2 text-gray-400 hover:bg-white/[0.05] hover:text-blue-300">
        <ArrowUpRightIcon size={18} />
      </Link>
    </div>
  )
}
