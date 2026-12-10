---
title: Docker Compose
description: Ejecuta Virvi con los archivos Docker Compose del repositorio paso a paso, con dominio propio, modo escalable y transmisión en vivo.
sidebar:
  order: 2
---

El repositorio incluye tres archivos Compose en la raíz:
- `docker-compose.single.yml`: `postgres` (16) + `virvi` (un solo servidor, sin Redis).
- `docker-compose.scalable.yml`: `postgres` (16) + `redis` (7) + `virvi-1` / `virvi-2` detrás de Caddy.
- `docker-compose.dev.yml`: `postgres`, `redis` y `minio` para desarrollo local.

## Modo `single`

```bash
git clone https://github.com/virvi-xr/virvi.git && cd virvi
cat > .env <<EOF
JWT_SECRET=$(openssl rand -hex 32)
POSTGRES_PASSWORD=$(openssl rand -hex 16)
PUBLIC_URL=http://localhost:3010
PORT=3010
EOF
docker compose -f docker-compose.single.yml up -d --build
curl -s http://localhost:3010/api/health
```

Define `POSTGRES_PASSWORD` antes del primer arranque; cambiarlo después rompe la conexión con el volumen existente.

## Tu propio dominio

El panel es una exportación estática compilada en la imagen. Para publicar en `https://virvi.example.com`, agrega a `.env` y recompila:

```bash
PUBLIC_URL=https://virvi.example.com
NEXT_PUBLIC_WSS_URL=wss://virvi.example.com
TRUST_PROXY_HOPS=1
```

Coloca un proxy inverso HTTPS (Caddy, nginx o Traefik) delante con soporte para actualizaciones WebSocket en el puerto `3010`.

## Modo escalable y transmisión en vivo

- `docker compose -f docker-compose.scalable.yml up -d --build` coordina salas en tiempo real con Redis y enruta cada nodo mediante `ROOM_SERVER_PATH` (`/n1`, `/n2`) en `deploy/caddy/Caddyfile.scalable`.
- Para transmisiones en vivo, compila y ejecuta `apps/streaming/Dockerfile` (puertos `1935` RTMP y `8000` HLS) compartiendo `STREAMING_WEBHOOK_KEY` / `VIRVI_WEBHOOK_KEY` y activando `ENABLE_STREAMING=true`.

## Detener

```bash
docker compose -f docker-compose.single.yml down      # detiene conservando volúmenes
docker compose -f docker-compose.single.yml down -v   # detiene y ELIMINA base de datos y subidas
```
