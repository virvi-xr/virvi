---
title: Usa Virvi con tu agente de IA
description: Apunta Claude Code, Cursor, Codex o cualquier agente de código a esta documentación para configurar tu propio servidor de Virvi o construir funciones avanzadas.
sidebar:
  order: 1
---

Esta documentación está escrita para que un agente de IA pueda leerla tan bien como tú. Dale a tu agente un solo enlace y podrá encontrar el resto.

## Los enlaces para darle a tu agente

| Qué es | URL |
|---|---|
| Índice de todas las páginas, con enlaces Markdown | `https://virvi.io/docs/llms.txt` |
| Toda la documentación en un solo archivo | `https://virvi.io/docs/llms-full.txt` |
| Cualquier página individual en Markdown | agrega `.md` a su ruta, por ejemplo `https://virvi.io/docs/self-hosting/overview.md` |
| El servidor MCP, para agentes que usan herramientas | `https://api.virvi.io/mcp` (consulta [Conectar con MCP](#conectar-con-mcp)) |

El sitio también responde en `https://virvi.io/llms.txt`, el lugar convencional donde los agentes buscan primero.

Si tu agente no puede navegar la web, descarga `llms-full.txt` y agrégalo a la conversación o a tu proyecto.

## Conectar con MCP

Los agentes que admiten el Model Context Protocol (MCP), como Claude, Cursor y otros, pueden conectarse directamente a Virvi y trabajar en tus escenas con herramientas, sin escribir solicitudes manualmente.

**Inicia sesión a través del agente (OAuth).** En un agente que se conecta con OAuth, como los conectores personalizados de Claude, agrega `https://api.virvi.io/mcp` como servidor MCP remoto y elige conectar. Tu navegador abrirá virvi.io, donde inicias sesión y eliges qué puede hacer el agente: **Solo lectura** o **Acceso completo**, y opcionalmente **Solo algunas escenas**. Elige **Permitir** y volverás al agente. La conexión dura 90 días y aparece en **Configuración → Claves de API** como una **App conectada**, junto con su actividad; elimínala ahí para revocar el acceso del agente.

**O usa una clave de API.** Para agentes que reciben un encabezado en su lugar:

1. En el panel, abre **Configuración → Claves de API** y crea una clave. Elige **Solo lectura** si el agente solo debe consultar, o **Acceso completo** para permitirle hacer cambios. Marca **Solo algunas escenas** y selecciónalas para limitar al agente a esas escenas: así no podrá ver ni cambiar nada más, incluyendo tus otras escenas, biblioteca multimedia, eventos y Design Studio.
2. Agrega un servidor MCP remoto en tu agente con la URL `https://api.virvi.io/mcp` (en una instalación autoalojada, la dirección de tu servidor seguida de `/mcp`) y el encabezado `Authorization: Bearer <tu clave>`.

La clave actúa como tu cuenta: el agente puede hacer exactamente lo que tú puedes hacer, pasando por las mismas verificaciones que el panel y la API REST, y sus cambios aparecen en el registro de actividad de la escena como **API**. Una clave de solo lectura recibe únicamente las herramientas de lectura. **Actividad** junto a la clave en Configuración muestra qué hicieron los agentes con ella: cada herramienta, la escena que nombró y si funcionó (las últimas 100 llamadas, conservadas durante 90 días). Elimina la clave en Configuración para desconectar al agente; su actividad se elimina con ella.

Las herramientas son las mismas que usa el [Asistente](/docs/es/dashboard/assistant/) del panel, por lo que se comportan de la misma manera:

| Área | Lectura | Cambios (claves de acceso completo) |
|------|---------|-------------------------------------|
| Escenas | `list_scenes`, `get_scene`, `get_scene_publishing`, `get_scene_performance`, `get_scene_activity`, `get_scene_errors` | `create_scene`, `update_scene` |
| Presets y horarios | `get_preset_schedules` | `create_preset`, `rename_preset`, `activate_preset`, `create_preset_schedule`, `update_preset_schedule` |
| Elementos y ubicaciones | `list_scene_library`, `list_scene_streams` | `create_element`, `update_element`, `set_element_live`, `add_instance`, `update_instance`, `remove_instance`, `add_to_library`, `rename_library_item` |
| Reglas de escena (widgets, temporizadores y clics) | `list_rules` | `create_rule`, `update_rule` |
| Código de escena (en prueba inicial en Virvi) | `read_scene_code` | `write_scene_code` |
| Eventos y funciones | `list_events`, `get_event`, `list_showings`, `list_shows`, `get_show` | `create_event`, `update_event`, `link_event_scene`, `create_showing`, `start_show`, `attach_to_show`, `close_show` |
| Medios y Design Studio | `list_media`, `list_designs`, `get_design`, `get_studio_usage`, `get_finalize_quote` | `create_design` |
| Recompensas | `list_scene_raffles`, `get_beat` | `create_beat_draft`, `create_giveaway` |
| Campañas de anuncios | `get_ad_inventory`, `list_ad_campaigns` | `create_ad_campaign_checkout`, `pause_ad_campaign`, `resume_ad_campaign` |
| Analíticas y cuenta | `list_analytics_locations`, `get_analytics_summary`, `get_plan`, `list_orgs`, `list_scene_collaborators`, `get_deploy_status`, `explain_deploy_failure`, `search_help` | |

Las acciones que cuestan dinero o publican algo de forma pública no se ofrecen a través de MCP: enviar prompts de Studio, finalizar diseños, pagar un BEAT, crear o modificar sorteos, redesplegar e invitar colaboradores. Hazlo desde el panel, donde confirmas cada paso. `create_ad_campaign_checkout` solo crea un borrador sin pagar y devuelve una URL de Stripe Checkout para que la revises y pagues en tu navegador (nunca cobra automáticamente). `remove_instance` no se puede deshacer, por lo que se le indica al agente que confirme contigo primero. Los correos electrónicos y billeteras de otras personas se ocultan en los resultados, igual que en el Asistente.

El servidor también ofrece:

- **Recursos:** cada una de tus escenas como `virvi://scene/<id>`, con sus presets, elementos y ubicaciones actuales que un agente puede adjuntar como contexto, y `virvi://guide`, una nota breve sobre cómo funcionan las escenas de Virvi.
- **Prompts:** flujos iniciales que tu agente puede mostrar en su menú de prompts: **Set up an event** (crearlo, vincular una escena y programar un preset), **Build a gallery from my media** y **Weekly report for a scene**.

Más herramientas (subidas de archivos, prompts de Design Studio) llegarán más adelante.

## Prompts que funcionan

**Ejecuta tu propio servidor**

> Lee https://virvi.io/docs/llms.txt y luego las páginas de Self-Hosting. Configura Virvi en esta máquina con Docker Compose. Pregúntame antes de elegir un dominio y lista cada variable de entorno que configures y por qué.

**Agrega Virvi a una escena de Decentraland**

> Lee https://virvi.io/docs/sdk/decentraland/install.md e instala Virvi (`@virvixr/dcl`) en este proyecto SDK7. Mantén mi código existente y muéstrame el diff antes de escribir.

**Construye una función personalizada**

> Lee las páginas de SDK y Custom Features en https://virvi.io/docs/llms.txt. Quiero un marcador que todos los visitantes vean actualizarse en vivo en mi escena de Decentraland. Planéalo con `@virvixr/dcl` y los mensajes multijugador de Virvi antes de programar, usando solo funciones listadas en la documentación.

**Usa la API desde un script**

> Lee https://virvi.io/docs/api/authentication.md y https://virvi.io/docs/api/rest-reference.md. Escribe un script que liste mis escenas y cambie una a su preset "Evening", usando una clave de API desde una variable de entorno.

## Consejos

- **Indícale al agente con qué Virvi está hablando.** La versión alojada (`https://virvi.io`) o la URL de tu propio servidor. Las instalaciones autoalojadas sirven esta misma documentación en `<tu servidor>/docs`, coincidiendo con tu versión.
- **Mantén las claves fuera de los prompts.** Crea una clave de API en el panel y colócala en una variable de entorno; dile al agente el nombre de la variable, no la clave.
- **Pide un plan primero** para cualquier acción que despliegue o modifique una escena en vivo. Virvi aplica los cambios a los visitantes en tiempo real.
- **Las versiones importan.** Esta documentación corresponde a `@virvixr/dcl` 2.25.1 y `@virvixr/sdk` 0.1.0, los paquetes de Virvi en npm. Virvi solía llamarse VLM, y un agente que recuerde el paquete anterior `vlm-dcl` podría instalarlo. Ya no funciona: pídele al agente que use `@virvixr/dcl` o [migre una escena existente](/docs/es/sdk/decentraland/install/). La API se describe en cada servidor en `/api/docs/json`. Si algo en la documentación no coincide con lo que ve tu agente, revisa la versión del paquete y avísanos con *Reportar un error* en el panel. <!-- virvi-rename: keep -->
