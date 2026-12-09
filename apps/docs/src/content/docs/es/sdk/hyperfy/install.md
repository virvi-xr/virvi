---
title: Instalación en Hyperfy
description: Muestra una escena de Virvi en tu propio mundo de Hyperfy con la app de Virvi.
---

La **app de Virvi** (`virvi.hyp`) muestra una de tus escenas de Virvi dentro de un mundo de Hyperfy administrado por ti y refleja tus cambios del panel en tiempo real.

## Conectar un mundo

1. En el panel de Virvi, abre **Sincronizar** y elige la escena.
2. En **Tus mundos de Hyperfy**, elige **Conectar un mundo** y ponle nombre.
3. Copia la **clave del mundo (world key)** que se muestra una sola vez y descarga `virvi.hyp` (también disponible en [virvi.io/downloads](https://virvi.io/downloads/)).

## Instalar la app

1. Arrastra `virvi.hyp` dentro de tu mundo de Hyperfy.
2. Abre los ajustes de la app y pega tu clave en **Virvi world key**.
3. Deja **Virvi feed URL** como `https://api.virvi.io` (o tu `PUBLIC_URL` si autoalojas Virvi).

La escena aparece en pocos segundos y las ediciones posteriores se actualizan en ~1 segundo.

## Qué se renderiza

- **Pantallas de video:** transmisión HLS en vivo o lista de reproducción / imagen en espera, con subtítulos (**CC**).
- **Imágenes, modelos 3D y sonidos.**
- **Enlaces externos** y **BEATs** (con tarjeta y código de reclamo en virvi.io).
- **Widgets y reglas** emitidos como eventos del mundo.

## Editar desde dentro de Hyperfy

Los administradores y constructores del mundo ven una barra superior de Virvi:

1. Pulsa **Link to Virvi** y aprueba el código de emparejamiento en `virvi.io/pair/<código>`.
2. Activa **Editar** para mover, rotar y escalar objetos con el gizmo (pulsa **L** para fijar eje X/Y/Z; `` ` `` o **Esc** para soltar el puntero).
3. Cambia presets, enciende o apaga transmisiones en vivo, asigna acciones al hacer clic o coloca modelos 3D (`/virvi <URL-GLB>` en el chat).
4. Puedes revocar cualquier sesión desde **Configuración → Wallets y dispositivos → Sesiones de Hyperfy vinculadas**.

## Mundos alojados por Virvi

Si no quieres operar tu propio servidor de Hyperfy, en **Sincronizar → Crear un mundo alojado** Virvi aprovisiona un mundo listo para usar con la app de Virvi ya instalada.
