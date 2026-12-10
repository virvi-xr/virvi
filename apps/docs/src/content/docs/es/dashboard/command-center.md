---
title: Centro de mando
description: Supervisa las escenas vinculadas a un evento y envía una misma acción a todos sus webhooks de plataforma a la vez.
---

El **Centro de mando** (en la barra lateral del panel) muestra todas las escenas vinculadas a uno de tus eventos y envía acciones a todas ellas en conjunto.

## Cómo usarlo

1. Crea un evento en **Eventos** y vincula escenas a él.
2. Abre **Centro de mando**. Si uno de tus eventos está en vivo, se abre directamente; si no, elige el evento.
3. Cada escena vinculada aparece como una tarjeta con su nombre, miniatura, plataforma e indicador de si su último despliegue está activo.
4. En **Difundir a todos los mundos**, elige una pestaña y envía:
   - **Enviar mensaje:** texto, color y tamaño de fuente (`{ type: 'show_message', text, color, fontSize }`).
   - **Cambiar preset:** un ID de preset (`{ type: 'switch_preset', presetId }`).
   - **Alternar elemento:** un ID de elemento y encendido/apagado (`{ type: 'toggle_element', elementId, enabled }`).
5. El **Registro de actividad** lista todo lo que enviaste durante la sesión.

Solo la persona propietaria del evento (o un administrador de la instancia) puede abrir un evento aquí.

## Qué evento abre por defecto

- **Un evento en vivo:** si tienes un evento activo, el Centro de mando lo abre automáticamente (si hay varios, abre el que comenzó primero). Los eventos activos muestran **(en vivo ahora)** en el selector.
- **Eventos sin hora de fin** cuentan como en vivo durante sus primeras 24 horas.
- **Enlace directo:** `/command-center?event=<ID del evento>` abre ese evento específico, esté en vivo o no.
- **Tu elección se conserva:** una vez que seleccionas un evento manualmente, la página no cambia sola aunque empiece otro evento.

## A dónde llegan las difusiones

Cada difusión se envía a los **webhooks de plataforma** de cada escena vinculada donde tengas acceso completo (anfitrión o coanfitrión): las URLs de callback registradas con `/hook/register` por integraciones solo HTTP. Cada una recibe un `POST` como:

```json
{ "action": "cross_world_update", "eventId": "…", "type": "switch_preset", "presetId": "…" }
```

Esto **no** modifica las escenas directamente y los jugadores en escenas de Decentraland o Hyperfy con el SDK de Virvi no lo reciben. Para cambiar presets para todos los jugadores, cámbialos en cada escena (desde el panel, el HUD o `POST /api/presets/:presetId/activate`). La integración del webhook decide cómo ejecutar cada acción.

## Estado y API

La página actualiza el estado cada 5 segundos por WebSocket (o cada 10 segundos si no logra conectar).

- `GET /api/command-center/:eventId/status`
- `POST /api/command-center/:eventId/broadcast` con `{ action, targetScenes? }` (`targetScenes`: lista de IDs de escena o `'all'`)
- La sala `virvi_command_center`. Consulta [Protocolo WebSocket](/docs/api/websocket-protocol/#virvi_command_center).
