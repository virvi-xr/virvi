/**
 * Client-side URL and SVG rendering guards (defense-in-depth against javascript:/data: href XSS
 * and script execution via dangerouslySetInnerHTML on SVG payloads).
 */

/** Allows only http:// or https:// URLs without control characters or embedded credentials; returns null for unsafe schemes. */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) return null
    return parsed.toString()
  } catch {
    return null
  }
}

/** Validates an external redirect URL (e.g. Stripe Checkout / Billing Portal) before assigning to window.location. */
export function requireSafeHttpUrl(raw: string | null | undefined, label = 'redirect URL'): string {
  const safe = safeHttpUrl(raw)
  if (!safe) throw new Error(`Refused unsafe ${label}.`)
  return safe
}

/**
 * Ensures an API path is a single-leading-slash relative path before attaching a Bearer token,
 * preventing protocol-relative (`//evil.example`) or absolute URL exfiltration.
 */
export function safeApiPath(path: string): string {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\u0000-\u001f\u007f\\]/.test(path)) {
    throw new Error('Invalid API path')
  }
  return path
}

/**
 * Encodes an SVG string as a `data:image/svg+xml` URL for use inside `<img src=...>`.
 * Browsers strictly disable script execution and external subresource loads inside `<img>`,
 * removing any need for `dangerouslySetInnerHTML`.
 */
export function svgToDataUrl(svg: string | null | undefined): string | null {
  if (typeof svg !== 'string') return null
  const trimmed = svg.trim()
  if (!/^<svg\b/i.test(trimmed)) return null
  const withXmlns = /\bxmlns\s*=/i.test(trimmed.slice(0, trimmed.indexOf('>') + 1))
    ? trimmed
    : trimmed.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withXmlns)}`
}
