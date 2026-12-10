---
title: Acciones al hacer clic
description: Haz que una imagen, modelo o pantalla de video colocada en tu escena realice una acción cuando un visitante hace clic en ella.
---

Una imagen, un modelo 3D o una pantalla de video colocada en tu escena puede ejecutar una acción cuando un visitante hace clic en ella.

## Acciones disponibles

- **Abrir un enlace:** Decentraland siempre pide confirmación al visitante antes de abrirlo.
- **Reproducir un sonido:** desde Imágenes y Video o mediante un enlace (archivo `.mp3` u `.ogg`).
- **Mover al visitante:** a un punto de la escena (`x`, `y`, `z` en metros), orientando opcionalmente la cámara hacia otro punto.
- **Teletransportar:** al visitante a una parcela de Decentraland, por ejemplo `52,-20`.

Cada acción admite un **texto al pasar el cursor** (hasta 60 caracteres) que aparece cuando el visitante apunta al objeto, y un resaltado opcional.

## Configurar una acción

En el panel, abre la escena, selecciona el elemento y usa **Al hacer clic: … Editar**.

Cada copia del elemento hereda la acción del elemento base. Para asignar una acción distinta a una copia específica, usa **Definir para esta copia** (y **Usar la del elemento** para volver atrás).

Desde `@virvixr/dcl` 2.11.0, los editores también pueden configurar acciones desde el mundo en el panel **Diseño** del HUD tocando **Clic** en una imagen, modelo o pantalla.

En Hyperfy, un editor vinculado puede hacer lo mismo desde el panel **Diseño de escena** del HUD eligiendo **Nada**, **Enlace**, **Sonido** o **Mover** (para **Enlace** y **Sonido**, escribe `/virvi` en el chat y pega la URL; para **Mover**, párate en el punto deseado y pulsa **Usar mi ubicación**).

Las acciones se validan al guardar: por ejemplo, los enlaces deben empezar por `https://` o `http://` y los teletransportes requieren coordenadas de parcela válidas.

## Dónde funcionan las acciones

| Acción | Decentraland | Hyperfy |
| --- | --- | --- |
| Abrir un enlace | Sí | Sí |
| Reproducir un sonido | Sí | Sí |
| Mover al visitante | Sí | Sí (sin girar la cámara) |
| Teletransportar a una parcela | Sí | No (las parcelas son propias de Decentraland) |
| Texto al pasar el cursor | Sí | No (Hyperfy muestra su puntero) |

Decentraland ejecuta acciones desde `@virvixr/dcl` 2.10.0; redespliega tu escena para activarlas. Hyperfy requiere la versión más reciente de `virvi.hyp`. Las apps de Quest y Vision Pro aún no ejecutan acciones al hacer clic.

Una pantalla de video que muestra anuncios mantiene el enlace del anuncio en lugar de su propia acción.

## En la copia de respaldo

La descarga de respaldo sin Virvi incluye la acción al hacer clic de cada elemento como código nativo de Decentraland SDK7, e indica en su `README.md` cualquier acción que no pueda trasladarse.
