import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertSafeStorageKey, LocalStorage } from '../src/storage/index.js'
import { assertProductionSecrets } from '../src/config.js'

describe('LocalStorage path containment (LIV-258)', () => {
  const dirs: string[] = []
  const makeDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'virvi-storage-test-'))
    dirs.push(d)
    return d
  }

  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('writes and deletes valid nested keys inside basePath', async () => {
    const base = makeDir()
    const storage = new LocalStorage(base, 'https://example.com')
    const url = await storage.upload('u1/images/poster.png', Buffer.from('hello'), 'image/png')
    expect(url).toBe('https://example.com/uploads/u1/images/poster.png')
    expect(readFileSync(join(base, 'u1/images/poster.png'), 'utf8')).toBe('hello')
    await storage.delete('u1/images/poster.png')
    expect(existsSync(join(base, 'u1/images/poster.png'))).toBe(false)
  })

  it('rejects directory traversal, absolute paths, backslashes, empty segments, and control chars', async () => {
    const base = makeDir()
    const storage = new LocalStorage(base, 'https://example.com')
    for (const bad of [
      '../escape.txt',
      'a/../../escape.txt',
      '/etc/passwd',
      '',
      '.',
      'a/./b.png',
      'a//b.png',
      'a/',
      'a\\b.png',
      'a\0b.png',
      'a\nb.png',
      'a\rb.png',
    ]) {
      expect(() => assertSafeStorageKey(bad)).toThrow()
      await expect(storage.upload(bad, Buffer.from('x'), 'text/plain')).rejects.toThrow()
      await expect(storage.delete(bad)).rejects.toThrow()
      expect(() => storage.getPublicUrl(bad)).toThrow()
    }
  })

  it('refuses symlinked parent directories and symlinked target files inside basePath', async () => {
    const base = makeDir()
    const outside = makeDir()
    const outsideFile = join(outside, 'secret.txt')
    writeFileSync(outsideFile, 'do-not-overwrite')

    const storage = new LocalStorage(base, 'https://example.com')

    // Symlinked directory pointing outside basePath
    symlinkSync(outside, join(base, 'linked-dir'))
    await expect(storage.upload('linked-dir/secret.txt', Buffer.from('pwned'), 'text/plain')).rejects.toThrow(/symlink/i)
    await expect(storage.delete('linked-dir/secret.txt')).rejects.toThrow(/symlink/i)
    expect(readFileSync(outsideFile, 'utf8')).toBe('do-not-overwrite')

    // Symlinked target file pointing outside basePath
    mkdirSync(join(base, 'u1'), { recursive: true })
    symlinkSync(outsideFile, join(base, 'u1', 'link.txt'))
    await expect(storage.upload('u1/link.txt', Buffer.from('pwned'), 'text/plain')).rejects.toThrow(/symlink/i)
    await expect(storage.delete('u1/link.txt')).rejects.toThrow(/symlink/i)
    expect(readFileSync(outsideFile, 'utf8')).toBe('do-not-overwrite')
  })
})

describe('assertProductionSecrets fail-closed in scalable mode (LIV-258)', () => {
  it('throws on default JWT_SECRET in scalable mode even when NODE_ENV is unset', () => {
    expect(() =>
      assertProductionSecrets({ mode: 'scalable', nodeEnv: undefined, jwtSecret: 'dev-secret-change-me' }),
    ).toThrow(/JWT_SECRET/)
    expect(() =>
      assertProductionSecrets({ mode: 'scalable', nodeEnv: undefined, jwtSecret: '' }),
    ).toThrow(/JWT_SECRET/)
  })

  it('allows explicit JWT_SECRET in scalable mode and dev secret in single dev mode', () => {
    expect(() =>
      assertProductionSecrets({ mode: 'scalable', nodeEnv: undefined, jwtSecret: 'super-secret-prod-key' }),
    ).not.toThrow()
    expect(() =>
      assertProductionSecrets({ mode: 'single', nodeEnv: 'development', jwtSecret: 'dev-secret-change-me' }),
    ).not.toThrow()
  })
})
