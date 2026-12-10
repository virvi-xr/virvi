---
title: Privacidad y datos de visitantes
description: Qué recopilan las analíticas de Virvi en escenas de Decentraland y otros mundos, tus opciones de consentimiento y cómo eliminar tus datos.
---

## Qué se recopila y cómo se te identifica

Cuando una escena usa Virvi y aceptas su aviso de privacidad, la escena envía eventos de uso seudonimizados mientras estás dentro de sus parcelas: entrada y salida, movimiento (muestreado cada pocos segundos), clics o interacciones, reproducción de video, emotes y modo de cámara.

- **Seudónimo por escena por defecto:** Virvi almacena un hash con clave de tu billetera (o ID de invitado) distinto para cada escena; no puede vincularse entre escenas ni revela tu dirección de billetera.
- **Nombres y billeteras solo con aviso:** solo se guardan si el propietario de la escena activa la visibilidad de billeteras y únicamente tras mostrarte el aviso al entrar.
- **Nunca guardamos direcciones IP:** se usan brevemente en memoria para limitar abusos y detectar país, y luego se descartan.

## Tus opciones de consentimiento

- **En escenas:** al entrar por primera vez, un aviso te pregunta si permites registrar tu uso. Hasta que elijas, no se envía nada. Si rechazas, no se registra nada durante el resto de tu visita (incluyendo anuncios vistos ni tu billetera o nombre). Una sola elección aplica a todas las escenas de Virvi y puedes cambiarla cuando quieras pulsando **Privacidad** abajo a la derecha.
- **En el panel:** al iniciar sesión, Virvi te pregunta una sola vez si puede registrar errores del navegador. Puedes cambiarlo en **Configuración → Privacidad**.

## Eliminar tus datos

En **Configuración**, elige **Eliminar mis datos de visitante** (o llama a `POST /api/analytics/me/delete` con tu token de sesión). Esto elimina tus sesiones, eventos y posiciones en todas las escenas, tus registros publicitarios, tus participaciones en sorteos, tus datos de BEAT no enviados y el historial de consentimiento (conservando solo un rechazo final para seguir respetándolo).

## Sorteos y BEATs

- **Sorteos:** nada se registra hasta que eliges participar con una billetera verificada. Tu nombre visible (o billetera abreviada) se muestra en la ruleta y tu billetera se comparte con el anfitrión para entregarte el premio. Puedes retirarte en **Configuración → Participaciones en sorteos**; todas las participaciones se eliminan 30 días después de cerrar el sorteo.
- **BEATs:** solo se registran asistencia y reclamo cuando aceptas explícitamente el aviso. Una vez minteado en Polygon, el registro público en blockchain es permanente y no puede borrarse; eliminar tus datos desvincula tu nombre y tu cuenta de Virvi. Los datos de quienes no reclamaron se borran automáticamente a los 30 días. En eventos presenciales con la app de Virvi, tu ubicación se compara con el pin únicamente al hacer check-in y al reclamar, y nunca se almacena.

## Asistente, reportes de errores y exportación

- **Asistente:** conserva tus conversaciones hasta que las borres; el texto y el contexto del panel se procesan mediante Anthropic para generar respuestas. La actividad de claves de API / MCP se guarda 90 días y se elimina al borrar la clave.
- **Reportes de errores:** antes de salir del navegador se eliminan tokens, correos, billeteras, secretos y parámetros de consulta. Los detalles se retienen 30 días (conteos horarios anónimos hasta 400 días).
- **Exportación y copias automáticas:** consulta [Exportar tus datos](/docs/es/dashboard/export-your-data/).

## Proveedores de infraestructura

Virvi utiliza Railway (servidores y base de datos), Cloudflare (almacenamiento R2 y Turnstile), Fly.io (mundos Hyperfy alojados, workers de Design Studio, compilaciones y streaming), Postmark (correos), Stripe (pagos), Anthropic / OpenAI / xAI (Asistente y agentes de Design Studio cuando los eliges), Google / Discord / Apple (inicio de sesión opcional), PublicNode (lectura/escritura en Polygon y Ethereum) y Decentraland (publicación y perfiles). Un servidor autoalojado utiliza únicamente los servicios que configure su propietario.
