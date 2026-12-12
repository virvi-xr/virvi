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

## La página de reserva

Cada espacio listado tiene su propia página pública en `virvi.io/venues/<nombre del enlace>`. Es el enlace para compartir con los organizadores. En la pestaña del espacio, **Enlace de reserva** la abre y **Copiar enlace de reserva** la copia.

Cualquiera puede abrirla, con o sin sesión iniciada. Muestra el espacio, los mundos donde está en vivo, las reglas de reserva y los horarios ya reservados, en la zona horaria del espacio y sin decir quién reservó.

Para reservar, el visitante inicia sesión con una cuenta de Virvi (una prueba no puede reservar) e indica un título, un inicio y un fin. El formulario usa la zona horaria del visitante y muestra la hora equivalente en el espacio. La reserva queda confirmada al instante.

Un espacio que no está listado no tiene página: su enlace indica que no está abierto a reservas.

En la pestaña del espacio, **Cancelar reserva** termina una reserva próxima: el organizador y su equipo pierden el acceso de inmediato y el espacio vuelve a su preset predeterminado.

## Reservas y equipo técnico

- **Ventana de preparación:** desde la reserva hasta el tiempo previo de configuración, el organizador y su equipo editan su copia sin afectar la escena en vivo.
- **Ventana en vivo:** durante el evento, la copia de la reserva se vuelve la escena activa en todos los mundos vinculados y se revierte automáticamente al finalizar.
- **Equipo técnico:** en **Cities**, bajo tus próximas reservas, elige **Equipo** en la reserva. Agrega a cada persona por su dirección de billetera con un rol (Coanfitrión, Sonido, VJ, Iluminación, Artista o Puerta), ajusta sus permisos y quítala cuando quieras. No necesitan una cuenta de Virvi: el acceso empieza cuando inician sesión con esa billetera. Los permisos de luces y programa aún no tienen uso, y el HUD dentro del mundo todavía no muestra sus herramientas al equipo.
