import type { IncomingMessage, ServerResponse } from 'node:http'
import { createReadStream, lstatSync, realpathSync } from 'node:fs'
import path, { extname } from 'node:path'
import { resolveHlsPath } from './hls.js'

const MIME_TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.mp4': 'video/mp4',
}

function isRegularFileInside(outputDir: string, filePath: string): boolean {
  try {
    if (!lstatSync(filePath).isFile()) return false
    const realRoot = realpathSync(outputDir)
    const realFile = realpathSync(filePath)
    return realFile.startsWith(realRoot + path.sep)
  } catch {
    return false
  }
}

/**
 * Public HTTP (https://live.virvi.io): health and HLS files only. Nothing here may reveal stream
 * keys — anyone holding one can publish — so health reports a count, and HLS lives under playback ids.
 */
export function createHttpHandler(opts: { outputDir: string; activeCount: () => number }) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const method = req.method || 'GET'
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'X-Content-Type-Options': 'nosniff' })
      res.end('Method not allowed')
      return
    }

    const url = req.url || '/'

    if (url === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(method === 'HEAD' ? undefined : JSON.stringify({ status: 'ok', activeStreams: opts.activeCount(), uptime: process.uptime() }))
      return
    }

    if (url.startsWith('/streams/')) {
      const filePath = resolveHlsPath(opts.outputDir, url)
      const mime = filePath ? MIME_TYPES[extname(filePath)] : undefined
      if (!filePath || !mime || !isRegularFileInside(opts.outputDir, filePath)) {
        res.writeHead(404, { 'X-Content-Type-Options': 'nosniff' })
        res.end('Not found')
        return
      }
      res.writeHead(200, {
        'Content-Type': mime,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': extname(filePath) === '.m3u8' ? 'no-cache' : 'max-age=10',
        'X-Content-Type-Options': 'nosniff',
      })
      if (method === 'HEAD') {
        res.end()
        return
      }
      const stream = createReadStream(filePath)
      res.on('close', () => stream.destroy())
      stream.on('error', () => res.destroy()).pipe(res)
      return
    }

    res.writeHead(404, { 'X-Content-Type-Options': 'nosniff' })
    res.end('Not found')
  }
}
