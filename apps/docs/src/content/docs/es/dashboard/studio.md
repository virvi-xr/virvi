---
title: Design Studio
description: Crea wearables, emotes, edificios y decoración con IA, colabora con tu equipo y canjea códigos de regalo.
---

**Design Studio** en la barra lateral del panel te permite diseñar wearables, emotes, edificios y decoración para Decentraland con los agentes de diseño de IA de Virvi, iterar sobre vistas previas 3D en tu navegador y exportar activos terminados directamente a tu biblioteca o a Decentraland.

## Tipos de activos y pestañas

- **Wearables:** prendas para avatar (sombreros, cascos, máscaras, cabello, torso, parte inferior, calzado, accesorios y skins completos) con rigging y pesos configurados para los avatares masculino y femenino de Decentraland.
- **Emotes:** animaciones de avatar en bucle o de un solo ciclo (con accesorios, sonido y efectos de partículas opcionales) exportadas como archivos GLB listos para Decentraland.
- **Edificios:** estructuras arquitectónicas multipieza dimensionadas para parcelas de Decentraland y mundos de Hyperfy.
- **Decoración:** muebles independientes, accesorios, iluminación y elementos de escenario para colocar en una escena.
- **Todos los diseños:** todos tus diseños en todas las categorías.

Las pestañas de Design Studio aparecen cuando Design Studio está habilitado y durante una prueba gratuita de invitado. En una instalación autoalojada sin un worker de Design Studio, Studio muestra únicamente tus escenas (consulta [Autoalojamiento: Design Studio](/docs/self-hosting/design-studio/)).

**Nuevo diseño** inicia un diseño en la categoría activa; puedes cambiar entre Wearable, Emote, Edificio o Decoración antes de crearlo. Un diseño de edificio o decoración se clasifica automáticamente una vez generadas sus primeras piezas 3D: los diseños con edificio aparecen en **Edificios**, mientras que los diseños solo de accesorios aparecen en **Decoración**.

## Iterar y finalizar

1. Describe lo que quieres en lenguaje natural (y opcionalmente adjunta imágenes de referencia).
2. Revisa la vista previa 3D generada directamente en el navegador, inspecciona el conteo de triángulos y los límites de la plataforma, y pide ajustes en prompts posteriores.
3. Finaliza el diseño para desbloquear la descarga del GLB en resolución completa, la miniatura y la exportación directa a **Modelos 3D** (para colocar edificios y decoración directamente en tus escenas).

## Colaborar en un diseño

Las personas propietarias de un diseño pueden invitar a su equipo por correo electrónico o billetera de Decentraland desde el panel **Personas** del diseño. Los diseños compartidos contigo aparecen en **Compartidos conmigo**.

- **Fondo compartido de prompts:** las personas colaboradoras comparten el saldo de prompts del diseño. Quien tenga permiso puede aportar prompts adicionales al fondo del diseño para que el equipo siga iterando sin depender de una sola cuenta.
- **Chat del equipo:** comenta la dirección creativa, revisa renders y coordina revisiones en un chat en tiempo real junto al diseño. El contexto reciente del chat del equipo se comparte con el agente de diseño para que los cambios acordados se apliquen en el siguiente prompt.

## Códigos de regalo

Virvi admite **códigos de regalo** de Design Studio para promociones, eventos y becas de socios:

- Ingresa un código de regalo en la página de **Pago de Design Studio** (`/studio/checkout`) o cuando se te solicite antes de iniciar una generación pagada o el paso de finalización.
- Los códigos válidos aplican su descuento o crédito de inmediato a tu cuenta o diseño antes de cobrar a cualquier tarjeta.
- Cada código muestra sus usos restantes y reglas de vencimiento; los códigos vencidos o ya canjeados se rechazan con un mensaje claro antes de continuar al pago.

## Enlaces directos

`/scenes` abre tus **Espacios**, `/studio` abre **Todos los diseños**, `/studio?kind=wearable`, `emote`, `building` o `decor` abre esa categoría directamente, y `/studio/creator` abre **Studio Creator**.

## Studio Creator

La pestaña **Creator** (`/studio/creator`) genera flyers para eventos, pósters de eventos de Decentraland, tarjetas para compartir de Qué hay, miniaturas de escena, arte de BEAT, pantallas de espera de transmisión y carteles a partir de plantillas que completan automáticamente los detalles de tus eventos y escenas en Virvi:

- **Detalles autocompletados:** elige cualquier evento o escena de Virvi para llenar título, fecha y hora con zona horaria, ubicación y anfitrión sin volver a escribir nada.
- **Tipografía y texto editables:** Virvi maqueta todos los titulares, fechas y créditos sobre el estilo que elijas (`Neon club`, `Gallery`, `Festival`, `Minimal`, `Pixel` o `Match my scene`) o sobre un fondo opcional de tu biblioteca multimedia, manteniendo editables la tipografía, los colores y el texto.
- **Tamaño correcto, lugar correcto:** guarda los 3 formatos de flyer (Cuadrado 1080×1080, Vertical 1080×1350, Historia 1080×1920), exporta pósters de eventos de Decentraland comprimidos automáticamente por debajo de 500 KB, aplica una miniatura 16:9 a tu escena con un clic o asigna una pantalla de "Comenzando pronto" directamente como imagen en espera de una pantalla de video.
- **Procedencia y accesibilidad:** cada activo guardado llega a tu biblioteca multimedia etiquetado con metadatos de procedencia de IA/Studio Creator, detalles del prompt, dimensiones y texto alternativo accesible con los datos del evento.
