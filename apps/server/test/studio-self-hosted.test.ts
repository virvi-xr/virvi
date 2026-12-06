import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { studioDesigns, studioEntitlements, studioJobs } from '../src/db/schema.js'
import { config, studioFreeFor, studioOn } from '../src/config.js'
import { DOCKER_LABEL, DockerWorkers, flyState, type DockerCall } from '../src/studio/docker-workers.js'
import { ensureWorker, destroyWorker, setMachineDeps } from '../src/studio/machines.js'
import { setStripe } from '../src/integrations/stripe.js'
import { memoryStudioStore, setStudioStore } from '../src/studio/store.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'
import { addRevision, createDesign, fakeStripe } from './helpers/studio.js'

/** A fake Docker Engine API: containers by id, and every call made. */
function fakeDocker() {
  const containers = new Map<string, { status: string; image: string; body: any; name: string }>()
  const calls: Array<{ method: string; path: string; body?: any }> = []
  let n = 0
  const call: DockerCall = async (method, path, body) => {
    calls.push({ method, path, body })
    const id = decodeURIComponent(path.split('/')[2]?.split('?')[0] ?? '')
    if (method === 'GET' && path.startsWith('/containers/json')) {
      return { status: 200, json: [...containers.values()].filter((c) => c.status === 'running').map(() => ({})) }
    }
    if (method === 'POST' && path.startsWith('/containers/create')) {
      const cid = `c${++n}`
      containers.set(cid, { status: 'created', image: body.Image, body, name: new URL(`http://x${path}`).searchParams.get('name') ?? '' })
      return { status: 201, json: { Id: cid } }
    }
    const c = containers.get(id)
    if (!c) return { status: 404, json: { message: 'No such container' } }
    if (method === 'POST' && path.endsWith('/start')) {
      if (c.status === 'running') return { status: 304, json: null }
      c.status = 'running'
      return { status: 204, json: null }
    }
    if (method === 'GET') return { status: 200, json: { State: { Status: c.status }, Config: { Image: c.image } } }
    if (method === 'DELETE') { containers.delete(id); return { status: 204, json: null } }
    return { status: 400, json: { message: 'unexpected' } }
  }
  return { call, containers, calls }
}

