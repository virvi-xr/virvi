---
title: Inicio rápido
description: Ejecuta tu propio servidor Virvi con Docker en minutos o configura un entorno local de desarrollo.
sidebar:
  order: 4
---

¿Usas Virvi alojado? Inicia sesión en [virvi.io](https://virvi.io) y salta a [Siguientes pasos](#siguientes-pasos).

## Opción 1: Docker (recomendado)

Necesitas Docker con Compose y `openssl`.

```bash
git clone https://github.com/virvi-xr/virvi.git
cd virvi

# Secretos para Compose (lee .env en esta carpeta)
printf 'JWT_SECRET=%s\nPOSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 16)" > .env

# Compila e inicia Postgres + Virvi
docker compose -f docker-compose.single.yml up -d --build

# Comprueba la salud del servidor
curl -s http://localhost:3010/api/health
```

Abre `http://localhost:3010` y regístrate. La primera cuenta se convierte en administradora de la instancia.

Esto funciona en `localhost:3010`. Para servirlo en tu propio dominio, consulta [Your own domain](/docs/self-hosting/docker-compose/#your-own-domain).

## Opción 2: Desarrollo local

Necesitas Node.js 20 o superior, pnpm 9 (`corepack enable`) y Docker (para Postgres).

```bash
git clone https://github.com/virvi-xr/virvi.git
cd virvi

# Postgres, Redis y MinIO
docker compose -f docker-compose.dev.yml up -d

# Instala y compila todos los paquetes
pnpm install
pnpm turbo build

# Crea las tablas en la base de datos (una vez y tras cambios de esquema)
cd apps/server
DATABASE_URL="postgresql://vlm:vlm_dev@localhost:5432/vlm" npx drizzle-kit push

# Inicia el servidor API en :3010
DATABASE_URL="postgresql://vlm:vlm_dev@localhost:5432/vlm" \
JWT_SECRET="dev-secret" \
WEB_APP_URL=http://localhost:3000 \
pnpm dev
```

En otra terminal, inicia el panel en `http://localhost:3000`:

```bash
cd apps/web
NEXT_PUBLIC_API_URL=http://localhost:3010 \
NEXT_PUBLIC_WSS_URL=ws://localhost:3010 \
pnpm dev
```

El servidor no crea tablas automáticamente fuera de Docker: ejecuta `drizzle-kit push` primero o las solicitudes fallarán.

## Opción 3: Alojamiento en la nube

El repositorio incluye configuraciones para Railway (`.railway/railway.ts`), Render (`render.yaml`) y Fly.io (`fly.toml`). Cada uno requiere una base de datos Postgres y unas pocas variables de entorno. Consulta [Where to run it](/docs/self-hosting/overview/#where-to-run-it).

## Siguientes pasos

1. [Conceptos básicos](/docs/es/getting-started/concepts/): escenas, presets y elementos.
2. [Biblioteca de medios](/docs/es/dashboard/media-library/): sube lo que mostrará tu escena.
3. [Instalación en Decentraland](/docs/es/sdk/decentraland/install/): conecta una escena de Decentraland.
4. [Instalación en Hyperfy](/docs/es/sdk/hyperfy/install/): conecta un mundo de Hyperfy.
