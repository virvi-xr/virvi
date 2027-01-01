#!/usr/bin/env node
// One local file, one Virvi write. Requires Node 22, no dependencies.
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const URL = 'https://api.virvi.io/mcp'
const PROTOCOL = '2025-06-18'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HELP = `Usage: node scripts/mcp-upload.mjs [--dry-run] [--folder UUID] [--name MODEL_NAME] FILE
       node scripts/mcp-upload.mjs [--dry-run] --scene UUID FILE

Use VIRVI_API_KEY for uploads. --dry-run checks one local file offline.
--name is for a GLB in your account. --scene uploads directly into a scene's library.
GLB up to 50 MiB. PNG/JPG/JPEG/WebP/GIF up to 10 MiB. MP4/WebM video up to 70 MiB.
MP3/OGG/OGA/WAV/M4A/AAC/WebA audio up to 25 MiB.`

// Mirrors apps/server/src/storage/upload-policy.ts, including extensionFor(audio/webm).
const TYPES = new Map(
  Object.entries({
    glb: 'model/gltf-binary',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    weba: 'audio/webm',
  }),
)
const LIMIT_MIB = { model: 50, image: 10, video: 70, audio: 25 }
class UploadError extends Error {}

function options(args) {
  let parsed
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      tokens: true,
      options: {
        'dry-run': { type: 'boolean' },
        folder: { type: 'string' },
        name: { type: 'string' },
        scene: { type: 'string' },
      },
    })
  } catch {
    throw new UploadError(HELP)
  }
  const flags = parsed.tokens.filter((t) => t.kind === 'option').map((t) => t.name)
  if (flags.length !== new Set(flags).size || parsed.positionals.length !== 1) {
    throw new UploadError(HELP)
  }
  const [path] = parsed.positionals
  const { folder, name, scene, 'dry-run': dryRun = false } = parsed.values
  if (!path || /^(?:[a-z][a-z0-9+.\-]*:|[/\\]{2})/i.test(path) || /[\x00-\x1f\x7f]/.test(path)) {
    throw new UploadError('Specify a local file path.')
  }
  if (scene !== undefined && (folder !== undefined || name !== undefined)) {
    throw new UploadError('--scene cannot be combined with --folder or --name.')
  }
  for (const id of [scene, folder]) {
    if (id !== undefined && !UUID.test(id)) throw new UploadError('Expected a UUID.')
  }
  const filename = basename(path)
  if (filename.length > 255 || filename.includes('\\')) throw new UploadError('Invalid upload filename.')
  const extension = extname(filename)
  const contentType = TYPES.get(extension.slice(1).toLowerCase())
  if (!contentType)
    throw new UploadError('Unsupported file type. See --help for supported formats.')
  const model = contentType === 'model/gltf-binary'
  if (name !== undefined && !model) throw new UploadError('--name applies only to GLB models.')
  const tool = scene ? 'upload_scene_file' : model ? 'upload_model' : 'upload_media'
  const fields = { filename, contentType }
  if (scene) fields.sceneId = scene
  if (folder) fields.folderId = folder
  if (tool === 'upload_model') {
    fields.name = (name ?? basename(filename, extension)).trim()
    if (!fields.name || fields.name.length > 200 || /[\x00-\x1f\x7f]/.test(fields.name)) {
      throw new UploadError('Model names must be 1 to 200 printable characters.')
    }
  }
  return { path, fields, tool, dryRun }
}

