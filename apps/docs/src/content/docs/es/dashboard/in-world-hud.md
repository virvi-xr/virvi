---
title: HUD en el mundo
description: Controla y supervisa tus escenas directamente desde Decentraland y Hyperfy.
---

## Control de acceso

El HUD de administración y todos los mensajes que modifican la escena requieren un usuario autenticado con permisos en esa escena. Los visitantes siguen recibiendo las actualizaciones en tiempo real. Si un mensaje es rechazado, el cliente recibe `virvi_error { code, messageType }` (`forbidden`, `not_found` o `server_error`).

## Avisos de actualización y notificaciones en el mundo

- **Aviso de actualización:** cuando hay una versión más reciente de `@virvixr/dcl`, anfitriones, coanfitriones y editores ven una línea informativa bajo las pestañas del HUD.
- **Tus avisos en el mundo:** alertas clave (avisos de límite de 4 horas de transmisión en Decentraland, BEAT recibido en tu wallet o premio de sorteo enviado) aparecen como una tarjeta temporal a la derecha de la pantalla durante 12 segundos o hasta pulsar **Cerrar**.

## Mover y editar elementos en el mundo

Los editores pueden mover, rotar y redimensionar modelos, imágenes, pantallas y sonidos sin salir de Decentraland:

1. Abre el panel **Diseño** y pulsa **Editar diseño**.
2. Haz clic en un elemento y elige un modo:
   - **Mover:** arrastra libremente o pulsa **Shift** para bloquear el eje X (rojo), Y (verde) o Z (azul).
   - **Rotar:** arrastra uno de los tres anillos (mantén **Shift** para pasos de 15°).
   - **Redimensionar:** arrastra las esquinas o ejes (mantén **Shift** para ajustar en pasos de 10% o 0.25 m).
3. Pulsa **Guardar** para publicar el cambio en el preset activo, o **Revertir** para descartarlo. Mientras sostienes un elemento, los demás editores ven quién lo está moviendo.

## Subir archivos desde el mundo

Desde el panel **Modelos 3D → Subir**, el HUD genera un enlace temporal (30 minutos, hasta 10 subidas) con código QR para subir fotos desde tu teléfono o modelos GLB desde tu computadora.

- **✓ Disponible:** listo para **Colocar**.
- **⟳ Necesita sincronización:** modelo colocado que requiere redesplegar la escena (`npx @virvixr/dcl sync` o botón **Desplegar** en el panel) para renderizarse en Decentraland.

## Transmisiones, Open Mic, Widgets, Acciones y Marcos

- **Transmisiones:** selecciona una transmisión por nombre, activa o desactiva el modo en vivo, cambia la imagen en espera o controla funciones programadas (**Terminar ahora**, **Reproducir ahora**, **Retrasar 5 min**).
- **Open Mic:** inicia sesiones de micrófono abierto, controla el temporizador sincronizado (`+2m`, `+5m`, Pausar/Reanudar), corta artistas en vivo a la pantalla del escenario y envía avisos al equipo o chat tras bambalinas.
- **Widgets:** controla interruptores, disparadores, deslizadores, textos, fechas y selectores en tiempo real (requiere `@virvixr/dcl` 2.24.0+).
- **Acciones al hacer clic y Marcos:** define acciones al tocar cualquier elemento y agrega marcos (**Delgado**, **Clásico** o **Galería**) a imágenes y pantallas.

## Control remoto con el Smart Wearable de Virvi

Al llevar puesto el smart wearable **Virvi Remote Controller** (`apps/virvi-wearable`), ves un panel **My Scenes** en la esquina superior izquierda en cualquier lugar de Decentraland con visitantes en vivo (excluyendo wearables), visitantes y pico de hoy, estado del stream (`LIVE`) y preset activo de cada escena donde tienes rol.

- **Transición sin cortes:** dentro de tu escena con el HUD activo, el wearable muestra solo **My Scenes**; al salir, abre el mismo HUD en el último panel que usaste.
- **Edición numérica remota:** fuera de tu escena, toca **Pos** en cualquier elemento del panel de diseño para ajustar Posición (m), Rotación (°) y Escala con botones o números exactos.
- **Teletransporte rápido:** presiona **Go** en cualquier fila para ir a la parcela en Genesis City o cambiar al World de Decentraland.
