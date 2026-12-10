---
title: Renderizado personalizado
description: Dibuja una imagen, pantalla de video, modelo o sonido desde tu propio código en lugar de Virvi con onElementCreate, onElementUpdate y onElementDelete.
---

Virvi dibuja automáticamente cada imagen, pantalla de video, modelo y sonido del preset activo. Desde `@virvixr/dcl` 2.24.0, el código de tu escena puede hacerse cargo de dibujar algunos elementos o todos ellos, mientras Virvi mantiene sus datos sincronizados y avisa a tu código cuándo crearlos, actualizarlos o eliminarlos.

## Qué se delega a tu código

- **Un elemento:** configura `customRendering: true` mediante `PUT /api/elements/:elementId`. Virvi deja de dibujar ese elemento y todas sus instancias.
- **Una copia colocada:** configura `customRendering: true` en la instancia mediante `PUT /api/instances/:instanceId`. Virvi sigue dibujando las demás copias.
- **Todo:** `createVirvi({ customRendering: true })`. Virvi no dibuja ninguna imagen, pantalla, modelo ni sonido.

Solo estos cuatro tipos admiten renderizado personalizado (widgets, espacios publicitarios y kioscos de recompensas siguen funcionando igual). Desactivar `customRendering` devuelve el elemento a Virvi automáticamente.

## Dibujarlo por tu cuenta

```typescript
import { createVirvi } from '@virvixr/dcl'
import { engine, Transform, MeshRenderer, Material } from '@dcl/sdk/ecs'

export async function main() {
  const virvi = await createVirvi()
  const drawn = new Map<string, ReturnType<typeof engine.addEntity>>()

  virvi.onElementCreate((type, element, instance) => {
    if (type !== 'image' || !instance) return
    const e = engine.addEntity()
    Transform.create(e, { position: instance.position, rotation: instance.rotation, scale: instance.scale })
    MeshRenderer.setPlane(e)
    Material.setBasicMaterial(e, { texture: Material.Texture.Common({ src: element.imageSrc }) })
    drawn.set(instance.sk, e)
  })

  virvi.onElementUpdate((type, element, instance) => {
    const e = instance && drawn.get(instance.sk)
    if (e) Transform.createOrReplace(e, { position: instance.position, rotation: instance.rotation, scale: instance.scale })
  })

  virvi.onElementDelete((type, element, instance) => {
    const e = instance && drawn.get(instance.sk)
    if (e) { engine.removeEntity(e); drawn.delete(instance.sk) }
  })
}
```

Registra los callbacks justo después de `createVirvi()`; cada función devuelve un método para desuscribirte. Para reaccionar a cambios sin asumir el renderizado, usa `virvi.onStorageChange(({ action, type, id }) => ...)`.

## Selección y edición desde el HUD en el mundo

Para que los anfitriones puedan hacer clic y mover tus entidades personalizadas con el [HUD en el mundo](/docs/es/dashboard/in-world-hud/), vincula cada entidad con `virvi.attachEntity(instance.sk, e)` al crearla y llama a `virvi.detachEntity(instance.sk)` al eliminarla.

Las escenas con versiones 2.23.0 o anteriores, la app de Hyperfy y los espacios AR ignoran `customRendering` y dibujan normalmente.
