---
title: Sorteos
description: Realiza un sorteo gratuito en tu escena, elige ganadores con un sorteo verificable que cualquiera puede reproducir y entrega los premios.
---

Un **sorteo** permite que los visitantes de tu escena participen por un premio y elige ganadores en una ruleta que todas las personas en la escena ven en vivo. Participar es gratis. El anfitrión, los coanfitriones y los editores de la escena pueden organizar uno desde la pestaña **Sorteos** de la escena en el panel.

## Cómo realizar un sorteo

1. Abre la escena, ve a **Sorteos** y elige **Nuevo sorteo**.
2. Completa los campos:
   - **Nombre** (hasta 80 caracteres) y **Premio** (hasta 200 caracteres).
   - **Ganadores:** de 1 a 20.
   - **Modo:** **Una entrada por persona** o **Ponderado por tiempo presente** (ver más abajo).
   - **Minutos mínimos de presencia:** cuánto tiempo debe haber estado un participante en la escena para calificar (5 minutos por defecto; máximo 120).
   - **Instantánea automática:** desactivada, o cada 5, 10, 15 o 30 minutos.
   - **Reglas:** se rellena una plantilla inicial que puedes editar para tu sorteo.
3. Marca las condiciones de anfitrión confirmando que el sorteo es gratuito, sin compra obligatoria y que eres responsable de cumplir las normas aplicables y entregar los premios.
4. Crea el sorteo y presiona **Abrir**, o [prográmalo para abrir más tarde](#programar-un-sorteo). Una escena puede tener un solo sorteo activo (abierto o sorteado) a la vez; ciérralo antes de abrir otro.

Puedes editar un sorteo mientras esté en borrador o abierto con **Editar**. El modo no puede cambiarse una vez que existe al menos una instantánea.

### Programar un sorteo

En lugar de presionar **Abrir** manualmente, puedes fijar una fecha y hora para que un borrador se abra automáticamente:

- **Abrir en:** campo opcional en tu hora local en los formularios de creación y edición. Solo pueden programarse sorteos aún no abiertos y con una hora futura.
- **Al llegar la hora:** el sorteo se abre en menos de un minuto (la comprobación corre cada ~30 segundos), exactamente igual que si hubieras presionado **Abrir**.
- **Abrir antes:** puedes presionar **Abrir** en cualquier momento; el sorteo se abre de inmediato y la programación se elimina.
- **Si hay otro sorteo activo:** si ya hay uno abierto o sorteado al llegar la hora, el borrador se conserva, la programación se limpia y se muestra el motivo. Cierra el otro sorteo y vuelve a abrir o reprogramar.

### Instantáneas y tiempo mínimo

Mientras el sorteo está abierto, las escenas de los participantes reportan presencia cada 30 segundos. Una instantánea registra quién está **presente en ese momento**: participantes que reportaron en el último minuto y acumulan al menos el tiempo mínimo. Cada reporte suma como máximo 45 segundos para evitar que alguien inactivo siga sumando tiempo.

Presiona **Instantánea** cuando quieras registrar a los presentes o usa instantáneas automáticas. **Un giro solo cuenta a participantes que aparezcan en una instantánea.** Si no hay instantáneas o nadie califica, el giro se rechaza y no se elige a nadie.

### Sortear

Presiona **Girar**. Cada visitante en la escena ve girar y detenerse la ruleta. La ruleta muestra hasta 60 nombres (incluyendo siempre a los ganadores) y el resto aparece como un conteo. El primer giro elige a todos los ganadores configurados y cierra la inscripción. Puedes girar de nuevo —por ejemplo si un ganador no reclama su premio—: un nuevo giro elige **un** reemplazo por defecto, excluyendo a ganadores previos. Se rechaza un giro con menos de 15 segundos desde el anterior. Antes de girar puedes ajustar **Ganadores en este giro**.

- **Una entrada por persona:** cada participante calificado tiene un boleto.
- **Ponderado por tiempo presente:** cada participante recibe un boleto por cada instantánea en la que estuvo presente, contando solo las instantáneas seleccionadas para ese giro.

Por defecto un giro usa todas las instantáneas; desmarca las que quieras excluir en **Instantáneas para el sorteo**. Quienes se retiraron nunca resultan sorteados.

### Cerrar

Presiona **Cerrar** al terminar, o **Cancelar** para un sorteo que no vas a realizar. Ambas acciones piden confirmación. Un sorteo que queda abierto se cierra automáticamente 7 días después de su último giro o 30 días después de abrirse.

## Qué ven y aceptan los participantes

Solo quienes inician sesión con una billetera verificada pueden participar, y únicamente desde dentro de la escena. Los invitados pueden mirar pero no participar. Antes de inscribirse aceptan que su nombre visible (o billetera abreviada) aparezca en la ruleta y que su nombre y billetera se compartan con el anfitrión para entregar el premio.

Los participantes pueden retirarse mientras el sorteo esté abierto o sorteado, desde la escena o en `virvi.io` bajo **Configuración → Participaciones en sorteos**, donde también ven cada sorteo en el que participaron y si ganaron.

## Entregar premios

Abre el sorteo en el panel para ver la lista de ganadores con su nombre, dirección de billetera y botón **Copiar**. La entrega de premios corresponde al anfitrión (las reglas predeterminadas indican entrega dentro de 30 días).

Las participaciones de un sorteo, con nombres y billeteras, se eliminan automáticamente 30 días después de su cierre, así que guarda o entrega lo necesario antes de esa fecha.

## Verificar un sorteo

Cada giro guarda un registro verificable. En la lista **Giros** del sorteo, elige **Ver registro** para consultar la versión del algoritmo, la semilla, el modo, las instantáneas usadas, el grupo de boletos (con identificadores anónimos) y los ganadores. La semilla se genera al azar en el momento del giro y puede compartirse con los participantes para que reproduzcan el resultado de forma independiente.

### Algoritmo v1

El grupo es una lista de `(entryId, tickets)` ordenada lexicográficamente por `entryId`. Los ganadores previos y las entradas retiradas se eliminan antes de empezar.

Para elegir ganadores, repite para `k = 0, 1, 2, ...` hasta completar el número de ganadores del giro o vaciar el grupo:

1. Calcula `HMAC-SHA256(key = bytes de la semilla, message = "virvi-raffle:<drawId>:<k>")`, donde la semilla son 32 bytes en hexadecimal y `drawId` es el `id` del registro.
2. Lee los primeros 8 bytes como un entero sin signo big-endian `r`.
3. Sea `total` la suma de boletos restantes. Si `r >= floor(2^64 / total) * total`, descarta este `k` y avanza al siguiente (muestreo por rechazo para evitar sesgo de módulo).
4. En caso contrario, sea `x = r mod total`. Recorre el grupo en orden restando los boletos de cada entrada a `x`; la primera entrada donde `x` sea menor que sus boletos gana.
5. Elimina a esa entrada y todos sus boletos del grupo y continúa.

**Vector de prueba:** semilla `0000000000000000000000000000000000000000000000000000000000000000` (32 bytes en cero), `drawId` `d1`, grupo `a:1, b:1, c:1`, 3 ganadores produce **b, a, c**.
