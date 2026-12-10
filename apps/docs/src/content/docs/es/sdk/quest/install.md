---
title: Configuración de Meta Quest HUD y AR
description: Vincula la app de Virvi en Meta Quest para previsualizar escenas en AR/VR, escanear habitaciones y gestionar transmisiones y diseño desde el visor.
---

La **app de Virvi para Meta Quest** lleva tus escenas de Virvi a Meta Quest en realidad mixta (AR passthrough) o VR, con un **Builder HUD** dentro del visor para colocar objetos, cambiar presets y controlar transmisiones en vivo sin quitarte el visor.

## Qué necesitas

- Un visor Meta Quest (Quest 2, Quest 3, Quest 3S o Quest Pro).
- La app de Virvi para Quest desde [virvi.io/downloads](https://virvi.io/downloads/).
- Una cuenta de Virvi (o una prueba gratuita de invitado para probar la vinculación y vista previa).

## Vincular tu Quest con Virvi

1. Abre la app de Virvi en tu visor Quest.
2. El visor muestra un código corto y un enlace QR (`virvi.io/pair/headset/<code>`).
3. En tu teléfono o computadora, abre ese enlace, inicia sesión en Virvi y elige **Aprobar visor**.
4. Elige entre **Visor personal** (acceso completo a tus escenas, Builder HUD y controles de transmisión) o **Visor compartido / Kiosco** (vista previa solo lectura para visitantes).

La vinculación usa un token revocable: tu contraseña de Virvi nunca entra en el visor.

## Visor personal vs. compartido

| Capacidad | Visor personal | Visor compartido |
|---|:---:|:---:|
| Ver escenas, pantallas de video, imágenes, modelos 3D y audio | ✓ | ✓ |
| Colocar, mover, rotar y escalar elementos (Builder HUD) | ✓ | |
| Cambiar presets en vivo | ✓ | |
| Pestaña **Stream**: elegir transmisión, activar/desactivar en vivo, cambiar imagen fuera de aire | ✓ | |
| Subir escaneos de habitación a tu biblioteca de Virvi | ✓ | |

## Escaneos de habitación y desvinculación

Puedes escanear una habitación física en Quest y enviarla a Virvi (**Espacios → AR / Escaneos de habitación**) para estilizarla y convertirla en una base GLB reutilizable (siempre privada en tu cuenta). Para desvincular un visor, ve a **Configuración → Billeteras y dispositivos → Visores vinculados** y elige **Revocar**.
