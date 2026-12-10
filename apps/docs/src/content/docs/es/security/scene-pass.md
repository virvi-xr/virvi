---
title: Pase de escena y biblioteca de escena
description: Qué puede hacer una escena con tu inicio de sesión de Virvi y quién es propietario de los archivos en la biblioteca de una escena.
---

## Qué es un pase de escena

Cuando inicias sesión desde dentro de Decentraland, Virvi te otorga un **pase de escena**. Te permite actuar con tu identidad, pero únicamente dentro de la escena configurada en la parcela o World donde te encuentras.

- **La escena configurada en tu ubicación:** tienes tu rol habitual en esa escena (por ejemplo, editar desde el HUD).
- **Una parcela o World sin configuración:** entras solo como visitante. Puedes ver contenido, pero no editar ni abrir Estadísticas.
- **Otra escena intentando actuar en tu nombre:** no puede. Tu pase solo funciona en la escena de tu ubicación actual; cualquier otra escena te ve como visitante anónimo.
- **Reinos que no pertenecen a Decentraland:** entras solo como visitante. Solo los reinos oficiales de Genesis City, los catalysts del DAO y el servidor oficial de Worlds otorgan tu rol mientras corre el despliegue activo de esa escena.
- **Vigencia:** 15 minutos desde la última solicitud de la escena (`JWT_ACCESS_EXPIRY`). El HUD lo renueva automáticamente mientras estás dentro; al salir deja de funcionar.

### Enlaces a otros reinos

Abre enlaces de reino (`decentraland.org/play?realm=…`) solo cuando provengan del soporte de Virvi. Un reino de terceros podría simular tu parcela mientras estás allí como anfitrión o editor.

## Iniciar sesión en el sitio web

Un pase de escena solo abre las analíticas de esa escena en el sitio web. Cualquier otra acción requiere iniciar sesión con acceso completo. Consulta [Analíticas](/docs/es/dashboard/analytics/).

## La biblioteca de escena

Cada escena tiene una biblioteca compartida de archivos:

- **Subidas desde el HUD:** los editores y roles superiores pueden subir archivos. Se guardan en la cuenta del propietario de la escena y descuentan de su almacenamiento.
- **Agregar archivos existentes:** los propietarios pueden añadir archivos propios a la biblioteca de la escena mediante la API.
- **Quitar elementos:** anfitriones y coanfitriones pueden quitar cualquier elemento; los editores solo los que agregaron. Quitar un elemento de la biblioteca nunca borra el archivo original.

## Arrendatarios

Durante una reserva activa, el arrendatario (y su equipo autorizado para pantallas, listas o audio) sube archivos a su propia cuenta, y esos elementos aparecen en la biblioteca de la escena solo mientras la reserva está activa.
