import type { FastifyInstance } from 'fastify'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { HYPERFY_APP_VERSION } from '@virvixr/shared'

const DCL = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/dcl')
const ITEM_DIR = join(DCL, 'creator-hub-item', 'virvi_manager')
const ITEM_NAME = 'virvi_manager'

/** The @virvixr/dcl release the item carries (package.json; the item's bundle is built from it). */
async function itemVersion(): Promise<string> {
  return (JSON.parse(await readFile(join(DCL, 'package.json'), 'utf8')) as { version: string }).version
}

let cached: Promise<{ version: string; zip: Buffer }> | null = null

/** The Virvi Manager item as a Creator Hub Custom Item zip (one folder), built once per process. */
function itemZip(): Promise<{ version: string; zip: Buffer }> {
  cached ??= (async () => {
    const files: Record<string, Uint8Array> = {}
    for (const entry of await readdir(ITEM_DIR, { withFileTypes: true })) {
      if (entry.isFile()) files[`${ITEM_NAME}/${entry.name}`] = new Uint8Array(await readFile(join(ITEM_DIR, entry.name)))
    }
    // A fixed date keeps the zip byte-identical between restarts of the same release
    return { version: await itemVersion(), zip: Buffer.from(zipSync(files, { mtime: new Date('2026-01-01T00:00:00Z') })) }
  })()
  cached.catch(() => { cached = null })
  return cached
}

/** virvi.io/downloads: the Virvi Manager item for Creator Hub, and what the page lists. Public. */
export default async function downloadRoutes(app: FastifyInstance) {
  const sendZip = async (reply: import('fastify').FastifyReply) => {
    const { version, zip } = await itemZip()
    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="virvi-manager-${version}.zip"`)
      .header('Cache-Control', 'public, max-age=300')
      .send(zip)
  }

  app.get('/api/downloads/virvi-manager.zip', async (_request, reply) => sendZip(reply))

  // Only the version this server ships: older zips aren't kept
  app.get<{ Params: { version: string } }>('/api/downloads/virvi-manager-:version.zip', async (request, reply) => {
    if (request.params.version !== (await itemVersion())) return reply.status(404).send({ error: 'not_found' })
    return sendZip(reply)
  })

  app.get('/api/downloads/info', async (_request, reply) => {
    return reply.header('Cache-Control', 'public, max-age=300').send({
      virviManager: { version: await itemVersion(), url: '/api/downloads/virvi-manager.zip' },
      hyperfyApp: { version: HYPERFY_APP_VERSION, url: '/api/hyperfy/app.hyp' },
    })
  })
}
