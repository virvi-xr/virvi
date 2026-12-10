---
title: Configuración de Hyperfy
description: Muestra una escena de Virvi en tu propio mundo de Hyperfy o crea un mundo alojado con «Iniciar sesión con Virvi».
---

La **app de Virvi** (`virvi.hyp`) es una pequeña app para Hyperfy que muestra tu escena de Virvi dentro de cualquier mundo de Hyperfy y sincroniza tus cambios en vivo desde el panel.

## Conectar un mundo propio

1. En el panel de Virvi, abre **Sincronización (Sync)** y selecciona tu escena.
2. En **Tus mundos de Hyperfy**, elige **Conectar un mundo** y asígnale un nombre.
3. Copia la **clave del mundo** (se muestra una sola vez) y descarga `virvi.hyp` (también disponible en [virvi.io/downloads](https://virvi.io/downloads/)).
4. Arrastra `virvi.hyp` a tu mundo de Hyperfy, pega la clave en **Virvi world key** y deja **Virvi feed URL** como `https://api.virvi.io` (o el `PUBLIC_URL` de tu servidor propio).

## Qué se renderiza

- **Pantallas de video** (streams en vivo, listas de reproducción, subtítulos CC y funciones programadas), **imágenes**, **modelos 3D** (con colliders de Decentraland ocultos automáticamente desde la versión `1.10.0`), **sonidos**, **enlaces externos**, **BEATs** y **widgets/reglas**.

## Editar desde dentro de Hyperfy

Los administradores y constructores del mundo ven la barra superior de Virvi para editar sin salir del mundo:

1. Presiona **Link to Virvi** en la barra superior y aprueba el código en `virvi.io/pair/<code>` (o entra directamente con **Iniciar sesión con Virvi** en mundos alojados).
2. Usa **Edit** para mover, rotar y escalar objetos (tecla **L** para bloquear ejes), cambiar presets en **Scene layout**, controlar streams en **Streams**, colocar modelos en **3D Models** o dirigir sesiones en **Open Mic**.
3. Presiona `` ` `` o **Esc** para liberar el puntero y hacer clic en los paneles. Puedes revocar cualquier sesión desde **Ajustes → Cuenta → Sesiones de Hyperfy vinculadas**.

## Mundos alojados e «Iniciar sesión con Virvi»

Si no quieres operar Hyperfy por tu cuenta, Virvi puede alojar mundos por ti desde **Sincronización → Crear un mundo alojado** (1 mundo en Creator, 3 en Pro, 10 en Studio, ilimitados en Enterprise):

- **Identidad persistente y roles automáticos:** con **Iniciar sesión con Virvi** (passkey, wallet o correo), quienes regresan conservan su identidad y nombre de Virvi entre dispositivos. Los propietarios y administradores reciben permisos de **Admin** automáticamente, los co-anfitriones/editores reciben permisos de **Builder** y el HUD de Virvi se desbloquea sin códigos de emparejamiento manuales.
- **Política de acceso:** en **Sincronización**, elige entre **Invitados + Inicio de sesión con Virvi** (predeterminado) o **Requerir inicio de sesión con Virvi** para limitar el acceso a cuentas registradas.
