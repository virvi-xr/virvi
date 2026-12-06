import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { extract, readZip, run, sha256, verify } from '../tools/virvi-recover/virvi-recover.mjs'

/** Build a minimal stored ZIP buffer with optional ZIP comment. */
function makeStoredZip(entries, comment = Buffer.alloc(0)) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    locals.push(local, data)

    const cd = Buffer.alloc(46 + nameBuf.length)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt32LE(data.length, 20)
    cd.writeUInt32LE(data.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    nameBuf.copy(cd, 46)
    centrals.push(cd)

    offset += local.length + data.length
  }
  const cdBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22 + comment.length)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(comment.length, 20)
  comment.copy(eocd, 22)
  return Buffer.concat([...locals, cdBuf, eocd])
}

test('verify rejects malformed, non-integer-version, missing-files, duplicate, and unsafe manifests', () => {
  for (const raw of ['null', '[]', '"str"']) {
    const res = verify(new Map([['manifest.json', Buffer.from(raw)]]))
    assert.ok(res.problems.length > 0 && /valid JSON object/.test(res.problems[0]))
  }

  for (const version of [0, -1, 1.5, '1', null]) {
    const m = JSON.stringify({ format: 'virvi-account-export', version, files: [] })
    const res = verify(new Map([['manifest.json', Buffer.from(m)]]))
    assert.ok(res.problems.some((p) => /no valid version/.test(p)), `version=${version}`)
  }

  const missingFiles = JSON.stringify({ format: 'virvi-account-export', version: 1 })
  assert.ok(verify(new Map([['manifest.json', Buffer.from(missingFiles)]])).problems.some((p) => /no files list/.test(p)))

  const data = Buffer.from('hello')
  const h = sha256(data)
  const dupManifest = JSON.stringify({
    format: 'virvi-account-export',
    version: 1,
    files: [
      { path: 'a.txt', bytes: data.length, sha256: h },
      { path: 'a.txt', bytes: data.length, sha256: h },
    ],
  })
  assert.ok(verify(new Map([['manifest.json', Buffer.from(dupManifest)], ['a.txt', data]])).problems.some((p) => /Duplicate/.test(p)))

  const unsafeManifest = JSON.stringify({
    format: 'virvi-account-export',
    version: 1,
    files: [{ path: '../escape.txt', bytes: 1, sha256: h }],
  })
  assert.ok(verify(new Map([['manifest.json', Buffer.from(unsafeManifest)]])).problems.some((p) => /Unsafe/.test(p)))
})

test('readZip ignores spoofed EOCD markers inside zip comments and rejects ZIP64 entry sentinels', () => {
  const spoofComment = Buffer.concat([Buffer.from('note '), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(20), Buffer.from('end')])
  const zipBuf = makeStoredZip([['a.txt', 'hello']], spoofComment)
  const files = readZip(zipBuf)
  assert.equal(files.get('a.txt').toString('utf8'), 'hello')

  // Corrupt central directory entry uncompressed size to 0xffffffff (ZIP64 sentinel)
  const z64 = makeStoredZip([['a.txt', 'hello']])
  const cdOff = z64.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  z64.writeUInt32LE(0xffffffff, cdOff + 24)
  assert.throws(() => readZip(z64), /ZIP64/)
})

test('extract refuses case collisions and file-vs-folder prefix collisions before writing anything', () => {
  const dir = mkdtempSync(join(tmpdir(), 'recover-sec-'))
  try {
    const dest1 = join(dir, 'case')
    assert.throws(
      () => extract(new Map([['A.txt', Buffer.from('1')], ['a.txt', Buffer.from('2')]]), dest1),
      /collides/,
    )
    assert.equal(existsSync(dest1), false)

    const dest2 = join(dir, 'prefix')
    assert.throws(
      () => extract(new Map([['a', Buffer.from('1')], ['a/b.txt', Buffer.from('2')]]), dest2),
      /conflicts with a folder/,
    )
    assert.equal(existsSync(dest2), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI verify handles invalid createdAt timestamp gracefully and rejects directories', () => {
  const dir = mkdtempSync(join(tmpdir(), 'recover-cli-'))
  try {
    const data = Buffer.from('{}')
    const manifest = Buffer.from(JSON.stringify({
      format: 'virvi-account-export',
      version: 1,
      createdAt: 'not-a-valid-date',
      files: [{ path: 'account.json', bytes: data.length, sha256: sha256(data) }],
    }))
    const zipPath = join(dir, 'export.zip')
    writeFileSync(zipPath, makeStoredZip([['manifest.json', manifest], ['account.json', data]]))
    const lines = []
    assert.equal(run(['verify', zipPath], (l) => lines.push(l)), 0)
    assert.match(lines[0], /OK: all 1 files match manifest\.json \(export made \?\)/)

    assert.throws(() => run(['verify', dir], () => {}), /not a regular file/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
