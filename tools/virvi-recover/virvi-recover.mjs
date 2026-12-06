#!/usr/bin/env node
// virvi-recover: check and read a Virvi export without Virvi (LIV-250).
//
// One file, no dependencies, Node 18 or later. It never goes online: it reads the zip that Virvi's
// "Export your data" gives you (Settings on virvi.io, or any Virvi server), checks every file against
// the export's SHA-256 manifest, and shows what's in it.
//
//   node virvi-recover.mjs verify  <export.zip>              check every file against manifest.json
//   node virvi-recover.mjs summary <export.zip>              the account, scenes, events and BEATs in it
//   node virvi-recover.mjs events  <export.zip>              each event, its times and scenes
//   node virvi-recover.mjs attendance <export.zip> [beat]    each BEAT's claimants (all BEATs, or one by id or name)
//   node virvi-recover.mjs extract <export.zip> <folder>     unpack it, after checking it
//   node virvi-recover.mjs version                          this tool's version
//
// Exit codes: 0 fine, 1 the export failed a check, 2 wrong use or unreadable file.
//
// SPDX-License-Identifier: GPL-3.0-only. Copyright Livication LLC. Source: https://github.com/virvi-xr/virvi

import { readFileSync, mkdirSync, writeFileSync, existsSync, lstatSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** This tool's release (GitHub release virvi-recover-v<version>); bump it with every change. */
export const TOOL_VERSION = '1.1.2'
export const FORMAT = 'virvi-account-export'
export const KNOWN_VERSION = 1
export const MAX_ZIP_ENTRIES = 10_000
export const MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024

export class RecoverError extends Error {
  constructor(message, exitCode = 2) { super(message); this.exitCode = exitCode }
}

/** True only for a clean relative path with no traversal, drive letter, backslash or control character. */
export function isSafeEntryPath(name) {
  if (typeof name !== 'string' || !name || /[\x00-\x1f\x7f\\]/.test(name)) return false
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return false
  return !name.split('/').some((p) => p === '' || p === '.' || p === '..')
}

/** The zip's files, path to bytes. Stored and deflated entries; not ZIP64 or encrypted ones. */
export function readZip(buf, { maxEntries = MAX_ZIP_ENTRIES, maxBytes = MAX_UNCOMPRESSED_BYTES } = {}) {
  if (buf.length < 22) throw new RecoverError("That isn't a zip file.")
  // The end of central directory record: the last PK\x05\x06 whose comment reaches the end of the file
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new RecoverError("That isn't a zip file.")
  const count = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  let p = buf.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdSize === 0xffffffff || p === 0xffffffff) throw new RecoverError('That zip is in ZIP64 form, which this tool does not read. Unzip it with your computer and zip it again.')
  if (p + cdSize > eocd) throw new RecoverError('The zip is damaged: its file list is broken.')
  if (count > maxEntries) throw new RecoverError(`That zip has more than ${maxEntries} entries, which this tool refuses to read.`, 1)
  const files = new Map()
  let totalBytes = 0
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new RecoverError('The zip is damaged: its file list is broken.')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const compressed = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    if (compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) {
      throw new RecoverError('That zip is in ZIP64 form, which this tool does not read. Unzip it with your computer and zip it again.')
    }
    if (p + 46 + nameLen + extraLen + commentLen > buf.length) throw new RecoverError('The zip is damaged: its file list is broken.')
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    p += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue // a folder
    if (files.has(name)) throw new RecoverError(`The zip lists ${name} more than once.`, 1)
    if (flags & 1) throw new RecoverError(`${name} is encrypted, which this tool does not read.`)
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new RecoverError(`The zip is damaged at ${name}.`)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    if (start > buf.length || start + compressed > buf.length) throw new RecoverError(`The zip is damaged at ${name}.`)
    if (size > maxBytes - totalBytes) throw new RecoverError(`The zip exceeds this tool's ${maxBytes}-byte uncompressed limit.`, 1)
    const raw = buf.subarray(start, start + compressed)
    let bytes
    if (method === 0) bytes = raw
    else if (method === 8) {
      try {
        bytes = inflateRawSync(raw, { maxOutputLength: maxBytes - totalBytes })
      } catch (err) {
        if (err && err.code === 'ERR_BUFFER_TOO_LARGE') throw new RecoverError(`The zip exceeds this tool's ${maxBytes}-byte uncompressed limit.`, 1)
        throw new RecoverError(`The zip is damaged at ${name}.`)
      }
    } else throw new RecoverError(`${name} uses a compression this tool does not read (method ${method}).`)
    if (bytes.length !== size) throw new RecoverError(`The zip is damaged at ${name}: it isn't the size the zip says.`)
    totalBytes += bytes.length
    files.set(name, bytes)
  }
  return files
}

