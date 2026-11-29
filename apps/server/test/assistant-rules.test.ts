import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { sceneElements, sceneRules } from '../src/db/schema.js'
import { recordDirect, undoAction } from '../src/assistant/actions.js'
import { runTool } from '../src/assistant/tools/run.js'
import { TOOLS } from '../src/assistant/tools/index.js'
import { describeRule } from '../src/rules/describe.js'
import type { ToolCtx } from '../src/assistant/tools/types.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, createScene, createElement, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-195: the Assistant adds and changes scene rules, reads them back in plain words, and can undo them. */
function ctxFor(app: FastifyInstance, user: TestUser): ToolCtx {
  const request = { headers: { authorization: `Bearer ${tokenFor(user)}` }, ip: '198.51.100.42' } as unknown as FastifyRequest
  return { app, request, user: { id: user.id, email: user.email, role: user.role, orgId: null }, self: { email: user.email, wallets: [] }, walletRefs: [] }
}

describe('assistant rule tools', () => {
  let app: FastifyInstance
  let ctx: ToolCtx
  let sceneId: string, presetId: string, lightsId: string, rigId: string
  beforeAll(async () => { app = await testApp() })
  afterAll(async () => { await app.close() })
  beforeEach(async () => {
    await resetDb()
    const owner = await createUser()
    const { scene, preset } = await createScene(owner)
    sceneId = scene.id; presetId = preset.id
    lightsId = (await createElement(presetId, { type: 'widget', name: 'Stage lights', properties: { controlType: 1, value: true } })).id
    rigId = (await createElement(presetId, { type: 'image', name: 'Light rig' })).id
    ctx = ctxFor(app, owner)
  })

  it('creates a rule that works, says it in plain words, and undoes it', async () => {
    const a = await recordDirect(ctx, null, 'create_rule', { sceneId, presetId, name: 'Lights off', trigger: { type: 'widget', widgetId: lightsId, when: 'off' }, actions: [{ type: 'hide', elementId: rigId }] })
    expect(a.status).toBe('done')
    expect(a.label).toBe('Add a rule "Lights off": when a widget is turned off, 1 action')
    const [row] = await db.select().from(sceneRules)
    expect(row.name).toBe('Lights off')
    const listed = await runTool(ctx, 'list_rules', { sceneId, presetId })
    expect(JSON.stringify(listed)).toContain('When Stage lights is turned off, hide Light rig.')
    // It runs
    await app.inject({ method: 'PUT', url: `/api/elements/${lightsId}`, headers: ctx.request.headers as any, payload: { properties: { controlType: 1, value: false } } })
    expect((await db.query.sceneElements.findFirst({ where: eq(sceneElements.id, rigId) }))!.enabled).toBe(false)
    expect(await undoAction(ctx, a.id)).toMatchObject({ status: 'undone' })
    expect(await db.select().from(sceneRules)).toHaveLength(0)
  })

  it('switches a rule off and back with undo; a mismatched rule is refused in plain words', async () => {
    const [rule] = await db.insert(sceneRules).values({ presetId, trigger: { type: 'widget', widgetId: lightsId, when: 'on' }, actions: [{ type: 'show', elementId: rigId }] }).returning()
    const off = await recordDirect(ctx, null, 'update_rule', { sceneId, presetId, ruleId: rule.id, enabled: false })
    expect(off).toMatchObject({ status: 'done', label: 'Switch the rule off' })
    expect((await db.query.sceneRules.findFirst({ where: eq(sceneRules.id, rule.id) }))!.enabled).toBe(false)
    expect(await undoAction(ctx, off.id)).toMatchObject({ status: 'undone' })
    expect((await db.query.sceneRules.findFirst({ where: eq(sceneRules.id, rule.id) }))!.enabled).toBe(true)
    const bad = await recordDirect(ctx, null, 'create_rule', { sceneId, presetId, trigger: { type: 'widget', widgetId: lightsId, when: 'change' }, actions: [{ type: 'volume', elementId: rigId }] })
    expect(bad.status).toBe('failed')
    expect(JSON.stringify(bad)).toMatch(/Volume/)
  })

  it('the tools are offered, and the server wording matches the dashboard’s', () => {
    for (const n of ['list_rules', 'create_rule', 'update_rule']) expect(TOOLS[n]).toBeTruthy()
    const names = new Map([['w', 'Stage lights'], ['r1', 'Light rig 1'], ['r2', 'Light rig 2']])
    const presets = new Map([['p', 'Show time']])
    // The same sentences as apps/web/src/lib/scene-rules.test.ts
    expect(describeRule({ trigger: { type: 'widget', widgetId: 'w', when: 'off' }, actions: [{ type: 'hide', elementId: 'r1' }, { type: 'hide', elementId: 'r2' }] }, names, presets))
      .toBe('When Stage lights is turned off, hide Light rig 1, then hide Light rig 2.')
    expect(describeRule({ trigger: { type: 'widget', widgetId: 'w', when: 'press' }, actions: [{ type: 'toggle', elementId: 'r1' }, { type: 'hide', elementId: 'x' }, { type: 'preset', presetId: 'p' }] }, names, presets))
      .toBe('When Stage lights is pressed, show or hide Light rig 1, hide a deleted item, then switch to the preset Show time.')
    expect(describeRule({ trigger: { type: 'time', widgetId: 'w', timezone: 'America/New_York' }, actions: [{ type: 'hide', elementId: 'r1' }] }, names, presets))
      .toBe('When the date and time in Stage lights arrives (America/New York time), hide Light rig 1.')
    expect(describeRule({ trigger: { type: 'click', elementId: 'r1' }, actions: [{ type: 'toggle', elementId: 'r2' }] }, names, presets))
      .toBe('When someone clicks Light rig 1, show or hide Light rig 2.')
  })
})
