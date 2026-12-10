---
title: Configuración de Resonite (BEATs y medios en vivo)
description: Conecta un mundo de Resonite a Virvi usando ProtoFlux puro —sin mods— para reclamos rotativos de BEATs y medios de escena en vivo.
---

El conector de Virvi para Resonite funciona con llamadas HTTP nativas de **ProtoFlux** (`GET String`) y `StaticTexture2D`, sin necesidad de mods comunitarios ni puentes externos.

## 1. Conecta tu mundo de Resonite en Virvi

1. Abre tu panel de Virvi, ve a **Sync** y elige tu escena.
2. Baja hasta **Mundos de Resonite**, escribe un nombre para tu mundo (por ejemplo `Friday VR Club`) y haz clic en **Conectar mundo de Resonite**.
3. Copia la clave de un solo uso (`virvi_res_...`).

## 2. Consulta tu escena y BEAT activo desde ProtoFlux

Usa un nodo ProtoFlux **GET String** cada 15–20 segundos (o siguiendo el temporizador `refreshInMs` de tu kiosco BEAT):

- **URL:** `https://virvi.io/api/resonite/world/state`
- **Encabezados:**
  - `Authorization: Bearer <tu clave virvi_res_...>` (o `X-Virvi-World-Key: <tu clave virvi_res_...>`)
  - `X-Virvi-App-Version: 1.0.0`

El servidor registra el latido `lastSeenAt` y la versión del conector en la página **Sync** y devuelve un JSON compacto con `world`, `scene`, `beat` (`code`, `claimUrl`, `qrUrl`, `refreshInMs`, `minPresentSeconds`), `videos`, `images` y `models`.

## 3. Conectar un kiosco de asistencia BEAT en Resonite

1. Crea un BEAT en Virvi vinculado a tu escena y asegúrate de marcar **En mundos de Resonite que muestren sus escenas**.
2. Muestra `beat.name` y `beat.imageUrl` en un panel con un botón para aceptar el seguimiento de asistencia.
3. Cuenta localmente en ProtoFlux el tiempo del usuario hasta alcanzar `beat.minPresentSeconds`.
4. Al cumplir el tiempo, muestra un plano con `StaticTexture2D` apuntando a `beat.qrUrl` (actualizado cada `refreshInMs` ms) junto con un componente **Hyperlink** hacia `beat.claimUrl`.
5. Los visitantes escanean el QR o abren el enlace para reclamar en `virvi.io/claim`.

## 4. Conectar pantallas de video e imágenes

Vincula `VideoTextureProvider.URL` a `videos[0].src` y `StaticTexture2D.URL` a `images[0].src` mientras `enabled` sea `true` para que los cambios del panel se reflejen automáticamente en tu mundo de Resonite.
