import assert from 'node:assert/strict'
import test from 'node:test'
import {
  extractAllowedFiles,
  MAX_B64_CHARS,
  readBoundedJson,
  validatePreviewUrl,
} from './entrypoint.mjs'

test('validatePreviewUrl accepts http and https URLs without credentials', () => {
  assert.equal(validatePreviewUrl('https://api.virvi.io/api/preview/123'), 'https://api.virvi.io/api/preview/123')
  assert.equal(validatePreviewUrl('http://127.0.0.1:4000/preview'), 'http://127.0.0.1:4000/preview')
})

test('validatePreviewUrl rejects unsafe protocols, credentials, and control chars', () => {
  for (const bad of [
    '',
    'file:///etc/passwd',
    'ftp://example.com/scene',
    'https://user:pass@api.virvi.io/preview',
    'https://api.virvi.io/preview\r\nX-Injected: 1',
    'not a url',
  ]) {
    assert.throws(() => validatePreviewUrl(bad))
  }
})

test('readBoundedJson parses bounded responses and rejects oversized content-length or stream', async () => {
  const okRes = new Response(JSON.stringify({ files: { 'scene.json': 'e30=' } }))
  const parsed = await readBoundedJson(okRes, 1024)
  assert.deepEqual(parsed, { files: { 'scene.json': 'e30=' } })

  const bigHeaderRes = new Response('{"files":{}}', { headers: { 'content-length': '2048' } })
  await assert.rejects(() => readBoundedJson(bigHeaderRes, 1024), /exceeds 1024 bytes/)

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(600))
      controller.enqueue(new Uint8Array(600))
      controller.close()
    },
  })
  const bigStreamRes = new Response(stream)
  await assert.rejects(() => readBoundedJson(bigStreamRes, 1024), /exceeds 1024 bytes/)
})

test('extractAllowedFiles keeps only allowed scene paths and skips traversal or oversized entries', () => {
  const files = extractAllowedFiles({
    files: {
      'scene.json': Buffer.from('{"main":"bin/index.js"}').toString('base64'),
      'bin/index.js': Buffer.from('console.log(1)').toString('base64'),
      '../etc/passwd': Buffer.from('root').toString('base64'),
      'package.json': Buffer.from('{}').toString('base64'),
      __proto__: Buffer.from('bad').toString('base64'),
    },
  })
  assert.deepEqual([...files.keys()].sort(), ['bin/index.js', 'scene.json'])
  assert.equal(files.get('scene.json').toString('utf8'), '{"main":"bin/index.js"}')

  const oversized = extractAllowedFiles({
    files: { 'bin/index.js': 'A'.repeat(MAX_B64_CHARS + 1) },
  })
  assert.equal(oversized.size, 0)

  assert.throws(() => extractAllowedFiles(null), /JSON object/)
  assert.throws(() => extractAllowedFiles({ files: [] }), /files map/)
})
