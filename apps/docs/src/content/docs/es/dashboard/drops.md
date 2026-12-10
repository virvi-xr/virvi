---
title: Drops y sorteos de wearables
description: Entrega wearables automáticamente. Un visitante reclama en tu escena y el wearable se envía a su billetera aunque no estés presente.
---

Un **Drop** es una entrega automática de wearables de tu propia colección de Decentraland. Un visitante reclama dentro de tu escena y el wearable se envía directo a su billetera. No tienes que estar conectado ni transferir nada manualmente.

**Términos usados aquí:**
- **Billetera:** una cuenta en la blockchain con dirección que comienza en `0x`.
- **Minter:** una billetera autorizada a crear (mintear) nuevas copias de tus wearables.
- **Polygon:** la blockchain donde viven los wearables de Decentraland. **POL** es la moneda usada para pagar la pequeña tarifa de red (gas) de cada envío.
- **Builder:** el Decentraland Builder, donde administras tus colecciones.

Los wearables solo se crean cuando alguien reclama, por lo que nada se envía por adelantado ni se mueve ningún ítem que ya poseas.

## Cómo funciona

Cada entrega obtiene **su propia billetera**, creada por Virvi al configurarla. Tu colección sigue siendo tuya. Solo haces dos cosas:

1. Autorizar a la billetera de la entrega para que pueda mintear tus wearables.
2. Asegurarte de que pueda pagar la tarifa de red (consulta [Pagar la tarifa](#pagar-la-tarifa)).

Cuando un visitante reclama, Virvi mintea una copia de cada artículo incluido en la entrega a la billetera de ese visitante. La clave privada de la entrega nunca sale de Virvi y nadie puede exportarla.

## Crear una entrega

1. En el panel, ve a **Drops** y crea una entrega.
2. Configura:
   - **Nombre.**
   - **Artículos:** elige los wearables y emotes a entregar (los que creaste tú y aquellos de la colección de otra persona en los que te hayan dado derechos de minter). Se detectan mediante las billeteras vinculadas a tu cuenta, así que vincula primero la billetera correspondiente. Cada visitante recibe **una unidad de cada artículo** de la entrega.
   - **Inicio** y **Fin** (opcionales). Déjalos vacíos para que comience al activarla y siga abierta hasta que la apagues.
   - **Límite de reclamos** (opcional): máximo de personas que pueden reclamar. Los reclamos fallidos no cuentan para el límite.
   - **Minutos mínimos en la escena** (opcional): cuánto tiempo debe permanecer un visitante antes de poder reclamar.
   - **Escenas:** las escenas donde los visitantes verán la entrega.
3. Agrega la billetera de la entrega como minter, fondea si es necesario y actívala.

## Autorizar el minteo

La página de la entrega muestra su dirección de billetera, con botones para copiarla y abrirla en Polygonscan. Junto a cada artículo verás si está listo:

- **Puede mintear:** listo.
- **Agrega `0x1234…abcd` como minter en el Builder:** la entrega aún no tiene permiso para mintear ese artículo.
- **Agotado:** ya se mintearon todas las copias del artículo.

Para agregar el minter:

1. Copia la dirección de la entrega desde su página.
2. Elige **Abrir el Builder** junto al artículo para ir a la colección.
3. En la configuración de la colección, agrega esa dirección como minter para el artículo (o para toda la colección) y confirma en tu billetera.
4. De vuelta en la página de la entrega, elige **Verificar de nuevo**.

Solo la persona propietaria de la colección puede agregar un minter. La colección debe estar publicada y aprobada. Solo podrás activar la entrega cuando todos los artículos muestren **Puede mintear**.

## Pagar la tarifa

Cada envío cuesta una pequeña fracción de POL. Quién la paga depende de tu plan:

- **Plan gratuito:** envías POL a la billetera de la entrega por tu cuenta. La página muestra el saldo y cuántos reclamos cubre aproximadamente, y te avisa cuando quedan menos de 10.
- **Planes pagos (Creator, Pro y Studio):** Virvi cubre la tarifa de gas y recarga la billetera de la entrega automáticamente, sin límite mensual. Si también envías POL propio, sigue siendo tuyo.

Si tu plan pago termina, la entrega vuelve al modo gratuito y deberás fondearla tú. El POL depositado por Virvi pertenece a Virvi y no se puede retirar.

## Devolver tu POL sobrante

Puedes recuperar el POL que enviaste y no se usó con **Devolver POL** en la página de la entrega. Se envía únicamente a una billetera verificada en tu cuenta elegida de una lista. Solo se devuelve tu propio POL, nunca el gas cubierto por Virvi.

No puedes eliminar una entrega que todavía tenga tu POL (ni eliminar tu cuenta de Virvi antes de eliminar tus entregas), para evitar que queden fondos atrapados.

## Qué ven los visitantes

Cuando una entrega está abierta en una escena, aparece una **tarjeta de entrega** con los nombres e imágenes de los artículos:

1. **Billetera:** el visitante necesita una billetera verificada de Decentraland con perfil. Las billeteras bloqueadas no pueden participar y las billeteras muy nuevas tienen límites por red, igual que en los [BEATs](/docs/es/dashboard/beats/).
2. **Consentimiento:** antes de registrar nada, la tarjeta indica que Virvi minteará los wearables a la billetera del visitante y que tú verás que esa billetera reclamó. El visitante elige **Aceptar y continuar**.
3. **Tiempo mínimo:** si definiste uno, la tarjeta descuenta los minutos mientras permanece en la escena y luego habilita **Reclamar**.
4. **Reclamo:** tras presionar **Reclamar**, muestra **En camino** y luego **Enviado** con enlace a la transacción.
5. **Dejar de registrar:** antes de reclamar, el visitante puede elegir **Dejar de registrar** para volver al paso de consentimiento.

Cada billetera puede reclamar una entrega una sola vez. Las escenas creadas por Virvi incluyen la tarjeta al redesplegarse; una escena propia con `@virvixr/dcl` necesita la versión 2.18.0 o posterior.

## Colocar un kiosco de recompensas

Un **kiosco de recompensas** permite que los visitantes se acerquen y hagan clic para abrir la tarjeta de entrega, como un stand en un evento. En una escena con kiosco, la tarjeta ya no aparece sola: se abre cuando el visitante hace clic en el kiosco.

1. En el panel, abre la escena, ve a la pestaña **Kioscos** y elige **+ Agregar kiosco de recompensas**.
2. En **Entrega**, selecciona una de tus entregas (esto agrega automáticamente la escena a la entrega).
3. Elige cómo mostrar el artículo en **Mostrar artículo como**:
   - **Imagen del Marketplace:** el primer artículo de la entrega tal como aparece en el Marketplace de Decentraland.
   - **Tu imagen:** una imagen que subas o elijas.
   - **Modelo 3D:** un modelo que subas o elijas (aparece en el mundo tras `npx @virvixr/dcl sync` y redesplegar).
   - **Maniquí:** un avatar vistiendo los wearables de la entrega, con cuerpo masculino, femenino o **Vestido como el visitante**.
4. **Mostrar cabina** coloca el artículo dentro de un módulo con letrero superior, panel y mostrador con botón de Reclamar, con tres colores personalizables y una imagen opcional para el letrero. Apágalo para mostrar el artículo solo.
5. Opcional: **Rotar artículo**, cambiar el **Texto al pasar el cursor** (por defecto "Claim") y ajustar **Altura** y **Tamaño**.
6. Ubica el kiosco mediante la posición, rotación y escala de su instancia como cualquier otro elemento.

Los kioscos aparecen en Decentraland. Las escenas creadas por Virvi los reciben al redesplegar; una escena propia con `@virvixr/dcl` requiere la versión 2.19.0 o posterior.

## Seguimiento, pausas y cierre

La página de la entrega lista cada reclamo con su estado (esperando, minteando, enviado o fallido) y enlace a Polygonscan.

Virvi pausa una entrega en lugar de perder reclamos si falta POL para gas, si falta el permiso de minter, si la colección espera curación o si Polygon no responde. Durante una pausa, los visitantes pueden seguir reclamando y los envíos pendientes se procesan en cuanto se resuelve el problema.

**Agotado** es definitivo: si algún artículo se queda sin copias, la entrega se cierra para nuevos reclamos. Para terminar una entrega antes, apágala o deja pasar su fecha de fin; los reclamos que ya estaban en espera se envían igual.

## No disponible en autoalojamiento sin secreto

En un servidor autoalojado, las entregas automáticas están desactivadas hasta configurar el secreto de billetera en las [variables de entorno](/docs/self-hosting/environment-variables/#wearable-giveaways).
