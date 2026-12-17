'use client'
import { useEffect, useRef, useState, useCallback } from 'react'
import { Client, Room } from 'colyseus.js'
import { WSS_URL } from './config'
import { useAuth } from './auth'
import { readSession } from './session'
import type { StudioEvent } from './studio'

/** Rejoin delays after an unexpected drop: 1s, 2s, 4s, 8s, then every 15s. */
export const ROOM_REJOIN_MS = [1000, 2000, 4000, 8000, 15000]

/** Rejoin delays after the studio room drops: 2s, 4s, then every 8s. */
const STUDIO_REJOIN_MS = [2000, 4000, 8000]

async function freshRoomToken(
  tokenRef: { current: string | null },
  renewRef: { current: () => Promise<string | null> },
): Promise<string | null> {
  const cur = tokenRef.current
  if (!cur) return null
  if (readSession(cur, Date.now()).ok) return cur
  const next = await renewRef.current().catch(() => null)
  if (next) {
    tokenRef.current = next
    return next
  }
  return cur
}

export function useSceneRoom(sceneId: string | null, token: string | null) {
  const { renew } = useAuth()
  const [room, setRoom] = useState<Room | null>(null)
  const [connected, setConnected] = useState(false)
  const clientRef = useRef<Client | null>(null)
  const roomRef = useRef<Room | null>(null)
  const tokenRef = useRef(token)
  tokenRef.current = token
  const renewRef = useRef(renew)
  renewRef.current = renew
  const hasToken = Boolean(token)

  useEffect(() => {
    if (!sceneId || sceneId === '_' || !hasToken) return
    let closed = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0
    let connecting = false

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }

    const scheduleReconnect = () => {
      if (closed || timer || connecting) return
      if (typeof document !== 'undefined' && document.hidden) return
      const delay = ROOM_REJOIN_MS[Math.min(attempt, ROOM_REJOIN_MS.length - 1)]
      attempt++
      timer = setTimeout(() => {
        timer = null
        void connect()
      }, delay)
    }

    const connect = async () => {
      if (closed || connecting || roomRef.current) return
      connecting = true
      try {
        const sessionToken = await freshRoomToken(tokenRef, renewRef)
        if (closed || !sessionToken) return

        const client = new Client(WSS_URL)
        clientRef.current = client

        const newRoom = await client.joinOrCreate('virvi_scene', {
          sceneId,
          sessionToken,
          clientType: 'host',
          user: { id: 'dashboard' },
        })

        if (closed) {
          void newRoom.leave()
          return
        }

        roomRef.current = newRoom
        attempt = 0
        setRoom(newRoom)
        setConnected(true)

        newRoom.onLeave(() => {
          if (roomRef.current === newRoom) {
            roomRef.current = null
            setRoom(null)
            setConnected(false)
          }
          if (!closed) scheduleReconnect()
        })
      } catch (err) {
        console.error('Colyseus connection failed:', err)
        if (!closed) {
          setConnected(false)
          scheduleReconnect()
        }
      } finally {
        connecting = false
      }
    }

    const onWake = () => {
      if (closed || roomRef.current || connecting) return
      if (typeof document !== 'undefined' && document.hidden) return
      clearTimer()
      attempt = 0
      void connect()
    }

    void connect()
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onWake)
    if (typeof window !== 'undefined') window.addEventListener('online', onWake)

    return () => {
      closed = true
      clearTimer()
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onWake)
      if (typeof window !== 'undefined') window.removeEventListener('online', onWake)
      const active = roomRef.current
      roomRef.current = null
      void active?.leave()
      setRoom(null)
      setConnected(false)
    }
  }, [sceneId, hasToken])

  // Send a scene update (element/instance change)
  const sendUpdate = useCallback((message: any) => {
    if (roomRef.current) {
      roomRef.current.send('scene_preset_update', message)
    }
  }, [])

  // Send a preset change
  const changePreset = useCallback((presetId: string) => {
    if (roomRef.current) {
      roomRef.current.send('scene_change_preset', { presetId })
    }
  }, [])

  // Send an arbitrary message type
  const sendMessage = useCallback((type: string, payload: any) => {
    if (roomRef.current) {
      roomRef.current.send(type, payload)
    }
  }, [])

  return { room, connected, sendUpdate, changePreset, sendMessage }
}

export interface CommandCenterWorld {
  sceneId: string
  sceneName: string
  /** LIV-88; absent from a server that predates it. */
  sceneThumbnailUrl?: string | null
  platform: string | null
  deploymentStatus: string | null
  deploymentType?: string | null
  visitorCount: number
  activePreset: string | null
  /** IA-4 (LIV-263): human-readable active preset name & pickers for presets/elements. */
  activePresetName?: string | null
  presets?: Array<{ id: string; name: string }>
  elements?: Array<{ id: string; name: string; type: string; enabled: boolean }>
}

export interface CommandCenterStatus {
  eventId: string | null
  worlds: CommandCenterWorld[]
  aggregate: {
    totalVisitors: number
    worldCount: number
    deployedCount: number
  }
  timestamp: number
}

