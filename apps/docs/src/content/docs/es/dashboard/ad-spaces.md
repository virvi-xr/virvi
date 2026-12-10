---
title: Espacios publicitarios
description: Paneles en tu escena que muestran anuncios, cómo colocarlos y qué ven los visitantes.
---

Un **espacio publicitario** es un panel plano en tu escena que muestra anuncios de Virvi. Los anuncios son imágenes o videos. Los visitantes pueden hacer clic en un anuncio para abrir su enlace. Cada anuncio lleva una pequeña etiqueta **Ad**.

## Agregar un espacio publicitario

1. Abre tu escena en el panel y ve a la pestaña **Espacios publicitarios**.
2. Agrega un espacio publicitario. Comienza como un panel 16:9 que muestra imágenes y video.
3. Colócalo en el mundo desde el panel o desde el HUD en el mundo, como cualquier otro elemento.

Cada espacio publicitario puede tener varias instancias, de modo que una misma configuración aparezca en más de un lugar.

## Proporción

Cada espacio publicitario tiene exactamente una proporción:

- **16:9 horizontal**
- **1:1 cuadrado**
- **9:16 vertical**
- **2:5 alto**

Un anuncio solo aparece en espacios con su proporción exacta: nunca se estira ni se recorta. Si ningún anuncio coincide con tu proporción, el espacio muestra su imagen de respaldo.

La altura del espacio sigue a su ancho y proporción. Define el ancho (escala X) y la altura se calcula automáticamente para conservar las proporciones. Un panel cuyo lado corto mida menos de medio metro no muestra anuncios.

## Imágenes, videos o ambos

Elige qué puede mostrar el espacio:

- **Imágenes y video** (predeterminado).
- **Solo imágenes**.
- **Solo video**.

Los anuncios de imagen se muestran durante 10 segundos cada uno y rotan por turnos.

## Imagen de respaldo

La imagen de respaldo es lo que se muestra cuando no hay ningún anuncio disponible, por ejemplo si ningún anuncio coincide con la proporción, ninguno ha sido aprobado aún, no se puede conectar con Virvi, hay una transmisión en vivo en un espacio solo de video o hay una reserva de venue activa.

Sube una imagen, elige una de tus Imágenes y Videos o pega una URL. No lleva etiqueta **Ad** ni enlace.

**Sin imagen de respaldo, el espacio se oculta automáticamente.** El panel y su colisionador desaparecen hasta que haya un anuncio para mostrar, evitando paneles vacíos o negros.

## Pantallas de video que muestran anuncios

Cualquier pantalla de video puede actuar como espacio publicitario. Abre la pantalla y configura **Tipo fuera de aire** en:

- **Anuncios:** cuando no hay transmisión en vivo, la pantalla rota anuncios 16:9 de imagen y video.
- **Lista de reproducción + anuncios:** reproduce su lista y muestra un anuncio después de cada video.

Cuando se activa una transmisión en vivo, la pantalla cambia automáticamente a la transmisión y retoma los anuncios al finalizar. En modo de anuncios, su imagen fuera de aire actúa como imagen de respaldo.

## Transmisiones en vivo y reservas de venue

Mientras haya una transmisión en vivo en tu escena, los anuncios de video se pausan: los espacios de **Imágenes y video** muestran solo imágenes, los de **Solo video** muestran su imagen de respaldo (o se ocultan) y las pantallas en modo anuncios cambian a la transmisión.

Durante una reserva de venue, los anuncios en las pantallas alquilables del venue se pausan y vuelven al terminar la reserva.

## Qué ven los visitantes y qué se mide

- Los anuncios de video se reproducen **en silencio**.
- Cada anuncio lleva una pequeña etiqueta **Ad** en la esquina superior izquierda.
- Un mismo visitante ve el mismo anuncio como máximo seis veces por hora en tu escena.
- Como máximo se reproducen dos anuncios de video simultáneamente en una escena.
- Hacer clic en un anuncio abre su enlace.

Virvi mide los anuncios en cuatro niveles: en escena, en pantalla, visto y clic. La métrica paga es **en pantalla** (el anuncio estuvo claramente visible durante al menos un segundo):
- Solo cuentan jugadores con billetera verificada (una vez por anuncio y día por nivel).
- Quienes llevan más de un minuto sin moverse dejan de contar.
- Invitados y jugadores sin verificar se registran aparte como métrica no paga.

Cada espacio muestra en **Lo que entregó este espacio** el desglose de los últimos 7, 30 o 90 días.

## Anuncios internos y de socios

- **Anuncios de socios:** corren en los espacios donde fueron contratados y siempre tienen prioridad sobre los anuncios internos.
- **Anuncios internos (House ads):** promociones propias de Virvi que rellenan espacios que aceptan anuncios internos cuando no hay campaña paga activa.

### Ingresos por anuncios internos y suscripción

Quienes son propietarios de escenas ganan una **tarifa interna reducida** por vistas verificadas en pantalla (nivel 2):
- **Tarifa:** una parte configurada (35% por defecto) de la tarifa promedio paga reciente de la red, o una tarifa piso temporal mientras se acumulan datos pagos. Nunca se recalculan retroactivamente acumulaciones pasadas.
- **Topes y presupuesto:** sujetos a un tope mensual por escena y a un presupuesto mensual global de anuncios internos.
- **Control de participación:** cada espacio tiene la casilla **Mostrar anuncios internos de Virvi cuando no haya anuncios pagos** bajo **Quién puede anunciarse aquí**. Desmárcala para dejar el espacio en blanco o con su imagen de respaldo.

## Quién puede anunciarse aquí

Cada espacio tiene una política de moderación:
- **Solo apto para toda la familia:** solo anuncios revisados como seguros para todas las edades.
- **Permitir todos:** cualquier anuncio aprobado, incluidos anuncios para adultos como bebidas alcohólicas.
- **Aprobar cada anuncio:** nada se muestra hasta que el propietario apruebe manualmente ese anuncio específico (incluidos los internos).

Virvi revisa previamente todos los anuncios. Solo el propietario de la escena, los coanfitriones y los administradores de Virvi pueden cambiar esta configuración.

## Para administradores

En **Admin → Anuncios** puedes crear anuncios (**Socio** o **Interno** con URL `https://`), aprobar o rechazar en la cola de revisión, subir creatividades por proporción, asignar ubicaciones a anuncios de socios, pausar/reanudar campañas y consultar reportes por anuncio, espacio y día.
