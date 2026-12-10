---
title: Referencia de la API de adaptadores
description: La interfaz VirviPlatformAdapter que implementa cada adaptador de plataforma y las banderas PlatformCapabilities que informa.
---

Este es el contrato entre `@virvixr/core` y cada plataforma, definido en `packages/shared/src/platform.ts`. Solo lo necesitas si vas a [construir un adaptador](/docs/es/sdk/building-an-adapter/); para los métodos disponibles desde código de escena consulta [Resumen del SDK](/docs/es/sdk/overview/).

## Grupos de métodos de `VirviPlatformAdapter`

- **Identidad y sesión:** `getPlatformUser()`, `getAuthProof()`, y opcionalmente `signedRequest?()`, `hudProtocol?`, `analytics?`.
- **Metadatos de escena:** `getSceneInfo()`, `getEnvironment()`.
- **Entidades:** `createEntity()`, `destroyEntity()`, `entityExists()`, y opcionalmente `adoptEntity?()`, `releaseUnadopted?()`, `setName?()`, `entityCount?()`.
- **Transformación y renderizado:** `setTransform()`, `setPlaneRenderer()`, `setGltfModel()`, `setMaterial()`, `setVideoMaterial()`, y opcionalmente `resolveModelSrc?()`, `setSolidShape?()`, `setText?()`.
- **Video y audio:** `createVideoPlayer()`, `updateVideoSource()`, `setVideoVolume()`, `getVideoState()`, `setAudioSource()`, `playAudio()`, `stopAudio()`, y opcionalmente `getVideoPosition?()`, `onVideoEnded?()`.
- **Física, entrada y jugador:** `setCollider()`, `removeCollider()`, `onPointerDown()`, `removePointerEvents()`, `onPointerHover?()`, `openUrl()`, `teleportPlayer()`, `movePlayer()`, `triggerEmote()`, `getCameraPose?()`.
- **Bucle de fotogramas y capacidades:** `registerSystem()`, `unregisterSystem()` y `readonly capabilities: PlatformCapabilities`.

## `PlatformCapabilities`

Declara de forma honesta qué soporta la plataforma (`video`, `spatialAudio`, `gltfModels`, `customEmotes`, `playerTeleport`, `externalUrls`, `nftDisplay`, `colliders`, `spatialUI`, `screenSpaceUI`, `maxEntities?`, `platformName`, `platformVersion?`). `@virvixr/core` omite automáticamente videos o modelos cuando sus banderas son `false` y usa `maxEntities` para el presupuesto de marcos.
