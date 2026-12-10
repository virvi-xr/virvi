---
title: Construir un adaptador
description: Cómo agregar soporte de Virvi a una nueva plataforma implementando VirviPlatformAdapter dentro del monorepo de Virvi.
---

Un **adaptador** le indica a `@virvixr/core` cómo dibujar y gestionar entidades en una plataforma específica. `@virvixr/core` decide **qué** mostrar; el adaptador solo decide **cómo**. El adaptador de Decentraland (`packages/adapter-dcl`) es el ejemplo de referencia.

## Antes de empezar

- `@virvixr/core`, `@virvixr/shared` y `@virvixr/client` son paquetes internos del workspace: construye tu adaptador dentro del monorepo bajo `packages/`.
- Si la plataforma solo puede hacer llamadas HTTP, no necesitas un adaptador: usa los [hooks de plataforma](/docs/es/api/rest-reference/).

## Pasos

1. Crea `packages/adapter-tuplataforma/` con un `package.json` que dependa de `@virvixr/core`, `@virvixr/shared` y `@virvixr/client` vía `workspace:*`.
2. Implementa `VirviPlatformAdapter` desde `@virvixr/shared` ([Referencia de la API de adaptadores](/docs/es/sdk/api-reference/)).
3. Declara `capabilities` con precisión (`video`, `gltfModels`, `spatialUI`, etc.).
4. Implementa `signedRequest` si la plataforma puede firmar solicitudes para autenticar editores; sin ella, los usuarios entran como invitados de solo lectura.
5. Exporta una función `createVirvi(config)` que instancie `new Virvi(new MyAdapter())` y llame a `await virvi.init(...)`.
6. Ejecuta `pnpm install` en la raíz del repositorio y luego `pnpm turbo build`.

## Principios

- **Core controla la lógica:** estado de escena, salas, presets y cambio entre transmisión en vivo y contenido fuera de aire.
- **El adaptador solo renderiza** y expone métodos opcionales (`setSolidShape`, `onVideoEnded`, `getVideoPosition`) para habilitar marcos, listas de reproducción y proyecciones sincronizadas.