export const sha256 = (b) => createHash('sha256').update(b).digest('hex')

/** Checks every file against manifest.json: problems (empty when the export is whole), and the manifest. */
export function verify(files) {
  const problems = []
  const m = files.get('manifest.json')
  if (!m) return { problems: ["There's no manifest.json: this isn't a Virvi export, or it was unzipped and zipped without it."], manifest: null }
  let manifest
  try { manifest = JSON.parse(m.toString('utf8')) } catch { return { problems: ["manifest.json isn't readable."], manifest: null } }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { problems: ["manifest.json isn't a valid JSON object."], manifest: null }
  }
  if (manifest.format !== FORMAT) problems.push(`manifest.json says it's "${manifest.format}", not a Virvi account export.`)
  if (!Number.isInteger(manifest.version) || manifest.version < 1) problems.push('manifest.json has no valid version.')
  else if (manifest.version > KNOWN_VERSION) problems.push(`This export is version ${manifest.version}; this tool knows version ${KNOWN_VERSION}. Get the newest tool.`)
  if (!Array.isArray(manifest.files)) {
    problems.push('manifest.json has no files list.')
    return { problems, manifest }
  }
  const listed = new Set()
  for (const f of manifest.files) {
    if (!f || typeof f !== 'object' || typeof f.path !== 'string') {
      problems.push('manifest.json contains an invalid file entry.')
      continue
    }
    if (!isSafeEntryPath(f.path) || f.path === 'manifest.json') {
      problems.push(`Unsafe manifest entry path: ${f.path}`)
      continue
    }
    if (listed.has(f.path)) {
      problems.push(`Duplicate manifest entry: ${f.path}`)
      continue
    }
    listed.add(f.path)
    const b = files.get(f.path)
    if (!b) { problems.push(`Missing: ${f.path}`); continue }
    if (!Number.isInteger(f.bytes) || f.bytes < 0 || b.length !== f.bytes) {
      problems.push(`Wrong size: ${f.path} (${b.length} bytes, the manifest says ${f.bytes})`)
    } else if (typeof f.sha256 !== 'string' || sha256(b) !== f.sha256) {
      problems.push(`Changed or damaged: ${f.path} (its SHA-256 doesn't match)`)
    }
  }
  for (const path of files.keys()) if (path !== 'manifest.json' && !listed.has(path)) problems.push(`Not in the manifest (added later?): ${path}`)
  return { problems, manifest }
}

const json = (files, path, fallback) => {
  const b = files.get(path)
  if (!b) return fallback
  try { return JSON.parse(b.toString('utf8')) } catch { throw new RecoverError(`${path} isn't readable.`, 1) }
}

/** RFC 4180 CSV into rows of objects by header. */
export function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const [head, ...body] = rows
  return (body ?? []).filter((r) => r.length > 1 || r[0]).map((r) => Object.fromEntries((head ?? []).map((h, i) => [h, r[i] ?? ''])))
}

/** What's in the export, for the summary. */
export function summarize(files) {
  const account = json(files, 'account.json', {})
  const manifest = json(files, 'manifest.json', {})
  const scenes = [...files.keys()].filter((p) => /^scenes\/[^/]+\/scene\.json$/.test(p)).map((p) => json(files, p, {}))
  const events = json(files, 'events.json', [])
  const beats = json(files, 'beats.json', [])
  return {
    createdAt: manifest.createdAt ?? null,
    account: { id: account.id ?? manifest.accountId ?? null, name: account.displayName ?? null, email: account.email ?? null, signIn: (account.signIn ?? []).map((m) => `${m.type}: ${m.identifier}`) },
    scenes: scenes.map((d) => ({
      id: d.scene?.id, name: d.scene?.name,
      presets: (d.presets ?? []).length,
      items: (d.presets ?? []).reduce((n, p) => n + (p.elements ?? []).length, 0),
      rules: (d.presets ?? []).reduce((n, p) => n + (p.rules ?? []).length, 0),
      codeVersions: (d.code ?? []).length,
      decentraland: (d.decentraland ?? []).map((x) => x.worldName ?? (x.parcels ?? []).join(' ')),
    })),
    events: events.length,
    beats: beats.map((b) => ({ id: b.id, name: b.name, claimants: attendanceOf(files, b.id).length })),
    giveaways: json(files, 'giveaways.json', []).length,
    media: json(files, 'media.json', []).length,
  }
}