async function readFileBounded(path, contentType) {
  const limit = LIMIT_MIB[contentType.split('/')[0]]
  let file
  try {
    // Inspect and read the same descriptor, never following a final symlink or blocking on a pipe.
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await file.stat()
    if (!info.isFile() || !info.size) throw new UploadError('Expected a nonempty regular file.')
    if (info.size > limit * 1024 * 1024)
      throw new UploadError(`File exceeds the ${limit} MiB limit.`)
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) throw new UploadError('File changed during preflight.')
      offset += bytesRead
    }
    const after = await file.stat()
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) {
      throw new UploadError('File changed during preflight.')
    }
    if (
      contentType === 'model/gltf-binary' &&
      (bytes.length < 24 ||
        bytes.length % 4 !== 0 ||
        bytes.toString('latin1', 0, 4) !== 'glTF' ||
        bytes.readUInt32LE(4) !== 2 ||
        bytes.readUInt32LE(8) !== bytes.length ||
        bytes.toString('latin1', 16, 20) !== 'JSON' ||
        bytes.readUInt32LE(12) < 4 ||
        bytes.readUInt32LE(12) % 4 !== 0 ||
        bytes.readUInt32LE(12) > bytes.length - 20)
    )
      throw new UploadError('Invalid GLB 2.0 header or JSON chunk length.')
    return bytes
  } catch (error) {
    if (error instanceof UploadError) throw error
    throw new UploadError('Cannot open or read this local file.')
  } finally {
    await file?.close()
  }
}

// Virvi implements stateless Streamable HTTP with JSON responses, no session or SSE.
async function call(fetchImpl, key, tool, fields, bytes) {
  let sent = false
  async function rpc(id, method, params) {
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    if (method === 'tools/call') sent = true
    const res = await fetchImpl(URL, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': PROTOCOL,
      },
      body,
    })
    if (!res.ok) throw new UploadError(`Virvi returned HTTP ${res.status}.`)
    if (id === undefined) return
    const message = await res.json()
    if (message?.jsonrpc !== '2.0' || message.id !== id || message.error || !message.result) {
      throw new UploadError('Invalid or unsuccessful Virvi MCP response.')
    }
    return message.result
  }
  try {
    const init = await rpc(1, 'initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'virvi-upload', version: '1.0.0' },
    })
    if (init.protocolVersion !== PROTOCOL) throw new UploadError('Incompatible MCP version.')
    await rpc(undefined, 'notifications/initialized', {})
    const { tools } = await rpc(2, 'tools/list', {})
    if (!Array.isArray(tools) || !tools.some((t) => t.name === tool)) {
      throw new UploadError(
        `${tool} unavailable. Check write access, key scope and server version.`,
      )
    }
    const dataKey = tool === 'upload_model' ? 'fileData' : 'data'
    const result = await rpc(3, 'tools/call', {
      name: tool,
      arguments: { ...fields, [dataKey]: bytes.toString('base64') },
    })
    if (result.isError) throw new UploadError('Virvi reported an upload error.')
    const primary = {
      upload_model: 'assetItemId',
      upload_media: 'mediaAssetId',
      upload_scene_file: 'libraryItemId',
    }[tool]
    const out = result.structuredContent
    if (typeof out?.[primary] !== 'string' || !UUID.test(out[primary])) {
      throw new UploadError('Missing a valid ID in the upload response.')
    }
    const receipt = { [primary]: out[primary] }
    if (tool === 'upload_scene_file') {
      for (const id of ['assetItemId', 'mediaAssetId']) {
        if (typeof out[id] === 'string' && UUID.test(out[id])) receipt[id] = out[id]
      }
    }
    return receipt
  } catch (error) {
    // Never print server text, request arguments or raw fetch errors. No automatic write retries.
    const reason = error instanceof UploadError ? error.message : 'Virvi MCP request failed.'
    throw new UploadError(
      sent ? reason + ' Check the destination library before retrying.' : reason,
    )
  }
}

export async function upload(args, fetchImpl = globalThis.fetch) {
  const { path, fields, tool, dryRun } = options(args)
  const bytes = await readFileBounded(path, fields.contentType)
  const summary = { dryRun, tool, ...fields, sizeBytes: bytes.length }
  if (dryRun) return summary
  const key = process.env.VIRVI_API_KEY?.trim()
  if (!key || /\s/.test(key)) throw new UploadError('Set VIRVI_API_KEY to a valid write key.')
  return { ...summary, ...(await call(fetchImpl, key, tool, fields, bytes)) }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2)
  try {
    if (args.length === 1 && args[0] === '--help') console.log(HELP)
    else console.log(JSON.stringify(await upload(args)))
  } catch (error) {
    console.error(error instanceof UploadError ? error.message : 'Upload failed.')
    process.exitCode = 1
  }
}
