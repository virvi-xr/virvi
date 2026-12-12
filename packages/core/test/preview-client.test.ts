import { describe, it, expect, vi } from 'vitest'
import { VirviHttpClient } from '@virvixr/client'

describe('VirviHttpClient.requestPreviewApproval', () => {
  it('posts the scene id through the signed request and answers the approve link', async () => {
    const signedRequest = vi.fn(async () => ({ status: 201, body: JSON.stringify({ approveUrl: 'https://virvi.io/pair/preview/ABC123', expiresAt: '2026-12-12T10:10:00Z' }) }))
    const client = new VirviHttpClient('https://api.example')
    expect(await client.requestPreviewApproval('s1', { signedRequest } as any)).toEqual({ approveUrl: 'https://virvi.io/pair/preview/ABC123', expiresAt: '2026-12-12T10:10:00Z' })
    expect(signedRequest).toHaveBeenCalledWith('https://api.example/api/preview/requests', { method: 'POST', body: JSON.stringify({ sceneId: 's1' }) })
  })

  it('throws the status and body on a refusal, and without signed requests', async () => {
    const client = new VirviHttpClient('https://api.example')
    await expect(client.requestPreviewApproval('s1', { signedRequest: async () => ({ status: 403, body: '{"error":"preview_only"}' }) } as any))
      .rejects.toThrow('HTTP 403: {"error":"preview_only"}')
    await expect(client.requestPreviewApproval('s1', {} as any)).rejects.toThrow('signed_request_unavailable')
  })

  it('throws when a 2xx answer has no approve link', async () => {
    const client = new VirviHttpClient('https://api.example')
    await expect(client.requestPreviewApproval('s1', { signedRequest: async () => ({ status: 201, body: '{}' }) } as any)).rejects.toThrow()
  })
})
