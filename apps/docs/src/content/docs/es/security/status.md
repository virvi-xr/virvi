---
title: Página de estado
description: Comprueba si Virvi está funcionando en este momento, el tiempo de actividad de los últimos 90 días y los avisos de incidentes.
---

[virvi.io/status](/status/) muestra si Virvi está funcionando correctamente y publica actualizaciones cuando surge algún problema.

## Qué monitorea

El servidor de Virvi comprueba cada servicio periódicamente:

- **Sitio web, panel y sincronización en el mundo:** cada minuto verifica que el servidor esté activo y que su base de datos responda (cubre el panel, la API y la conexión del HUD en el mundo).
- **Despliegues a Decentraland:** cada 5 minutos verifica si responden los servidores de contenido de Decentraland (Genesis City catalyst y Worlds content server). Como los opera Decentraland, los fallos allí están fuera del control de Virvi.

Cada componente muestra una barra por cada uno de los últimos 90 días: rojo por debajo del 99%, ámbar ante una interrupción breve y gris si aún no se monitoreaba.

## Cómo se calcula el tiempo fuera de línea

Como el servidor no puede reportar mientras está caído, cada minuto sin comprobación cuenta como tiempo fuera de línea y aparece reflejado en la barra diaria y en el porcentaje de 90 días en cuanto se recupera.

## Incidentes y mantenimiento

Cuando ocurre un incidente, el equipo de Virvi lo publica en la parte superior con su línea de tiempo (investigando, identificado, monitoreando, resuelto). Los mantenimientos programados se anuncian por adelantado sin marcar fallas, y los incidentes resueltos permanecen visibles durante 14 días.

La página se actualiza cada minuto y también está disponible en JSON sin iniciar sesión en `GET /api/status` para tu propio monitoreo.
