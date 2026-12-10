---
title: Colección
description: Consulta los wearables, emotes, nombres y terrenos de Decentraland en tus billeteras vinculadas y descubre quién te regaló cada artículo.
---

**Colección** (en Herramientas) muestra todo lo que poseen tus billeteras vinculadas en Decentraland:

- **Wearables:** con su categoría y rareza.
- **Emotes.**
- **Nombres:** tus nombres `.dcl.eth`.
- **Terrenos:** parcelas y estates.

Cubre artículos tanto en Ethereum como en Polygon, y cada uno enlaza a su página en el Marketplace de Decentraland.

## Regalos y quién los envió

Para wearables y emotes en Polygon, Virvi analiza el historial de transferencias y minteos de Decentraland para distinguir los **regalos** de:

- artículos que minteaste tú mismo;
- compras en el Marketplace (ventas primarias o secundarias); y
- artículos movidos entre tus propias billeteras vinculadas.

Cada artículo regalado muestra **quién lo envió** y **cuándo**:
- su nombre de perfil de Decentraland (NAME reclamado o nombre visible);
- también su nombre visible en Virvi, si quien lo envió tiene cuenta de Virvi; o
- su dirección de billetera abreviada si no tiene nombre de perfil.

## Cómo usarla

- **Filtrar por tipo:** Todo, Wearables, Emotes, Nombres o Terrenos (cada filtro muestra el total).
- **Solo regalos:** filtra los artículos que te obsequió otra persona.
- **Agrupar por remitente:** agrupa los regalos por quien los envió (*"De Sam · 3 regalos"*), de mayor a menor cantidad.
- **Buscar** por nombre de artículo o remitente.
- **Elegir una billetera** cuando tienes varias vinculadas.
- **Orden:** los artículos más raros aparecen primero.

Solo cuentan las billeteras vinculadas y confirmadas en **Configuración**. La página es privada y solo muestra tus propias billeteras.

## De dónde salen los datos

Virvi consulta la API del Marketplace de Decentraland, el subgrafo de colecciones de Polygon para el historial de regalos y los perfiles de Decentraland Catalyst para los nombres de remitentes. Los resultados se almacenan en caché durante 5 minutos (15 minutos para perfiles) y muestran hasta 2,000 artículos por billetera, de los más recientes a los más antiguos.
