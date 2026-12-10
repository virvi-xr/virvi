---
title: Política de continuidad, descontinuación y migración del servicio
description: Objetivos de aviso, procedimientos de exportación y migración a autoalojamiento, reglas de retención y eliminación, y enlaces independientes de recuperación sin conexión para Virvi.
---

Última actualización: 2 de diciembre de 2026

Las plataformas alojadas pueden fallar, cambiar de rumbo o cerrar. Esta política explica qué puedes esperar de **virvi.io** (operado por Livication LLC) ante cambios planificados, interrupciones o descontinuación, y las herramientas concretas e independientes que puedes usar para salir o recuperarte sin pedirnos permiso.

## 1. Cierre planificado vs. fallo repentino

### Descontinuación planificada del servicio

- **Objetivo de aviso:** al menos **90 días** de aviso previo antes de cerrar el servicio alojado `virvi.io`, enviado por correo a las cuentas registradas y publicado en [virvi.io/status](/status/) y en el [Discord de Virvi XR](https://discord.gg/cMAK5YCtSk).
- **Suscripciones:** las renovaciones automáticas se detienen en la fecha del aviso. Las suscripciones activas conservan su acceso durante toda la ventana de transición sin nuevos cargos recurrentes.
- **Ventana de exportación y migración:** las exportaciones de autoservicio, copias automáticas, descargas independientes de escenas de Decentraland y revocación de permisos permanecen operativas durante todo el período de aviso.

### Cambios de precios o planes

- **Objetivo de aviso:** al menos **30 días** de aviso previo por correo electrónico antes de que cualquier aumento de precio o reducción de límites incluidos se aplique a suscriptores pagos existentes.

### Interrupción repentina o fallo no planificado

`virvi.io` no ofrece un SLA financiero ni promete cero tiempo de inactividad. En su lugar, Virvi está diseñado para que puedas recuperarte por tu cuenta si `virvi.io` no responde:

- **Copias diarias en tu propio almacenamiento:** conecta tu bucket de Amazon S3, Cloudflare R2 o Backblaze B2 en **Configuración → Copias de seguridad automáticas** (RPO ≤ 24 horas, o cero usando **Respaldar ahora** antes de un evento).
- **Verificación e inspección sin conexión:** descarga el CLI abierto `virvi-recover` desde [GitHub Releases](https://github.com/virvi-xr/virvi/releases) para comprobar sumas SHA-256 e inspeccionar eventos, escenas y asistencia de BEATs sin conexión.
- **Recuperación autoalojada:** ejecuta tu propia instancia de Virvi desde [github.com/virvi-xr/virvi](https://github.com/virvi-xr/virvi) (GPL-3.0) con Docker Compose e importa tu respaldo en **Configuración → Importar una exportación de Virvi**.
- **Respaldos de Decentraland sin Virvi:** descarga cualquier escena como proyecto independiente de Decentraland (**Descargar respaldo (sin Virvi)**).

## 2. Exportación, migración y limitaciones honestas

1. **Exportación completa:** descarga desde **Configuración → Exportar tus datos** un `.zip` con JSON/CSV documentados y `manifest.json` con sumas SHA-256 ([Exportar tus datos](/docs/es/dashboard/export-your-data/)).
2. **Importación autoalojada:** sube el `.zip` en cualquier servidor autoalojado de Virvi; todos los checksums se validan antes de importar.
3. **Limitaciones:** los archivos multimedia subidos aparecen listados en `assets.csv` (descarga copias críticas antes de cerrar tu cuenta); los secretos (claves de API, claves de mundos Hyperfy, billeteras de Drops y permisos de despliegue) nunca salen de Virvi y se recrean en tu nuevo servidor; los BEATs ya minteados permanecen permanentemente en Polygon.

## 3. Retención, eliminación y revocación de permisos

Puedes eliminar tu cuenta en cualquier momento en **Configuración → Eliminar cuenta** (irreversible; exporta primero). Antes de eliminarla, revoca los permisos de Virvi en Decentraland (Worlds o parcelas de Genesis City), vacía y elimina tus Drops activos y detén tus mundos Hyperfy alojados.

## 4. Canales de estado y enlaces independientes

- **Estado e incidentes:** [virvi.io/status](/status/)
- **Compilaciones verificables y contratos:** [virvi.io/transparency](/transparency/)
- **Avisos externos:** [Discord de Virvi XR](https://discord.gg/cMAK5YCtSk)
- **Código fuente (GPL-3.0):** [github.com/virvi-xr/virvi](https://github.com/virvi-xr/virvi)
- **Soporte directo:** [support@virvi.io](mailto:support@virvi.io)
