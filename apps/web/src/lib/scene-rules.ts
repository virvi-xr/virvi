/**
 * Scene rules (LIV-196): types and plain-words wording for the dashboard. Mirrors apps/server src/rules/rules.ts.
 */
export type RuleWhen = 'on' | 'off' | 'press' | 'change'
export type RuleTrigger = { type: 'widget'; widgetId: string; when: RuleWhen } | { type: 'time'; widgetId: string; timezone: string } | { type: 'click'; elementId: string; for?: 'clicker' }
/** What the form picks: a widget trigger, or 'time' for a Date and time widget's value arriving. */
export type DraftWhen = RuleWhen | 'time' | 'click'
export type RuleAction =
  | { type: 'show' | 'hide' | 'toggle' | 'volume' | 'brightness'; elementId: string }
  | { type: 'preset'; presetId: string }
  | { type: 'choose'; choices: { option: string; elementId: string }[] }
export interface SceneRule { id: string; presetId: string; name: string; enabled: boolean; trigger: RuleTrigger; actions: RuleAction[] }

export const TOGGLE = 1
export const DATETIME = 4
export const TRIGGER = 5
export const SELECTOR = 3
export const SLIDER = 6
export const ACTIONS_PER_RULE = 10

/** What a widget of this control type can set off. */
/** What a visitor can click in-world to start a rule. */
export const CLICKABLE = new Set(['image', 'video', 'model'])

/** What an item (not a widget) can set off. */
export const ITEM_WHEN: { value: DraftWhen; label: string }[] = [{ value: 'click', label: 'is clicked in-world' }]

export function whenChoices(controlType: number): { value: DraftWhen; label: string }[] {
  if (controlType === DATETIME) return [{ value: 'time', label: 'its date and time arrives' }, { value: 'change', label: 'changes' }]
  if (controlType === TOGGLE) return [{ value: 'on', label: 'is turned on' }, { value: 'off', label: 'is turned off' }, { value: 'change', label: 'is switched either way' }]
  if (controlType === TRIGGER) return [{ value: 'press', label: 'is pressed' }]
  return [{ value: 'change', label: 'changes' }]
}

const WHEN_WORDS: Record<RuleWhen, string> = { on: 'is turned on', off: 'is turned off', press: 'is pressed', change: 'changes' }

interface Named { id: string; name: string }

/** "When Stage lights is turned off, hide Light rig 1, then switch to the preset Show time." */
export function describeRule(rule: Pick<SceneRule, 'trigger' | 'actions'>, elements: Named[], presets: Named[]): string {
  const el = (id: string) => elements.find((e) => e.id === id)?.name || 'a deleted item'
  const pr = (id: string) => presets.find((p) => p.id === id)?.name || 'a deleted preset'
  const t = rule.trigger
  const steps = rule.actions.map((a) => {
    if (a.type === 'preset') return `switch to the preset ${pr(a.presetId)}`
    if (a.type === 'choose') return `show ${a.choices.map((c) => `${el(c.elementId)} for ${c.option}`).join(', ')} (and hide the others)`
    if (a.type === 'volume') return `set the volume of ${el(a.elementId)} to the slider`
    if (a.type === 'brightness') return `set the brightness of ${el(a.elementId)} to the slider`
    // A toggle action flips it: hidden items appear, shown ones go
    const verb = a.type === 'show' ? 'show' : a.type === 'hide' ? 'hide' : 'show or hide'
    return `${verb} ${el(a.elementId)}`
  })
  const list = steps.length <= 1 ? steps.join('') : `${steps.slice(0, -1).join(', ')}, then ${steps[steps.length - 1]}`
  const start = t.type === 'click' ? `When someone clicks ${el(t.elementId)}`
    : t.type === 'time' ? `When the date and time in ${el(t.widgetId)} arrives (${t.timezone.replace(/_/g, ' ')} time)`
    : `When ${el(t.widgetId)} ${WHEN_WORDS[t.when]}`
  const who = t.type === 'click' && t.for === 'clicker' ? ', for them only' : ''
  return `${start}, ${list}${who}.`
}

/** Items a rule can show or hide: everything in the preset except widgets. */
export const ruleTargets = <T extends { type: string }>(elements: T[]): T[] => elements.filter((e) => e.type !== 'widget')

/** The trigger the form's choice makes. */
export function triggerFor(widgetId: string, when: DraftWhen, timezone: string, forClicker = false): RuleTrigger {
  if (when === 'click') return forClicker ? { type: 'click', elementId: widgetId, for: 'clicker' } : { type: 'click', elementId: widgetId }
  return when === 'time' ? { type: 'time', widgetId, timezone } : { type: 'widget', widgetId, when }
}

/** The viewer's own time zone, as a default for timed rules. */
export const localTimeZone = (): string => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' }
}

/** Time zones to pick from; the browser's full list where it has one. */
export function timeZones(): string[] {
  try {
    const list = (Intl as any).supportedValuesOf?.('timeZone') as string[] | undefined
    if (list?.length) return list.includes('UTC') ? list : ['UTC', ...list]
  } catch { /* older browsers */ }
  return ['UTC', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Tokyo', 'Australia/Sydney']
}

/** What a volume action can set: sounds and video screens. */
export const volumeTargets = <T extends { type: string }>(elements: T[]): T[] => elements.filter((e) => e.type === 'sound' || e.type === 'video')

/** What a brightness action can set: images and video screens (drawn brighter in Decentraland). */
export const brightnessTargets = <T extends { type: string }>(elements: T[]): T[] => elements.filter((e) => e.type === 'image' || e.type === 'video')
