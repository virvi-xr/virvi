/**
 * Where a Virvi-hosted model lives inside a scene folder: `models/virvi/<basename>`.
 * Only http(s) URLs ending in `.glb` (query/fragment ignored) qualify; anything else is null.
 */
export function localModelFile(url: string): string | null {
  if (/[\x00-\x1f\x7f\\]/.test(url)) return null
  const m = /^https?:\/\/[^/?#@\s]+(\/[^?#]*)/i.exec(url)
  if (!m) return null
  const base = m[1].split('/').pop() ?? ''
  if (!/\.glb$/i.test(base) || base.includes('..')) return null
  return `models/virvi/${base}`
}
