'use client'
import { useEffect, useRef, useState } from 'react'
import { frameAt } from '@/lib/studio'
import { useI18n } from '@/lib/i18n/context'

const LOOP_FPS = 12 // a view rendered without its own rate; an emote view plays at the rate it was rendered

/** Loads every frame before resolving, so a new view never replaces the old one half-drawn. */
function preload(urls: string[]): Promise<void> {
  return Promise.all(urls.map((src) => new Promise<void>((resolve) => {
    const img = new Image()
    img.onload = img.onerror = () => resolve()
    img.src = src
  }))).then(() => undefined)
}

export type SpinFrameInfo = { url: string; frame: number; total: number }

/**
 * A rendered view on the stage: drag to turn it (one stage width is one full turn); `loop` also plays it at `fps`
 * (12 unless given), for an animation. The frames shown stay until the next view's frames have all loaded. `sound`:
 * an emote's sound, played with the loop (back to its start each time round, quiet while dragged), with a mute toggle.
 */
export default function SpinStage({
  view, urls, loop, label, fps = LOOP_FPS, sound = null, paused = false, onFrameChange,
}: {
  view: string; urls: string[]; loop: boolean; label: string; fps?: number; sound?: string | null
  paused?: boolean
  onFrameChange?: (info: SpinFrameInfo) => void
}) {
  const { t } = useI18n()
  const [shown, setShown] = useState<string[]>([])
  const [frame, setFrame] = useState(0)
  const [loading, setLoading] = useState(true)
  const [userPaused, setUserPaused] = useState(false)
  const drag = useRef<{ x: number; start: number; width: number } | null>(null)
  const shownView = useRef<string | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)
  const [soundOn, setSoundOn] = useState(true)
  const [dragging, setDragging] = useState(false)
  const isPaused = paused || userPaused
  const playing = !!sound && soundOn && loop && !isPaused && !loading && shown.length > 1 && !dragging
  const key = urls.join('\n')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    preload(urls).then(() => {
      if (cancelled) return
      // Fresh URLs for the same view (a refresh) keep the frame; a new view starts at the front
      if (shownView.current !== view) {
        setFrame(0)
        setUserPaused(false)
      }
      shownView.current = view
      setShown(urls)
      setLoading(false)
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  useEffect(() => {
    if (!loop || isPaused || shown.length < 2) return
    const t = setInterval(() => {
      if (!drag.current) setFrame((f) => (f + 1) % shown.length)
    }, 1000 / fps)
    return () => clearInterval(t)
  }, [loop, isPaused, shown.length, fps])

  const onFrameRef = useRef(onFrameChange)
  onFrameRef.current = onFrameChange
  useEffect(() => {
    const url = shown[frame]
    if (url) onFrameRef.current?.({ url, frame, total: shown.length })
  }, [shown, frame])

  // The sound follows the frames: it starts where they are, and goes back to its start when they loop
  useEffect(() => {
    const a = audio.current
    if (!a) return
    if (!playing) { a.pause(); return }
    a.currentTime = frame / fps
    // A browser that won't play sound before the person has clicked on the page: show it muted until they do
    a.play().catch(() => setSoundOn(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, sound])
  useEffect(() => {
    const a = audio.current
    if (playing && a && frame === 0) a.currentTime = 0
  }, [frame, playing])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (shown.length < 2) return
    setDragging(true)
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, start: frame, width: e.currentTarget.clientWidth }
  }
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (d) setFrame(frameAt(d.start, e.clientX - d.x, d.width, shown.length))
  }
  const onPointerUp = () => { drag.current = null; setDragging(false) }

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (shown.length < 2) return
    if (e.key === 'ArrowLeft') setFrame((f) => (f + 1) % shown.length)
    if (e.key === 'ArrowRight') setFrame((f) => (f - 1 + shown.length) % shown.length)
  }

  return (
    <div
      role="img" aria-label={t('studioWs.spinAria', { label })} tabIndex={0}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      className="relative h-full w-full cursor-grab touch-none select-none active:cursor-grabbing focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
    >
      {shown[frame] && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={shown[frame]} alt="" draggable={false} className="pointer-events-none h-full w-full object-contain" />
      )}
      {sound && <audio ref={audio} src={sound} loop preload="auto" />}
      {!paused && (sound || (loop && shown.length > 1)) && (
        <div className="absolute bottom-2 left-2 flex items-center gap-1.5" onPointerDown={(e) => e.stopPropagation()}>
          {loop && shown.length > 1 && (
            <button type="button" onClick={() => setUserPaused((p) => !p)}
              aria-pressed={userPaused} aria-label={userPaused ? t('studioWs.playAnimAria') : t('studioWs.pauseAnimAria')}
              className="rounded bg-black/60 px-2 py-0.5 text-xs text-gray-200 hover:text-white">
              {userPaused ? t('studioWs.playAnim') : t('studioWs.pauseAnim')}
            </button>
          )}
          {sound && (
            <button type="button" onClick={() => setSoundOn((on) => !on)}
              aria-pressed={soundOn} aria-label={soundOn ? t('studioWs.muteSoundAria') : t('studioWs.playSoundAria')}
              className="rounded bg-black/60 px-2 py-0.5 text-xs text-gray-200 hover:text-white">
              {soundOn ? t('studioWs.soundOn') : t('studioWs.soundMuted')}
            </button>
          )}
        </div>
      )}
      {loading && (
        <span className="absolute bottom-2 right-2 rounded bg-black/60 px-2 py-0.5 text-xs text-gray-300">{t('studioWs.loading')}</span>
      )}
    </div>
  )
}
