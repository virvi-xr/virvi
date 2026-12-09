---
title: Analíticas
description: Analíticas de visitantes sin configuración previa para parcelas y Worlds de Decentraland.
---

Las analíticas de Virvi empiezan a recopilar datos en cuanto una escena llama a `startVirviAnalytics()` o `createVirvi()`. No necesitas una cuenta para empezar a recopilar; inicia sesión con la wallet propietaria del LAND o World para consultar los datos.

## Qué incluye

- **Resumen:** visitas, visitantes únicos, duración de sesiones y principales países.
- **Serie temporal:** evolución de visitas, sesiones y picos simultáneos (24 h, 7 d, 30 d o rango personalizado) con descarga CSV.
- **En vivo (Aquí ahora):** mapa de tus parcelas con los visitantes conectados en este momento (se actualiza cada 15 segundos).
- **Mapa de calor:** dónde pasan más tiempo o caminan los visitantes.
- **Pantallas y sonidos:** reproducciones, tiempo total de visualización y promedio por reproducción por pantalla y sonido.
- **Visitas recientes y visibilidad de wallets:** opcionalmente guarda direcciones de wallet y nombres visibles (los visitantes ven un aviso de privacidad cuando está activado; consulta [Privacidad](/docs/privacy/)).

## Asistencia a eventos

Cada página de evento incluye una sección **Quién asistió** una vez que el evento comienza, con visitantes, wallets verificadas, pico simultáneo, estadía promedio y descarga CSV.

## Quién puede verlo

Anfitriones, coanfitriones, editores y espectadores pueden abrir el panel de analíticas. Solo anfitriones y coanfitriones pueden activar o desactivar la visibilidad de wallets (al desactivarla se borran las wallets y nombres almacenados). Al abrir **Estadísticas** desde el HUD en el mundo, el navegador entra con un **Pase de escena** limitado a las analíticas de esa escena.
