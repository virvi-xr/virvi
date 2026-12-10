---
title: Noches de Micrófono Abierto
description: Organiza sesiones de micrófono abierto únicas o recurrentes con registro de artistas, pruebas de sonido privadas con múltiples claves RTMP, comunicación de equipo y temporizador sincronizado.
---

**Micrófono Abierto (Open Mic)** permite que cualquier escena o espacio de Virvi realice noches de micrófono abierto en vivo sin intercambiar manualmente claves RTMP a mitad del espectáculo. Los artistas se registran por su cuenta, prueban audio y video en privado con su propia clave mientras esperan en camerino, conversan con el equipo técnico y actúan con un temporizador sincronizado por el servidor.

## Programar un Micrófono Abierto

Abre tu escena en el panel, entra a **Interactivo → Micrófono Abierto** y haz clic en **+ Programar Micrófono Abierto**:

- **Modo de control** — elige entre **dirigido por anfitrión** (el equipo técnico da entrada y cierre a cada artista) o **autoservicio** (los artistas inician y terminan su propio turno cuando están en línea).
- **Recurrencia** — crea una sesión única o una serie recurrente (`semanal`, `quincenal` o `mensual`, generando automáticamente fechas y eventos vinculados).
- **Ventana de registro** — define con cuánta anticipación se abre el registro (siempre abierto, 1 hora, 6 horas, 24 horas, 3 días o 7 días antes) y si se permiten inscripciones al iniciar.
- **Duración y cupos** — fija la duración mínima y máxima de cada presentación (3–60 minutos) y el número máximo de turnos.
- **Pantalla de escenario** — opcionalmente elige una pantalla de video de tu escena para cambiar automáticamente al stream del artista cuando pase al escenario.

Copia el **enlace público de registro y camerino** (`/open-mic/<sessionId>`) y compártelo con tus artistas.

## Registro de artistas y prueba de sonido privada

En `/open-mic/<sessionId>`:

1. Los artistas con sesión iniciada ingresan su nombre artístico, título opcional y duración deseada. Si la lista está llena, entran a la **lista de espera** y suben automáticamente si alguien libera su turno.
2. Cuando se abre la prueba de sonido (hasta 60 minutos antes o cuando el equipo marca **En turno**), cada artista recibe su propia **clave RTMP** temporal y **URL privada de prueba HLS** en su Pase de Camerino.
3. Hasta 4 señales simultáneas por sesión (1 en vivo en escenario + hasta 3 en prueba de sonido). Las claves nunca aparecen en páginas públicas y se revocan al terminar el turno.

## Consola de escenario, señales y HUD en el mundo

El equipo con rol **`sound`**, **`vj`**, **`lighting`**, **`cohost`** o **`host`** (además de propietarios y editores de la escena) puede dirigir todo desde la **Consola de Escenario** o directamente sin salir de Decentraland o Hyperfy:

- **Decentraland (pestaña `Mic` y tarjeta de artistas):** inicio rápido, control de fases (**Prueba de sonido**, **En vivo**, **Finalizar**), temporizador (`+2m`, `+5m`, Pausar/Reanudar, Finalizar turno), pruebas de sonido, reordenamiento y señales de 1 clic.
- **Hyperfy (panel `Open Mic`):** control completo para administradores y constructores vinculados, más chat de camerino con `/virvi <mensaje>`.
