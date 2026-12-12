---
title: Custom Rendering
description: Draw an image, video screen, model or sound yourself instead of Virvi, with onElementCreate, onElementUpdate and onElementDelete.
---

Virvi draws every image, video screen, model and sound in the live preset for you. From `@virvixr/dcl` 2.24.0 your scene's code can take over drawing some of them, or all of them. Virvi then keeps their data current and tells your code when to draw, change or remove them.

## What gets handed over

- **One element:** open the scene in the dashboard, pick the image, screen, model or sound, open **Scene code** under its name and turn on **Custom rendering**. Virvi stops drawing it and all its placed copies.
- **One placed copy:** open **Scene code** on that copy and turn on **Custom rendering** there. Virvi still draws the element's other copies.
- **Everything:** `createVirvi({ customRendering: true })`. Virvi draws no images, screens, models or sounds at all.

**Scene code** also has a **Custom ID** field: a name your code can find the element or copy by. It arrives as `customId`.

An agent connected to Virvi can set both with `update_element` and `update_instance`. Over the API, send `{ "customRendering": true }` or `{ "customId": "main-screen" }` to `PUT /api/elements/:elementId` or `PUT /api/instances/:instanceId`.

Only those four types are handed over. Widgets, ad spaces and reward kiosks behave as before.

Turning `customRendering` off again gives the element back to Virvi: your code gets a delete, and Virvi draws it.

## Drawing it yourself

```typescript
import { createVirvi } from '@virvixr/dcl'
import { engine, Transform, MeshRenderer, Material } from '@dcl/sdk/ecs'

export async function main() {
  const virvi = await createVirvi()
  const drawn = new Map<string, ReturnType<typeof engine.addEntity>>()

  // `instance` is set when the call is about one placed copy; without it, it's about the element as a whole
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

- `type` is `image`, `video`, `model` or `sound`.
- `element` is the element's full data: `sk` (its id), `customId`, `name`, its type's fields (`imageSrc`, `modelSrc`, `audioSrc` and so on) and `instances`.
- `instance` is one placed copy: `sk`, `position`, `rotation`, `scale` and its own fields.
- Each call gets the **full new data**, not just what changed. A hidden element or copy counts as deleted, and showing it again counts as created.
- Each function returns an unsubscribe.

Register the callbacks right after `createVirvi()`. The scene's elements arrive once it connects.

## Reacting to any change

`onStorageChange` fires for every change to the scene's elements, whether Virvi draws them or not, so code that only wants to react (refresh a menu, say) doesn't need custom rendering:

```typescript
virvi.onStorageChange(({ action, type, id }) => {
  // action: init (a whole preset arrived), create, update, upsert or delete
  refreshMenu(virvi.storage)
})
```

`virvi.storage` holds every element's data, custom-rendered ones included, keyed by custom id (or element id).

## Editing

The dashboard and the REST API edit custom-rendered elements as usual, and every change reaches your callbacks.

So that hosts can also click and move your copies with the [In-World HUD](/docs/dashboard/in-world-hud/), tell Virvi which entity draws each one:

```typescript
virvi.onElementCreate((type, element, instance) => {
  if (!instance) return
  const e = drawIt(element, instance)
  virvi.attachEntity(instance.sk, e) // the HUD can now select it, and a drag moves this entity
})
virvi.onElementDelete((type, element, instance) => {
  if (instance) virvi.detachEntity(instance.sk)
})
```

While a host drags, Virvi moves your entity to preview, and puts it back if they cancel. Saving the move reaches you as an `onElementUpdate` with the new transform. Without `attachEntity`, the HUD can't select what it didn't draw: pick those items from its panels instead.

Scenes on 2.23.0 or older ignore `customRendering`, and Virvi draws everything. The Hyperfy app and AR Spaces have no scene code to hand things to, so they ignore it too and draw as usual.
