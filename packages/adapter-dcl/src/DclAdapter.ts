import {
  engine,
  Entity,
  Transform,
  MeshRenderer,
  MeshCollider,
  Material,
  VideoPlayer,
  AudioSource,
  GltfContainer,
  Name,
  ColliderLayer,
  InputAction,
  PointerEvents,
  pointerEventsSystem,
  TextShape,
  VideoEvent,
  videoEventsSystem,
  VideoState as DclVideoState,
  AvatarShape,
  AvatarBase,
  AvatarEquippedData,
} from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4 } from '@dcl/sdk/math'
import { DCL_ENTITIES_PER_PARCEL } from '@virvixr/shared'
import type {
  VirviPlatformAdapter,
  PlatformCapabilities,
  PlatformUser,
  AuthProof,
  SceneInfo,
  PlatformEnvironment,
  EntityHandle,
  TransformData,
  MaterialData,
  VideoMaterialData,
  VideoPlayerOptions,
  VideoState,
  AudioOptions,
  ColliderOptions,
  PointerOptions,
  PointerCallback,
  Vec3,
  Quat,
} from '@virvixr/shared'
import { localModelFile, DCL_HUD_PROTOCOL, DCL_HUD_VERSION, CAPTION_MAX_BYTES } from '@virvixr/shared'
import { adoptPlaced, applyModelAnimator, releasePlaced } from './placements.js'
import { mannequinShape } from './mannequin.js'

