---
title: Paquetes de catálogo
description: Modelos 3D gratuitos y listos para usar de colecciones de código abierto, agregados a tus escenas sin consumir almacenamiento.
---

La sección **Modelos 3D** del panel incluye el catálogo de Virvi: modelos gratuitos de colecciones de código abierto creadas por Mr Dhingia, los artistas de Last Slice In World Builder y los paquetes de activos de Decentraland. Cada colección está organizada en **paquetes** (uno por artista o temática).

## Encontrar modelos

Filtra la biblioteca por:

- **Estilo:** Cyberpunk, Sci-Fi, Fantasía, Western, Moderno, entre otros.
- **Lugar (Venue):** dónde encaja el modelo, como café, club, galería, tienda o playa. Un modelo puede encajar en varios lugares.
- **Categoría:** qué tipo de objeto es (Muebles, Iluminación, Edificio, Decoración…).
- **Paquete:** una colección específica.

Cada modelo del catálogo muestra su artista, paquete y licencia.

## Agregar un modelo a una escena

Abre un modelo y elige **Agregar a la escena**. Aparecerá en la biblioteca de esa escena (el panel **Modelos 3D** del HUD en el mundo), listo para colocar. Consulta [Imágenes, videos y modelos 3D](/docs/es/dashboard/media-library/).

Los modelos del catálogo están alojados por Virvi y solo se enlazan a tu escena, por lo que **nunca consumen tu almacenamiento**.

## Créditos

La página pública de [créditos](/credits) lista cada paquete con sus artistas, licencia y enlace a la fuente, incluido el aviso completo de licencia MIT para los modelos de Mr Dhingia.

## Para administradores: activar o desactivar paquetes

**Admin → Paquetes de catálogo** lista cada paquete con su cantidad de modelos y un interruptor de encendido/apagado:

- **Apagado:** los modelos del paquete desaparecen del catálogo de inmediato y nadie puede agregarlos a nuevas escenas. Los modelos ya colocados en escenas existentes siguen funcionando.
- **Encendido:** vuelven a estar disponibles.

## Para operadores: importación

Los paquetes y modelos se cargan con el importador de catálogo a partir de los archivos de etiquetas del repositorio (`catalog/packs.json` y `catalog/tags/<fuente>.json`):

```sh
# Solo validar (no requiere base de datos)
pnpm --filter @virvixr/server catalog:import catalog/tags/decentraland.json --check

# Importar a la base de datos y almacenamiento configurados
pnpm --filter @virvixr/server catalog:import catalog/tags/decentraland.json <repos-dir>
pnpm --filter @virvixr/server catalog:import catalog/tags/dhingia.json <repos-dir>
pnpm --filter @virvixr/server catalog:import catalog/tags/last-slice.json <repos-dir>
```

Importa Decentraland primero. Si dos paquetes comparten un mismo archivo, la primera importación lo conserva y los duplicados posteriores se omiten y reportan. Volver a ejecutar una importación es seguro: actualiza los modelos en su lugar sin duplicarlos ni reactivar paquetes apagados.
