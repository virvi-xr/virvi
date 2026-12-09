---
title: Conceptos básicos
description: Escenas, presets, elementos, instancias y adaptadores de plataforma
sidebar:
  order: 3
---

## Escenas

Una **escena** es el contenedor principal de un espacio virtual. Representa una unidad desplegable: una parcela o World de Decentraland, un mundo de Hyperfy o una región de Second Life.

### Rendimiento

La pestaña **Rendimiento** de la escena compara el preset activo con los límites de cada plataforma antes de desplegar: **Decentraland** (según el destino conectado o una parcela por defecto), **Hyperfy (Web)**, **Meta Quest** y **Apple Vision Pro**:

- **Decentraland** (escalado por parcela):
  - **Triángulos:** 10,000 por parcela, sumando cada copia colocada. Una escena que supera esto aún despliega, pero puede ir lenta.
  - **Entidades:** 200 por parcela, menos 20 reservadas para el runtime de Virvi. Cuenta cada copia colocada y los marcos de imagen (de 4 a 8 por copia enmarcada). Decentraland rechaza despliegues por encima de este límite.
  - **Tamaño de archivo:** 15 MB por parcela en Genesis City. En un World el almacenamiento depende de la wallet propietaria y se valida al desplegar.
  - **Texturas:** 10 para una parcela, creciendo con las parcelas (`log₂(parcelas + 1) × 10`). Cada textura cuenta una sola vez sin importar cuántas copias la usen.
- **Meta Quest (VR independiente):** límites móviles más estrictos: 100,000 triángulos, 150 entidades, 30 MB en total, 64 MB de memoria GPU de texturas y 24 texturas (se recomienda máximo 1024 px).
- **Apple Vision Pro (espacial):** 200,000 triángulos, 250 entidades, 50 MB en total, 128 MB de memoria GPU de texturas y 36 texturas.
- **Hyperfy (Web):** 250,000 triángulos, 400 entidades, 50 MB en total, 128 MB de memoria GPU de texturas y 40 texturas.

Cada métrica indica si está dentro del presupuesto, cerca (80% o más) o excedida. La pestaña muestra los modelos con más triángulos y los archivos más pesados, sugiere ajustes (como reducir detalle o redimensionar texturas mayores a 1024 px) y estima la memoria gráfica utilizada.

### Actividad

La pestaña **Actividad** registra quién cambió qué y cuándo:

- elementos agregados, modificados o eliminados, y copias colocadas, movidas o quitadas (desde el panel o en el mundo);
- nombre, descripción y miniatura de la escena;
- presets creados, renombrados, eliminados o activados;
- colaboradores y roles por wallet agregados, editados o retirados, y transferencia del anfitrión;
- despliegues, envío a la papelera o restauración de la escena.

Las ediciones repetidas de un mismo elemento en un minuto se agrupan en una sola fila con contador. Las acciones de visitantes (vistas, clics, reclamos) se consultan en [Analíticas](/docs/es/dashboard/analytics/).

## Presets

Cada escena tiene uno o más **presets**: configuraciones con nombre de tus elementos. Piensa en ellos como distintos «estilos» o montajes (por ejemplo, «Predeterminado» y «Especial de evento»). Cambiar de preset es instantáneo y se sincroniza con todos los clientes conectados.

## Elementos

Un **elemento** define *qué* es algo: una pantalla de video, una imagen, un modelo 3D o una fuente de sonido.

| Tipo | Propiedades principales |
|------|-------------------------|
| **Video** | `liveSrc`, `offImageSrc`, `offType`, `playlist`, `volume`, `isLive` |
| **Imagen** | `textureSrc`, `emission`, `isTransparent` |
| **Modelo 3D** | `modelSrc` |
| **Sonido** | `audioSrc`, `volume`, `sourceType` (`clip` o `loop`) |

## Instancias

Una **instancia** es una copia colocada de un elemento dentro de la escena. Un mismo elemento de video puede tener varias instancias en distintas ubicaciones. Cada instancia guarda:

- `position` / `rotation` / `scale`: posición, rotación y escala en el espacio 3D.
- `enabled`: si está visible.
- `withCollisions`: si tiene colisionadores físicos.

## Adaptadores de plataforma

Un **adaptador de plataforma** implementa la interfaz `VirviPlatformAdapter` para cada mundo virtual, traduciendo comandos genéricos de Virvi (`createEntity`, `setTransform`, `createVideoPlayer`) a llamadas nativas de esa plataforma.

## Sincronización en tiempo real

Virvi usa [Colyseus](https://colyseus.io/) para la comunicación en tiempo real:

1. El panel envía `scene_preset_update` a la sala de Colyseus.
2. El servidor guarda el cambio en PostgreSQL.
3. El servidor difunde la actualización a todos los clientes conectados.
4. El SDK en el mundo aplica el cambio a través del adaptador.
5. Para plataformas sin WebSocket (Second Life), el servidor también envía callbacks HTTP POST.

Los cambios se propagan en milisegundos por WebSocket y en 1–3 segundos por callbacks HTTP.
