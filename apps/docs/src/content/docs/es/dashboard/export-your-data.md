---
title: Exportar tus datos
description: Descarga todo lo que posee tu cuenta de Virvi en JSON y CSV, verifica la copia y conoce qué ocurre con tus datos y permisos al irte.
---

Puedes descargar todo lo que posee tu cuenta en cualquier momento, sin pedir permiso a nadie. Ve a **Configuración**, busca **Exportar tus datos** y elige **Descargar**. Obtendrás un archivo `.zip` con archivos JSON y CSV estándar legibles por cualquier programa (hasta 5 exportaciones por hora).

## Qué incluye el archivo zip

| Archivo | Contenido |
|---|---|
| `account.json` | Tu cuenta y tus métodos de inicio de sesión (billeteras, correo). Nunca contraseñas. |
| `scenes/<scene id>/scene.json` | Un archivo por cada escena que posees: presets, elementos e instancias, reglas, horarios de presets, destinos de Decentraland/Hyperfy y archivos fuente de versiones de código. |
| `scenes/<scene id>/elements.csv` | Los elementos de la escena en tabla, una fila por elemento. |
| `events.json`, `events.csv` | Tus eventos con sus escenas vinculadas. |
| `beats.json` | Los BEATs que emitiste. |
| `beats/<beat id>/attendance.csv` | Quienes reclamaron cada BEAT (billetera, nombre, estado y transacción de minteo). |
| `my-beats.csv` | Los BEATs que tú reclamaste con su billetera y transacción. |
| `giveaways.json` | Tus entregas de wearables y sus artículos. |
| `media.json`, `assets.csv` | Cada archivo subido a tu biblioteca multimedia con su dirección pública, tipo y tamaño. |
| `manifest.json` | Tamaño y suma de verificación SHA-256 de todos los archivos del zip. |
| `README.md` | Guía rápida del contenido. |

Todas las fechas están en UTC en formato ISO 8601. Los CSV protegen celdas que comienzan con `=`, `+`, `-` o `@` anteponiendo `'`. No se incluyen escenas/eventos a los que fuiste invitado, secretos (claves de API, contraseñas o billeteras de entregas), los archivos binarios subidos (enlazados en `assets.csv`) ni las analíticas (descargables en CSV desde **Analíticas**).

## Verificar tu copia sin depender de Virvi

Puedes comprobar cualquier archivo contra `manifest.json` con `shasum -a 256 <archivo>`, o usar la herramienta abierta `virvi-recover` (un solo archivo que requiere Node.js 18+, sin cuenta ni internet):

```sh
node virvi-recover.mjs verify virvi-export.zip       # verifica cada SHA-256
node virvi-recover.mjs summary virvi-export.zip      # resumen de cuenta, escenas, eventos y BEATs
node virvi-recover.mjs events virvi-export.zip       # eventos y horarios
node virvi-recover.mjs attendance virvi-export.zip   # asistentes y transacciones de BEATs
node virvi-recover.mjs extract virvi-export.zip my-export
```

## Copias de seguridad automáticas

En **Configuración → Copias de seguridad automáticas**, puedes conectar tu propio bucket compatible con S3 (Amazon S3, Cloudflare R2, Backblaze B2 u otro) para que Virvi guarde cada día un `virvi-export-<fecha>.zip`. Virvi solo escribe archivos (nunca lee ni borra tu bucket) y almacena tu clave secreta cifrada. También puedes pulsar **Respaldar ahora** antes de un evento importante o **Detener** en cualquier momento.

## Migrar a un servidor autoalojado

Un [servidor autoalojado de Virvi](/docs/self-hosting/overview/) ofrece **Configuración → Importar una exportación de Virvi**. Verifica primero todos los checksums de `manifest.json` e importa escenas, presets, elementos, reglas, horarios, archivos fuente de código y eventos con nuevos IDs. Luego vuelve a conectar destinos de despliegue y crea nuevas claves de API o webhooks en el servidor destino.

## Antes de eliminar tu cuenta

La opción **Configuración → Eliminar cuenta** es irreversible, así que exporta tus datos primero y completa estos pasos en orden:

1. **Revoca los permisos de Virvi en Decentraland** (en tus Worlds o como operador en parcelas de Genesis City).
2. **Elimina tus entregas en Drops** después de devolver el POL sobrante.
3. **Detén tus mundos de Hyperfy alojados.**

Al eliminar la cuenta se borran escenas, eventos, subidas, claves de API y reclamos de BEAT no minteados; los BEATs ya minteados permanecen en la blockchain sin vínculo a tu cuenta.

## Respaldos de escena sin Virvi

Para ejecutar una escena de Decentraland sin Virvi, elige **Descargar respaldo (sin Virvi)** en la tarjeta de despliegue o en la página de Importación.
