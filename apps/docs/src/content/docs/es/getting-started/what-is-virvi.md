---
title: ¿Qué es Virvi?
description: Introducción a Virvi
sidebar:
  order: 1
---

Virvi es una plataforma de código abierto para administrar escenas virtuales en múltiples plataformas desde una sola interfaz. Una sola persona puede desplegar mundos, gestionar eventos en vivo, colocar y organizar modelos 3D, controlar transmisiones de video y revisar analíticas en Decentraland, Hyperfy, Second Life y cualquier plataforma futura.

## El problema

Administrar una presencia en varias plataformas del metaverso suele ser complejo:

- Cada plataforma tiene sus propias herramientas, SDK y procesos de despliegue.
- Hacer un cambio implica iniciar sesión en cada plataforma por separado.
- Los eventos en vivo en varios mundos obligan a saltar entre pestañas todo el tiempo.
- No existe una vista unificada de analíticas entre plataformas.

## La solución

Virvi te ofrece:

- **Un solo panel** para gestionar escenas en todas tus plataformas.
- **Sincronización en tiempo real:** cambia una URL de video en el panel y se actualiza en el mundo en milisegundos.
- **Adaptadores multiplataforma:** la misma definición de escena se renderiza de forma nativa en Decentraland, Hyperfy o cualquier plataforma compatible.
- **HUD en el mundo:** administra todo sin salir del espacio virtual.
- **Centro de mando:** coordina eventos en vivo en varios mundos a la vez.
- **Streaming HLS:** transmite por RTMP desde OBS y recibe HLS en cada mundo.

## Arquitectura

```
Panel web ──→ API de Virvi (Fastify + Colyseus) ──→ Adaptadores de plataforma
                    │                                   ├── Decentraland (SDK 7)
                    │                                   ├── Hyperfy (app Virvi)
                    ├── PostgreSQL                      └── Second Life (HTTP hooks)
                    ├── Redis (opcional)
                    └── Servidor de streaming (RTMP → HLS)
```

## Modos de despliegue

| Modo | Para quién | Configuración |
|------|------------|---------------|
| `single` | Creador independiente, equipo pequeño | 5 minutos, un solo contenedor |
| `scalable` | Estudio, organización | 30 minutos, varios contenedores + Redis |
| `cloud` | SaaS alojado en virvi.io | Administrado por nosotros, multi-tenant con facturación |

Quienes autoalojan Virvi obtienen todas las funciones gratis: sin bloqueos de funciones ni barreras de pago.
