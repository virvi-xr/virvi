---
title: Espacios y Reservas
description: Convierte una escena de Virvi en un espacio reservable, muestra todos los mundos donde está en vivo y ofrece control por horario a organizadores y su equipo.
---

Un **espacio (venue)** es una escena de Virvi cuyo propietario permite que otras personas controlen pantallas, carteles y sonidos seleccionados durante un bloque horario reservado. Un mismo espacio cubre **todos los lugares donde la escena está activa** — Worlds de Decentraland, parcelas de Genesis City, mundos de Hyperfy y espacios AR publicados — sincronizando los presets en todos a la vez.

## Convertir una escena en espacio reservable

Abre tu escena en el panel, entra a **Acceso y ajustes** y selecciona la pestaña **Espacio (Venue)** (visible solo para propietarios y administradores):

1. **Verifica dónde está en vivo la escena.** La parte superior muestra cada World de Decentraland, parcela de Genesis City, mundo de Hyperfy y espacio AR activo vinculado a la escena.
2. **Completa los detalles del espacio:**
   - **Nombre del espacio**, **slug**, **descripción** y **zona horaria**.
   - **Reglas de reserva:** horas mínimas y máximas, tiempo de preparación previo, margen posterior y espacio mínimo entre reservas.
   - **Elementos modificables por quien reserva:** selecciona qué pantallas, carteles y sonidos puede cambiar quien alquila el espacio.
   - **Publicar en Virvi City:** actívalo cuando la escena esté en vivo al menos en un mundo para que los organizadores puedan reservarla desde `/cities`.
3. **Preset predeterminado:** el preset activo actual pasa a ser el preset base. Cada reserva inicia con una copia limpia y el espacio vuelve automáticamente al preset predeterminado cuando termina o se cancela la reserva.

## Reservas y equipo técnico

- **Ventana de preparación:** desde la reserva hasta el tiempo previo de configuración, el organizador y su equipo editan su copia sin afectar la escena en vivo.
- **Ventana en vivo:** durante el evento, la copia de la reserva se vuelve la escena activa en todos los mundos vinculados y se revierte automáticamente al finalizar.
- **Equipo técnico:** el anfitrión puede agregar colaboradores por wallet con rol `cohost`, `sound`, `vj`, `lighting`, `performer` o `door` y revocarlos en cualquier momento.
