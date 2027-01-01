import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { upload } from './mcp-upload.mjs'

const FOLDER = 'f0ea09a9-204d-464d-846d-c0b0d8cc9c6a'
const SCENE = '7200dd76-2edc-4c38-85fc-c2ff30b07fde'
const ID = 'dadecb50-9467-47f4-99e8-3bffb3724f4f'
const TOKEN = 'mock-test-token'
const GLB = Buffer.alloc(48)
GLB.write('glTF')
GLB.writeUInt32LE(2, 4)
GLB.writeUInt32LE(GLB.length, 8)
GLB.writeUInt32LE(GLB.length - 20, 12)
GLB.write('JSON{"asset":{"version":"2.0"}} ', 16)
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'virvi-upload-'))
  const saved = process.env.VIRVI_API_KEY
  process.env.VIRVI_API_KEY = TOKEN
  t.after(() => {
    if (saved === undefined) delete process.env.VIRVI_API_KEY
    else process.env.VIRVI_API_KEY = saved
    rmSync(dir, { force: true, recursive: true })
  })
  return (name, bytes = PNG) => {
    const path = join(dir, name)
    writeFileSync(path, bytes)
    return path
  }
}

function mock(onWrite, tools = ['upload_model', 'upload_media', 'upload_scene_file']) {
  const calls = []
  const fetch = async (url, init) => {
    assert.equal(url, 'https://api.virvi.io/mcp')
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.Authorization, 'Bearer ' + TOKEN)
    assert.equal(init.headers['MCP-Protocol-Version'], '2025-06-18')
    assert.equal(init.headers.Accept, 'application/json, text/event-stream')
    const { jsonrpc, id, method, params } = JSON.parse(init.body)
    calls.push({ method, params })
    assert.equal(jsonrpc, '2.0')
    const reply = (result) => Response.json({ jsonrpc, id, result })
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion })
    if (method === 'notifications/initialized') {
      assert.equal(id, undefined)
      return new Response(null, { status: 202 })
    }
    if (method === 'tools/list') return reply({ tools: tools.map((name) => ({ name })) })
    assert.equal(method, 'tools/call')
    return onWrite(reply, id)
  }
  return { fetch, calls }
}

test('offline preflight covers every file family and requires neither a key nor network', async (t) => {
  const file = fixture(t)
  delete process.env.VIRVI_API_KEY
  const network = t.mock.fn(() => assert.fail('unexpected request'))
  for (const [ext, type] of Object.entries({
    glb: 'model/gltf-binary',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    weba: 'audio/webm',
  })) {
    const path = file('Test.' + ext.toUpperCase(), ext === 'glb' ? GLB : PNG)
    const result = await upload(['--dry-run', path], network)
    assert.equal(result.contentType, type)
    assert.equal(result.dryRun, true)
    assert.equal(result.tool, ext === 'glb' ? 'upload_model' : 'upload_media')
    assert.ok(!('data' in result || 'fileData' in result))
  }
  await assert.rejects(upload([file('no-key.jpg')], network), /VIRVI_API_KEY/)
  assert.equal(network.mock.callCount(), 0)
})

test('validates local paths, sizes, flags and model headers before opening a connection', async (t) => {
  const file = fixture(t)
  const path = file('x.glb', GLB)
  const invalidLength = Buffer.from(GLB)
  invalidLength.writeUInt32LE(5, 12)
  const media = file('m.png')
  const link = join(path, '..', 'symlink.glb')
  symlinkSync(path, link)
  const network = t.mock.fn(() => assert.fail('unexpected request'))
  for (const args of [
    [],
    [path, media],
    ['https://example.com/x.png'],
    ['file:///tmp/x.glb'],
    [link],
    [file('a.gltf')],
    [file('empty.png', '')],
    [file('bad.glb', PNG)],
    [file('misaligned.glb', invalidLength)],
    ['--unknown', path],
    [path, '--name', ' '],
    [path, '--name', 'X'.repeat(201)],
    [media, '--name', 'M'],
    [path, '--folder', 'invalid'],
    [path, '--scene', 'invalid'],
    [path, '--scene', SCENE, '--name', 'X'],
    [path, '--scene', SCENE, '--folder', FOLDER],
    [media, '--folder', FOLDER, '--folder', FOLDER],
  ])
    await assert.rejects(upload(args, network))
  for (const [ext, limit] of Object.entries({ glb: 50, mp4: 70, jpg: 10, mp3: 25 })) {
    const large = file('large.' + ext)
    truncateSync(large, limit * 1024 * 1024 + 1)
    await assert.rejects(upload([large], network), new RegExp(limit + ' MiB'))
  }
  assert.equal(network.mock.callCount(), 0)
})