const SAFE_EXTERNAL_URL_RE = /^https?:\/\/([^\s/?#:@\\\x00-\x1f\x7f]+)(?::(\d{1,5}))?(?:[/?#][^\s\x00-\x1f\x7f]*)?$/i

/** Strict http(s) URL check for DCL runtime sinks (no credentials, no backslashes in host, valid TCP port, <= 2000 chars). */
export function isSafeExternalUrl(url: string): boolean {
  if (typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed || trimmed.length > 2000) return false
  const m = SAFE_EXTERNAL_URL_RE.exec(trimmed)
  if (!m) return false
  if (m[2] !== undefined) {
    const port = Number(m[2])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return true
}

const isFiniteVec3 = (v: Vec3 | undefined): v is Vec3 =>
  !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)

/** Decentraland's entity limit for a scene, from its scene.json metadata: 200 per parcel; undefined when unknown. */
export function maxEntitiesFor(metadataJson: string | undefined): number | undefined {
  try {
    const parcels = JSON.parse(metadataJson ?? '')?.scene?.parcels
    return Array.isArray(parcels) && parcels.length > 0 ? parcels.length * DCL_ENTITIES_PER_PARCEL : undefined
  } catch {
    return undefined
  }
}

export class DclAdapter implements VirviPlatformAdapter {
  /** Sent with every request, so the server can tell an old HUD to redeploy (426 redeploy_required). */
  readonly hudProtocol = DCL_HUD_PROTOCOL
  readonly hudVersion = DCL_HUD_VERSION

  /** Models with collisions on: the GltfContainer visible-mesh mask to (re)apply whenever their model is set. */
  private meshCollisionMasks = new Map<Entity, number>()

  // Video player entities -- DCL uses a separate entity for the VideoPlayer component
  private videoPlayerEntities: Map<number, Entity> = new Map()

  // Video end callbacks by display entity. `ended` is true while the video sits at its end, so one playback fires once.
  private videoEndWatchers: Map<number, { cb: () => void; ended: boolean }> = new Map()
  private videoEndSystemAdded = false
  /** Screens whose video position is asked for, and per player entity the last report seen and when (local ms; null = before watching). */
  private positionWatched: Set<number> = new Set()
  private positionReports: Map<Entity, { timestamp?: number; state?: number; offset: number; at: number | null }> = new Map()
  private positionSystemAdded = false
  private now: () => number

  // Entities with hover handlers registered; a destroyed entity is dropped so its callbacks never fire.
  private hoverEntities: Set<number> = new Set()

  // Files deployed with this scene (lowercased path -> path as deployed), from getSceneInformation().content.
  // Decentraland can't load GLBs from URLs, so Virvi-hosted models must be synced into models/virvi/.
  // Loaded once; getSceneInfo() awaits it, and Virvi.authenticate() awaits getSceneInfo() before
  // joining the scene room, so the set is ready before any model element is created.
  private sceneFiles: Map<string, string> = new Map()
  private sceneFilesReady: Promise<void>

  constructor(now: () => number = () => Date.now()) {
    this.now = now
    this.sceneFilesReady = this.loadSceneFiles()
  }

  private async loadSceneFiles(): Promise<void> {
    try {
      const { getSceneInformation } = await import('~system/Runtime' as any)
      const info = await getSceneInformation({})
      for (const entry of (info?.content ?? []) as Array<{ file?: string }>) {
        if (entry?.file) this.sceneFiles.set(entry.file.toLowerCase(), entry.file)
      }
      // Decentraland's entity limit for this scene's parcels: frames are left off rather than go over it (LIV-129)
      const max = maxEntitiesFor(info?.metadataJson)
      if (max !== undefined) this.capabilities.maxEntities = max
    } catch {
      // Outside the DCL runtime: no deployed files known; URL models resolve to null (missing).
    }
  }

  readonly capabilities: PlatformCapabilities = {
    video: true,
    spatialAudio: true,
    gltfModels: true,
    customEmotes: true,
    playerTeleport: true,
    externalUrls: true,
    nftDisplay: true,
    colliders: true,
    spatialUI: false,
    screenSpaceUI: true,
    platformName: 'decentraland',
    platformVersion: '7',
  }

  // ---------------------------------------------------------------------------
  // Identity & Auth
  // ---------------------------------------------------------------------------

  async getPlatformUser(): Promise<PlatformUser> {
    // Try modern getPlayer() first (SDK 7.4+)
    try {
      const { getPlayer } = await import('@dcl/sdk/players' as any)
      const player = getPlayer?.()
      if (player) {
        return {
          id: player.userId || '',
          displayName: player.name,
          walletAddress: player.userId,
          isGuest: player.isGuest ?? true,
        }
      }
    } catch {
      // Fall through to legacy API
    }

    // Fallback to deprecated getUserData
    try {
      const { getUserData } = await import('~system/UserIdentity' as any)
      const data = await getUserData({})
      return {
        id: data.data?.userId || '',
        displayName: data.data?.displayName,
        walletAddress: data.data?.publicKey,
        isGuest: !data.data?.hasConnectedWeb3,
      }
    } catch {
      // Fall through to default
    }

    return { id: '', isGuest: true }
  }

  async getAuthProof(): Promise<AuthProof> {
    try {
      await import('~system/SignedFetch' as any)
      return {
        type: 'signed-fetch',
        payload: {},
      }
    } catch {
      return { type: 'api-key', payload: {} }
    }
  }

  /**
   * Make an HTTP request using DCL's signedFetch.
   * The DCL runtime automatically adds AuthChain headers that prove
   * the request comes from the player's Ethereum wallet. A GET or HEAD goes with no body.
   */
  async signedRequest(url: string, init: { method: string; body: string; headers?: Record<string, string> }): Promise<{ status: number; body: string }> {
    const hasBody = !/^(GET|HEAD)$/i.test(init.method) && init.body.length > 0
    const headers: Record<string, string> = hasBody
      ? { 'Content-Type': 'application/json', ...init.headers }
      : { ...init.headers }
    try {
      const { signedFetch } = await import('~system/SignedFetch' as any)
      const response = await signedFetch({
        url,
        init: {
          method: init.method,
          headers,
          ...(hasBody ? { body: init.body } : {}),
        },
      })
      return {
        status: response.ok ? 200 : (response.status || 500),
        body: response.body || '',
      }
    } catch (err) {
      // signedFetch not available (outside DCL runtime) — fall back to regular fetch
      const response = await fetch(url, {
        method: init.method,
        headers,
        ...(hasBody ? { body: init.body } : {}),
      })
      return {
        status: response.status,
        body: await response.text(),
      }
    }
  }

  /** Copy text to the player's clipboard via Decentraland's RestrictedActions (if supported). */
  async copyToClipboard(text: string): Promise<boolean> {
    try {
      const { copyToClipboard } = await import('~system/RestrictedActions' as any)
      if (typeof copyToClipboard === 'function') {
        await copyToClipboard({ text })
        return true
      }
    } catch {}
    return false
  }

  /**
   * A signed request with no unsigned fallback: throws when signedFetch isn't there or fails, so a caller that must
   * prove the wallet (the visitor notice) never goes out unsigned. A GET or HEAD goes with no body.
   */
  async signedOnlyRequest(url: string, init: { method: string; body: string; headers?: Record<string, string> }): Promise<{ status: number; body: string }> {
    const { signedFetch } = await import('~system/SignedFetch' as any)
    const bodyless = /^(GET|HEAD)$/i.test(init.method)
    const response = await signedFetch({
      url,
      init: { method: init.method, headers: { 'Content-Type': 'application/json', ...init.headers }, ...(bodyless ? {} : { body: init.body }) },
    })
    // A 204 is distinct from permission to continue a Cast pairing (200).
    return { status: response.status || (response.ok ? 200 : 500), body: response.body || '' }
  }

  async getSceneInfo(): Promise<SceneInfo> {
    await this.sceneFilesReady
    try {
      const { getSceneInformation } = await import('~system/Runtime' as any)
      const info = await getSceneInformation({})
      const metadata = JSON.parse(info.metadataJson)
      return {
        sceneId: metadata.virvi?.sceneId || '',
        platformSceneId: info.urn,
        location: metadata.scene?.base,
        metadata: {
          parcels: metadata.scene?.parcels,
          title: metadata.display?.title,
          runtimeVersion: metadata.runtimeVersion,
        },
      }
    } catch {
      return { sceneId: '' }
    }
  }

  async getAnalyticsScene() {
    const { getAnalyticsSceneRef } = await import('./analytics.js')
    return getAnalyticsSceneRef()
  }

  async getEnvironment(): Promise<PlatformEnvironment> {
    try {
      const { isPreviewMode, getPlatform, getCurrentRealm } = await import(
        '~system/EnvironmentApi' as any
      )
      const [preview, platform, realm] = await Promise.all([
        isPreviewMode({}),
        getPlatform({}),
        getCurrentRealm({}),
      ])
      return {
        isPreview: preview.isPreview,
        platformName: 'decentraland',
        platformVersion: '7',
        realm: realm.currentRealm?.serverName,
        metadata: { subPlatform: platform.platform },
      }
    } catch {
      return { isPreview: false, platformName: 'decentraland' }
    }
  }

  // ---------------------------------------------------------------------------
  // Entity Lifecycle
  // ---------------------------------------------------------------------------

  createEntity(): EntityHandle {
    return engine.addEntity()
  }

  /** A model the runtime placed from the deployed snapshot (placements.ts), handed over once. */
  adoptEntity(instanceId: string): EntityHandle | null {
    return adoptPlaced(instanceId)
  }

  releaseUnadopted(): void {
    releasePlaced()
  }

  setName(entity: EntityHandle, name: string): void {
    Name.createOrReplace(entity as Entity, { value: name })
  }

  destroyEntity(handle: EntityHandle): void {
    this.meshCollisionMasks.delete(handle as Entity)
    this.hoverEntities.delete(handle as number)
    this.videoEndWatchers.delete(handle as number)
    this.positionWatched.delete(handle as number)
    engine.removeEntity(handle as Entity)
    // Clean up associated video player entity
    const vpEntity = this.videoPlayerEntities.get(handle as number)
    if (vpEntity) {
      this.positionReports.delete(vpEntity)
      engine.removeEntity(vpEntity)
      this.videoPlayerEntities.delete(handle as number)
    }
  }

  entityExists(handle: EntityHandle): boolean {
    try {
      return (
        Transform.has(handle as Entity) ||
        engine.getEntityState(handle as Entity) !== undefined
      )
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------------------
  // Transform
  // ---------------------------------------------------------------------------

  setTransform(entity: EntityHandle, transform: TransformData): void {
    const { position, rotation, scale } = transform
    const next = {
      position: Vector3.create(position.x, position.y, position.z),
      rotation: Quaternion.fromEulerDegrees(rotation.x, rotation.y, rotation.z),
      scale: Vector3.create(scale.x, scale.y, scale.z),
    }
    // The same transform again (an adopted placed model) sends nothing
    const t = Transform.getOrNull(entity as Entity)
    if (t && !t.parent && sameVec(t.position, next.position) && sameVec(t.scale, next.scale) && sameVec(t.rotation, next.rotation) && t.rotation.w === next.rotation.w) return
    Transform.createOrReplace(entity as Entity, next)
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  setPlaneRenderer(entity: EntityHandle): void {
    MeshRenderer.setPlane(entity as Entity, [
      // North side UVs
      0, 0, 0, 1, 1, 1, 1, 0,
      // South side UVs
      0, 0, 0, 1, 1, 1, 1, 0,
    ])
  }

  /** The scene's entities now: those with a Transform, and the video players (which have none). */
  entityCount(): number {
    let n = 0
    for (const _ of engine.getEntitiesWith(Transform)) n++
    return n + this.videoPlayerEntities.size
  }

  /** A frame part (LIV-129): a plain coloured box or plane, lit like the scene, with no collider. */
  setSolidShape(entity: EntityHandle, shape: 'box' | 'plane', color: { r: number; g: number; b: number }): void {
    if (shape === 'box') MeshRenderer.setBox(entity as Entity)
    else MeshRenderer.setPlane(entity as Entity)
    Material.setPbrMaterial(entity as Entity, {
      albedoColor: Color4.create(color.r, color.g, color.b, 1),
      roughness: 0.7,
      metallic: 0,
      specularIntensity: 0.2,
    })
  }

  setGltfModel(entity: EntityHandle, src: string): void {
    // A model with collisions keeps them across a model swap (createOrReplace would drop the mask)
    const mask = this.meshCollisionMasks.get(entity as Entity)
    // The same model again (an adopted placed model) sends nothing, so the explorer doesn't load it again
    const current = GltfContainer.getOrNull(entity as Entity)
    if (current && current.src === src && (current.visibleMeshesCollisionMask || 0) === (mask || 0) && !current.invisibleMeshesCollisionMask) {
      applyModelAnimator(entity as Entity, src)
      return
    }
    GltfContainer.createOrReplace(entity as Entity, mask ? { src, visibleMeshesCollisionMask: mask } : { src })
    applyModelAnimator(entity as Entity, src)
  }

  /**
   * Virvi-hosted GLB URL -> its synced `models/virvi/<basename>` file, or null when that file isn't
   * deployed with the scene. Decentraland can't load models from URLs, so any other http(s) URL
   * (.gltf, extensionless, …) is null too (reported missing, never a broken GltfContainer).
   * Non-URL srcs (scene-relative paths) are passed through unchanged.
   */
  resolveModelSrc(src: string): string | null {
    const local = localModelFile(src)
    if (local === null) return /^https?:\/\//i.test(src.trim()) ? null : src
    return this.sceneFiles.get(local.toLowerCase()) ?? null
  }

  setMaterial(entity: EntityHandle, material: MaterialData): void {
    const texture = material.textureSrc
      ? Material.Texture.Common({ src: material.textureSrc })
      : undefined

    Material.setPbrMaterial(entity as Entity, {
      texture,
      emissiveTexture: texture,
      emissiveIntensity: material.emission ?? 0.6,
      emissiveColor: Color3.White(),
      roughness: 1.0,
      metallic: 0,
      specularIntensity: 0,
      transparencyMode: material.isTransparent ? 2 : 0, // ALPHA_TEST_AND_BLEND or OPAQUE
    })
  }

  setVideoMaterial(entity: EntityHandle, video: VideoMaterialData): void {
    const vpEntity = video.videoPlayerEntity as Entity
    const videoTexture = Material.Texture.Video({ videoPlayerEntity: vpEntity })

    Material.setPbrMaterial(entity as Entity, {
      texture: videoTexture,
      emissiveTexture: videoTexture,
      emissiveIntensity: video.emission ?? 0.6,
      emissiveColor: Color3.White(),
      roughness: 1.0,
      metallic: 0,
      specularIntensity: 0,
    })
  }

  // ---------------------------------------------------------------------------
  // Video
  // ---------------------------------------------------------------------------

  createVideoPlayer(entity: EntityHandle, options: VideoPlayerOptions): void {
    // DCL needs a separate entity for the VideoPlayer component.
    // The video texture is then applied to the display entity's material.
    let vpEntity = this.videoPlayerEntities.get(entity as number)
    // A start position only takes on a new player: changing `position` (or replacing the component) mid-play is
    // ignored by the explorer, so a seek swaps in a fresh player entity (LIV-87 spike).
    if (vpEntity && options.position !== undefined) {
      engine.removeEntity(vpEntity)
      vpEntity = undefined
    }
    if (!vpEntity) {
      vpEntity = engine.addEntity()
      this.videoPlayerEntities.set(entity as number, vpEntity)
    }

    VideoPlayer.createOrReplace(vpEntity, {
      src: options.src || '',
      playing: options.playing ?? true,
      volume: options.volume ?? 1,
      loop: options.loop ?? false,
      playbackRate: options.playbackRate ?? 1,
      ...(options.position !== undefined ? { position: Math.max(0, options.position) } : {}),
    })

    // Apply video texture to the display entity
    const videoTexture = Material.Texture.Video({ videoPlayerEntity: vpEntity })
    Material.setPbrMaterial(entity as Entity, {
      texture: videoTexture,
      emissiveTexture: videoTexture,
      emissiveIntensity: 0.6,
      emissiveColor: Color3.White(),
      roughness: 1.0,
      metallic: 0,
      specularIntensity: 0,
    })
  }

  updateVideoSource(entity: EntityHandle, src: string): void {
    const vpEntity = this.videoPlayerEntities.get(entity as number)
    if (vpEntity) {
      const vp = VideoPlayer.getMutableOrNull(vpEntity)
      if (vp) {
        vp.src = src
        vp.playing = true
      }
    }
  }

  setVideoVolume(entity: EntityHandle, volume: number): void {
    const vpEntity = this.videoPlayerEntities.get(entity as number)
    if (vpEntity) {
      const vp = VideoPlayer.getMutableOrNull(vpEntity)
      if (vp) {
        vp.volume = volume
      }
    }
  }

  getVideoState(entity: EntityHandle): VideoState {
    // DCL does not expose video state directly via a simple getter.
    // Return PLAYING as default if a video player exists on the mapped entity.
    const vpEntity = this.videoPlayerEntities.get(entity as number)
    if (vpEntity && VideoPlayer.has(vpEntity)) {
      return 3 // VideoState.PLAYING
    }
    return 0 // VideoState.NONE
  }

  /**
   * The explorer only says where a video is when it sends a video event, so each frame notes when a new one arrives
   * and the position counts on from there. Unknown until a report arrives while watched, and while not playing.
   */
  getVideoPosition(entity: EntityHandle): number | null {
    const handle = entity as number
    this.positionWatched.add(handle)
    this.watchPositions()
    const vpEntity = this.videoPlayerEntities.get(handle)
    if (!vpEntity) return null
    const report = this.positionReports.get(vpEntity)
    if (!report) {
      // Whatever is there now arrived at an unknown time: wait for the next one
      this.positionReports.set(vpEntity, { timestamp: this.videoEvent(vpEntity)?.timestamp, offset: 0, at: null })
      return null
    }
    if (report.at === null || report.state !== DclVideoState.VS_PLAYING) return null
    return report.offset + (this.now() - report.at) / 1000
  }

  private videoEvent(vpEntity: Entity) {
    try {
      return VideoEvent.has(vpEntity) ? videoEventsSystem.getVideoState(vpEntity) : undefined
    } catch {
      return undefined
    }
  }

  private watchPositions(): void {
    if (this.positionSystemAdded) return
    this.positionSystemAdded = true
    engine.addSystem(() => {
      const live = new Set<Entity>()
      for (const handle of this.positionWatched) {
        const vp = this.videoPlayerEntities.get(handle)
        if (!vp) continue
        live.add(vp)
        const ev = this.videoEvent(vp)
        const report = this.positionReports.get(vp)
        if (!ev || (report && report.timestamp === ev.timestamp)) continue
        this.positionReports.set(vp, { timestamp: ev.timestamp, state: ev.state, offset: ev.currentOffset, at: this.now() })
      }
      // Players replaced by a re-seek or removed with their screen
      for (const vp of this.positionReports.keys()) if (!live.has(vp)) this.positionReports.delete(vp)
    })
  }

  onVideoEnded(entity: EntityHandle, cb: () => void): void {
    // A video already sitting at its end must not fire for the new callback; it re-arms once playback leaves the end.
    const vpEntity = this.videoPlayerEntities.get(entity as number)
    const ended = !!vpEntity && this.isVideoAtEnd(vpEntity) === true
    this.videoEndWatchers.set(entity as number, { cb, ended })
    if (this.videoEndSystemAdded) return
    this.videoEndSystemAdded = true
    engine.addSystem(() => {
      for (const [handle, watcher] of this.videoEndWatchers) {
        const vp = this.videoPlayerEntities.get(handle)
        if (!vp) continue
        const atEnd = this.isVideoAtEnd(vp)
        if (atEnd === null) continue
        if (!atEnd) {
          watcher.ended = false
        } else if (!watcher.ended) {
          watcher.ended = true
          try {
            watcher.cb()
          } catch (err) {
            console.error('[Virvi] video end callback failed', err)
          }
        }
      }
    })
  }

  /** True when the video is paused at its end, false while it is in any other state, null when its state is unknown. */
  private isVideoAtEnd(vpEntity: Entity): boolean | null {
    try {
      if (!VideoEvent.has(vpEntity)) return null
      const ev = videoEventsSystem.getVideoState(vpEntity)
      if (!ev) return null
      return (
        ev.state === DclVideoState.VS_PAUSED && ev.videoLength > 0 && ev.currentOffset >= ev.videoLength - 0.5
      )
    } catch {
      return null
    }
  }

  // ---------------------------------------------------------------------------
  // Audio
  // ---------------------------------------------------------------------------

  setAudioSource(entity: EntityHandle, options: AudioOptions): void {
    AudioSource.createOrReplace(entity as Entity, {
      audioClipUrl: options.src,
      playing: options.playing ?? false,
      loop: options.loop ?? false,
      volume: options.volume ?? 1,
    })
  }

  playAudio(entity: EntityHandle): void {
    const audio = AudioSource.getMutableOrNull(entity as Entity)
    if (audio) audio.playing = true
  }

  stopAudio(entity: EntityHandle): void {
    const audio = AudioSource.getMutableOrNull(entity as Entity)
    if (audio) audio.playing = false
  }

  // ---------------------------------------------------------------------------
  // Physics
  // ---------------------------------------------------------------------------

  setCollider(entity: EntityHandle, options: ColliderOptions): void {
    const layers = options.isTrigger
      ? [ColliderLayer.CL_POINTER]
      : [ColliderLayer.CL_PHYSICS]

    switch (options.type) {
      case 'box':
        MeshCollider.setBox(entity as Entity, layers)
        break
      case 'sphere':
        MeshCollider.setSphere(entity as Entity, layers)
        break
      case 'mesh': {
        // A model collides with its own visible meshes, not a flat plane (which visitors walked through or
        // tripped over). The mask is kept so it's applied when the model loads or is swapped.
        const mask = layers.reduce((m, l) => m | l, 0)
        this.meshCollisionMasks.set(entity as Entity, mask)
        if (GltfContainer.getOrNull(entity as Entity)?.visibleMeshesCollisionMask !== mask) {
          const gltf = GltfContainer.getMutableOrNull(entity as Entity)
          if (gltf) gltf.visibleMeshesCollisionMask = mask
        }
        try {
          MeshCollider.deleteFrom(entity as Entity)
        } catch {
          // No collider to remove
        }
        break
      }
    }
  }

  removeCollider(entity: EntityHandle): void {
    if (this.meshCollisionMasks.delete(entity as Entity)) {
      const gltf = GltfContainer.getMutableOrNull(entity as Entity)
      if (gltf) gltf.visibleMeshesCollisionMask = ColliderLayer.CL_NONE
    }
    try {
      MeshCollider.deleteFrom(entity as Entity)
    } catch {
      // Entity may not have a collider
    }
  }

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------

  onPointerDown(
    entity: EntityHandle,
    options: PointerOptions,
    cb: PointerCallback,
  ): void {
    pointerEventsSystem.onPointerDown(
      {
        entity: entity as Entity,
        opts: {
          button: InputAction.IA_POINTER,
          hoverText: options.hoverText || '',
          showFeedback: options.showFeedback ?? true,
        },
      },
      () => {
        cb({
          entityHandle: entity,
          button: 'primary',
          origin: { x: 0, y: 0, z: 0 },
          direction: { x: 0, y: 0, z: 1 },
        })
      },
    )
  }

  removePointerEvents(entity: EntityHandle): void {
    this.hoverEntities.delete(entity as number)
    try {
      if (PointerEvents.has(entity as Entity)) {
        pointerEventsSystem.removeOnPointerDown(entity as Entity)
        pointerEventsSystem.removeOnPointerHoverEnter(entity as Entity)
        pointerEventsSystem.removeOnPointerHoverLeave(entity as Entity)
      }
    } catch {
      // Entity may not have pointer events
    }
  }

  onPointerHover(entity: EntityHandle, onEnter: () => void, onLeave: () => void, maxDistance: number): void {
    this.hoverEntities.add(entity as number)
    const opts = { button: InputAction.IA_POINTER, maxDistance, showFeedback: false }
    pointerEventsSystem.onPointerHoverEnter({ entity: entity as Entity, opts }, () => {
      if (this.hoverEntities.has(entity as number)) onEnter()
    })
    pointerEventsSystem.onPointerHoverLeave({ entity: entity as Entity, opts }, () => {
      if (this.hoverEntities.has(entity as number)) onLeave()
    })
  }

  getCameraPose(): { position: Vec3; rotation: Quat } | null {
    const t = Transform.getOrNull(engine.CameraEntity)
    if (!t) return null
    return {
      position: { x: t.position.x, y: t.position.y, z: t.position.z },
      rotation: { x: t.rotation.x, y: t.rotation.y, z: t.rotation.z, w: t.rotation.w },
    }
  }

  /** A giveaway kiosk's mannequin (see mannequin.ts); `player` copies the visitor's avatar as the scene knows it now. */
  setAvatarShape(entity: EntityHandle, avatar: { bodyShape: 'male' | 'female' | 'player'; wearables: string[] }): void {
    let visitor = null
    if (avatar.bodyShape === 'player') {
      const base = AvatarBase.getOrNull(engine.PlayerEntity)
      const equipped = AvatarEquippedData.getOrNull(engine.PlayerEntity)
      visitor = {
        bodyShapeUrn: base?.bodyShapeUrn, wearableUrns: equipped?.wearableUrns ?? [],
        skinColor: base?.skinColor, hairColor: base?.hairColor, eyesColor: base?.eyesColor,
      }
    }
    AvatarShape.createOrReplace(entity as Entity, mannequinShape(`virvi-kiosk-${entity}`, avatar, visitor))
  }

  /** A caption file (LIV-42): the scene's own fetch, which Decentraland allows for https URLs. */
  async fetchText(url: string): Promise<string> {
    const trimmed = typeof url === 'string' ? url.trim() : ''
    if (!isSafeExternalUrl(trimmed)) throw new Error('Invalid text URL')
    const res = await fetch(trimmed)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const declared = Number(res.headers?.get?.('content-length'))
    if (Number.isFinite(declared) && declared > CAPTION_MAX_BYTES) {
      throw new Error('Response too large')
    }
    const text = await res.text()
    if (text.length > CAPTION_MAX_BYTES) {
      throw new Error('Response too large')
    }
    return text
  }

  setText(entity: EntityHandle, text: string, opts: { fontSize: number }): void {
    TextShape.createOrReplace(entity as Entity, {
      text,
      fontSize: opts.fontSize,
      textColor: Color4.White(),
      outlineWidth: 0.1,
      outlineColor: Color4.Black(),
    })
  }

  // ---------------------------------------------------------------------------
  // Player Actions
  // ---------------------------------------------------------------------------

  async openUrl(url: string): Promise<void> {
    const trimmed = typeof url === 'string' ? url.trim() : ''
    if (!isSafeExternalUrl(trimmed)) {
      return
    }
    try {
      const { openExternalUrl } = await import(
        '~system/RestrictedActions' as any
      )
      openExternalUrl({ url: trimmed })
    } catch {
      // Not available outside DCL runtime
    }
  }

  async teleportPlayer(destination: string): Promise<void> {
    const clean = typeof destination === 'string' ? destination.replace(/\s+/g, '').toLowerCase() : ''
    if (!/^(-?\d{1,3},-?\d{1,3}|magic|crowd)$/.test(clean)) return
    try {
      const { requestTeleport } = await import(
        '~system/UserActionModule' as any
      )
      requestTeleport({ destination: clean })
    } catch {
      // Not available outside DCL runtime
    }
  }

  async movePlayer(
    position: Vec3,
    cameraTarget?: Vec3,
  ): Promise<void> {
    if (!isFiniteVec3(position)) return
    if (cameraTarget !== undefined && !isFiniteVec3(cameraTarget)) return
    try {
      const { movePlayerTo } = await import(
        '~system/RestrictedActions' as any
      )
      const opts: any = {
        newRelativePosition: Vector3.create(
          position.x,
          position.y,
          position.z,
        ),
      }
      if (cameraTarget) {
        opts.cameraTarget = Vector3.create(
          cameraTarget.x,
          cameraTarget.y,
          cameraTarget.z,
        )
      }
      movePlayerTo(opts)
    } catch {
      // Not available outside DCL runtime
    }
  }

  async triggerEmote(emoteId: string): Promise<void> {
    try {
      const { triggerEmote } = await import(
        '~system/RestrictedActions' as any
      )
      triggerEmote({ predefinedEmote: emoteId })
    } catch {
      // Not available outside DCL runtime
    }
  }

  // ---------------------------------------------------------------------------
  // Frame Loop
  // ---------------------------------------------------------------------------

  registerSystem(update: (dt: number) => void): void {
    engine.addSystem(update)
  }

  unregisterSystem(update: (dt: number) => void): void {
    engine.removeSystem(update)
  }
}

const sameVec = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => a.x === b.x && a.y === b.y && a.z === b.z
