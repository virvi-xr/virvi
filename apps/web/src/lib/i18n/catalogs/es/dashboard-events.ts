import type { DashboardEventsMessageKey } from '../en/dashboard-events'

/**
 * Spanish (es) translations for Dashboard Events components (`LiveEventPill`, `LinkedListings`,
 * `ListOnWhatsOn`, `PublishToDecentraland`, `Discover`, `EventReportView`, `SubmitElsewhere`,
 * and Events pages) (LIV-300 Batch 2+).
 */
export const DASHBOARD_EVENTS_ES_MESSAGES = {
  // ── LiveEventPill ───────────────────────────────────────────────────────────
  'livePill.liveNow': 'En vivo ahora',
  'livePill.startingSoon': 'Comienza pronto',
  'livePill.scheduledFallback': 'Evento programado',
  'livePill.openConsole': 'Abrir consola en vivo',

  // ── LinkedListings ──────────────────────────────────────────────────────────
  'linkedListings.title': 'Publicaciones en otras plataformas',
  'linkedListings.subtitle':
    'El mismo evento en el calendario de Decentraland u otra plataforma. Si cambia de fecha o se cancela allá, lo verás aquí; tu evento solo cambia si tú lo decides.',
  'linkedListings.genericError': 'Algo salió mal.',
  'linkedListings.empty': 'No vinculado a ninguna publicación.',
  'linkedListings.updateToMatch': 'Actualizar para coincidir',
  'linkedListings.keepMine': 'Conservar el mío',
  'linkedListings.goThere': 'Ir allá',
  'linkedListings.unlinkAria': 'Desvincular {title}',
  'linkedListings.unlink': 'Desvincular',
  'linkedListings.linkLabel': 'Vincular con un evento externo',
  'linkedListings.searchPlaceholder': 'Buscar en Descubrir por nombre u organizador',
  'linkedListings.linked': 'Vinculado',
  'linkedListings.link': 'Vincular',

  // ── ListOnWhatsOn ───────────────────────────────────────────────────────────
  'listWhatsOn.title': 'Publicar en Qué hay hoy',
  'listWhatsOn.descBefore': 'Muestra este evento en ',
  'listWhatsOn.descLink': 'Qué hay hoy',
  'listWhatsOn.descAfter':
    ', la cartelera pública de Virvi con eventos en mundos virtuales. Cualquiera podrá ver el nombre, descripción, horarios, ubicación y tu nombre visible.',
  'listWhatsOn.checkbox': 'Publicar este evento de forma pública',
  'listWhatsOn.goUrlLabel': 'Enlace de destino (opcional)',
  'listWhatsOn.saveAddress': 'Guardar dirección',
  'listWhatsOn.goUrlHint':
    'Para un mundo de Hyperfy que alojas tú mismo o cualquier lugar que Virvi no pueda deducir de las escenas del evento. Reemplaza el botón Ir allá.',
  'listWhatsOn.notOnBoardYet': 'Aún no aparece en la cartelera:',
  'listWhatsOn.liveNote': 'Publicado en Qué hay hoy (puede tardar un minuto en aparecer).',
  'listWhatsOn.seeIt': 'Verlo',
  'listWhatsOn.saveError': 'No se pudo guardar.',

  // ── PublishToDecentraland ───────────────────────────────────────────────────
  'publishDcl.title': 'Publicar en Decentraland',
  'publishDcl.noWallet': 'No se encontró ninguna billetera en el navegador. Instala MetaMask u otra billetera Ethereum e inténtalo de nuevo.',
  'publishDcl.updatePushedMod': 'Actualización enviada a Decentraland. Los moderadores la revisarán nuevamente.',
  'publishDcl.updatePushed': 'Actualización enviada a Decentraland.',
  'publishDcl.waitingWallet': 'Esperando tu billetera…',
  'publishDcl.signPushUpdate': 'Firmar y enviar actualización',
  'publishDcl.intro':
    'Publica este evento en el calendario de eventos de Decentraland, firmado con tu propia billetera. Los moderadores de Decentraland aprueban nuevos eventos; tu billetera necesita un perfil de Decentraland.',
  'publishDcl.signPublish': 'Firmar y publicar',

  // ── Discover ────────────────────────────────────────────────────────────────
  'discover.introBefore':
    'Qué hay en otros mundos: los calendarios de eventos de Decentraland y Second Life, además de cualquier calendario público (.ics) que agregues, como el de un grupo de VRChat. Se actualizan cada 15 minutos. Cualquiera puede explorar los públicos sin iniciar sesión en ',
  'discover.searchPlaceholder': 'Buscar eventos u organizadores',
  'discover.searchLabel': 'Buscar eventos',
  'discover.platformLabel': 'Plataforma',
  'discover.allPlatforms': 'Todas las plataformas',
  'discover.liveNow': 'En vivo ahora',
  'discover.loadError': 'No se pudieron cargar los eventos de otras plataformas.',
  'discover.makeEventError': 'No se pudo crear el evento.',
  'discover.liveBadge': 'en vivo',
  'discover.going': '{count} asisten',
  'discover.fromSource': 'De {source}',
  'discover.createFromThis': 'Crear evento en Virvi a partir de este',
  'discover.calendarsTitle': 'Calendarios',
  'discover.cancel': 'Cancelar',
  'discover.addCalendarBtn': 'Agregar un calendario',
  'discover.calendarsNote': 'El calendario de Decentraland siempre está activo. Los calendarios que agregues solo aparecen para ti.',
  'discover.sharedEveryone': ' · compartido con todos',
  'discover.addedByVirvi': ' · agregado por Virvi',
  'discover.lastSyncFailed': 'Última sincronización fallida: {error}',
  'discover.stopSharing': 'Dejar de compartir',
  'discover.shareEveryone': 'Compartir con todos',
  'discover.removeAria': 'Quitar {name}',
  'discover.remove': 'Quitar',
  'discover.addErr': 'No se pudo agregar ese calendario.',
  'discover.nameLabel': 'Nombre',
  'discover.calendarLinkLabel': 'Enlace del calendario (.ics o webcal://)',
  'discover.platformOther': 'Otra',
  'discover.reading': 'Leyéndolo…',
  'discover.addCalendarSubmit': 'Agregar calendario',

  // ── EventReportView ─────────────────────────────────────────────────────────
  'eventReport.loadError': 'No se pudo cargar el reporte del evento.',
  'eventReport.unavailable': 'Reporte no disponible.',
  'eventReport.title': 'Reporte del evento',
  'eventReport.windowReadyDesc':
    'Asistencia multiplataforma, recompensas y rendimiento de anuncios en todos los espacios vinculados.',
  'eventReport.windowMissingDesc':
    'Define una hora de inicio y fin en Resumen para acotar las métricas de asistencia y recompensas al horario del evento.',
  'eventReport.copiedMarkdown': 'Markdown copiado',
  'eventReport.copySummary': 'Copiar resumen',
  'eventReport.printPdf': 'Imprimir / Guardar PDF',
  'eventReport.metricVisitors': 'Visitantes',
  'eventReport.metricVerified': '{count} verificados',
  'eventReport.metricPeak': 'Pico simultáneo',
  'eventReport.metricAvg': 'Prom. {duration}',
  'eventReport.metricNoSessions': 'Sin sesiones',
  'eventReport.metricBeats': 'BEATs reclamados',
  'eventReport.metricBeatsSub': 'Pruebas de asistencia',
  'eventReport.metricDrops': 'Recompensas reclamadas',
  'eventReport.metricDropsSub': 'Entregas vinculadas',
  'eventReport.metricRaffles': 'Rifas sorteadas',
  'eventReport.metricWinnerOne': '{count} ganador',
  'eventReport.metricWinnerMany': '{count} ganadores',
  'eventReport.metricAds': 'Impresiones de anuncios',
  'eventReport.visitorsBySpace': 'Visitantes por espacio',
  'eventReport.adNudgeAria': 'Monetiza futuros eventos con Espacios de Anuncios',
  'eventReport.adNudgeTitle': 'Monetiza tu próximo evento con Espacios de Anuncios',
  'eventReport.adNudgeBadge': 'Socio · Acceso anticipado',
  'eventReport.adNudgeBody':
    '{visitors} visitantes asistieron sin un Espacio de Anuncios colocado en {space}. Agrega un Espacio de Anuncios para que el equipo de Virvi pueda conectar campañas de socios.',
  'eventReport.adNudgeCta': 'Agregar Espacio de Anuncios',

  // ── SubmitElsewhere ─────────────────────────────────────────────────────────
  'submitElsewhere.copyError': 'No se pudo copiar al portapapeles. Selecciona el texto abajo y cópialo manualmente.',
  'submitElsewhere.linkedStatus': 'Se vinculó tu publicación de {platform}.',
  'submitElsewhere.linkError': 'No se pudo vincular esa URL. Asegúrate de que comience con https://.',
  'submitElsewhere.title': 'Publicar en otra plataforma',
  'submitElsewhere.subtitle':
    'Copia los datos del evento formateados para plataformas sin API de publicación directa y luego vincula aquí el enlace publicado.',
  'submitElsewhere.hide': 'Ocultar',
  'submitElsewhere.prepare': 'Preparar envío',
  'submitElsewhere.platform': 'Plataforma',
  'submitElsewhere.submitOn': 'Publicar en {platform}',
  'submitElsewhere.preparedLabel': 'Datos preparados del evento',
  'submitElsewhere.copied': 'Copiado',
  'submitElsewhere.copyDetails': 'Copiar detalles',
  'submitElsewhere.pasteUrlLabel': 'Cuando esté publicado en {platform}, pega aquí la URL para vincularlo',
  'submitElsewhere.urlPlaceholder': 'https://... (enlace del evento en {platform})',
  'submitElsewhere.linking': 'Vinculando…',
  'submitElsewhere.linkListing': 'Vincular publicación',
} as const satisfies Record<DashboardEventsMessageKey, string>