/** When no Virvi server was watching the BEAT's attendance (exports from LIV-252 on; older ones have none). */
export function gapsOf(files, beatId) {
  const b = files.get(`beats/${beatId}/tracking-gaps.csv`)
  return b ? parseCsv(b.toString('utf8')) : []
}

export function attendanceOf(files, beatId) {
  const b = files.get(`beats/${beatId}/attendance.csv`)
  return b ? parseCsv(b.toString('utf8')) : []
}

function lstatOrNull(p) {
  try { return lstatSync(p) } catch (e) { if (e && e.code === 'ENOENT') return null; throw e }
}

/** Unpacks into `dir`, refusing any unsafe path, escape outside `dir`, or symlink traversal. */
export function extract(files, dir) {
  const root = resolve(dir)
  const rootStat = lstatOrNull(root)
  if (rootStat && (rootStat.isSymbolicLink() || !rootStat.isDirectory())) {
    throw new RecoverError(`Refusing ${dir}: destination folder is not a real directory.`, 1)
  }
  const plan = []
  const seenLower = new Set()
  const parentDirs = new Set()
  for (const [path, bytes] of files) {
    if (!isSafeEntryPath(path)) throw new RecoverError(`Refusing ${path}: it would land outside ${root}.`, 1)
    const lower = path.toLowerCase()
    if (seenLower.has(lower)) throw new RecoverError(`Refusing ${path}: collides with another file name.`, 1)
    seenLower.add(lower)
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) parentDirs.add(parts.slice(0, i).join('/').toLowerCase())
    const to = resolve(root, path)
    if (!to.startsWith(root + sep)) throw new RecoverError(`Refusing ${path}: it would land outside ${root}.`, 1)
    plan.push([path, to, bytes])
  }
  for (const [path] of plan) {
    if (parentDirs.has(path.toLowerCase())) {
      throw new RecoverError(`Refusing ${path}: conflicts with a folder of the same name.`, 1)
    }
  }
  for (const [path, to, bytes] of plan) {
    const parts = path.split('/')
    let cur = root
    for (let i = 0; i < parts.length - 1; i++) {
      cur = resolve(cur, parts[i])
      const st = lstatOrNull(cur)
      if (st && (st.isSymbolicLink() || !st.isDirectory())) {
        throw new RecoverError(`Refusing ${path}: existing path inside ${root} is not a real folder.`, 1)
      }
    }
    const targetStat = lstatOrNull(to)
    if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
      throw new RecoverError(`Refusing ${path}: existing target inside ${root} is not a regular file.`, 1)
    }
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, bytes)
  }
  return files.size
}

// ── The command line ──

const fmt = (iso) => {
  if (!iso) return '?'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '?' : d.toISOString().replace('T', ' ').replace(/:\d\d\.\d{3}Z$/, ' UTC')
}

function load(path) {
  if (!path) throw new RecoverError('Name the export zip, for example: node virvi-recover.mjs verify virvi-export.zip')
  if (!existsSync(path)) throw new RecoverError(`There's no file at ${path}.`)
  const st = statSync(path)
  if (!st.isFile()) throw new RecoverError(`${path} is not a regular file.`)
  if (st.size > MAX_UNCOMPRESSED_BYTES) throw new RecoverError(`That zip exceeds this tool's ${MAX_UNCOMPRESSED_BYTES}-byte limit.`, 1)
  return readZip(readFileSync(path))
}

function checked(files, out) {
  const { problems } = verify(files)
  if (problems.length) {
    out(`This export failed its checks (${problems.length} problem${problems.length === 1 ? '' : 's'}):`)
    for (const p of problems) out(`  - ${p}`)
    throw new RecoverError('Not continuing with an export that failed its checks.', 1)
  }
}

