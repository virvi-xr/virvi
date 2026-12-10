---
title: HUD y scripts de pantalla para Second Life
description: Conecta prims de Second Life a Virvi v2 y administra tu escena en el mundo con el HUD de Virvi para Second Life.
---

Virvi es compatible con Second Life mediante dos componentes incluidos en `packages/second-life/`:

1. **Scripts de visualización** (`Virvi_VideoScreen.lsl`, `Virvi_ImageDisplay.lsl`, `Virvi_SceneController.lsl`) que registran callbacks HTTP LSL en `/hook/register` y muestran transmisiones de video en vivo, imágenes fuera de aire e imágenes de escena en caras multimedia de prims.
2. **El HUD de Virvi para Second Life** (`Virvi_HUD.lsl`), que se vincula a tu cuenta de Virvi con un código corto (sin requerir billetera cripto) para que anfitriones, coanfitriones y editores cambien presets y activen o desactiven pantallas e imágenes directamente dentro de Second Life.

## 1. Scripts de visualización (configuración en prims)

1. Abre tu escena en el panel de Virvi y copia su **ID de escena** (UUID) y el **ID** o **ID personalizado** del elemento.
2. Arrastra `Virvi_VideoScreen.lsl` (para pantallas de video) o `Virvi_ImageDisplay.lsl` (para paneles de imagen) dentro del prim.
3. Configura `SCENE_ID`, `ELEMENT_ID` y `MEDIA_FACE` al inicio del script y guarda.
4. En construcciones con múltiples prims, coloca `Virvi_SceneController.lsl` en el prim raíz para registrar un único callback y reenviar actualizaciones mediante `llMessageLinked`.

Los scripts se vuelven a registrar automáticamente cada 4 minutos y tras reinicios de región (`CHANGED_REGION_START`).

## 2. Usar y vincular el HUD de Virvi en Second Life

1. Crea un prim pequeño de HUD, coloca `packages/second-life/Virvi_HUD.lsl`, define `SCENE_ID` y adjúntalo a cualquier punto del HUD (por ejemplo **Arriba a la derecha**).
2. Toca el HUD: llamará a `POST /api/sl/pair` y mostrará un código corto y enlace (`https://virvi.io/pair/sl/<CODE>`) en el chat local.
3. Abre el enlace con tu sesión iniciada en Virvi (con permisos de anfitrión, coanfitrión o editor) y haz clic en **Aprobar HUD de Second Life**.
4. En segundos, el HUD obtiene un pase de escena renovable cada hora (`POST /api/sl/pair/:code/claim`) y abre el menú para controlar **Presets**, **Pantallas de video** e **Imágenes**.

## Límites de LSL y seguridad

Todas las respuestas (`/api/sl/hud/state`) se mantienen muy por debajo del límite HTTP de 16 KB de Second Life (y las ediciones por debajo de 2 KB). Cada HUD usa un secreto propio almacenado solo como hash SHA-256 en el servidor y revocable en cualquier momento mediante `DELETE /api/sl/pairings/:id`.
