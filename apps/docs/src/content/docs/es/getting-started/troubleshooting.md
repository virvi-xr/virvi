---
title: Solución de problemas y preguntas frecuentes
description: Soluciones a problemas comunes de permisos, despliegues, streaming, HUD y emparejamiento en Virvi.
---

## «No tienes permiso para editar esta escena»

Este error aparece cuando tu cuenta (o tu wallet dentro del mundo) no tiene un rol de edición en la escena. Revisa estas causas en orden:

1. **Wallet incorrecta o sin vincular:** en Decentraland, el HUD se autentica con la wallet de Ethereum con la que iniciaste sesión. Abre **Configuración → Wallets y dispositivos** en el panel de Virvi y confirma que esa dirección exacta esté vinculada a tu cuenta.
2. **Rol de wallet vs. colaborador por correo:** un anfitrión puede dar acceso por **dirección de wallet** (pestaña Roles) o por **correo verificado** (Colaboradores). Si te invitaron por correo, verifica tu correo en **Configuración → Cuenta y seguridad** primero.
3. **Rol de solo lectura o limitado a un área:** los **Espectadores** pueden ver analíticas pero no editar elementos. Los **Inquilinos** (editores de área) solo pueden editar dentro de su rectángulo `x`/`z` asignado.
4. **Operador vs. propietario de LAND en Decentraland (incluidos títulos de Aetheria):** tener derechos de operador en parcelas permite desplegar, pero la edición en Virvi depende de los roles **Anfitrión**, **Coanfitrión** y **Editor**. Pide al anfitrión que agregue tu wallet en **Roles**.
5. **Reserva de sede vencida:** si eres organizador invitado en una sede reservada, los permisos terminan automáticamente al cerrar la ventana de tu reserva.

Consulta [Roles y permisos](/docs/es/dashboard/roles-and-permissions/) para ver la matriz completa.

---

## El despliegue en Decentraland dice «nada que desplegar» o los cambios no aparecen

- **Sin cambios en el paquete:** el servidor Catalyst / Worlds de Decentraland omite la subida cuando el `scene.json` compilado y los hashes de archivos coinciden con lo publicado. Recuerda que las fuentes de video, listas, imágenes, widgets y movimientos se sincronizan al instante por WebSocket; solo necesitas redesplegar al agregar **nuevos modelos 3D GLB**, cambiar parcelas/puntos de aparición o actualizar `@virvixr/dcl`.
- **Un modelo 3D muestra `⟳ Necesita sincronización`:** los GLB deben empaquetarse en la escena de Decentraland. Pulsa **Desplegar** desde **Publicar** o ejecuta `npx @virvixr/dcl sync` y redespliega.
- **El HUD muestra aviso de versión desactualizada:** actualiza el runtime desde **Publicar** o ejecuta `npm install @virvixr/dcl@latest` en tu proyecto local y redespliega.

---

## La pantalla de video está en negro, sin sonido o no reproduce mi transmisión

1. **Modo En vivo vs. Lista de reproducción:** si **Transmisión en vivo** está activada, la pantalla intentará reproducir la URL HLS configurada. Verifica que tu codificador (OBS / RTMP) esté enviando señal, o desactiva **Transmisión en vivo** para volver a tu lista o imagen en espera.
2. **Usa «Elegir transmisión»:** selecciona tu transmisión de Virvi por nombre en el panel o HUD. Nunca pegues una URL de ingesta RTMP ni una clave de transmisión en el campo de reproducción.
3. **Compatibilidad de formato:** usa MP4 H.264 estándar para máxima compatibilidad entre Decentraland, Hyperfy, Meta Quest y Apple Vision Pro.
4. **Límite de 4 horas en Decentraland Worlds:** las transmisiones nativas en Worlds se pausan a las 4 horas; revisa el aviso de 30 minutos en el mundo o en la campana del panel.

---

## El mundo de Hyperfy no se actualiza o no abre el HUD

- **Verifica la World Key y la Feed URL:** en tu mundo de Hyperfy, abre la configuración de la app `virvi.hyp` y confirma que **Virvi world key** coincida con la clave de la página **Sincronizar** y que **Virvi feed URL** apunte a `https://api.virvi.io` (o tu `PUBLIC_URL` autoalojada).
- **Actualiza `virvi.hyp`:** descarga la última versión en `/downloads/` y reemplaza la app en Hyperfy; tu clave actual seguirá funcionando.
- **No aparece el HUD:** solo constructores y administradores de Hyperfy ven la barra superior de Virvi. Pulsa **Link to Virvi** y aprueba el código en `virvi.io/pair/<código>`.

---

## Problemas de emparejamiento en Meta Quest o Apple Vision Pro

- **Código expirado:** los códigos de emparejamiento expiran rápido por seguridad. Genera uno nuevo en el visor y apruébalo en `virvi.io/pair/headset/<código>`.
- **No ves las pestañas Stream o Builder:** asegúrate de aprobar el visor como **Visor personal**, no como **Visor compartido**. Puedes revocar y volver a emparejar en **Configuración → Wallets y dispositivos → Visores emparejados**.

---

## Idioma y preferencias regionales

Virvi admite 9 idiomas del metaverso (English, 日本語, Español, Português (Brasil), 한국어, 简体中文, Русский, Français y Deutsch). Cambia tu idioma en cualquier momento desde el selector de la barra lateral, el pie de página, la pantalla de inicio de sesión o **Configuración → Cuenta y seguridad → Idioma y región**.
