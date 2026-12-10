---
title: Eventos multijugador
description: Envía mensajes personalizados en tiempo real entre jugadores de una escena con virvi.sendMessage y virvi.onMessage, y verifica quién envió cada uno.
---

`sendMessage` y `onMessage` envían tus propios mensajes en tiempo real entre todas las personas conectadas a una escena usando la sala de Virvi, sin tener que administrar tu propio servidor de red.

## Cómo funciona

- Cada escena de Virvi tiene una sala en tiempo real (`virvi_scene`).
- `sendMessage(id, data)` envía `{ messageId: id, data }` a todos los **demás** clientes de la sala (el emisor no recibe su propio mensaje).
- `onMessage(id, callback)` ejecuta `callback(data, from)` donde `from` es la identidad del emisor estampada por el servidor.
- Los mensajes no se almacenan: quienes se conectan después no ven mensajes anteriores.
- **Límites:** hasta ~4 KB por mensaje, `id` de hasta 128 caracteres, ráfaga de 20 mensajes y luego 10 por segundo por jugador (los excesos se descartan sin error).

## Enviar y recibir

```typescript
import { createVirvi } from '@virvixr/dcl'

export async function main() {
  const virvi = await createVirvi()

  const stop = virvi.onMessage('emoji-reaction', (data, from) => {
    const { emoji } = data as { emoji?: string }
    if (typeof emoji === 'string') showEmoji(emoji)
  })

  if (virvi.connectionState === 'connected') {
    virvi.sendMessage('emoji-reaction', { emoji: 'fire', at: Date.now() })
  }
}
```

## Verificar quién envió el mensaje (`from`)

Desde `@virvixr/dcl` 2.24.0, el servidor estampa `from` (`sessionId`, `userId`, `wallet`, `guest`, `staff`) y el código de escena no puede falsificarlo:

```typescript
virvi.onMessage('start-round', (data, from) => {
  if (!from?.staff) return // solo anfitrión, coanfitriones y editores
  startRound()
})
```

Valida siempre la forma de `data` como entrada no confiable, usa `from?.staff` para acciones privilegiadas y mantén las cargas útiles pequeñas (IDs o URLs en lugar de archivos). Para cancelar una escucha usa la función devuelta por `onMessage` o `virvi.offMessage(id)`.
