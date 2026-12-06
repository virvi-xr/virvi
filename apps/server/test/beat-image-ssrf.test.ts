import { describe, it, expect, afterEach } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { config } from '../src/config.js'
import { readImageBytes, readImageSize, setImageBytesReader, setImageSizeReader } from '../src/beats/image.js'

describe('beats/image SSRF and streaming cap', () => {
  const savedPublicUrl = config.publicUrl

  afterEach(() => {
    ;(config as { publicUrl: string }).publicUrl = savedPublicUrl
    setImageBytesReader(null)
    setImageSizeReader(null)
  })

  it('refuses private and loopback URLs without connecting', async () => {
    let hits = 0
    const server = createServer((_req, res) => {
      hits++
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end('ok')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const { port } = server.address() as AddressInfo
    try {
      ;(config as { publicUrl: string }).publicUrl = 'https://virvi.example'
      expect(await readImageBytes(`http://127.0.0.1:${port}/uploads/a.png`)).toBeNull()
      expect(await readImageSize(`http://127.0.0.1:${port}/uploads/a.png`)).toBeNull()
      expect(await readImageBytes('http://169.254.169.254/latest/meta-data/')).toBeNull()
      expect(await readImageBytes('http://[::ffff:127.0.0.1]/x.png')).toBeNull()
      expect(await readImageBytes('http://[64:ff9b::127.0.0.1]/x.png')).toBeNull()
      expect(hits).toBe(0)
    } finally {
      server.close()
    }
  })

  it('allows only /uploads/ on own publicUrl origin and blocks non-upload paths on loopback', async () => {
    let uploadHits = 0
    let apiHits = 0
    const server = createServer((req, res) => {
      if (req.url === '/uploads/ok.bin') {
        uploadHits++
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.end(Buffer.from('hello'))
        return
      }
      apiHits++
      res.writeHead(200)
      res.end('secret')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const { port } = server.address() as AddressInfo
    try {
      ;(config as { publicUrl: string }).publicUrl = `http://127.0.0.1:${port}`
      expect(await readImageBytes(`http://127.0.0.1:${port}/api/internal`)).toBeNull()
      expect(apiHits).toBe(0)
      const ok = await readImageBytes(`http://127.0.0.1:${port}/uploads/ok.bin`)
      expect(ok?.toString()).toBe('hello')
      expect(uploadHits).toBe(1)
    } finally {
      server.close()
    }
  })

  it('aborts chunked responses exceeding 10 MB', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      const chunk = Buffer.alloc(1024 * 1024, 1)
      let sent = 0
      const push = () => {
        if (sent >= 12 || res.destroyed) { res.end(); return }
        sent++
        if (res.write(chunk)) setImmediate(push)
        else res.once('drain', push)
      }
      push()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const { port } = server.address() as AddressInfo
    try {
      ;(config as { publicUrl: string }).publicUrl = `http://127.0.0.1:${port}`
      expect(await readImageBytes(`http://127.0.0.1:${port}/uploads/huge.bin`)).toBeNull()
    } finally {
      server.close()
    }
  })
})
