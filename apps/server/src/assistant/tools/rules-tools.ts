// Scene rules for the Virvi Assistant (LIV-195): "when this happens, do that", in plain words. A widget is an element
// (create_element); these add and change the rules behind it. Every rule the routes return carries `description`,
// the rule in plain words, which the assistant reads back to the user.
import { z } from 'zod'
import { id, pick } from './read.js'
import { atLeastOne, created, createdNow, fields, get, previous, sceneState, setKeys } from './write.js'
import { ToolError, type ToolDef } from './types.js'

type Obj = Record<string, any>
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v : [])

const trigger = z.union([
  z.object({ type: z.literal('widget'), widgetId: id(), when: z.enum(['on', 'off', 'press', 'change']) }),
  z.object({ type: z.literal('time'), widgetId: id(), timezone: z.string().min(1).max(64) }),
  z.object({ type: z.literal('click'), elementId: id(), for: z.enum(['everyone', 'clicker']).optional() }),
])
const action = z.union([
  z.object({ type: z.enum(['show', 'hide', 'toggle', 'volume', 'brightness']), elementId: id() }),
  z.object({ type: z.literal('preset'), presetId: id() }),
  z.object({ type: z.literal('choose'), choices: z.array(z.object({ option: z.string().min(1).max(80), elementId: id() })).min(1).max(50) }),
])

const RULE_KEYS = ['id', 'name', 'enabled', 'description', 'trigger', 'actions'] as const
const rulesUrl = (presetId: string) => `/api/presets/${presetId}/rules`

/** The preset's rules as the user sees them; the preset must be one of this scene's. */
async function rulesIn(ctx: Parameters<typeof get>[0], sceneId: string, presetId: string): Promise<{ rules: Obj[]; orgName: string | null }> {
  const { scene, orgName } = await sceneState(ctx, sceneId)
  if (!list(scene.presets).some((p) => p.id === presetId)) throw new ToolError(404, "That preset isn't in this scene.")
  return { rules: list((await get(ctx, rulesUrl(presetId))).rules), orgName }
}

