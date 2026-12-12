---
title: Instalación en Decentraland
description: Instala @virvixr/dcl en una escena de Decentraland SDK 7, conéctala a Virvi alojado o autoalojado y usa sus APIs desde código.
---

Todo lo necesario para Decentraland vive en un solo paquete de npm: `@virvixr/dcl`. Importa siempre desde `@virvixr/dcl` (los paquetes internos `@virvixr/core` y `@virvixr/adapter-dcl` no se publican por separado).

## Instalación

```bash
npm install @virvixr/dcl
npx @virvixr/dcl install
```

**Dependencia requerida:** `@dcl/sdk` 7.26.0 o superior.

`npx @virvixr/dcl install` copia el ícono del HUD en `images/virvi/hud-v.png` y el script de Creator Hub en `assets/scene/Scripts/VirviManager.ts`. Despliega ese ícono junto con tu escena.

## Uso básico

```typescript
import { createVirvi } from '@virvixr/dcl'

export async function main() {
  await createVirvi()
}
```

Eso es todo: el contenido configurado en el panel se renderiza automáticamente y el propietario ve el HUD de administración en la esquina superior derecha.

## Solo analíticas

```typescript
import { startVirviAnalytics } from '@virvixr/dcl'

export function main() {
  startVirviAnalytics()
}
```

Recopila visitas, recorridos, interacciones, pantallas y emotes sin HUD ni contenido en vivo. No necesitas cuenta previa: después inicia sesión en virvi.io con la wallet propietaria del LAND o World y reclama la escena.

## Mostrar modelos de Virvi en el mapa de Decentraland

Para escenas con código propio (o importadas), llama `await placeDeployedModels()` antes de `await createVirvi()` para que Decentraland incluya los modelos de Virvi en la instantánea del mapa y vista lejana:

```typescript
import { createVirvi, placeDeployedModels } from '@virvixr/dcl'

export async function main() {
  await placeDeployedModels()
  await createVirvi()
}
```

## Servidor autoalojado

```typescript
import { createVirvi } from '@virvixr/dcl'

export async function main() {
  await createVirvi({
    apiUrl: 'https://virvi.example.com',
    wssUrl: 'wss://virvi.example.com',
  })
}
```

Configura siempre tanto `apiUrl` como `wssUrl`.

## Creator Hub (sin terminal)

Descarga **Virvi Manager** desde [virvi.io/downloads](https://virvi.io/downloads/), descomprímelo en la carpeta Custom Items de Creator Hub, pulsa Refresh y arrástralo a tu escena. Deja `sceneId` en blanco si quieres poder configurar y editar la escena desde el HUD en el mundo.

Si el HUD abre pero dice que la edición está desactivada, mira [El HUD abre pero no puedo editar](/docs/es/sdk/decentraland/cant-edit/).
