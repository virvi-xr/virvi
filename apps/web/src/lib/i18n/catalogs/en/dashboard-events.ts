/**
 * Extended English copy for Dashboard Events components (`LiveEventPill`, `LinkedListings`,
 * `ListOnWhatsOn`, `PublishToDecentraland`, `Discover`, `EventReportView`, `SubmitElsewhere`,
 * and Events pages) (LIV-300 Batch 2+).
 */
export const DASHBOARD_EVENTS_EN_MESSAGES = {
  // ── LiveEventPill ───────────────────────────────────────────────────────────
  'livePill.liveNow': 'Live now',
  'livePill.startingSoon': 'Starting soon',
  'livePill.scheduledFallback': 'Scheduled event',
  'livePill.openConsole': 'Open Live Console',

  // ── LinkedListings ──────────────────────────────────────────────────────────
  'linkedListings.title': 'Listings elsewhere',
  'linkedListings.subtitle':
    "The same event on Decentraland's calendar or another platform. If it moves or is cancelled there, you'll see it here; your event only changes if you choose to.",
  'linkedListings.genericError': 'Something went wrong.',
  'linkedListings.empty': 'Not linked to any listing.',
  'linkedListings.updateToMatch': 'Update to match',
  'linkedListings.keepMine': 'Keep mine',
  'linkedListings.goThere': 'Go there',
  'linkedListings.unlinkAria': 'Unlink {title}',
  'linkedListings.unlink': 'Unlink',
  'linkedListings.linkLabel': 'Link to an event elsewhere',
  'linkedListings.searchPlaceholder': 'Search Discover by name or organiser',
  'linkedListings.linked': 'Linked',
  'linkedListings.link': 'Link',

  // ── ListOnWhatsOn ───────────────────────────────────────────────────────────
  'listWhatsOn.title': "List on What's on",
  'listWhatsOn.descBefore': 'Show this event on ',
  'listWhatsOn.descLink': "What's on",
  'listWhatsOn.descAfter':
    ", Virvi's public board of events across virtual worlds. Anyone can see its name, description, times, where it is and your display name.",
  'listWhatsOn.checkbox': 'List this event publicly',
  'listWhatsOn.goUrlLabel': 'Where people go (optional)',
  'listWhatsOn.saveAddress': 'Save address',
  'listWhatsOn.goUrlHint':
    "For a Hyperfy world you run yourself, or anywhere Virvi can't tell from the event's scenes. It replaces Go there.",
  'listWhatsOn.notOnBoardYet': 'Not on the board yet:',
  'listWhatsOn.liveNote': "On What's on (it can take a minute to appear).",
  'listWhatsOn.seeIt': 'See it',
  'listWhatsOn.saveError': "Couldn't save that.",

  // ── PublishToDecentraland ───────────────────────────────────────────────────
  'publishDcl.title': 'Publish to Decentraland',
  'publishDcl.noWallet': 'No browser wallet found. Install MetaMask or another Ethereum wallet, then try again.',
  'publishDcl.updatePushedMod': 'Update pushed to Decentraland. Moderators will review it again.',
  'publishDcl.updatePushed': 'Update pushed to Decentraland.',
  'publishDcl.waitingWallet': 'Waiting for your wallet…',
  'publishDcl.signPushUpdate': 'Sign and push update',
  'publishDcl.intro':
    "List this event on Decentraland's events calendar, signed with your own wallet. Decentraland's moderators approve new events; your wallet needs a Decentraland profile.",
  'publishDcl.signPublish': 'Sign and publish',

  // ── Discover ────────────────────────────────────────────────────────────────
  'discover.introBefore':
    "What's on in other worlds: Decentraland's and Second Life's events calendars, plus any public calendar (.ics) you add, such as a VRChat group's. They refresh every 15 minutes. Anyone can browse the public ones, without signing in, on ",
  'discover.searchPlaceholder': 'Search events or organisers',
  'discover.searchLabel': 'Search events',
  'discover.platformLabel': 'Platform',
  'discover.allPlatforms': 'All platforms',
  'discover.liveNow': 'Live now',
  'discover.loadError': "Couldn't load events from other platforms.",
  'discover.makeEventError': "Couldn't make the event.",
  'discover.liveBadge': 'live',
  'discover.going': '{count} going',
  'discover.fromSource': 'From {source}',
  'discover.createFromThis': 'Create Virvi event from this',
  'discover.calendarsTitle': 'Calendars',
  'discover.cancel': 'Cancel',
  'discover.addCalendarBtn': 'Add a calendar',
  'discover.calendarsNote': "Decentraland's calendar is always on. A calendar you add shows only for you.",
  'discover.sharedEveryone': ' · shared with everyone',
  'discover.addedByVirvi': ' · added by Virvi',
  'discover.lastSyncFailed': 'Last sync failed: {error}',
  'discover.stopSharing': 'Stop sharing',
  'discover.shareEveryone': 'Share with everyone',
  'discover.removeAria': 'Remove {name}',
  'discover.remove': 'Remove',
  'discover.addErr': "Couldn't add that calendar.",
  'discover.nameLabel': 'Name',
  'discover.calendarLinkLabel': 'Calendar link (.ics or webcal://)',
  'discover.platformOther': 'Other',
  'discover.reading': 'Reading it…',
  'discover.addCalendarSubmit': 'Add calendar',

  // ── EventReportView ─────────────────────────────────────────────────────────
  'eventReport.loadError': "Couldn't load the event report.",
  'eventReport.unavailable': 'Report unavailable.',
  'eventReport.title': 'Event Report',
  'eventReport.windowReadyDesc':
    'Cross-platform attendance, rewards, and ad performance across all linked spaces.',
  'eventReport.windowMissingDesc':
    'Set a start and end time in Overview to bound attendance and reward metrics to the event window.',
  'eventReport.copiedMarkdown': 'Copied Markdown',
  'eventReport.copySummary': 'Copy summary',
  'eventReport.printPdf': 'Print / Save PDF',
  'eventReport.metricVisitors': 'Visitors',
  'eventReport.metricVerified': '{count} verified',
  'eventReport.metricPeak': 'Peak at once',
  'eventReport.metricAvg': 'Avg {duration}',
  'eventReport.metricNoSessions': 'No sessions',
  'eventReport.metricBeats': 'BEATs claimed',
  'eventReport.metricBeatsSub': 'Attendance proofs',
  'eventReport.metricDrops': 'Drops claimed',
  'eventReport.metricDropsSub': 'Linked drops',
  'eventReport.metricRaffles': 'Raffles drawn',
  'eventReport.metricWinnerOne': '{count} winner',
  'eventReport.metricWinnerMany': '{count} winners',
  'eventReport.metricAds': 'Ad impressions',
  'eventReport.visitorsBySpace': 'Visitors by space',
  'eventReport.adNudgeAria': 'Monetize future events with Ad Spaces',
  'eventReport.adNudgeTitle': 'Monetize your next event with Ad Spaces',
  'eventReport.adNudgeBadge': 'Partner · Early Access',
  'eventReport.adNudgeBody':
    "{visitors} visitors attended without an Ad Space placed in {space}. Add an Ad Space so Virvi's team can connect partner campaigns.",
  'eventReport.adNudgeCta': 'Add an Ad Space',

  // ── SubmitElsewhere ─────────────────────────────────────────────────────────
  'submitElsewhere.copyError': 'Could not copy to clipboard. Select the text below and copy it manually.',
  'submitElsewhere.linkedStatus': 'Linked your {platform} listing.',
  'submitElsewhere.linkError': 'Could not link that URL. Make sure it starts with https://.',
  'submitElsewhere.title': 'Submit on another platform',
  'submitElsewhere.subtitle':
    'Copy formatted event details for platforms without a direct publish API, then link the live listing back here.',
  'submitElsewhere.hide': 'Hide',
  'submitElsewhere.prepare': 'Prepare hand-off',
  'submitElsewhere.platform': 'Platform',
  'submitElsewhere.submitOn': 'Submit on {platform}',
  'submitElsewhere.preparedLabel': 'Prepared event details',
  'submitElsewhere.copied': 'Copied',
  'submitElsewhere.copyDetails': 'Copy details',
  'submitElsewhere.pasteUrlLabel': "Once it's live on {platform}, paste the listing URL to link it",
  'submitElsewhere.urlPlaceholder': 'https://... ({platform} event link)',
  'submitElsewhere.linking': 'Linking…',
  'submitElsewhere.linkListing': 'Link listing',
} as const

export type DashboardEventsMessageKey = keyof typeof DASHBOARD_EVENTS_EN_MESSAGES
