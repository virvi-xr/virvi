---
title: Widgets y reglas sin código
description: Los widgets guardan valores de control en el preset de tu escena y permiten crear reglas sin código o reaccionar desde el código con onWidgetChange y onWidgetClick.
---

Un **widget** es un elemento de escena que almacena un valor de control (interruptor, texto, selector, fecha y hora, disparador o deslizador) ajustable desde el panel o el HUD en el mundo.

## Reglas: automatiza tu escena sin código

En la pestaña **Widgets** de tu escena, bajo **Reglas**, elige **+ Agregar regla** y define:

1. **Cuándo:** al hacer **clic en el mundo** sobre una imagen, pantalla o modelo; cuando cambia un **Interruptor (Toggle)**; al presionar un **Disparador (Trigger)**; al llegar la fecha/hora de un widget **Fecha y hora**; o cuando cambia cualquier widget.
2. **Hacer (hasta 10 acciones en orden):**
   - **Mostrar**, **Ocultar** o **Alternar** un elemento del preset.
   - **Cambiar de preset.**
   - **Mostrar el elemento de la opción elegida** (desde un **Selector**).
   - **Ajustar volumen** o **brillo** desde un **Deslizador (Slider)** de 0 a 100.

Las reglas de widgets y temporizadas corren en el servidor de Virvi y funcionan igual en Decentraland, Hyperfy y espacios AR sin redesplegar (hasta 50 reglas por preset).

- **Reglas por clic:** cualquier visitante puede activarlas (con límite de frecuencia). Si marcas **Solo la persona que hace clic lo ve**, el cambio de visibilidad ocurre solo para ese visitante (requiere `@virvixr/dcl` 2.24.0+ o Virvi Hyperfy app 1.9.0+).

## En el código de tu escena (`@virvixr/dcl` 2.24.0+)

```ts
import { createVirvi } from '@virvixr/dcl'

const virvi = await createVirvi({
  widgets: [{ id: 'stage-lights', value: false, update: (on) => setLights(on === true) }],
})

const stop = virvi.onWidgetChange('Doors open', (value) => showDoorTime(String(value ?? '')))
virvi.onWidgetClick('Fireworks', () => launchFireworks())

virvi.getWidgetValue('stage-lights')
virvi.listWidgets()
```

## En un mundo de Hyperfy (app 1.3.0+)

```js
world.on('virvi:widget', (w) => {
  if (w.name === 'Stage lights') lights.visible = w.value === true
})

world.on('virvi:widget-click', (w) => {
  if (w.name === 'Fireworks') launch()
})
```

## Tipos de control (`WidgetControlType`)

| Valor | Tipo |
|---|---|
| `0` | Ninguno |
| `1` | Interruptor (Toggle) |
| `2` | Texto |
| `3` | Selector (`properties.options` y opción elegida en `value`) |
| `4` | Fecha y hora |
| `5` | Disparador (Trigger) |
| `6` | Deslizador (Slider) |
