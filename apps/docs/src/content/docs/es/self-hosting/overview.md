---
title: Resumen de autoalojamiento
description: De qué se compone un servidor autoalojado de Virvi, qué modo elegir, qué sirve y dónde ejecutarlo.
sidebar:
  order: 1
---

Virvi es software de código abierto (GPL-3.0; el paquete `@virvixr/dcl` que va en tus escenas es Apache-2.0). Una instalación autoalojada desbloquea todas las funciones: sin facturación y sin límites de plan.

## Componentes necesarios

- **Servidor Virvi (obligatorio):** una sola imagen Docker desde el `Dockerfile` raíz que incluye la API (Fastify), salas en tiempo real (Colyseus), el panel y esta documentación en un solo puerto (`3010`).
- **PostgreSQL (obligatorio):** Postgres 16 en Compose, o cualquier instancia accesible por el servidor.
- **Redis (solo modo `scalable`):** comparte las salas en tiempo real entre múltiples nodos.
- **Almacenamiento de archivos (obligatorio):** disco local por defecto o bucket S3/R2/MinIO.
- **Servidor de streaming (opcional):** `apps/streaming` (entrada RTMP, salida HLS).

## Modos (`VIRVI_MODE`)

| Característica | `single` (predeterminado) | `scalable` |
|---|---|---|
| Servidores | Uno | Varios detrás de un balanceador |
| Salas en tiempo real | En memoria | Redis (`REDIS_URL` requerido) |
| Almacenamiento | Disco local o S3/R2 | S3/R2 en múltiples nodos |
| Salas por servidor (`MAX_ROOMS`) | 50 | 500 |
| Primera cuenta registrada | Administrador de instancia | Administrador de instancia |

El tercer modo (`cloud`) es exclusivo para el servicio alojado `virvi.io`.

## Inicio rápido

```bash
git clone https://github.com/virvi-xr/virvi.git && cd virvi
printf 'JWT_SECRET=%s\nPOSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 16)" > .env
docker compose -f docker-compose.single.yml up -d --build
curl -s http://localhost:3010/api/health
```

Abre `http://localhost:3010` y regístrate de inmediato: la primera cuenta pasa a ser administradora de la instancia. Para usar tu propio dominio consulta [Docker Compose](/docs/es/self-hosting/docker-compose/).

## Marca propia (Branding)

Los administradores de instancias autoalojadas pueden personalizar logotipo (PNG/WebP/SVG hasta 512 KB), nombre y favicon en **Configuración → Marca** (o vía `PUT|DELETE /api/instance/branding`).
