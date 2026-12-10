---
title: Actualización y solución de problemas
description: Cómo actualizar un servidor autoalojado de Virvi, revisar su salud, leer registros y resolver los errores más frecuentes.
sidebar:
  order: 4
---

Los comandos usan `docker-compose.single.yml` (cámbialo por `docker-compose.scalable.yml` en modo escalable).

## Actualizar

```bash
# 1. Respalda la base de datos
docker compose -f docker-compose.single.yml exec -T postgres pg_dump -U vlm vlm > virvi-$(date +%F).sql # virvi-rename: keep

# 2. Descarga los cambios, recompila y reinicia
git pull
docker compose -f docker-compose.single.yml build
docker compose -f docker-compose.single.yml up -d

# 3. Verifica salud y registros
curl -s http://localhost:3010/api/health
docker compose -f docker-compose.single.yml logs --tail 100 virvi
```

El esquema de base de datos se actualiza automáticamente al arrancar mediante migraciones SQL versionadas de Drizzle (`apps/server/drizzle/`), protegidas por un bloqueo consultivo de Postgres. Los volúmenes de subidas y base de datos se conservan (salvo que ejecutes `down -v`).

## Problemas frecuentes

- **El servidor se detiene al arrancar:** revisa que `DATABASE_URL` y `JWT_SECRET` estén configurados en `.env` y sin errores tipográficos en `TRIALS_ENABLED` o `SCENE_BUILD_RUNNER`.
- **`/api/health` responde `503`:** comprueba que `postgres` esté en ejecución, que la contraseña coincida con la del volumen inicial y agrega `?sslmode=require` si usas una base administrada.
- **El panel carga pero falla o apunta a `localhost:3010`:** define `PUBLIC_URL` y `NEXT_PUBLIC_WSS_URL` en `.env` y recompila la imagen.
- **Todos alcanzan el límite de velocidad o aparece un solo visitante:** ajusta `TRUST_PROXY_HOPS` al número real de proxies delante del servidor (`0` sin proxy, `1` con Caddy/nginx, `2` en Railway).
- **Los jugadores en distintos nodos no se ven:** en modo `scalable`, todos los nodos deben apuntar al mismo `REDIS_URL`.
- **Los correos no llegan:** configura `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` y `EMAIL_FROM` y reinicia con `docker compose up -d`.
