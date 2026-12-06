import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { buildManifest, MANIFEST_NAME } from './release-manifest.mjs'
import { assertSafeGitRef, pushCommits, validateWebhookUrl } from './release-notes.mjs'

const SCRIPTS_DIR = resolve(import.meta.dirname)
const VERIFY_SCRIPT = join(SCRIPTS_DIR, 'verify-release.sh')

test('release-manifest hashes nested files, skips manifest itself, and rejects symlinks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rel-manifest-'))
  try {
    mkdirSync(join(dir, 'sub'), { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<h1>hi</h1>')
    writeFileSync(join(dir, 'sub/app.js'), 'console.log(1)')
    writeFileSync(join(dir, MANIFEST_NAME), '{"files":{}}')
    const m = buildManifest(dir)
    assert.deepEqual(Object.keys(m.files), ['index.html', 'sub/app.js'])
    assert.equal(Object.getPrototypeOf(m.files), null)

    const outside = mkdtempSync(join(tmpdir(), 'rel-outside-'))
    try {
      writeFileSync(join(outside, 'secret.txt'), 'secret')
      symlinkSync(join(outside, 'secret.txt'), join(dir, 'leak.txt'))
      assert.throws(() => buildManifest(dir), /Refusing symlink/)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('release-notes rejects flag-like git refs and unsafe webhook URLs', () => {
  assert.equal(assertSafeGitRef('feat/virvi-proof-v2-pq'), 'feat/virvi-proof-v2-pq')
  for (const bad of ['', '--output=/tmp/pwn', '-n', 'HEAD..main', 'abc;rm -rf /', 'abc\ndef']) {
    assert.throws(() => assertSafeGitRef(bad))
  }
  assert.throws(() => pushCommits('--output=/tmp/pwn', 'HEAD', process.cwd()), /Invalid git before/)
  assert.throws(() => pushCommits(null, '--all', process.cwd()), /Invalid git after/)

  assert.equal(
    validateWebhookUrl('https://discord.com/api/webhooks/123/abc?thread_id=9'),
    'https://discord.com/api/webhooks/123/abc?thread_id=9&wait=true',
  )
  for (const bad of [
    '',
    'http://discord.com/api/webhooks/123/abc',
    'https://user:pass@discord.com/api/webhooks/123/abc',
    'https://discord.com/api/webhooks/123/abc\r\nX-Test: 1',
    'not-a-url',
  ]) {
    assert.throws(() => validateWebhookUrl(bad))
  }
})

test('verify-release.sh has valid bash syntax and rejects untrusted server injections', async () => {
  execFileSync('bash', ['-n', VERIFY_SCRIPT])

  const binDir = mkdtempSync(join(tmpdir(), 'verify-stubs-'))
  const marker = join(binDir, 'docker-called')
  // Stub gh, docker, and git so negative security checks run offline and assert docker/git are never reached
  writeFileSync(join(binDir, 'gh'), '#!/usr/bin/env bash\nexit 0\n')
  writeFileSync(join(binDir, 'docker'), `#!/usr/bin/env bash\ntouch "${marker}"\nexit 0\n`)
  writeFileSync(join(binDir, 'git'), `#!/usr/bin/env bash\ntouch "${marker}"\nexit 0\n`)
  chmodSync(join(binDir, 'gh'), 0o755)
  chmodSync(join(binDir, 'docker'), 0o755)
  chmodSync(join(binDir, 'git'), 0o755)

  let payload = {}
  const server = http.createServer((req, res) => {
    if (req.url === '/api/transparency') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  const validSha = 'a'.repeat(40)
  const otherSha = 'b'.repeat(40)

  const runVerify = (extraEnv = {}) =>
    new Promise((resolveRun, rejectRun) => {
      const child = spawn('bash', [VERIFY_SCRIPT], {
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          API: baseUrl,
          WEB: baseUrl,
          REPO: 'virvi-xr/virvi',
          ...extraEnv,
        },
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => { stdout += d })
      child.stderr.on('data', (d) => { stderr += d })
      child.on('error', rejectRun)
      child.on('close', (status) => resolveRun({ status, stdout, stderr }))
    })

  try {
    // 1. Invalid REPO is rejected
    const badRepo = await runVerify({ REPO: 'virvi-xr/virvi;evil' })
    assert.notEqual(badRepo.status, 0)
    assert.match(badRepo.stdout + badRepo.stderr, /invalid REPO/)

    // 2. Non-SHA commit (option injection) is rejected before git/docker
    payload = { commit: '--orphan', image: `ghcr.io/virvi-xr/virvi:${validSha}`, verified: true, buildArgs: {} }
    const badCommit = await runVerify()
    assert.notEqual(badCommit.status, 0)
    assert.match(badCommit.stdout + badCommit.stderr, /invalid commit SHA/)

    // 3. Mismatched image tag vs commit is rejected
    payload = { commit: validSha, image: `ghcr.io/virvi-xr/virvi:${otherSha}`, verified: true, buildArgs: {} }
    const badImage = await runVerify()
    assert.notEqual(badImage.status, 0)
    assert.match(badImage.stdout + badImage.stderr, /does not match reported commit/)

    // 4. Disallowed Docker buildArg (HTTP_PROXY MITM injection) aborts before git/docker
    payload = {
      commit: validSha,
      image: `ghcr.io/virvi-xr/virvi:${validSha}`,
      verified: true,
      buildArgs: { HTTP_PROXY: 'http://attacker.example:8080' },
    }
    const badArg = await runVerify()
    assert.notEqual(badArg.status, 0)
    assert.match(badArg.stdout + badArg.stderr, /disallowed buildArg key HTTP_PROXY/)

    // Confirm stubbed git/docker were never invoked in any of the attacks
    assert.equal(existsSync(marker), false)
  } finally {
    server.close()
    rmSync(binDir, { recursive: true, force: true })
  }
})
