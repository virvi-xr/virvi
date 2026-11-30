import type { RuleAction, RuleTrigger } from './rules.js'

/**
 * A rule in plain words, as the dashboard shows it (apps/web lib/scene-rules.ts describeRule, kept in step by a test):
 * "When Stage lights is turned off, hide Light rig 1, then switch to the preset Show time."
 * The Assistant reads this back to the user (LIV-195), so what they approve is what runs.
 */
const WHEN: Record<string, string> = { on: 'is turned on', off: 'is turned off', press: 'is pressed', change: 'changes' }

export function describeRule(rule: { trigger: unknown; actions: unknown }, elements: Map<string, string>, presets: Map<string, string>): string {
  const el = (id: string) => elements.get(id) || 'a deleted item'
  const pr = (id: string) => presets.get(id) || 'a deleted preset'
  const t = rule.trigger as RuleTrigger
  const start = t.type === 'click' ? `When someone clicks ${el(t.elementId)}`
    : t.type === 'time' ? `When the date and time in ${el(t.widgetId)} arrives (${t.timezone.replace(/_/g, ' ')} time)`
    : `When ${el(t.widgetId)} ${WHEN[t.when] ?? 'changes'}`
  const steps = ((rule.actions as RuleAction[]) ?? []).map((a) => {
    if (a.type === 'preset') return `switch to the preset ${pr(a.presetId)}`
    if (a.type === 'volume') return `set the volume of ${el(a.elementId)} to the slider`
    if (a.type === 'brightness') return `set the brightness of ${el(a.elementId)} to the slider`
    if (a.type === 'choose') return `show ${a.choices.map((c) => `${el(c.elementId)} for ${c.option}`).join(', ')} (and hide the others)`
    const verb = a.type === 'show' ? 'show' : a.type === 'hide' ? 'hide' : 'show or hide'
    return `${verb} ${el(a.elementId)}`
  })
  const list = steps.length <= 1 ? steps.join('') : `${steps.slice(0, -1).join(', ')}, then ${steps[steps.length - 1]}`
  // A rule for the person who clicked (LIV-196): only they see it
  const who = t.type === 'click' && t.for === 'clicker' ? ', for them only' : ''
  return `${start}, ${list}${who}.`
}