/** LIV-157: the Design Studio on a self-hosted server: Docker workers, a free finalize, and when it switches on. */
describe('self-hosted Design Studio', () => {
  const saved = { ...config }
  afterAll(() => {
    for (const k of ['studioEnabled', 'studioWorkerImage', 'studioFree', 'studioDockerMax', 'studioWorkerApiUrl', 'stripeSecretKey', 'studioDockerNetwork'] as const) (config as any)[k] = (saved as any)[k]
    setMachineDeps(null)
    setStripe(null)
    setStudioStore(null)
  })

  it('runs off virvi.io only with an image, storage and Docker or hand-run workers; is free only off virvi.io', () => {
    expect(studioOn('cloud', 'img', 's3://x')).toBe(true)
    expect(studioOn('single', 'img', 'file:///data', 'docker')).toBe(true)
    expect(studioOn('single', 'img', 'file:///data', 'external')).toBe(true)
    expect(studioOn('single', 'img', 'file:///data')).toBe(false) // Fly is virvi.io's
    expect(studioOn('single', undefined, 'file:///data', 'docker')).toBe(false)
    expect(studioOn('scalable', 'img', undefined, 'docker')).toBe(false)
    expect(studioFreeFor('single', 'docker')).toBe(true)
    expect(studioFreeFor('scalable', 'external')).toBe(true)
    expect(studioFreeFor('cloud', 'docker')).toBe(false) // never on virvi.io
    expect(studioFreeFor('single', 'fly')).toBe(false)
  })

  it('maps Docker states to the ones the worker logic reads', () => {
    expect(['running', 'created', 'restarting', 'paused', 'exited', 'removing', 'dead', 'what'].map(flyState))
      .toEqual(['started', 'created', 'starting', 'suspended', 'stopped', 'destroying', 'failed', null])
  })

  describe('Docker workers', () => {
    const savedKeys = { a: process.env.ANTHROPIC_API_KEY, o: process.env.OPENAI_API_KEY }
    beforeEach(async () => {
      await resetDb()
      ;(config as any).studioEnabled = true
      ;(config as any).studioWorkerImage = 'ghcr.io/example/studio-worker:1'
      ;(config as any).studioDockerMax = 1
      ;(config as any).studioWorkerApiUrl = 'http://virvi:3010'
      ;(config as any).studioDockerNetwork = 'virvi_default'
      process.env.ANTHROPIC_API_KEY = 'sk-ant-instance-owner'
      delete process.env.OPENAI_API_KEY
    })
    afterEach(() => {
      process.env.ANTHROPIC_API_KEY = savedKeys.a
      if (savedKeys.o) process.env.OPENAI_API_KEY = savedKeys.o
    })

    it('makes one container per design with the firewall capability, the owner\'s agent keys and the network, then reuses it', async () => {
      const docker = fakeDocker()
      setMachineDeps({ fly: new DockerWorkers(docker.call) as never })
      const u = await createUser()
      const d = await createDesign(u)
      expect(await ensureWorker(d.id)).toBe('created')
      const [c] = [...docker.containers.values()]
      expect(c.status).toBe('running')
      expect(c.name).toBe(`virvi-design-${d.id}`)
      expect(c.body.HostConfig).toMatchObject({ CapAdd: ['NET_ADMIN'], NanoCpus: 4e9, Memory: 8 * 1024 ** 3, MemorySwap: 8 * 1024 ** 3, PidsLimit: 512, RestartPolicy: { Name: 'no' }, NetworkMode: 'virvi_default' })
      expect(c.body.Labels).toEqual({ [DOCKER_LABEL]: '1' })
      expect(c.body.Env).toEqual(expect.arrayContaining(['VIRVI_API_URL=http://virvi:3010', `STUDIO_DESIGN_ID=${d.id}`, 'ANTHROPIC_API_KEY=sk-ant-instance-owner']))
      expect(c.body.Env.some((e: string) => e.startsWith('OPENAI_API_KEY='))).toBe(false) // only keys the owner set
      expect(c.body.Env.some((e: string) => e.startsWith('STUDIO_WORKER_TOKEN='))).toBe(true)
      // Running: left alone. Stopped (the worker exited when idle): started again, not remade
      expect(await ensureWorker(d.id)).toBe('running')
      const [id] = [...docker.containers.keys()]
      docker.containers.get(id)!.status = 'exited'
      expect(await ensureWorker(d.id)).toBe('started')
      expect(docker.containers.size).toBe(1)
      // A new image: a stopped container on the old one is replaced
      docker.containers.get(id)!.status = 'exited'
      ;(config as any).studioWorkerImage = 'ghcr.io/example/studio-worker:2'
      expect(await ensureWorker(d.id)).toBe('created')
      expect([...docker.containers.values()].map((x) => x.image)).toEqual(['ghcr.io/example/studio-worker:2'])
      await destroyWorker(d.id)
      expect(docker.containers.size).toBe(0)
      const [row] = await db.select().from(studioDesigns).where(eq(studioDesigns.id, d.id))
      expect(row.machineId).toBeNull()
    })

    it('waits for a free slot past the cap, saying so', async () => {
      const docker = fakeDocker()
      setMachineDeps({ fly: new DockerWorkers(docker.call) as never })
      const u = await createUser()
      await ensureWorker((await createDesign(u)).id)
      await expect(ensureWorker((await createDesign(u)).id)).rejects.toThrow(/All 1 studio workers are busy/)
      expect(docker.containers.size).toBe(1)
    })

    it('deletes a newly created container if starting it fails so the name is not wedged', async () => {
      const docker = fakeDocker()
      const flakyCall: DockerCall = async (method, path, body) => {
        if (method === 'POST' && path.endsWith('/start')) return { status: 500, json: { message: 'boom' } }
        return docker.call(method, path, body)
      }
      setMachineDeps({ fly: new DockerWorkers(flakyCall) as never })
      const u = await createUser()
      await expect(ensureWorker((await createDesign(u)).id)).rejects.toThrow(/boom/)
      expect(docker.containers.size).toBe(0)
    })
  })

  it('finalizes free for everyone: granted at once, no Stripe, labelled free on this server', async () => {
    await resetDb()
    ;(config as any).studioEnabled = true
    ;(config as any).studioFree = true
    ;(config as any).stripeSecretKey = '' // a self-hosted server has no Stripe
    const stripe = fakeStripe()
    setStripe(stripe)
    setStudioStore(memoryStudioStore())
    setMachineDeps({ fly: new DockerWorkers(fakeDocker().call) as never })
    const app = await testApp()
    try {
      const u = await createUser({ role: 'creator' })
      const d = await createDesign(u)
      await addRevision(d, 'hat')
      const as = { authorization: `Bearer ${tokenFor(u)}` }
      const quote = (await app.inject({ method: 'GET', url: `/api/studio/designs/${d.id}/finalize`, headers: as })).json()
      expect(quote).toMatchObject({ totalCents: 0, lines: [{ category: 'hat', admin: true, selfHosted: true }] })
      const res = await app.inject({ method: 'POST', url: `/api/studio/designs/${d.id}/finalize`, headers: as, payload: { method: 'card' } })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ granted: true })
      expect(stripe.calls.sessions).toHaveLength(0)
      const [ent] = await db.select().from(studioEntitlements)
      expect(ent).toMatchObject({ category: 'hat', amountCents: 0, status: 'packaging' })
      expect(await db.select().from(studioJobs).where(eq(studioJobs.type, 'finalize'))).toHaveLength(1)
    } finally {
      ;(config as any).studioFree = false
      await app.close()
    }
  })
})

describe('self-hosted prompt allowance', () => {
  it("is the server's own setting, with no cost ceiling unless one is set", async () => {
    await resetDb()
    const prev = { free: config.studioFree, per: config.studioSelfHostedPromptsPerDay, on: config.studioEnabled }
    ;(config as any).studioEnabled = true
    ;(config as any).studioFree = true
    ;(config as any).studioSelfHostedPromptsPerDay = 7
    try {
      const u = await createUser()
      const app = await testApp()
      try {
        const res = await app.inject({ method: 'GET', url: '/api/studio/usage', headers: { authorization: `Bearer ${tokenFor(u)}` } })
        expect(res.statusCode).toBe(200)
        expect(res.json()).toMatchObject({ plan: 'self_hosted', allowance: 7, promptsLeft: 7, openDesignLimit: null })
      } finally { await app.close() }
    } finally {
      ;(config as any).studioFree = prev.free
      ;(config as any).studioSelfHostedPromptsPerDay = prev.per
      ;(config as any).studioEnabled = prev.on
    }
  })
})
