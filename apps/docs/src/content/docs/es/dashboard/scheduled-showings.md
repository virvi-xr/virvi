---
title: Proyecciones programadas
description: Configura horarios de proyección en una pantalla de video para que funcione como un cine, con todos los visitantes viendo el mismo instante.
---

Una pantalla de video en modo **Horario (Schedule)** reproduce un programa de videos en horarios fijos. Todas las personas en la escena ven el mismo momento del mismo video: si un visitante entra veinte minutos después del inicio de una película, se une en el minuto veinte, no desde el comienzo.

## Configurar una pantalla

1. Abre la escena en el panel y selecciona la pantalla de video.
2. Configura su modo fuera de aire en **Horario (Schedule)**. Aparecerá la lista **Proyecciones** debajo.
3. Opcionalmente elige una **imagen fuera de aire**, que se mostrará en espera entre funciones.

## Agregar una proyección

Cada proyección tiene:

- **Título** (opcional), mostrado en el letrero de cuenta regresiva.
- **Programa:** videos en orden, elegidos de Imágenes y Video o pegados como enlaces. Marca avances y anuncios como **anuncios**: se reproducen siempre antes de la función principal, nunca después.
- **Cuándo se reproduce:** una vez, todos los días o en días seleccionados, con hora de inicio y zona horaria (incluyendo cambios de horario de verano).

Cada video requiere una duración conocida (los videos subidos a Imágenes y Video se miden automáticamente; para enlaces externos ingresa la duración en `h:mm:ss`, `m:ss` o minutos). Un programa puede durar hasta 48 horas y no puede solaparse con otra proyección en la misma pantalla.

### Copiar y seguir un evento

- Usa **Duplicar**, **Copiar a…** (otra pantalla), **Copiar a días…** o **Copiar las funciones únicas de esta semana a la próxima** (se omiten automáticamente copias que generen conflictos de horario).
- También puedes elegir **Reproduce: Cuando empiece `<evento>`** para que la proyección se reproduzca automáticamente al iniciar un evento vinculado y se mueva si el evento cambia de horario.

## Qué ven los visitantes

- **Entre funciones:** la imagen en espera con la cuenta regresiva (*"Siguiente: Película / en 0:30"*).
- **Durante los anuncios previos:** *"La película comienza en 0:30"*.
- **Al iniciar la función:** *"Ahora en pantalla: Película"* durante 15 segundos y luego la imagen limpia.
- **Después de la última función:** vuelve a la imagen en espera.

Los reproductores se sincronizan con el reloj del servidor y corrigen cualquier desfase mayor a 2 segundos.

| Plataforma | Reproduce proyecciones | Letrero de cuenta regresiva |
| --- | --- | --- |
| Decentraland | Sí | Sí |
| Hyperfy | Sí (con la última versión de `virvi.hyp`) | Sí |
| Quest | Sí (última versión de la app) | No |
| Vision Pro | Sí (última versión de la app) | No |

## Controles del anfitrión

Sin modificar el calendario base, puedes controlar una función individual desde el panel, desde el panel **Stream** del HUD de Decentraland (`@virvixr/dcl` 2.9.0+) o desde el panel **Streams** del HUD de Hyperfy:

- **Finalizar ahora:** termina la función en curso.
- **Reproducir ahora:** inicia el programa de inmediato entre funciones.
- **Retrasar 5 min:** pospone la siguiente función (acumulable hasta 3 horas).

Cualquier persona con permiso para editar la lista de reproducción de la pantalla (anfitrión, coanfitriones, editores y equipo de reserva autorizado) puede gestionar proyecciones programadas en todos los planes. Proyecta únicamente material sobre el que tengas derechos de exhibición pública.