export function useCommandCenterRoom(eventId: string | null, token: string | null) {
  const { renew } = useAuth()
  const [room, setRoom] = useState<Room | null>(null)
  const [connected, setConnected] = useState(false)
  const [status, setStatus] = useState<CommandCenterStatus | null>(null)
  const [activityLog, setActivityLog] = useState<Array<{ time: number; message: string }>>([])
  const clientRef = useRef<Client | null>(null)
  const roomRef = useRef<Room | null>(null)
  const tokenRef = useRef(token)
  tokenRef.current = token
  const renewRef = useRef(renew)
  renewRef.current = renew
  const hasToken = Boolean(token)

  useEffect(() => {
    if (!eventId || !hasToken) return
    let closed = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0
    let connecting = false

    const scheduleReconnect = () => {
      if (closed || timer || connecting) return
      if (typeof document !== 'undefined' && document.hidden) return
      const delay = ROOM_REJOIN_MS[Math.min(attempt, ROOM_REJOIN_MS.length - 1)]
      attempt++
      timer = setTimeout(() => {
        timer = null
        void connect()
      }, delay)
    }

    const connect = async () => {
      if (closed || connecting || roomRef.current) return
      connecting = true
      try {
        const sessionToken = await freshRoomToken(tokenRef, renewRef)
        if (closed || !sessionToken) return

        const client = new Client(WSS_URL)
        clientRef.current = client

        const newRoom = await client.joinOrCreate('virvi_command_center', {
          eventId,
          sessionToken,
          clientType: 'host',
        })

        if (closed) {
          void newRoom.leave()
          return
        }

        roomRef.current = newRoom
        attempt = 0
        setRoom(newRoom)
        setConnected(true)

        newRoom.onMessage('command_center_status', (data: CommandCenterStatus) => {
          setStatus(data)
        })

        newRoom.onMessage('cross_world_dispatched', (data: any) => {
          setActivityLog((prev) => [
            { time: Date.now(), message: `Broadcast sent to ${data.targetScenes?.length || 0} world(s)` },
            ...prev.slice(0, 99),
          ])
        })

        newRoom.onMessage('error', (data: any) => {
          setActivityLog((prev) => [
            { time: Date.now(), message: `Error: ${data.message}` },
            ...prev.slice(0, 99),
          ])
        })

        newRoom.onLeave(() => {
          if (roomRef.current === newRoom) {
            roomRef.current = null
            setRoom(null)
            setConnected(false)
          }
          if (!closed) scheduleReconnect()
        })

        setActivityLog((prev) => [
          { time: Date.now(), message: 'Connected to command center' },
          ...prev.slice(0, 99),
        ])
      } catch (err) {
        console.error('Command center Colyseus connection failed:', err)
        if (!closed) {
          setConnected(false)
          scheduleReconnect()
        }
      } finally {
        connecting = false
      }
    }

    const onWake = () => {
      if (closed || roomRef.current || connecting) return
      if (typeof document !== 'undefined' && document.hidden) return
      if (timer) { clearTimeout(timer); timer = null }
      attempt = 0
      void connect()
    }

    void connect()
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onWake)
    if (typeof window !== 'undefined') window.addEventListener('online', onWake)

    return () => {
      closed = true
      if (timer) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onWake)
      if (typeof window !== 'undefined') window.removeEventListener('online', onWake)
      const active = roomRef.current
      roomRef.current = null
      void active?.leave()
      setRoom(null)
      setConnected(false)
    }
  }, [eventId, hasToken])

  const sendBroadcast = useCallback((action: Record<string, unknown>) => {
    if (roomRef.current) {
      roomRef.current.send('cross_world_update', { action })
    }
  }, [])

  return { room, connected, status, activityLog, setActivityLog, sendBroadcast }
}

/**
 * Live progress for one Design Studio design: the `virvi_studio` room relays the design's `studio_event`s. When the
 * room drops it rejoins on its own; the page re-reads the design whenever `connected` comes back.
 */
export function useStudioRoom(designId: string | null, token: string | null, onEvent: (e: StudioEvent) => void) {
  const { renew } = useAuth()
  const [connected, setConnected] = useState(false)
  const onEventRef = useRef(onEvent)
  onEventRef.current = onEvent
  const tokenRef = useRef(token)
  tokenRef.current = token
  const renewRef = useRef(renew)
  renewRef.current = renew
  const hasToken = Boolean(token)

  useEffect(() => {
    if (!designId || !hasToken) return
    let room: Room | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0
    let closed = false

    const retry = () => {
      if (closed) return
      timer = setTimeout(join, STUDIO_REJOIN_MS[Math.min(attempt, STUDIO_REJOIN_MS.length - 1)])
      attempt++
    }

    const join = async () => {
      timer = null
      try {
        const sessionToken = await freshRoomToken(tokenRef, renewRef)
        if (closed || !sessionToken) return
        const r = await new Client(WSS_URL).joinOrCreate('virvi_studio', { designId, sessionToken })
        if (closed) { r.leave(); return }
        room = r
        attempt = 0
        setConnected(true)
        r.onMessage('studio_event', (e: StudioEvent) => onEventRef.current(e))
        r.onLeave(() => {
          room = null
          setConnected(false)
          retry()
        })
      } catch {
        setConnected(false)
        retry()
      }
    }

    join()
    return () => {
      closed = true
      if (timer) clearTimeout(timer)
      room?.leave()
      setConnected(false)
    }
  }, [designId, hasToken])

  return { connected }
}
