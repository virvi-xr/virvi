---
title: Estado de escena
description: Un almacén compartido clave-valor por escena, guardado por Virvi, que el código de tu escena lee y escribe para que todos los visitantes vean el mismo estado.
---

El **estado de escena** es un pequeño almacén clave-valor que Virvi guarda en el servidor para cada escena. Tu código lee y escribe valores y todos los visitantes ven exactamente el mismo estado, incluso tras reinicios, reconexiones o llegadas tardías. Ideal para rondas de juego, puertas abiertas/cerradas, contadores compartidos o récords (disponible desde `@virvixr/dcl` 2.24.0).

## En el código de tu escena

```ts
import { createVirvi } from '@virvixr/dcl'

const virvi = await createVirvi()

// Leer
const round = virvi.state.get('round')
virvi.state.all()

// Escuchar una clave o todas con '*'
const stop = virvi.state.on('round', (value) => showRound(Number(value ?? 1)))

// Escribir o eliminar
try {
  await virvi.state.set('round', 2)
  await virvi.state.delete('doors')
} catch (err) {
  // err.code: forbidden, bad_key, bad_value, value_too_large, too_many_keys, rate_limited, not_connected, state_timeout
}
```

- **Claves:** de 1 a 64 caracteres (`a-z`, `A-Z`, `0-9`, `_ . : -`), hasta **100 claves** por escena.
- **Valores:** cualquier JSON de hasta **4 KB** por clave.

## Quién puede modificarlo

Configúralo en la pestaña **Configuración** de la escena bajo **Estado de escena**:
- **Solo editores (predeterminado):** solo anfitrión, coanfitriones y editores pueden escribir desde el mundo. Úsalo para datos confiables.
- **Código de escena de cualquier visitante:** útil para contadores públicos o interruptores compartidos (trátalo siempre como dato no confiable; nunca para premios).

## Desde tu propio servidor

Tu backend puede leer y escribir mediante la API REST con una clave de API de editor (`GET /api/v1/scenes/$SCENE_ID/state` y `PUT /api/v1/scenes/$SCENE_ID/state/<clave>` con `{"value": ...}`). Nunca incrustes una clave de API en el código cliente de una escena.

## Cuándo usar cada herramienta

| Necesitas | Usa |
|---|---|
| Valores rápidos sin persistencia (posiciones, temporizador vivo) | [Eventos multijugador](/docs/es/custom-features/multiplayer-events/) |
| Controles editados desde el panel o HUD | [Widgets](/docs/es/custom-features/widgets/) |
| Datos guardados por jugador individual | Tu propio backend |
