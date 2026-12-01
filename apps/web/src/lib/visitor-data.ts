/** LIV-36: what deleting your visitor data removed, in words. */
export function deletedSummary(d: Record<string, number>): string {
  const parts: Array<[string, string, string]> = [
    ['sessions', 'visit', 'visits'], ['events', 'recorded action', 'recorded actions'], ['raffleEntries', 'raffle entry', 'raffle entries'],
    ['beatClaims', 'BEAT claim', 'BEAT claims'], ['adViews', 'ad view', 'ad views'],
  ]
  const said = parts.filter(([k]) => (d[k] ?? 0) > 0).map(([k, one, many]) => `${d[k]} ${d[k] === 1 ? one : many}`)
  return said.length ? `Deleted ${said.join(', ')}.` : 'There was nothing to delete.'
}
