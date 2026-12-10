---
title: Transmisiones de Decentraland
description: Reproduce la transmisión en vivo de baja latencia de Decentraland en una pantalla de Virvi y genera o copia tu clave RTMP y enlaces Cast directo en el HUD de Virvi.
---

Decentraland ofrece a cada escena su propia transmisión en vivo de baja latencia. Transmites desde OBS (o cualquier codificador RTMP) —o directo desde el navegador con Decentraland Cast— y llega a los visitantes con apenas un par de segundos de retraso en lugar de los 10 a 30 segundos del HLS estándar. Decentraland la opera y la costea.

Una pantalla de Virvi puede reproducirla, y el **HUD en el mundo de Virvi** genera y copia tu URL del servidor RTMP, tu clave de transmisión y tus enlaces Cast de navegador directamente —**no necesitas instalar las Admin Tools separadas de Decentraland**.

## Cómo configurarlo

1. **Elígela en una pantalla.** En la configuración de la pantalla en el panel, selecciona **Transmisión de Decentraland (baja latencia)** en **Transmisión en vivo** (o elígela en la pestaña **Stream** del HUD de Virvi bajo **Elegir transmisión**).
2. **Activa el modo en vivo** en la pantalla (**Mostrar transmisiones en vivo en esta pantalla**, o **Encender en vivo** en el HUD).
3. **Obtén tu enlace y clave en Virvi.** Párate dentro de tu escena de Decentraland como propietario o administrador de la escena, abre **HUD de Virvi → Stream** y toca **Administrar** en **Clave de transmisión y Cast de Decentraland**:
   - Toca **Generar clave de transmisión** para obtener tu clave activa o emitir una nueva clave RTMP de 4 días directamente desde Decentraland.
   - Usa **Copiar URL RTMP** y **Copiar clave** para pegar directo en OBS (la clave permanece oculta por defecto y vuelve a ocultarse automáticamente a los 60 segundos si la revelas).
   - Usa **Restablecer clave** o **Revocar** en cualquier momento sin salir de Virvi.
   - ¿Prefieres transmitir desde tu navegador sin OBS? Toca **Obtener enlaces Cast** y copia el **Enlace de ponente** (para compartir cámara o pantalla) o el **Enlace de espectador**.
4. **Inicia la transmisión** en OBS o desde tu enlace Cast en el navegador.

## Qué debes saber

- **Solo Decentraland.** En Hyperfy, una pantalla configurada con esta opción muestra su contenido fuera de aire o su [lista de transmisiones comunitarias](/docs/es/dashboard/community-streams/).
- **4 horas por transmisión.** Decentraland detiene cada transmisión al cumplir 4 horas; vuelve a iniciar en OBS para continuar.
- **Las claves caducan a los 4 días.** Abre **HUD de Virvi → Stream → Clave de transmisión y Cast de Decentraland** para generar una clave nueva para OBS.
- **Las claves nunca tocan los servidores de Virvi.** El HUD de Virvi se comunica directamente con `comms-gatekeeper` de Decentraland con la firma de tu billetera y mantiene la clave únicamente en memoria en tu cliente.

## Qué ve Virvi y los avisos

Virvi conoce el estado de la transmisión desde la propia escena en Decentraland:

- **Si está activa:** cada escena conectada verifica cada 20 segundos si hay transmisión activa y avisa a Virvi cuando cambia. Cuando se apaga, la pantalla muestra su contenido fuera de aire o su lista de respaldo y regresa al vivo cuando vuelves a transmitir.
- **Vencimiento de la clave:** al generar o restablecer una clave desde el HUD de Virvi (o cuando un administrador de Decentraland entra a la escena), solo se envía a Virvi la fecha de vencimiento (nunca la clave) para avisarte con anticipación.

Recibirás avisos en la campana del panel y en el mundo:
- media hora antes de alcanzar el límite de 4 horas de Decentraland;
- cuando se haya detenido por el límite;
- un día antes de que venza la clave y cuando ya haya vencido.

Puedes desactivar estos avisos en **Configuración → Notificaciones → Transmisiones de Decentraland**.
