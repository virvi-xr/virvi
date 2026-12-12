---
title: El HUD abre pero no puedo editar
description: Por qué el HUD de Virvi en una escena de Decentraland muestra "Editing is off", qué necesita cada mensaje y cómo permitir la edición desde una vista previa local.
---

Si abres el HUD de Virvi en tu propia escena y no puedes editar, el HUD te lo dice, te dice por qué y cuál es el siguiente paso. Esta página explica cada caso. El HUD dentro del mundo solo está en inglés, así que los títulos de los paneles se citan tal como aparecen.

La causa habitual es una escena cuyo código pasa un `sceneId` fijo a `createVirvi`. Eso muestra el contenido de la escena de Virvi en cualquier sitio, pero Virvi solo puede dejarte editar cuando sabe qué escena corresponde al lugar donde estás. Si no lo sabe, ves un panel en lugar de las pestañas de edición. Stats y Alerts se mantienen.

## Qué ves y qué necesita

| Título en el HUD | Qué significa | Qué necesita |
|---|---|---|
| **Editing is off in this preview**, con **Allow editing** | Has iniciado sesión con tu wallet en una vista previa local (`npm start` o la vista previa de Creator Hub). Virvi no puede saber que es tu escena. | Pulsa **Allow editing** y aprueba la vista previa en tu panel. Mira [Editar desde una vista previa local](#editar-desde-una-vista-previa-local). |
| **Editing is off in this preview**, sin botón | Estás en una vista previa local como invitado, sin haber iniciado sesión en Decentraland con una wallet. | Inicia sesión en Decentraland con tu wallet y vuelve a abrir la vista previa. El panel dice: "Sign in to Decentraland with your wallet to edit here." |
| **Waiting for your approval** | Pulsaste **Allow editing** y se abrió una página en tu panel. | Apruébala allí. El HUD lo detecta solo. Si cerraste la página, pulsa **Open the page again**. |
| **Editing is off here** | La escena está desplegada y eres su host, co-host o editor, pero el lugar donde estás no está vinculado a ella en Virvi. El panel da el motivo: el lugar no está vinculado, está vinculado a otra escena de Virvi, esta no es la versión que Virvi vio publicada por última vez, la escena se eliminó o los servidores de Decentraland no responden. | Abre la página **Sync & Worlds** de tu panel, vincula el World o las parcelas a esta escena y vuelve. Si "esta no es la versión que Virvi vio", publica de nuevo desde Virvi o vuelve a desplegar. Si "los servidores de Decentraland no responden", pulsa **Check again**. Si la escena se eliminó, restáurala desde tu panel. |

Una escena que no está vinculada a ningún lugar también muestra una tarjeta **Finish setup** en su página del panel, con los dos pasos y un fragmento para copiar.

## La solución duradera: vincula el lugar y quita `sceneId`

Para una escena desplegada, la forma de editar dentro del mundo es:

1. Vincula la escena a su World o parcelas en la página **Sync & Worlds** de tu panel.
2. En el código de la escena, llama a `createVirvi()` sin `sceneId`.

```typescript
import { createVirvi } from '@virvixr/dcl'

export async function main() {
  await createVirvi()
}
```

Un agente o el servidor MCP puede configurar una escena, pero no puede vincular el lugar: eso se hace en la página Sync & Worlds. Si un agente escribió un `sceneId` en el código de tu escena, quítalo cuando el lugar esté vinculado. Mira [Instalación en Decentraland](/docs/es/sdk/decentraland/install/).

## Editar desde una vista previa local

En una vista previa local no hay un lugar desplegado que vincular, así que Virvi te pide aprobar la vista previa.

1. En el HUD, pulsa **Allow editing**. Se abre una página de tu panel en `virvi.io/pair/preview/<código>`.
2. Inicia sesión si no lo has hecho. La página muestra la escena, la wallet y el nombre de la carpeta del proyecto que informa tu vista previa (se muestra como "informado por tu vista previa": Virvi no se fía de él). Pulsa **Allow**.
3. Vuelve a Decentraland. El HUD vuelve a iniciar sesión solo y la edición queda activada.

Puedes desactivar una aprobación en cualquier momento en la página **Sync & Worlds**, en **Preview editing**.

### Límites de una vista previa aprobada

- **Dura 24 horas,** o hasta que la desactives. Después el HUD vuelve a **Editing is off in this preview**.
- **Termina si la cuenta que la aprobó pierde el acceso de edición a la escena.**
- **Está ligada a una carpeta de proyecto en un ordenador y a una wallet.** Si mueves o renombras la carpeta, o haces la vista previa desde otro ordenador u otra wallet, vuelve a aprobar.
- **La wallet debe estar vinculada a tu cuenta de Virvi.** Si no lo está, la página de aprobación te lo dice y ofrece vincularla en Ajustes. No se vincula nada con un simple clic: la wallet firma.
- **Tu cuenta debe poder editar la escena** (anfitrión, coanfitrión o editor). La página de aprobación te avisa si no puede.
- **Solo abre la edición de la escena:** diseño, biblioteca, streams, pases y Open Mic. No puede gestionar roles, transferir el anfitrión, cambiar presets ni subir archivos. Haz eso en el panel.
- **Sorteos y tarjetas:** no puedes participar en sorteos mientras está activa, y las tarjetas de BEAT y de giveaway no aparecen. Pruébalos en una escena desplegada.

### Un límite conocido

En una vista previa local, las herramientas del propio proyecto son el realm. Un proyecto que falsee la identidad de la carpeta de otro proyecto podría reutilizar una aprobación que diste al real, con la misma wallet, durante el resto de sus 24 horas. Ejecutar las herramientas de un proyecto hostil ya le da mucho más que eso, así que se acepta. Aprueba solo vistas previas de proyectos de confianza y desactiva la aprobación cuando termines.

## Los visitantes ya no ven el HUD (paquete 2.26.0)

Desde `@virvixr/dcl` 2.26.0, un visitante sin rol en la escena ya no ve el HUD de Virvi en las escenas que pasan `sceneId`. Sigue viendo el contenido y las tarjetas de sorteos, BEAT y giveaway como antes, pero no el HUD, que es lo que ya ocurre en las escenas que llaman a `createVirvi()` sin `sceneId`. Las versiones anteriores del paquete mantienen su comportamiento hasta que actualices y vuelvas a desplegar. Mira el [registro de cambios](/docs/es/sdk/decentraland/changelog/).
