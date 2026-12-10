---
title: Manual de simulacro de recuperación ante desastres
description: Guía reproducible paso a paso para recuperarte de una caída del servicio alojado usando tu copia de seguridad, virvi-recover y un servidor autoalojado de Virvi.
---

Este manual demuestra que puedes restaurar tus espacios, realizar un evento y reconciliar asistencia de BEATs **sin depender de `virvi.io`**, usando únicamente tus propias copias de seguridad y herramientas de código abierto alojadas en GitHub (cubierto automáticamente por `apps/server/test/disaster-recovery-drill.test.ts`).

## Requisitos previos (antes del evento)

1. Un respaldo reciente `virvi-export.zip` en tu propio almacenamiento (**Configuración → Copias de seguridad automáticas** o **Exportar tus datos**).
2. `virvi-recover.mjs` descargado de [GitHub Releases](https://github.com/virvi-xr/virvi/releases) (Node.js 18+, cero dependencias).
3. Opcional: respaldo de escena independiente (**Descargar respaldo (sin Virvi)**) para Decentraland.
4. Docker + Docker Compose en cualquier máquina Linux, macOS o VPS bajo tu control.

## Pasos de recuperación

1. **Verificar e inspeccionar sin conexión:**
   ```sh
   node virvi-recover.mjs verify virvi-export.zip
   node virvi-recover.mjs summary virvi-export.zip
   node virvi-recover.mjs extract virvi-export.zip ./recovered-export
   ```
2. **Levantar un servidor Virvi independiente:**
   ```sh
   git clone https://github.com/virvi-xr/virvi.git && cd virvi
   cp .env.example .env
   docker compose -f docker-compose.single.yml up -d
   ```
3. **Importar escenas y eventos:** inicia sesión en tu instancia local y sube `virvi-export.zip` en **Configuración → Importar una exportación de Virvi** (`POST /api/me/import`). El servidor valida todos los SHA-256 de `manifest.json` y restaura todo atómicamente.
4. **Reconectar mundos:** vincula tus escenas en Decentraland o apunta tus mundos Hyperfy a tu servidor propio.
5. **Reconciliar BEATs sin duplicados:** excluye las billeteras ya marcadas como `minted` en `./recovered-export/beats/<beat-id>/attendance.csv` antes de emitir los reclamos restantes.

## Métricas registradas

- **RPO:** ≤ 24 horas (respaldo diario automático) o **0** con **Respaldar ahora**.
- **RTO:** < 5 segundos para verificar e importar en pruebas automatizadas; ~10–15 minutos en un VPS limpio con Docker.
