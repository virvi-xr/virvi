import { describe, expect, it, vi } from 'vitest'
import { OWN_TOOLS, ToolError, type Call } from '../src/mcp/tools.js'

const sceneId = '11111111-1111-4111-8111-111111111111'
const folderId = '22222222-2222-4222-8222-222222222222'
const media = { filename: 'icon.png', contentType: 'image/png', data: 'iVBORw0KGgo=' }
const json = Buffer.from('{"asset":{"version":"2.0"}} ')
const header = Buffer.alloc(20)
header.write('glTF')
header.writeUInt32LE(2, 4)
header.writeUInt32LE(20 + json.length, 8)
header.writeUInt32LE(json.length, 12)
header.write('JSON', 16)
const fileData = Buffer.concat([header, json]).toString('base64')
const glb = { name: 'Arcade', filename: 'Arcade.GLB', fileData }
const modelType = 'model/gltf-binary'
const model = OWN_TOOLS.find(t => t.name === 'upload_model')!
const upload = OWN_TOOLS.find(t => t.name === 'upload_media')!
const scene = OWN_TOOLS.find(t => t.name === 'upload_scene_file')!

describe('MCP uploads', () => {
  it('offers these writes only to writable callers', async () => {
    const { toolsFor } = await import('../src/mcp/server.js')
    const read = toolsFor(true).map(t => t.name)
    const writable = toolsFor(false).map(t => t.name)
    for (const t of [model, upload, scene]) {
      expect(t.write).toBe(true)
      expect(read).not.toContain(t.name)
      expect(writable).toContain(t.name)
      expect(t.inputSchema.additionalProperties).toBe(false)
    }
  }, 30000)

  it('returns a reusable model ID without echoing bytes, storage keys or owner data', async () => {
    const call = vi.fn<Call>(async () => ({ status: 201, body: { asset: { id: 'asset', storageKey: 'key', uploadedBy: 'user' } } }))
    const result = await model.run({ ...glb, folderId }, call)
    expect(call).toHaveBeenCalledWith('POST', '/api/assets', { ...glb, contentType: modelType, folderId })
    expect(result).toEqual({ assetItemId: 'asset', contentType: modelType, sizeBytes: 20 + json.length })
  })

  it.each([
    ['image/png', 'icon.png', 'image/png'],
    ['audio/mp3', 'loop.mp3', 'audio/mpeg'],
    ['video/mp4', 'clip.mp4', 'video/mp4'],
  ])('forwards %s using the shared upload policy', async (type, filename, contentType) => {
    const call = vi.fn<Call>(async () => ({ status: 201, body: { asset: { id: 'media', publicUrl: 'url', ownerId: 'private' } } }))
    expect(await upload.run({ ...media, filename, contentType: type, folderId }, call)).toEqual({
      mediaAssetId: 'media', contentType, sizeBytes: 8, url: 'url',
    })
    expect(call).toHaveBeenCalledWith('POST', '/api/media/upload', { filename, contentType, folderId, data: media.data })
  })

  it('uploads and links each scene file in a single write', async () => {
    const call = vi.fn<Call>(async () => ({ status: 201, body: { item: { id: 'link', url: 'cdn', assetItemId: 'model' } } }))
    const file = { filename: glb.filename, data: glb.fileData, contentType: modelType }
    expect(await scene.run({ sceneId, ...file }, call)).toMatchObject({ libraryItemId: 'link', assetItemId: 'model' })
    expect(call).toHaveBeenCalledExactlyOnceWith('POST', '/api/scenes/' + sceneId + '/library/upload', file)
    call.mockClear().mockResolvedValueOnce({ status: 201, body: { item: { id: 'poster', url: 'cdn' } } })
    expect(await scene.run({ sceneId, ...media }, call)).toEqual({ libraryItemId: 'poster', contentType: 'image/png', sizeBytes: 8, url: 'cdn' })
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid IDs, paths, unknown fields, malformed base64 and disguised models before writing', async () => {
    const call = vi.fn<Call>()
    for (const data of ['', 12, '/a==', 'YQ', 'YQ==\n', 'YQ$=', 'AA==AA==', 'data:image/png;base64,AA==']) {
      await expect(upload.run({ ...media, data }, call)).rejects.toThrow(ToolError)
    }
    for (const overrides of [{ filename: '../file.png' }, { filename: 'c:\\file.png' }, { filename: 'fake.glb' },
      { contentType: 'image/svg+xml' }, { folderId: 'bad' }, { ownerId: 'another' }, { url: 'https://invalid' }]) {
      await expect(upload.run({ ...media, ...overrides }, call)).rejects.toThrow(ToolError)
    }
    for (const overrides of [{ name: ' ' }, { fileData: media.data }, { fileData: fileData + 'AAAA' },
      { contentType: 'image/jpeg' }, { filename: 'no.gltf' }, { isPublic: true }]) {
      await expect(model.run({ ...glb, ...overrides }, call)).rejects.toThrow(ToolError)
    }
    await expect(scene.run({ ...media, sceneId: '../' }, call)).rejects.toThrow(ToolError)
    await expect(scene.run({ ...media, sceneId, folderId }, call)).rejects.toThrow(ToolError)
    await expect(upload.run({ ...media, data: 'AAAA'.repeat(Math.ceil(10 * 1024 * 1024 / 3)) }, call)).rejects.toThrow('too_large')
    expect(call).not.toHaveBeenCalled()
  })

  it('preserves route errors and never retries a write on an uncertain result', async () => {
    const call = vi.fn<Call>()
      .mockResolvedValueOnce({ status: 403, body: { message: 'Scene access required' } })
      .mockResolvedValueOnce({ status: 413, body: { error: 'quota exceeded' } })
      .mockResolvedValueOnce({ status: 201, body: { item: null } })
    await expect(scene.run({ ...media, sceneId }, call)).rejects.toThrow('Not allowed: Scene access required')
    await expect(model.run(glb, call)).rejects.toThrow('quota exceeded')
    await expect(scene.run({ ...media, sceneId }, call)).rejects.toThrow('Check the scene library')
    expect(call).toHaveBeenCalledTimes(3)
  })
})