export function run(argv, out = console.log) {
  const [cmd, path, arg] = argv
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    out(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(0, 15).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'))
    return 0
  }
  if (cmd === 'version' || cmd === '--version') { out(`virvi-recover ${TOOL_VERSION} (reads Virvi exports up to version ${KNOWN_VERSION})`); return 0 }
  if (cmd === 'verify') {
    const files = load(path)
    const { problems, manifest } = verify(files)
    if (problems.length) {
      out(`FAILED: ${problems.length} problem${problems.length === 1 ? '' : 's'}`)
      for (const p of problems) out(`  - ${p}`)
      return 1
    }
    out(`OK: all ${manifest.files.length} files match manifest.json (export made ${fmt(manifest.createdAt)}).`)
    return 0
  }
  if (cmd === 'summary') {
    const files = load(path)
    checked(files, out)
    const s = summarize(files)
    out(`Virvi export made ${fmt(s.createdAt)}`)
    out(`Account: ${s.account.name ?? '(no name)'}${s.account.email ? ` <${s.account.email}>` : ''} (${s.account.id})`)
    for (const m of s.account.signIn) out(`  signs in with ${m}`)
    out(`Scenes: ${s.scenes.length}`)
    for (const sc of s.scenes) out(`  ${sc.name} (${sc.id}): ${sc.presets} presets, ${sc.items} items, ${sc.rules} rules, ${sc.codeVersions} code versions${sc.decentraland.length ? `; Decentraland: ${sc.decentraland.join(', ')}` : ''}`)
    out(`Events: ${s.events}`)
    out(`BEATs issued: ${s.beats.length}`)
    for (const b of s.beats) out(`  ${b.name} (${b.id}): ${b.claimants} claimants`)
    out(`Giveaways: ${s.giveaways}`)
    out(`Uploaded files listed: ${s.media} (addresses in assets.csv)`)
    return 0
  }
  if (cmd === 'events') {
    const files = load(path)
    checked(files, out)
    const events = json(files, 'events.json', [])
    if (!events.length) out('No events in this export.')
    for (const e of events) out(`${fmt(e.startTime)} to ${fmt(e.endTime)}${e.timezone ? ` (${e.timezone})` : ''}  ${e.name}  [${(e.sceneIds ?? []).length} scene${(e.sceneIds ?? []).length === 1 ? '' : 's'}]`)
    return 0
  }
  if (cmd === 'attendance') {
    const files = load(path)
    checked(files, out)
    const beats = json(files, 'beats.json', []).filter((b) => !arg || b.id === arg || String(b.name).toLowerCase() === String(arg).toLowerCase())
    if (!beats.length) { out(arg ? `No BEAT "${arg}" in this export.` : 'No BEATs in this export.'); return arg ? 1 : 0 }
    for (const b of beats) {
      const rows = attendanceOf(files, b.id)
      const minted = rows.filter((r) => r.status === 'minted').length
      out(`${b.name} (${b.id}): ${rows.length} claimants, ${minted} minted`)
      const gaps = gapsOf(files, b.id)
      if (gaps.length) {
        out(`  Attendance tracking was interrupted ${gaps.length} time${gaps.length === 1 ? '' : 's'}; time may be short across:`)
        for (const g of gaps) out(`    ${fmt(g.startedAt)} to ${fmt(g.endedAt)}`)
      }
      for (const r of rows) out(`  ${r.wallet || '(no wallet yet)'}  ${r.displayName || ''}  ${r.status}${r.mintTx ? `  tx ${r.mintTx}` : ''}${Number(r.secondsBridged) > 0 ? `  (${Math.round(Number(r.secondsBridged) / 60)} min carried across an outage)` : ''}`)
    }
    return 0
  }
  if (cmd === 'extract') {
    if (!arg) throw new RecoverError('Name a folder to unpack into, for example: node virvi-recover.mjs extract virvi-export.zip my-export')
    const files = load(path)
    checked(files, out)
    out(`Unpacked ${extract(files, arg)} files into ${resolve(arg)}`)
    return 0
  }
  throw new RecoverError(`Unknown command "${cmd}". Try: verify, summary, events, attendance, extract.`)
}

// Run when called directly (not when a test imports it)
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = run(process.argv.slice(2))
  } catch (e) {
    console.error(e instanceof RecoverError ? e.message : `Unexpected problem: ${e?.message ?? e}`)
    process.exitCode = e instanceof RecoverError ? e.exitCode : 2
  }
}
