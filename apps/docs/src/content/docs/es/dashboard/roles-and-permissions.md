---
title: Roles y permisos
description: Quién puede hacer qué en una escena, cómo dar acceso y cómo revisar el historial de cambios.
---

Cada escena tiene un **Anfitrión** (la cuenta propietaria). El anfitrión puede dar acceso de dos formas:

- **Roles por wallet** (pestaña **Roles** de la escena): el rol se asigna a una dirección de wallet. Funciona en el panel y en el mundo sin que la persona necesite crear cuenta antes.
- **Colaboradores** (sección **Colaboradores**): invita a una cuenta de Virvi por correo electrónico confirmado.

Las reservas de sedes agregan un tercer tipo de acceso temporal para organizadores invitados y su equipo (consulta [Venues & Bookings](/docs/dashboard/venues/)).

## Roles

| Rol | Cómo se asigna | Para qué sirve |
|-----|----------------|----------------|
| **Anfitrión** | Propietario de la escena | Control total |
| **Coanfitrión** | Rol por wallet | Todo excepto transferir el rol de anfitrión y eliminar la escena |
| **Editor** | Rol por wallet o colaborador | Construir y operar la escena |
| **Editor en un área (Inquilino)** | Rol por wallet | Construir únicamente dentro de un rectángulo `x`/`z` asignado |
| **Espectador** | Rol por wallet o colaborador | Ver analíticas sin poder editar |

Si una persona tiene más de un rol, aplica siempre el de mayor permiso.

## Qué puede hacer cada rol

| Acción | Anfitrión | Coanfitrión | Editor | Espectador |
|---|:---:|:---:|:---:|:---:|
| Ver analíticas de la escena | ✓ | ✓ | ✓ | ✓ |
| Agregar, editar, mover y borrar elementos (panel y en el mundo) | ✓ | ✓ | ✓ | |
| Crear, renombrar, borrar y cambiar presets | ✓ | ✓ | ✓ | |
| Renombrar escena, editar descripción y miniatura | ✓ | ✓ | ✓ | |
| Gestionar sorteos y BEATs | ✓ | ✓ | ✓ | |
| Administrar roles por wallet y colaboradores | ✓ | ✓ | | |
| Ver el registro de actividad | ✓ | ✓ | | |
| Desplegar a Decentraland | ✓ | ✓ | | |
| Transferir rol de anfitrión / eliminar escena | ✓ | | | |

## Inquilinos (editores limitados a un área)

Un rol de editor por wallet puede restringirse a una zona de la escena (**Min x**, **Max x**, **Min z**, **Max z** en metros; la altura no se limita), ideal para puestos, galerías o tiendas alquiladas. Dentro de su zona el inquilino puede subir y colocar imágenes, videos, modelos 3D y sonidos, pero no puede modificar elementos fuera de esa caja ni cambiar presets, roles, sorteos, BEATs o configuración general.
