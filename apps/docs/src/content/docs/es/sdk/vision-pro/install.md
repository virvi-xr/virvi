---
title: Configuración de Apple Vision Pro HUD y AR
description: Vincula la app de Virvi en Apple Vision Pro para ver escenas espaciales y administrar presets y transmisiones en vivo en visionOS.
---

La **app de Virvi para Apple Vision Pro** renderiza tus escenas de Virvi de forma nativa en el espacio de visionOS e incluye un HUD integrado para que anfitriones y editores cambien presets, ajusten el diseño y controlen transmisiones en vivo sin salir de Apple Vision Pro.

## Qué necesitas

- Un Apple Vision Pro con visionOS 2 o posterior.
- La app de Virvi para visionOS desde [virvi.io/downloads](https://virvi.io/downloads/).
- Una cuenta de Virvi con acceso al menos a una escena.

## Vincular tu Apple Vision Pro

1. Abre la app de Virvi en Apple Vision Pro.
2. La app muestra un código de vinculación y un código QR hacia `virvi.io/pair/headset/<code>`.
3. Escanea el QR con tu iPhone o abre la URL en un navegador, inicia sesión en Virvi y aprueba el dispositivo.
4. Elige **Visor personal** para tener controles completos de Builder y Stream, o **Visor compartido** para un modo exhibición / galería bloqueado.

## Qué puedes administrar desde el visor

- **Reproducción espacial en vivo:** pantallas de video (transmisiones HLS en vivo, listas de reproducción y proyecciones programadas), imágenes, modelos 3D GLB y audio espacial sincronizados por WebSocket con tu panel de Virvi.
- **Pestaña Stream:** revisa cada pantalla de video del preset activo, toca **Elegir transmisión** para cambiar entre tus transmisiones en vivo de Virvi, activa/desactiva **En vivo** o cambia la **Imagen fuera de aire** (los visores compartidos no pueden listar transmisiones privadas ni cambiar fuentes).
- **Presets y diseño:** cambia el preset activo o inspecciona y reubica elementos cuando usas un visor personal con permisos de edición.

## Revocar acceso

Para desconectar un Apple Vision Pro en cualquier momento, ve a **Configuración → Billeteras y dispositivos → Visores vinculados** en [virvi.io](https://virvi.io/settings?tab=wallets) y selecciona **Revocar**. La sesión del visor finaliza de inmediato.
