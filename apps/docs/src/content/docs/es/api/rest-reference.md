---
title: Referencia de la API REST
description: Principales endpoints REST de Virvi con método, ruta y autenticación, además de la especificación OpenAPI en vivo del servidor.
---

## Aspectos básicos

- **URL base:** `https://virvi.io` en la nube de Virvi, o la `PUBLIC_URL` de tu instancia. Todas las rutas de la API empiezan con `/api/` (y también responden bajo `/api/v1/` con garantía de compatibilidad), excepto los hooks de plataforma (`/hook/...`).
- **Autenticación:** envía `Authorization: Bearer <token o clave de API>` en las rutas protegidas.
- **OpenAPI en vivo:** cada servidor publica `<base>/api/docs` (Swagger UI), `<base>/api/docs/json` y `<base>/api/docs/yaml`.
- **Trazabilidad:** cada respuesta incluye el encabezado `x-request-id`.

## Salud e instancia

- `GET /api/health` (público): estado del servidor, base de datos y esquema (`503` si Postgres no responde).
- `GET /api/status` (público): datos de la [página de estado](/docs/es/security/status/).
- `GET /api/instance` (público): modo, versión y marca de la instancia.

## Escenas, presets, elementos, reglas y estado

- Escenas: `GET|POST /api/scenes`, `GET|PUT|DELETE /api/scenes/:sceneId`, `POST /api/scenes/:sceneId/restore`, `PUT|DELETE /api/scenes/:sceneId/thumbnail`, `GET /api/scenes/:sceneId/backup.zip`, `GET /api/scenes/:sceneId/health`, `GET /api/scenes/:sceneId/activity`.
- Presets y horarios: `POST /api/scenes/:sceneId/presets`, `PATCH|DELETE /api/presets/:presetId`, `POST /api/presets/:presetId/activate`, `GET|POST /api/scenes/:sceneId/preset-schedules`, `PATCH|DELETE /api/preset-schedules/:scheduleId`.
- Elementos, instancias y proyecciones: `POST /api/presets/:presetId/elements`, `PUT|DELETE /api/elements/:elementId`, `POST /api/elements/:elementId/live`, `POST /api/elements/:elementId/instances`, `PUT|DELETE /api/instances/:instanceId`, `GET|POST /api/elements/:elementId/showings`.
- Reglas y estado de escena: `GET|POST /api/presets/:presetId/rules`, `PATCH|DELETE /api/rules/:ruleId`, `GET /api/scenes/:sceneId/state`, `PUT|DELETE /api/scenes/:sceneId/state/:key`, `PUT /api/scenes/:sceneId/state-settings`.
- Roles y colaboradores: `GET|POST /api/scenes/:sceneId/roles`, `DELETE /api/scenes/:sceneId/roles/:wallet`, `POST /api/scenes/:sceneId/transfer-host`, `GET|POST /api/scenes/:sceneId/collaborators`, `PUT|DELETE /api/scenes/:sceneId/collaborators/:userId`.

## Medios, modelos 3D, despliegues y plataformas

- Medios y catálogo: `GET /api/media`, `POST /api/media/upload`, `DELETE /api/media/:assetId`, `GET|POST /api/assets`, `PUT|DELETE /api/assets/:id`, `POST /api/assets/:id/{share,unshare,report}`, `GET /api/catalog/packs`, `GET|POST /api/scenes/:sceneId/library`.
- Despliegues en Decentraland e importación: `GET /api/scenes/:sceneId/dcl/destinations`, `POST /api/dcl/destinations`, `POST /api/dcl/destinations/:id/deploy`, `GET /api/deploy/:id`, `POST|GET /api/imports`.
- Hyperfy: `GET /api/hyperfy/app.hyp`, `GET|POST /api/hyperfy/worlds`, `POST /api/hyperfy/worlds/:id/rotate-key`, `DELETE /api/hyperfy/worlds/:id`, `GET /api/hyperfy/feed`.
- Eventos, Drops y Centro de mando: `GET|POST /api/events`, `GET|PUT|DELETE /api/events/:eventId`, `GET|POST /api/giveaways`, `GET /api/command-center/:eventId/status`, `POST /api/command-center/:eventId/broadcast`.
- Transmisiones, claves, webhooks y MCP: `POST /api/streaming/provision`, `GET|POST|DELETE /api/keys`, `GET|POST|DELETE /api/webhooks`, `POST /mcp`.
- Hooks de plataforma (Second Life / HTTP): `POST /hook/register`, `GET /hook/config`, `GET /hook/scene`, `GET|DELETE /api/hooks` (solo URLs públicas, hasta 20 por escena; nunca incluyen claves de transmisión).

Consulta la referencia completa con todos los parámetros detallados en la [versión en inglés](/docs/api/rest-reference/) o en `<base>/api/docs`.
