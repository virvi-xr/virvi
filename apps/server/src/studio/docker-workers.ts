/**
 * LIV-157: Design Studio workers as Docker containers on the self-hosted server's own machine (STUDIO_MACHINES=docker),
 * through the Docker Engine API on its socket. It answers the same calls machines.ts makes of Fly, so the per-design
 * logic (claim, start, replace an outdated image, destroy) is shared. One container per design, labelled, with the
 * NET_ADMIN its firewall needs and the same 4 CPUs and 8 GB Fly gives it. The instance owner's agent keys
 * (ANTHROPIC_API_KEY, OPENAI_API_KEY, XAI_API_KEY in the server's environment) are passed to each container.
 */
import { Agent, request } from 'undici'
import { config } from '../config.js'

export const DOCKER_LABEL = 'io.virvi.studio-worker'
const KEY_VARS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY'] as const

export class DockerError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

/** Docker's container states, in Fly's words, which is what machines.ts reads. */
export function flyState(docker: string | undefined): string | null {
  switch (docker) {
    case 'running': return 'started'
    case 'created': return 'created'
    case 'restarting': return 'starting'
    case 'paused': return 'suspended'
    case 'exited': return 'stopped'
    case 'removing': return 'destroying'
    case 'dead': return 'failed'
    default: return null
  }
}

export type DockerCall = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>

function socketCall(socketPath: string): DockerCall {
  const dispatcher = new Agent({ connect: { socketPath } })
  return async (method, path, body) => {
    const res = await request(`http://docker${path}`, {
      method: method as never, dispatcher,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.body.text()
    let json: any = null
    try { json = text ? JSON.parse(text) : null } catch { json = { message: text.slice(0, 300) } }
    return { status: res.statusCode, json }
  }
}

export class DockerWorkers {
  private call: DockerCall
  constructor(call?: DockerCall) {
    this.call = call ?? socketCall(config.studioDockerSocket)
  }

  private async ok(method: string, path: string, body?: unknown, allow: number[] = []) {
    const r = await this.call(method, path, body)
    if (r.status >= 400 && !allow.includes(r.status)) throw new DockerError(`Docker ${method} ${path.split('?')[0]}: ${r.json?.message ?? r.status}`, r.status)
    return r
  }

  /** How many of Virvi's worker containers are running now. */
  async running(): Promise<number> {
    const filters = encodeURIComponent(JSON.stringify({ label: [DOCKER_LABEL], status: ['running', 'restarting'] }))
    const r = await this.ok('GET', `/containers/json?filters=${filters}`)
    return Array.isArray(r.json) ? r.json.length : 0
  }

  async createWorkerMachine(_app: string, m: { name: string; image: string; env: Record<string, string> }): Promise<{ id: string }> {
    if ((await this.running()) >= config.studioDockerMax) {
      throw new DockerError(`All ${config.studioDockerMax} studio workers are busy. Try again when one finishes.`, 429)
    }
    const keys = KEY_VARS.filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]}`)
    const env = [...Object.entries(m.env).map(([k, v]) => `${k}=${v}`), ...keys]
    const created = await this.ok('POST', `/containers/create?name=virvi-${encodeURIComponent(m.name)}`, {
      Image: m.image,
      Env: env,
      Labels: { [DOCKER_LABEL]: '1' },
      HostConfig: {
        CapAdd: ['NET_ADMIN'],
        NanoCpus: 4e9,
        Memory: 8 * 1024 ** 3,
        MemorySwap: 8 * 1024 ** 3,
        PidsLimit: 512,
        RestartPolicy: { Name: 'no' },
        ...(config.studioDockerNetwork ? { NetworkMode: config.studioDockerNetwork } : {}),
      },
    })
    const id = String(created.json?.Id ?? '')
    if (!id) throw new DockerError('Docker made no container', 500)
    try {
      await this.startMachine('', id)
    } catch (err) {
      await this.deleteMachine('', id).catch(() => undefined)
      throw err
    }
    return { id }
  }

  async getMachine(_app: string, id: string): Promise<{ state: string; image: string | null } | null> {
    const r = await this.ok('GET', `/containers/${encodeURIComponent(id)}/json`, undefined, [404])
    if (r.status === 404) return null
    return { state: flyState(r.json?.State?.Status) ?? 'failed', image: r.json?.Config?.Image ?? null }
  }

  async getMachineState(app: string, id: string): Promise<string | null> {
    return (await this.getMachine(app, id))?.state ?? null
  }

  async startMachine(_app: string, id: string): Promise<void> {
    // 304: already running
    await this.ok('POST', `/containers/${encodeURIComponent(id)}/start`, undefined, [304])
  }

  async deleteMachine(_app: string, id: string): Promise<void> {
    await this.ok('DELETE', `/containers/${encodeURIComponent(id)}?force=true`, undefined, [404])
  }
}
