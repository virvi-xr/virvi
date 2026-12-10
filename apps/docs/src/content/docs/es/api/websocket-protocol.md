---
title: Protocolo WebSocket
description: Las salas Colyseus y los tipos de mensajes que Virvi usa para la sincronización en tiempo real de escenas y el Centro de mando.
---

La sincronización en tiempo real usa [Colyseus](https://colyseus.io/) 0.15 sobre WebSocket en el mismo host y puerto que la API (`wss://<tu servidor>`). El SDK gestiona esto automáticamente; usa esta guía si escribes un cliente propio.

Se requiere un **token de sesión JWT** (las claves de API y refresh tokens no funcionan en WebSocket).

## Sala `virvi_scene`

Una sala por escena (`sceneId`):

```typescript
import { Client } from 'colyseus.js'

const client = new Client('wss://virvi.example.com')
const room = await client.joinOrCreate('virvi_scene', {
  sceneId: '…',
  sessionToken: accessToken, // opcional: sin token entras como visitante anónimo
  clientType: 'analytics',   // o 'host' (solo anfitrión, coanfitriones y editores)
  user: { id: '…', displayName: 'Yo', connectedWallet: '0x…' },
})
room.onMessage('scene_preset_update', (msg) => { /* ... */ })
```

- **Cliente → servidor:** `scene_preset_update`, `scene_change_preset`, `scene_setting_update`, `scene_video_update`, `transform_draft`, `transform_end`, `scene_moderator_message`, `scene_moderator_crash`, `scene_sound_locator`, `user_message` ([Eventos multijugador](/docs/es/custom-features/multiplayer-events/)) y `auth_renew`.
- **Servidor → cliente:** `scene_preset_update` (`init` y actualizaciones), `scene_preset_update_ack`, `scene_change_preset`, `scene_video_status`, `screen_showings`, `transform_draft*`, `user_message`, `host_joined`, `host_left`, `auth_status`, `venue_access`, `access_revoked`, `auth_renew_ack` y `virvi_error`.

## Sala `virvi_command_center`

Una sala por evento (`eventId`), reservada al propietario del evento o administrador de instancia:
- `cross_world_update` envía una acción a los [hooks de plataforma](/docs/es/api/rest-reference/) de las escenas vinculadas bajo tu control.
- `command_center_status` actualiza el estado cada 5 segundos y `cross_world_dispatched` confirma cada difusión.
