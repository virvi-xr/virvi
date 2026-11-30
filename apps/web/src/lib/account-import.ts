/** LIV-249: what an import brought in, and what it left behind, as lines for the Settings card. */
export function importSummary(r: { scenes: number; events: number; elements: number; skipped: string[] }): string[] {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`
  return [
    `Imported ${n(r.scenes, 'scene', 'scenes')} (${n(r.elements, 'item', 'items')}) and ${n(r.events, 'event', 'events')}.`,
    ...r.skipped.map((s) => `Not imported: ${s}.`),
  ]
}
