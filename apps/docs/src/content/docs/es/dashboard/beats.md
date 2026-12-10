---
title: BEATs
description: Entrega a quienes asisten a tu evento un token gratuito que demuestra que estuvieron ahí.
---

Un **BEAT** es un token gratuito que demuestra que un visitante estuvo en tu evento. Quienes permanecen el tiempo suficiente en tu escena y deciden reclamarlo lo reciben en su billetera. Nunca firman transacciones ni pagan nada. Tú pagas una pequeña tarifa por evento.

**Términos usados aquí:**
- **Billetera:** la cuenta de un visitante en la blockchain, con una dirección que comienza con `0x`. Los visitantes inician sesión en Decentraland con una.
- **Polygon:** la blockchain donde viven los BEATs. Allí queda un registro público y permanente de cada BEAT enviado.
- **Enviar (mintear):** crear un BEAT y depositarlo en la billetera del visitante. Cuando llega, la página lo muestra como **Entregado**.

Los BEATs se prueban en Polygon Amoy, la red de pruebas de Polygon, y por ahora solo los administradores de Virvi pueden crearlos. Los BEATs de prueba son gratuitos y muestran la insignia **Test BEAT (red de práctica)**. Un anfitrión que aún no puede crear BEATs ve el aviso para contactarnos y probar uno.

## Qué demuestra un BEAT

Un BEAT demuestra que **una billetera que inició sesión desde la escena y permaneció conectada durante el tiempo mínimo** lo reclamó. No demuestra que haya sido una persona única: alguien puede crear varias billeteras y Decentraland no puede garantizar a Virvi dónde está realmente un avatar.

