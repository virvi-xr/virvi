export class VirviAuth {
  token: string | null = null
  refreshToken: string | null = null

  setTokens(access: string, refresh: string | null): void {
    this.token = access
    this.refreshToken = refresh
  }

  getAuthHeader(): Record<string, string> {
    if (!this.token) return {}
    return { Authorization: `Bearer ${this.token}` }
  }

  isExpired(): boolean {
    if (!this.token) return true
    try {
      const parts = this.token.split('.')
      if (parts.length !== 3 || !parts[1]) return true
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
      const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=')
      const payload = JSON.parse(atob(padded))
      if (typeof payload?.exp !== 'number' || !Number.isFinite(payload.exp)) return true
      // Expired if less than 30 seconds remaining
      return payload.exp * 1000 < Date.now() + 30000
    } catch {
      return true
    }
  }

  clear(): void {
    this.token = null
    this.refreshToken = null
  }
}
