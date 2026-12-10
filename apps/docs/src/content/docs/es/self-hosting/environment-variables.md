---
title: Variables de entorno
description: Variables de entorno principales que lee el servidor de Virvi, sus valores por defecto y cuándo configurarlas.
sidebar:
  order: 3
---

El servidor lee su configuración al arrancar (`apps/server/src/config.ts`). Tras editar `.env`, reinicia el contenedor (`docker compose up -d`); las variables `NEXT_PUBLIC_*` requieren recompilar la imagen. Nunca subas secretos a Git.

## Obligatorias

- `DATABASE_URL`: cadena de conexión PostgreSQL.
- `JWT_SECRET`: cadena aleatoria larga (`openssl rand -hex 32`), obligatoria en producción. Cambiarla cierra todas las sesiones.
- `PUBLIC_URL`: origen público del servidor (por ejemplo `https://virvi.example.com`).
- `REDIS_URL`: obligatoria en modo `scalable`.

## Red, proxy y almacenamiento

- `VIRVI_MODE`: `single` (predeterminado), `scalable` o `cloud`.
- `PORT`: puerto HTTP y WebSocket (`3010`).
- `TRUST_PROXY_HOPS`: número de proxies confiables delante del servidor (`0` sin proxy, `1` con nginx/Caddy, `2` en Railway).
- `RATE_LIMIT_MAX` (`300`), `MAX_UPLOAD_MB` (`100`), `DASHBOARD_DIR`, `DOCS_DIR`.
- `STORAGE_PROVIDER`: `local`, `s3` o `r2` (`S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `CDN_URL`).

## Funciones opcionales

- **Inicio de sesión y correo:** `GOOGLE_CLIENT_ID`/`SECRET`, `DISCORD_CLIENT_ID`/`SECRET`, `OAUTH_CALLBACK_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`.
- **Asistente y Design Studio:** `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `ASSISTANT_ENABLED`, `ASSISTANT_AUDIENCE`, `STUDIO_MACHINES` (`docker` para autoalojamiento).
- **Transmisiones en vivo:** `ENABLE_STREAMING`, `RTMP_INGEST_URL`, `HLS_BASE_URL`, `STREAMING_WEBHOOK_KEY`.
- **Decentraland y Drops:** `VIRVI_DCL_DEPLOY_KEY`, `VIRVI_DCL_PARCEL_DEPLOY_KEY`, `GIVEAWAY_WALLET_SECRET` (64 caracteres hex; haz copia de seguridad), `GIVEAWAY_GAS_KEY`.
- **Métricas:** `ENABLE_METRICS=true` + `METRICS_TOKEN` para habilitar `/metrics`.

Consulta la tabla exhaustiva de todas las variables y argumentos de compilación en la [referencia completa en inglés](/docs/self-hosting/environment-variables/).
