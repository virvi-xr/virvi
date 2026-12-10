---
title: Importación de escenas
description: Trae una escena de Decentraland a Virvi y despliégala en un World o en parcelas de Genesis City.
---

**Importación de escenas** toma una escena de Decentraland creada fuera de Virvi (con Creator Hub o SDK7) y la despliega desde Virvi para que puedas usar anuncios, analíticas y controles en vivo.

## Subir tu escena

Sube la carpeta del proyecto desde Creator Hub o un proyecto SDK7. Virvi la compila en un entorno aislado y lee `scene.json` para determinar su destino:

- **Worlds:** una escena con nombre de World se despliega en ese World.
- **Genesis City:** una escena con parcelas se despliega en esas parcelas.

Si una escena todavía usa `vlm-dcl` (el paquete anterior al cambio de nombre a Virvi), Virvi la migra automáticamente a `@virvixr/dcl` al subirla. <!-- virvi-rename: keep -->

## Modelos de Virvi en el mapa de Decentraland

Al desplegar una escena importada con modelos de Virvi colocados, Virvi genera `virvi/placements.json` junto a tus archivos. Si llamas a `await placeDeployedModels()` antes de `createVirvi()`, tus modelos también aparecerán en el mapa y en la vista distante de Genesis City. Cuando tu diseño cambia tras un despliegue autogestionado, la tarjeta de parcelas indica que el mapa está desactualizado y ofrece **Redesplegar ahora**.

## Miniatura

Al importar un World, Virvi toma `display.navmapThumbnail` de `scene.json` (archivo local o enlace `https://`, PNG/JPEG/WebP de al menos 64 × 64 px y hasta 2 MB). Si subes una miniatura propia en Virvi, esta reemplaza a la de `scene.json` en los despliegues y nunca es sobrescrita por futuras subidas.

## Quién puede firmar para parcelas y modo operador

Para desplegar en parcelas necesitas una billetera verificada que sea propietaria, operadora, update operator, update manager o aprobada por el propietario para todo su terreno en cada parcela de la escena.

Por defecto firmas cada despliegue en tu navegador. Si prefieres que Virvi despliegue automáticamente por ti en Genesis City, puedes autorizar a Virvi como **operador** (una transacción única en Ethereum mainnet, reversible desde la misma página). Las parcelas de Aetheria se firman siempre con la billetera titular del deed.

## Descargar lo publicado y respaldo sin Virvi

- **Descargar lo que salió en vivo:** obtiene los archivos exactos del último despliegue.
- **Descargar respaldo (sin Virvi):** descarga tu escena como un proyecto independiente de Decentraland SDK7 (hasta 500 MB) con el preset activo horneado, `README.md`, `ATTRIBUTION.md` (cuando incluye modelos MIT del catálogo) y `MISSING-ASSETS.md` (cuando algún activo del catálogo requiere descarga manual por licencia).

Para desplegar el respaldo por tu cuenta:

1. Descomprime el proyecto y agrega los archivos listados en `MISSING-ASSETS.md`.
2. Si el `README.md` señala código propio que aún importa el paquete de Virvi, retíralo antes de compilar.
3. Ejecuta `npm install` y `npx @dcl/sdk-commands build`.
4. Prueba con `npx @dcl/sdk-commands start` y despliega con `npx @dcl/sdk-commands deploy` (agregando `--target-content https://worlds-content-server.decentraland.org` para un World).