Para dificultar los reclamos falsos, Virvi:
- cuenta el tiempo únicamente mientras la escena del visitante está conectada a la sala en vivo de Virvi para esa escena;
- exige que la billetera tenga un perfil de Decentraland (un avatar);
- permite solo unos pocos reclamos por red (actualmente 3) para cada BEAT (una red es una dirección IP o un bloque de direcciones IPv6);
- permite como máximo 10 billeteras nuevas (vistas por primera vez por Virvi en el último día) por red por hora para registrar asistencia o reclamar BEATs;
- te permite revisar los reclamos antes de enviarlos y eliminar los que no reconozcas (consulta [Revisar reclamos antes de enviarlos](#revisar-reclamos-antes-de-enviarlos)).

Si tu BEAT otorga algo valioso (un lugar en lista blanca, un premio), revisa los reclamos antes de enviarlos.

## Crear un BEAT

1. En el panel, ve a **BEATs** y elige **Nuevo BEAT**, o abre una escena y elige **Nuevo BEAT** allí.
2. Completa los campos:
   - **Nombre** (hasta 60 caracteres) y **Descripción** (hasta 500 caracteres). La descripción es pública en cuanto empieza el BEAT y permanece en el token, así que no incluyas datos personales.
   - **Arte:** cuadrado, al menos 512 × 512. Elige **Elegir imagen** para seleccionar una de tu biblioteca multimedia.
   - **Inicio** y **Fin:** el horario del evento. Debe comenzar en el futuro y puede durar hasta 31 días.
   - **Minutos mínimos de presencia:** cuánto tiempo debe permanecer el visitante en la escena para reclamar. El valor predeterminado es 5 minutos; el máximo es 120. `0` significa que cualquiera que acepte puede reclamar en cuanto empiece.
   - **Escenas:** dónde ocurre el evento. Debes tener permiso para organizar eventos en cada una. Una escena puede tener un BEAT a la vez.
   - **¿Dónde es?:** **En mis escenas de Virvi** (predeterminado: el token nombra tu escena con su nombre de Mundo o coordenadas), **En línea, en otra plataforma** (nombre de plataforma y enlace del evento) o **Presencial** (nombre del lugar, ciudad o región, país y opcionalmente dirección y enlace de mapa). Los enlaces deben empezar con `https://` o `http://`. Para un evento presencial también defines un pin del lugar (consulta [Presencial, con la app de Virvi](#presencial-con-la-app-de-virvi)).
   - **Límite de suministro:** de 1 a 5,000 (100 por defecto). Es el máximo de BEATs que pueden reclamarse. Pagas esa cantidad por adelantado; puedes subir el límite después, nunca bajarlo.
   - **Transferible:** permite a quien lo posee enviarlo a otras billeteras. No se puede cambiar una vez que empieza el BEAT.
   - **Billetera requerida para reclamar:** exige billetera para reclamar. Si está desactivada, alguien que usa la app de Virvi solo con una cuenta de Virvi puede reclamar y el BEAT espera hasta que vincule una billetera (**Esperando billetera**), enviándose a la primera billetera que vincule. Viene activada por defecto en BEATs transferibles y puedes cambiarla hasta que empiece el evento.
   - **¿Dónde puede reclamar la gente?** En sus escenas de Decentraland, en mundos de Hyperfy que muestren sus escenas, en mundos de Resonite que muestren sus escenas, en la app de Virvi (espacios AR y ARC impreso), escaneado en la puerta o con un código mostrado en la puerta. Todas vienen marcadas por defecto; desmarca las que no quieras manteniendo al menos una. No se puede cambiar una vez que empieza el BEAT.
   - **Revisar reclamos antes de enviarlos:** los reclamos esperan a que presiones **Enviar** en esta página para que puedas eliminar primero los que no reconozcas. Si no lo haces, se envían automáticamente 24 horas después del cierre.
   - **Reclamar automáticamente:** activado por defecto. Quienes acepten el seguimiento reciben el BEAT automáticamente al cumplir el tiempo mínimo. Desactívalo para pedirles que presionen **Reclamar**. Puedes cambiarlo hasta que empiece el BEAT.
3. Elige **Revisar**. Este paso resume lo que quedará bloqueado al iniciar el BEAT y muestra el precio. Paga con **Pagar con tarjeta** o **Usar crédito** si tu crédito de Virvi alcanza. Un BEAT de prueba muestra **Crear BEAT de prueba** en su lugar.

Un BEAT aún no pagado aparece como **Borrador**, con un botón **Pagar**.

## El precio

El precio cubre tu límite de suministro y lo ves antes de pagar: $5.00 por hasta 100 BEATs, más $0.02 por cada unidad adicional por encima de 100. Un límite de 500 cuesta $13.00.

Los pagos con tarjeta tienen un mínimo de $0.50; el crédito de Virvi cubre cualquier monto.

**Los BEATs no reclamados no se reembolsan.** Pagas por el límite por adelantado, se reclamen todos o no.

## Estados

- **Borrador:** creado, aún sin pagar. Elige **Pagar** cuando estés listo.
- **Pagado:** pagado, esperando la hora de inicio.
- **En vivo:** en curso ahora mismo.
- **Finalizado:** terminado. Quienes permanecieron el tiempo suficiente aún pueden reclamar durante 24 horas.
- **Cancelado:** cancelado y reembolsado.

## Después de pagar

- **Editar:** antes de que empiece el evento puedes cambiar nombre, descripción, arte, horarios, escenas, ubicación, tiempo mínimo, transferibilidad, requisito de billetera, canales de reclamo y revisión manual. El suministro se amplía con **Subir límite**.
- **Subir límite:** en cualquier momento antes de que termine el evento. Pagas solo la diferencia. El límite no puede bajarse.
- **Cancelar:** antes de que empiece el evento. Recibes un reembolso completo a tu tarjeta o de inmediato a tu crédito de Virvi. Cancelar elimina los registros de asistencia almacenados. Un borrador puede eliminarse en cualquier momento.
- **Finalizar antes:** una vez iniciado no puede cancelarse, pero puedes cerrarlo antes de tiempo. Los reclamos ya realizados se envían igual.
- **Enviar BEATs reclamados** y **Eliminar:** consulta [Revisar reclamos antes de enviarlos](#revisar-reclamos-antes-de-enviarlos).
- **Cambiar imagen:** si Virvi no puede leer tu imagen para el token, puedes elegir otra con **Cambiar imagen**. Es el único cambio permitido después del inicio.

## Bloqueado al iniciar

Cuando comienza el evento, el BEAT pasa a Polygon y su nombre, descripción, configuración de transferibilidad, ubicación y horarios quedan bloqueados como parte del token. Ni tú ni el panel de Virvi pueden cambiarlos después.

Tu imagen se copia al pagar en formato WebP de hasta 1024 × 1024. Mientras el BEAT esté pagado o en curso, su imagen no puede eliminarse de la biblioteca multimedia.

Los visitantes con sesión iniciada en virvi.io con la misma cuenta también reciben una notificación en la campana del panel cuando llega su BEAT, con un enlace a la página de su billetera. Pueden desactivarlas en **Configuración → Notificaciones**.

## Qué ven y aceptan los visitantes

En tu escena, los visitantes ven la tarjeta del BEAT desde 30 minutos antes de empezar. Solo quienes inician sesión con una billetera verificada pueden participar; los invitados no pueden reclamar.

Al presionar **Registrar mi asistencia**, antes de guardar cualquier dato, el visitante lee el aviso de consentimiento (dirección de billetera, nombre visible, tiempo de permanencia y registro público en Polygon al reclamar) y elige **Acepto** o **Cancelar**. No se guarda nada si no acepta.

**Tu escena necesita `@virvixr/dcl` 2.17.0 o posterior** para registrar asistencia de BEATs (y 2.21.0 o posterior para el texto de reclamo automático). Las escenas que Virvi despliega por ti obtienen la versión nueva al redesplegarlas.

## Presencial, con la app de Virvi

Los visitantes también pueden ganar un BEAT con la **app de Virvi** en iPhone iniciando sesión con su cuenta de Virvi:
- **En un espacio AR:** por tiempo presente mientras el espacio está activo.
- **En persona:** escaneando el ARC (Código de Realidad Aumentada) impreso cerca del lugar del evento.

Para configurar un BEAT presencial:
- **Pin del lugar:** el punto cercano al que deben estar los visitantes, con un radio configurable de 50 a 1,000 metros (150 m por defecto). Es opcional; si no defines pin, cualquiera con el ARC puede hacer check-in desde cualquier lugar.
- **ARC del evento:** descárgalo en negro sobre blanco o blanco sobre negro para imprimirlo y colocarlo en el lugar.
- **Ubicación:** la app consulta la ubicación solo dos veces (al hacer check-in y al reclamar), la compara con el pin y no la almacena.
- **Sin billetera aún:** si no activaste el requisito de billetera, el BEAT queda reservado y se envía automáticamente cuando la persona vincule su primera billetera.
- **Un reclamo por instalación:** la app usa Apple App Attest para evitar reclamos duplicados desde la misma instalación sin guardar tu Apple ID ni identificadores del dispositivo.
- **Visores Quest:** los visitantes vinculan su visor en `virvi.io/pair` o desde la app del teléfono y pueden ganar BEATs en espacios AR. Los BEATs presenciales son solo para teléfono.

## Revisar reclamos antes de enviarlos

Con **Revisar reclamos antes de enviarlos** activado, los reclamos quedan en espera. Puedes eliminar cualquier billetera sospechosa con **Eliminar** (esa billetera no podrá volver a reclamar ese BEAT y la copia vuelve al suministro) y luego presionar **Enviar BEATs reclamados**. Si no los envías manualmente, salen automáticamente 24 horas después del fin del evento.

## El contrato de BEAT

Cada BEAT se emite mediante un contrato público de Virvi en Polygon cuya dirección figura en la [página de Transparencia](/transparency/):
- Envía cada BEAT a una billetera **una sola vez en la historia**.
- Un BEAT no transferible no puede moverse a otra billetera.
- Solo la persona titular puede quemar (destruir) su propio BEAT.
- El administrador en Polygon es una billetera multifirma Safe (2 de 3 firmantes) y nadie —ni Virvi ni el anfitrión— puede mover, quemar o retirar un BEAT que ya está en una billetera.

## Billetera perdida o robada

Si un visitante pierde o le roban la billetera, puede solicitar el traslado de sus BEATs a una nueva billetera desde **Configuración → Mover mis BEATs a una nueva billetera** iniciando sesión con su nueva billetera o correo electrónico. Un miembro del equipo de Virvi revisa cada solicitud y el traslado queda registrado públicamente en Polygon.

## Si Virvi se cae durante tu evento

- **Registra cada interrupción:** cualquier lapso mayor a 2 minutos sin monitoreo se registra y aparece en la página del BEAT.
- **Conserva el tiempo de quienes se quedaron:** quien registró asistencia dentro de los 2 minutos previos a una interrupción y reconectó dentro de los 2 minutos posteriores recibe ese lapso completo.
- **Incluido en tu exportación:** [Exportar tus datos](/docs/es/dashboard/export-your-data/) incluye `tracking-gaps.csv` y `secondsBridged` en `attendance.csv`.

### Mintear de forma independiente desde tu propio contrato

Si tu BEAT usa tu propio contrato inteligente (un contrato BEAT de marca propia o un contrato ERC-1155 / ERC-721 importado), puedes entregar tokens aunque Virvi esté fuera de línea usando `virvi-export.zip` y `tools/virvi-mint/virvi-mint.mjs` (`preview` y `mint --execute`), y luego subir el recibo JSON en **Reconciliar minteos** cuando Virvi regrese.

## Escanear asistentes en la puerta o mostrar un código

Para eventos presenciales, tu equipo tiene dos opciones desde la página del BEAT pagado:
- **Escanear asistentes en la puerta:** abre la cámara en el teléfono (o en la app de Virvi para iPhone, bajo **Anfitrión**) y escanea el código QR de la billetera o el **pase BEAT** (`BEATs → Mostrar mi pase BEAT`, renovado cada minuto). También puedes escribir la dirección o nombre `.eth`.
- **Mostrar un código de reclamo:** muestra un QR dinámico (cambia cada 30 segundos) en una pantalla en la puerta; cada asistente lo escanea con su cámara, abre `virvi.io/claim`, inicia sesión y reclama.

## En Hyperfy

Un mundo de Hyperfy que muestre una escena del BEAT con la app de Virvi (1.4.0 o posterior) también entrega el BEAT mientras el evento esté activo y la opción de Hyperfy esté marcada. Cuando el visitante cumple el tiempo mínimo, ve un código dinámico cada 30 segundos y un botón **Reclamar en virvi.io** para iniciar sesión y reclamarlo.