test('uploads exactly one file with the selected account or scene tool and filters receipts', async (t) => {
  const file = fixture(t)
  const model = file('Set.GLB', GLB)
  const media = file('Poster.png')
  const artwork = { filename: 'Poster.png', contentType: 'image/png', data: PNG.toString('base64') }
  const asset = { filename: 'Set.GLB', contentType: 'model/gltf-binary' }
  const data = GLB.toString('base64')
  for (const [args, name, fields, ids] of [
    [[model], 'upload_model', { ...asset, name: 'Set', fileData: data }, { assetItemId: ID }],
    [
      [model, '--folder', FOLDER, '--name', 'Booth'],
      'upload_model',
      { ...asset, name: 'Booth', fileData: data, folderId: FOLDER },
      { assetItemId: ID },
    ],
    [
      [media, '--folder', FOLDER],
      'upload_media',
      { ...artwork, folderId: FOLDER },
      { mediaAssetId: ID },
    ],
    [
      ['--scene', SCENE, model],
      'upload_scene_file',
      { ...asset, data, sceneId: SCENE },
      { libraryItemId: ID, assetItemId: FOLDER },
    ],
    [
      [media, '--scene', SCENE],
      'upload_scene_file',
      { ...artwork, sceneId: SCENE },
      { libraryItemId: ID, mediaAssetId: FOLDER },
    ],
  ]) {
    const { fetch, calls } = mock((reply) =>
      reply({
        isError: false,
        structuredContent: {
          ...ids,
          fileData: data,
          url: 'https://untrusted.invalid/',
          token: TOKEN,
        },
      }),
    )
    const result = await upload(args, fetch)
    assert.deepEqual(
      calls.map((c) => c.method),
      ['initialize', 'notifications/initialized', 'tools/list', 'tools/call'],
    )
    assert.deepEqual(calls[3].params, { name, arguments: fields })
    const { fileData: _model, data: _media, ...safe } = fields
    assert.deepEqual(result, {
      dryRun: false,
      tool: name,
      ...safe,
      sizeBytes: _model || _media === data ? GLB.length : PNG.length,
      ...ids,
    })
  }
})

test('read-only or old servers never receive the bytes', async (t) => {
  const file = fixture(t)
  const { calls, fetch } = mock(() => assert.fail('write not authorized'), ['list_media'])
  await assert.rejects(upload([file('Art.png')], fetch), /upload_media unavailable/)
  assert.equal(calls.length, 3)
  assert.ok(!JSON.stringify(calls).includes(PNG.toString('base64')))
})

test('network, HTTP, RPC and tool errors do not leak bytes or credentials or repeat a write', async (t) => {
  const file = fixture(t)
  const echo = [PNG.toString('base64'), TOKEN, 'https://untrusted.invalid/']
  for (const failure of [
    () => {
      throw new Error(echo.join(' '))
    },
    () => Response.json(echo, { status: 429 }),
    () => Response.redirect(echo[2]),
    (_, id) => Response.json({ jsonrpc: '2.0', id, error: { message: echo.join(' ') } }),
    (reply) => reply({ isError: true, content: echo }),
    (reply) => reply({ structuredContent: { mediaAssetId: echo.join(' ') } }),
    () =>
      Response.json({
        jsonrpc: '2.0',
        id: 100,
        result: { structuredContent: { mediaAssetId: ID } },
      }),
  ]) {
    const { calls, fetch } = mock(failure)
    await assert.rejects(upload([file('safe.png')], fetch), (err) => {
      assert.match(err.message, /Check the destination library/)
      for (const value of echo) assert.ok(!err.message.includes(value))
      return true
    })
    assert.equal(calls.filter((c) => c.method === 'tools/call').length, 1)
  }
})
