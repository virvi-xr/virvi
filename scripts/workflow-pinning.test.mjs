import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const WORKFLOWS_DIR = new URL('../.github/workflows', import.meta.url).pathname
const SHA_PIN_RE = /^[^@\s]+@[0-9a-f]{40}$/

function listWorkflowFiles() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .sort()
}

test('every GitHub Action in .github/workflows is pinned to a 40-character commit SHA (LIV-258)', () => {
  const files = listWorkflowFiles()
  assert.ok(files.length > 0, 'Expected at least one GitHub Actions workflow file')

  const unpinned = []
  for (const file of files) {
    const lines = readFileSync(join(WORKFLOWS_DIR, file), 'utf8').split(/\r?\n/)
    lines.forEach((rawLine, idx) => {
      const stripped = rawLine.replace(/#.*$/, '').trim()
      const m = stripped.match(/^(?:-\s*)?uses:\s*(.+)$/)
      if (!m) return
      const ref = m[1].trim().replace(/^['"]|['"]$/g, '')
      // Local composite actions (`./...`) are exempt
      if (ref.startsWith('./')) return
      if (!SHA_PIN_RE.test(ref)) {
        unpinned.push(`${file}:${idx + 1} -> ${ref}`)
      }
    })
  }

  assert.deepEqual(
    unpinned,
    [],
    `Unpinned GitHub Actions found (pin every uses: to a 40-char commit SHA):\n${unpinned.join('\n')}`,
  )
})

test('every workflow declares explicit top-level permissions and job timeouts', () => {
  const files = listWorkflowFiles()
  for (const file of files) {
    const content = readFileSync(join(WORKFLOWS_DIR, file), 'utf8')
    assert.match(
      content,
      /^permissions:\s*(?:\n\s+\w+:|\{\})/m,
      `${file} must declare explicit top-level permissions:`,
    )
    const runsOnCount = (content.match(/^\s{4}runs-on:/gm) || []).length
    const timeoutCount = (content.match(/^\s{4}timeout-minutes:\s*\d+/gm) || []).length
    assert.ok(runsOnCount > 0, `${file} should declare at least one job`)
    assert.equal(
      timeoutCount,
      runsOnCount,
      `${file} has ${runsOnCount} job(s) but only ${timeoutCount} timeout-minutes declaration(s)`,
    )
  }
})

test('no workflow interpolates ${{ ... }} expressions directly inside run: shell blocks', () => {
  const files = listWorkflowFiles()
  const unsafe = []
  for (const file of files) {
    const lines = readFileSync(join(WORKFLOWS_DIR, file), 'utf8').split(/\r?\n/)
    let inRunBlock = false
    let runIndent = 0
    lines.forEach((line, idx) => {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) return
      const indent = line.length - line.trimStart().length
      if (inRunBlock && indent <= runIndent) {
        inRunBlock = false
      }
      const singleRun = line.match(/^(\s*)(?:-\s*)?run:\s*(.*)$/)
      if (singleRun) {
        const body = singleRun[2].trim()
        if (body === '|' || body === '>' || body === '|-' || body === '>-') {
          inRunBlock = true
          runIndent = singleRun[1].length
        } else if (body.includes('${{')) {
          unsafe.push(`${file}:${idx + 1} -> ${body}`)
        }
        return
      }
      if (inRunBlock && line.includes('${{')) {
        unsafe.push(`${file}:${idx + 1} -> ${trimmed}`)
      }
    })
  }
  assert.deepEqual(
    unsafe,
    [],
    `Found GitHub Actions expressions inside run: shell blocks (pass via env: instead):\n${unsafe.join('\n')}`,
  )
})

