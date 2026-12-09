---
title: Resumen del SDK
description: Qué paquete de Virvi instalar, cómo encajan los paquetes del SDK y qué puede hacer el código de tu escena con Virvi.
---

## Qué paquete instalar

| Qué estás construyendo | Instala | Notas |
|---|---|---|
| Una escena de Decentraland SDK 7 | `@virvixr/dcl` desde npm | Consulta [Instalación en Decentraland](/docs/es/sdk/decentraland/install/). |
| Un mundo de Hyperfy | La app de Virvi (`virvi.hyp`) | Se descarga desde tu servidor Virvi, no desde npm. Consulta [Instalación en Hyperfy](/docs/es/sdk/hyperfy/install/). |
| Meta Quest (AR / VR) | App Virvi Quest | Descárgala en [virvi.io/downloads](https://virvi.io/downloads/). Consulta [Meta Quest HUD & AR Setup](/docs/sdk/quest/install/). |
| Apple Vision Pro (visionOS) | App Virvi visionOS | Descárgala en [virvi.io/downloads](https://virvi.io/downloads/). Consulta [Apple Vision Pro HUD & AR Setup](/docs/sdk/vision-pro/install/). |
| Second Life | Scripts LSL de Virvi (`packages/second-life/`) | Scripts v2 de Video/Imagen/Controlador + HUD emparejable. Consulta [Second Life Setup](/docs/sdk/second-life/install/). |
| Resonite | Conector ProtoFlux de Virvi | Conecta un mundo de Resonite para BEATs y pantallas en vivo. Consulta [Resonite Setup](/docs/sdk/resonite/install/). |
| Un script, bot o backend | `@virvixr/sdk` desde npm o HTTP directo | Cliente tipado para la [API REST](/docs/api/rest-reference/) con tu [clave de API](/docs/api/authentication/#api-keys). |
| Una plataforma que solo hace HTTP | Nada | Usa los [platform hooks](/docs/api/rest-reference/#platform-hooks) (`/hook/*`). |

## Cómo funciona

1. `createVirvi()` crea un adaptador de plataforma y una instancia de `Virvi`.
2. Se autentica con el servidor de Virvi usando la identidad de la plataforma (en Decentraland, una solicitud firmada de la wallet del jugador).
3. Se une a la sala en tiempo real de la escena (`virvi_scene`) y recibe el preset activo.
4. Los administradores de elementos invocan al adaptador para dibujar pantallas, imágenes, modelos y sonidos.
5. Cuando alguien edita la escena desde el panel o el HUD, el cambio se sincroniza al instante.

```typescript
import { createVirvi, type Virvi } from '@virvixr/dcl'

function whenConnected(virvi: Virvi, fn: () => void) {
  if (virvi.connectionState === 'connected') return fn()
  const off = virvi.onStateChange((state) => {
    if (state === 'connected') { off(); fn() }
  })
}

export async function main() {
  const virvi = await createVirvi()
  virvi.onMessage('game-event', (data) => console.log('recibido', data))
  whenConnected(virvi, () => virvi.sendMessage('game-event', { score: 100 }))
  virvi.track('level-complete', { level: 3 })
}
```

## El objeto `Virvi`

- `sendMessage(id, data?)` / `onMessage(id, callback)` / `offMessage(id, callback?)`: eventos multijugador en tiempo real entre visitantes de la sala.
- `track(name, props?)`: registra un evento personalizado de analíticas.
- `storage`: vista de solo lectura de los elementos y copias del preset activo (`videos`, `images`, `models`, `sounds`, `adSpaces`, `nfts`, `claimPoints`, `widgets`).
- `state`: almacén clave-valor compartido y persistente para la escena (`get`, `all`, `set`, `delete`, `on`).
- `onWidgetChange(id, listener)` / `onWidgetClick(id, listener)`: escucha cambios y pulsaciones de widgets del panel.
- `onStateChange(listener)` / `onActivePresetChanged(listener)` / `destroy()`.