/** "Add a rule: when a widget is turned on, 2 actions": what the args say before the server names the items. */
function sketch(t: z.infer<typeof trigger> | undefined, actions: unknown[] | undefined): string {
  const when = !t ? '' : t.type === 'click' ? 'when an item is clicked' : t.type === 'time' ? "when a widget's date and time arrives" : `when a widget ${({ on: 'is turned on', off: 'is turned off', press: 'is pressed', change: 'changes' })[t.when]}`
  const n = actions?.length ?? 0
  return [when, n ? `${n} action${n === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ')
}

export const RULE_TOOLS: ToolDef<any>[] = [
  {
    name: 'list_rules',
    description:
      "A preset's scene rules, each with `description` (the rule in plain words), whether it's on, its trigger and actions. Rules make widgets, a date and time arriving, or a click on an item show or hide items, switch the live preset, choose which item shows for a Selector's option, or set volume or brightness from a Slider, with no code.",
    input: z.object({ sceneId: id(), presetId: id() }),
    effect: 'read',
    call: (a) => ({ method: 'GET', url: rulesUrl(a.presetId) }),
    label: () => "List the preset's rules",
    summarize: (res) => ({ rules: list((res as Obj)?.rules).map((r) => pick(r, RULE_KEYS)), limit: (res as Obj)?.limit }),
  },
  {
    name: 'create_rule',
    description: [
      'Add a scene rule to a preset: "when this happens, do that", run by Virvi for everyone in the scene, on every platform (Decentraland, Hyperfy, AR), with no code and no redeploy.',
      "Triggers: a widget of the preset ({ type: 'widget', widgetId, when }: 'on'/'off' for a Toggle, 'press' for a Trigger, 'change' for any widget); a Date and time widget's moment arriving ({ type: 'time', widgetId, timezone }, an IANA zone such as Europe/London; ask the user's zone if unsure); or a visitor clicking an image, video screen or model ({ type: 'click', elementId }: Decentraland on @virvixr/dcl 2.24.0+ and Hyperfy on Virvi app 1.2.0+, not AR yet). A click rule with for: 'clicker' happens only for the person who clicked (show, hide and toggle only; Decentraland on @virvixr/dcl 2.24.0+), such as a door that opens just for them.",
      "Actions, run in order (up to 10): { type: 'show' | 'hide' | 'toggle', elementId } for an item of the preset (not a widget); { type: 'preset', presetId }; { type: 'choose', choices: [{ option, elementId }] } for a Selector's change, showing the chosen option's items and hiding the rest (a video picker); { type: 'volume' | 'brightness', elementId } for a Slider's change (volume: sounds and screens; brightness: images and screens, drawn in Decentraland only).",
      "Rules can't animate (a door sliding, things spinning), keep scores or check conditions: say so rather than promising it. Add the widget first with create_element (controlType 1 Toggle, 3 Selector with properties.options, 4 Date and time, 5 Trigger, 6 Slider). The result's `description` is the rule in plain words: read it back to the user, and say where to press the control (the dashboard's Widgets tab, or the in-world HUD's Widgets tab in Decentraland).",
    ].join(' '),
    input: z.object({ sceneId: id(), presetId: id(), name: z.string().max(80).optional(), trigger, actions: z.array(action).min(1).max(10) }),
    effect: 'write',
    call: (a) => ({ method: 'POST', url: rulesUrl(a.presetId), body: pick(a, ['name', 'trigger', 'actions']) }),
    before: async (a, ctx) => {
      const { orgName } = await rulesIn(ctx, a.sceneId, a.presetId)
      return {
        undo: (res: unknown) => ({ method: 'DELETE', url: `/api/rules/${created(res, 'rule').id}` }),
        after: (res: unknown) => fields(created(res, 'rule'), ['id', 'name', 'enabled', 'trigger', 'actions']),
        orgName,
      }
    },
    currentOf: async (after, a, ctx) => createdNow((await rulesIn(ctx, a.sceneId, a.presetId)).rules, after),
    label: (a) => `Add a rule${a.name ? ` "${a.name}"` : ''}: ${sketch(a.trigger, a.actions)}`,
    summarize: (res) => fields(created(res, 'rule'), RULE_KEYS),
  },
  {
    name: 'update_rule',
    description:
      "Change a scene rule: switch it off or on (`enabled`), rename it, or replace its trigger or its actions (same shapes as create_rule; a new trigger and the actions must still fit together, so a volume action needs a Slider). Use list_rules for its id. The result's `description` is the rule as it now reads.",
    input: z.object({ sceneId: id(), presetId: id(), ruleId: id(), name: z.string().max(80).optional(), enabled: z.boolean().optional(), trigger: trigger.optional(), actions: z.array(action).min(1).max(10).optional() })
      .refine(atLeastOne(['sceneId', 'presetId', 'ruleId']), 'Give something to change.'),
    effect: 'write',
    call: (a) => ({ method: 'PATCH', url: `/api/rules/${a.ruleId}`, body: pick(a, setKeys(a, ['sceneId', 'presetId', 'ruleId'])) }),
    before: async (a, ctx) => {
      const { rules, orgName } = await rulesIn(ctx, a.sceneId, a.presetId)
      const rule = rules.find((r) => r.id === a.ruleId)
      if (!rule) throw new ToolError(404, "That rule isn't in this preset.")
      const keys = setKeys(a, ['sceneId', 'presetId', 'ruleId'])
      return {
        undo: { method: 'PATCH', url: `/api/rules/${a.ruleId}`, body: previous(rule, keys) },
        after: (res: unknown) => fields(created(res, 'rule'), keys),
        current: fields(rule, keys),
        orgName,
      }
    },
    label: (a) => {
      if (a.enabled !== undefined && !a.trigger && !a.actions && a.name === undefined) return a.enabled ? 'Switch the rule on' : 'Switch the rule off'
      if (a.name !== undefined && !a.trigger && !a.actions) return `Rename the rule to "${a.name}"`
      return `Change the rule: ${sketch(a.trigger, a.actions) || 'new settings'}`
    },
    summarize: (res) => fields(created(res, 'rule'), RULE_KEYS),
  },
]
