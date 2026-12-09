---
title: Tu primera escena
description: Desde crear tu cuenta hasta ver una escena en vivo en cuatro pasos, igual que la lista de primeros pasos del panel.
sidebar:
  order: 2
---

Al registrarte, la página **Escenas** muestra una lista de **Primeros pasos** con cuatro pasos. Cada uno se marca automáticamente al completarlo, así que puedes salir y volver cuando quieras. **Ocultar** quita la lista, y desaparece sola al completar los cuatro pasos.

## Crea una escena

Una escena es el contenido que ejecutas en un mundo: pantallas, imágenes, modelos 3D y sonidos organizados en presets (consulta [Conceptos básicos](/docs/es/getting-started/concepts/)).

En **Escenas**, elige una opción:

- **Nueva escena** abre el asistente de escenas. Te pregunta dónde irá la escena (tu Decentraland World, parcelas u otros espacios como Hyperfy), su tamaño, con qué empezar (un tema, un escaneo de habitación o elementos propios) y cómo distribuirla.
- **Importar escena** trae una escena de Decentraland que ya tienes. Consulta [Scene Import](/docs/dashboard/scene-import/).
- **Escena en blanco** crea una escena vacía para armarla desde cero.

## Agrega algo

Abre la escena y agrega un elemento: una pantalla de video, una imagen, un modelo 3D o un sonido. Luego colócalo para que tenga una copia en la escena. Un elemento sin copia colocada aún no aparece en el mundo, así que este paso se marca en cuanto colocas una copia. Puedes subir tus propios archivos en la [Biblioteca de medios](/docs/es/dashboard/media-library/) o usar modelos del catálogo.

## Llévala a un mundo

Abre **Sincronizar** para elegir dónde se ejecuta la escena:

- **Un Decentraland World o tus parcelas:** Virvi despliega la escena por ti o puedes firmar cada despliegue tú mismo. Una escena construida en tu propio proyecto con [`@virvixr/dcl`](/docs/es/sdk/decentraland/install/) también cuenta una vez que recibe una visita.
- **Hyperfy:** conecta un mundo y coloca la app de Virvi dentro. Consulta [Hyperfy](/docs/es/sdk/hyperfy/install/).

### Cuando se desplegó otra versión allí

Si se publica una compilación distinta en tu World o parcelas fuera de Virvi (por ejemplo, desde el Creator Hub), Virvi detiene los despliegues allí y muestra que la escena cambió fuera de Virvi para no sobrescribir el trabajo de nadie por sorpresa. Tú eliges:

- **Usar la versión en vivo:** conserva lo que está publicado y Virvi añade sus elementos encima a partir de ese momento.
- **Reemplazar con la escena de Virvi:** vuelve a desplegar esta escena de Virvi sobrescribiendo la versión publicada. Disponible para escenas creadas por Virvi. Un World que corre código propio del Creator Hub debe redesplegarse desde el Creator Hub antes de elegir **Usar la versión en vivo**.

## Mírala en vivo

Visita tu escena dentro del mundo. El paso se completa en cuanto la escena se reporta a Virvi: en Decentraland cuando alguien la carga, y en Hyperfy cuando se conecta la app de Virvi del mundo. Desde entonces, cualquier cambio que hagas en el panel se refleja en segundos, y también puedes editar directamente desde el HUD en el mundo (consulta [HUD en el mundo](/docs/es/dashboard/in-world-hud/)).
