---
title: Contratos inteligentes y patrocinios
description: Despliega Splits, Waterfalls, bóvedas para creadores y patrocinios en Polygon y Base sin escribir Solidity ni gestionar gas.
---

La página **Contratos** de Virvi (`/contracts`) permite a creadores, sedes y equipos configurar repartos de ingresos on-chain, pagos automáticos y depósitos en garantía (escrows) en **Polygon** y **Base**, sin escribir Solidity ni gestionar gas de despliegue. Virvi cobra **0% de comisión** sobre los fondos recibidos.

## Qué puedes desplegar

Pulsa **+ Nuevo contrato** en `/contracts` para elegir entre tres categorías:

### 1. Splits y Waterfalls

- **Split (Reparto de beneficiarios):** divide ingresos entrantes en tokens o moneda nativa entre 2 y 50 destinatarios por porcentaje (hasta dos decimales), usando **0xSplits v2.2** auditado.
  - **Split inmutable:** los porcentajes quedan bloqueados para siempre on-chain (`owner = 0x0`).
  - **Split mutable de estudio:** una wallet controladora o multisig Safe designada puede actualizar los porcentajes sin cambiar la dirección del contrato.
  - **Distribución automática:** activa pagos automáticos cuando los saldos superan el mínimo, o distribuye manualmente en un clic.
- **Waterfall (Cascada multi-tramo):** paga de 1 a 10 tramos prioritarios en orden (por ejemplo, costos de producción o tarifas de publicación de Decentraland) hasta completar cada meta, y luego envía todo el excedente automáticamente al Split residual.

### 2. Bóvedas y Escrows (`/contracts?tab=vaults`)

Contratos no custodiales con **$0 de tarifa de Virvi** desplegados desde tu wallet:

- **Vesting y retención por flujo:** transmite un pago mensual lineal a un colaborador o DJ residente (cancelable en cualquier momento) o bloquea un calendario de vesting inmutable con cliff opcional.
- **Receptor de intercambio automático (USDC):** dirección inmutable frente a cualquier wallet o Split de Virvi que convierte MANA, POL o WETH entrantes a USDC vía **Uniswap V3** con protección contra deslizamiento.
- **Bolsa de premios prefondeada para eventos:** bloquea premios on-chain antes de tu evento con prueba pública verificable y paga a todos los ganadores en una sola transacción.
- **Escrow por hitos / comisiones:** bloquea fondos por adelantado para construcciones 3D, wearables o producción de eventos y libéralos hito por hito, con árbitro neutral opcional.

### 3. Patrocinios de proyectos (`/contracts?tab=sponsorships`)

Los creadores pueden solicitar **Patrocinios de proyectos** para wearables, emotes, escenas o eventos:

1. Envía tu propuesta con tu concepto, enlace opcional de Design Studio, wallet de pago y si necesitas apoyo de Design Studio o cobertura directa on-chain de la tarifa de publicación de Decentraland.
2. Opcionalmente marca **Propuesta pública** para listar tu idea para patrocinadores comunitarios.
3. Sigue el flujo: **Enviada → Aprobada → Lista para publicar → Publicada**.

## Seguridad y límites

- Revisa dos veces cada dirección `0x…`, nombre `.dcl.eth` o `.eth` antes de desplegar: los contratos inmutables no se pueden modificar después de publicarse on-chain.
- El **Asistente de Virvi** puede explicar opciones y guiarte, pero **nunca** despliega contratos, edita porcentajes ni distribuye fondos por ti.
