import type { NotificationMessageKey } from '../en/notifications'

/**
 * Neutral Latin American Spanish (`es`, tú register) translations for
 * the notification bell and all 24 in-app notification types (LIV-299).
 */
export const NOTIFICATIONS_ES_MESSAGES = {
  // Bell UI
  'notif.bell.title': 'Notificaciones',
  'notif.bell.ariaUnread': 'Notificaciones, {count} sin leer',
  'notif.bell.markAllRead': 'Marcar todas como leídas',
  'notif.bell.loadFailed': 'No se pudieron cargar tus notificaciones.',
  'notif.bell.empty': 'Nada nuevo.',
  'notif.bell.unreadDot': 'Sin leer',
  'notif.bell.asRole': 'Como {role}',
  'notif.bell.accept': 'Aceptar',
  'notif.bell.decline': 'Rechazar',
  'notif.bell.more': 'Ver más',
  'notif.bell.role.owner': 'Propietario',
  'notif.bell.role.editor': 'Editor',
  'notif.bell.role.viewer': 'Lector',

  // Sender list helpers
  'notif.sender.someone': 'Alguien',
  'notif.sender.pair': '{a} y {b}',
  'notif.sender.manyOne': '{a}, {b} y 1 persona más',
  'notif.sender.many': '{a}, {b} y {rest} personas más',

  // Notification templates
  'notif.sceneUpdate.redeploy': '{scene} puede actualizarse a Virvi {latest}. Vuelve a desplegarla para actualizar.',
  'notif.sceneUpdate.sdk': '{scene} puede actualizarse a Virvi {latest}. Actualiza @virvixr/dcl en su proyecto y despliégala.',
  'notif.sceneUpdate.defaultScene': 'Tu escena',
  'notif.sceneUpdate.defaultLatest': 'la última versión',
  'notif.modelTakenDown': 'Virvi retiró tu modelo {asset}: {reason}. Puedes apelar.',
  'notif.modelTakenDown.defaultAsset': 'un modelo',
  'notif.modelTakenDown.defaultReason': 'consulta el modelo para ver el motivo',
  'notif.modelAppeal.restored': 'Se aceptó tu apelación: {asset} se puede volver a compartir',
  'notif.modelAppeal.rejected': 'Se rechazó tu apelación por {asset}',
  'notif.modelAppeal.rejectedWithNote': 'Se rechazó tu apelación por {asset}: {note}',
  'notif.modelAppeal.defaultAsset': 'tu modelo',
  'notif.eventListing.defaultEvent': 'Tu evento',
  'notif.eventListing.defaultTitle': 'El listado',
  'notif.eventListing.otherPlatform': 'otra plataforma',
  'notif.eventListing.cancelled': '{title} se canceló en {where}. {event} no ha cambiado.',
  'notif.eventListing.moved': '{title} cambió de horario en {where}. Revisa los horarios de {event}.',
  'notif.streamingMeter.warning':
    'Usaste el 80% de tu cuota de transmisión de este periodo de facturación (quedan {remaining} minutos). Agrega horas de transmisión en Ajustes para evitar interrupciones.',
  'notif.streamingMeter.exhausted':
    'Usaste el 100% de tu cuota de transmisión de este periodo de facturación. Agrega un paquete de horas o mejora tu plan en Ajustes para seguir transmitiendo en vivo.',
  'notif.streamingMeter.liveGrace':
    'Tu transmisión en vivo alcanzó el 100% de tu cuota de este periodo. Tienes un periodo de gracia de {grace} minutos para cerrar o agregar horas en Ajustes.',
  'notif.studioPromptMeter.warning':
    'Usaste el 80% de tus prompts incluidos de Design Studio (quedan {remaining}). Agrega un paquete de prompts cuando quieras para seguir creando.',
  'notif.studioPromptMeter.exhausted':
    'Usaste el 100% de tus prompts incluidos de Design Studio. Agrega un paquete de prompts para seguir creando al instante.',
  'notif.communityStream.defaultName': 'Tu transmisión',
  'notif.communityStream.editApproved': 'Tu edición en {name} fue aprobada y ya está en vivo',
  'notif.communityStream.editRejected': 'Tu edición en {name} no fue aprobada; la versión aprobada sigue en vivo{note}',
  'notif.communityStream.approved': 'Tu transmisión comunitaria {name} fue aprobada: los espacios ya pueden mostrarla',
  'notif.communityStream.changes': 'Tu transmisión comunitaria {name} necesita cambios antes de aprobarse{note}',
  'notif.communityStream.suspended': 'Tu transmisión comunitaria {name} fue suspendida: los espacios ya no la muestran{note}',
  'notif.communityStream.rejected': 'Tu transmisión comunitaria {name} no fue aprobada{note}',
  'notif.accountWarning': 'Una advertencia de Virvi sobre tu cuenta: {reason}. Si vuelve a ocurrir, tu cuenta podría ser suspendida.',
  'notif.accountWarning.defaultReason': 'por favor respeta los Términos',
  'notif.listingHidden':
    '{event} se retiró de Qué hay: {reason}. Sigue siendo tuyo y sigue activo. Contacta con soporte si crees que es un error.',
  'notif.listingHidden.defaultReason': 'infringió las reglas',
  'notif.backupFailed': 'Tu copia de seguridad automática falló: {error} Virvi vuelve a intentarlo cada 3 horas.',
  'notif.backupFailed.defaultError': 'el almacenamiento la rechazó',
  'notif.proofSecurity.defaultHeadline': 'Actualización de seguridad de Virvi Proof',
  'notif.contract.defaultName': 'Tu contrato de reparto',
  'notif.contract.defaultAmount': 'Fondos',
  'notif.contract.estShare': ' (tu parte est.: {share} {sym})',
  'notif.contract.onChain': ' en {chain}',
  'notif.contract.payment': '{name} recibió {amount}{chain}{share}',
  'notif.contract.distributed': '{name} distribuyó automáticamente {amount}{chain} a los beneficiarios',
  'notif.proofWelcomeDropPaid': 'Tu Welcome Drop de Virvi Proof de {amount} MANA llegó a {wallet} en Polygon — ver en Polygonscan',
  'notif.fallback': 'Nueva notificación',

  // Studio notifications
  'notif.studio.defaultDesign': 'un diseño',
  'notif.studio.gone': '{design} ya no se comparte contigo',
  'notif.studio.invite': '{inviter} te invitó a {design}',
  'notif.studio.promptsOne': '{senders} envió un prompt en {design}',
  'notif.studio.promptsMany': '{senders} enviaron {count} prompts en {design}',
  'notif.studio.packageReady': 'El paquete de {piece} para {design} está listo para descargar',
  'notif.studio.owner': 'Ahora eres propietario de {design}',
  'notif.studio.supportOne': 'Soporte de Virvi te envió un mensaje sobre {design}',
  'notif.studio.supportMany': 'Soporte de Virvi te envió {count} mensajes sobre {design}',
  'notif.studio.help': '{requester} pidió ayuda en {design}',
} as const satisfies Record<NotificationMessageKey, string>
