const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MB = 1024 * 1024
export const IMAGE_MAX_BYTES = 10 * MB
export const MODEL_MAX_BYTES = 50 * MB
export const AUDIO_MAX_BYTES = 25 * MB
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm'])
const AUDIO_TYPES = new Set(['audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/mp4', 'audio/aac', 'audio/webm'])
const AUDIO_TYPE_ALIASES: Record<string, string> = {
  'audio/mp3': 'audio/mpeg',
  'audio/x-mpeg': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'application/ogg': 'audio/ogg',
}
const AUDIO_EXT_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
}
/** 70 MiB as base64 JSON (~93 MiB) fits the default 100 MiB request body limit. */
export const VIDEO_MAX_BYTES = 70 * MB

function audioTypeOf(filename: string, rawType: string): string | null {
  const normalized = AUDIO_TYPE_ALIASES[rawType] ?? rawType
  if (AUDIO_TYPES.has(normalized)) return normalized
  if (rawType === '' || rawType === 'application/octet-stream') {
    const ext = filename.split('.').pop()?.toLowerCase() ?? ''
    return AUDIO_EXT_TYPES[ext] ?? null
  }
  return null
}

export function classifyUpload(filename: string, contentType: string, size: number):
  | { ok: true; contentType: string }
  | { ok: false; status: 413 | 415; error: 'too_large' | 'unsupported_type' } {
  const type = (contentType || '').toLowerCase().split(';')[0].trim()
  const isGlb = /\.glb$/i.test(filename) && (type === 'model/gltf-binary' || type === 'application/octet-stream' || type === '')
  if (IMAGE_TYPES.has(type)) return size > IMAGE_MAX_BYTES ? { ok: false, status: 413, error: 'too_large' } : { ok: true, contentType: type }
  if (VIDEO_TYPES.has(type)) return size > VIDEO_MAX_BYTES ? { ok: false, status: 413, error: 'too_large' } : { ok: true, contentType: type }
  const audioType = audioTypeOf(filename, type)
  if (audioType) return size > AUDIO_MAX_BYTES ? { ok: false, status: 413, error: 'too_large' } : { ok: true, contentType: audioType }
  if (isGlb) return size > MODEL_MAX_BYTES ? { ok: false, status: 413, error: 'too_large' } : { ok: true, contentType: 'model/gltf-binary' }
  return { ok: false, status: 415, error: 'unsupported_type' }
}

/** A 3D model file (GLB or glTF), by name or declared type. */
export function isModelFile(filename: string, contentType: string): boolean {
  return /\.(glb|gltf)$/i.test(filename) || /^model\/gltf/i.test(contentType || '')
}

/** Storage extension derived from a classified (allowlisted) content type. */
export function extensionFor(contentType: string): string {
  switch (contentType) {
    case 'model/gltf-binary': return 'glb'
    case 'image/png': return 'png'
    case 'image/jpeg': return 'jpg'
    case 'image/webp': return 'webp'
    case 'image/gif': return 'gif'
    case 'video/mp4': return 'mp4'
    case 'video/webm': return 'webm'
    case 'audio/mpeg': return 'mp3'
    case 'audio/ogg': return 'ogg'
    case 'audio/wav': return 'wav'
    case 'audio/mp4': return 'm4a'
    case 'audio/aac': return 'aac'
    case 'audio/webm': return 'weba'
    default: return 'bin'
  }
}
